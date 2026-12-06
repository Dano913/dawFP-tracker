#!/usr/bin/env python3
"""
Synthesizes verbatim document audio with exact word-level timestamps using edge-tts WordBoundary.
Input JSON file:
  {
    "speakText": "...",
    "docWords": ["Palabra1", "palabra2", ...],
    "voice": "es-ES-AlvaroNeural",
    "rate": "+0%",
    "docHash": "...",
    "outMp3": "/abs/path/Audio/Name.sync.mp3",
    "outJson": "/abs/path/Audio/Name.sync.json"
  }
"""
import asyncio
import json
import os
import re
import sys
import unicodedata
import edge_tts


def norm_word(s: str) -> str:
    s = unicodedata.normalize("NFKD", str(s or ""))
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = re.sub(r"[^a-z0-9]+", "", s.lower())
    return s


def align_boundaries_to_doc_words(doc_words: list[str], wb_events: list[tuple[str, float, float]]) -> list[list[float]]:
    """
    Monotone greedy-ahead alignment of edge-tts WordBoundary events onto exact DOM doc_words.
    Handles hyphen splits (cliente-servidor -> cliente + servidor), punctuation, numbers, and symbols.
    Returns list of [start_sec, end_sec] with length == len(doc_words).
    """
    n_doc = len(doc_words)
    n_wb = len(wb_events)
    if n_doc == 0:
        return []
    if n_wb == 0:
        return [[0.0, 0.0] for _ in range(n_doc)]

    doc_norm = [norm_word(w) for w in doc_words]
    wb_norm = [norm_word(ev[0]) for ev in wb_events]

    # Map each doc index -> (start, end) or None
    mapped: list[tuple[float, float] | None] = [None] * n_doc
    w_ptr = 0

    for d_idx in range(n_doc):
        dn = doc_norm[d_idx]
        if not dn:
            continue

        # Direct match or lookahead within a bounded window
        found_wb = -1
        window = min(n_wb, w_ptr + 14)
        for j in range(w_ptr, window):
            wn = wb_norm[j]
            if not wn:
                continue
            if wn == dn:
                found_wb = j
                break
            # Hyphenated / compound word in doc matching prefix of wb stream (e.g. "clienteservidor" vs "cliente" + "servidor")
            if len(wn) >= 2 and dn.startswith(wn) and j + 1 < n_wb:
                comb = wn
                k = j
                while k + 1 < min(n_wb, j + 5) and len(comb) < len(dn):
                    k += 1
                    comb += wb_norm[k]
                if comb == dn or (len(dn) >= 4 and comb.startswith(dn[:4])):
                    mapped[d_idx] = (wb_events[j][1], wb_events[k][2])
                    w_ptr = k + 1
                    found_wb = -2
                    break
            # Prefix similarity for slight normalization differences (e.g. abbreviations/plurals)
            if len(dn) >= 4 and len(wn) >= 4 and (dn[:4] == wn[:4]):
                found_wb = j
                break

        if found_wb == -2:
            continue
        if found_wb >= 0:
            mapped[d_idx] = (wb_events[found_wb][1], wb_events[found_wb][2])
            w_ptr = found_wb + 1

    # Interpolate any unmapped tokens (e.g. standalone symbols, numbers expanded into words) strictly between neighbors
    total_end = wb_events[-1][2]
    i = 0
    while i < n_doc:
        if mapped[i] is not None:
            i += 1
            continue
        gap_start = i
        while i < n_doc and mapped[i] is None:
            i += 1
        gap_end = i  # exclusive

        t0 = mapped[gap_start - 1][1] if gap_start > 0 and mapped[gap_start - 1] is not None else 0.0
        t1 = mapped[gap_end][0] if gap_end < n_doc and mapped[gap_end] is not None else total_end
        if t1 < t0:
            t1 = t0
        span = max(0.0, t1 - t0)
        count = gap_end - gap_start
        step = span / count if count > 0 else 0.0
        for k in range(count):
            s = t0 + k * step
            e = t0 + (k + 1) * step if step > 0 else s + 0.05
            mapped[gap_start + k] = (s, max(s, e))

    # Guarantee monotonic non-decreasing starts and round to 3 decimals
    out: list[list[float]] = []
    prev_s = 0.0
    for pair in mapped:
        s, e = pair if pair is not None else (prev_s, prev_s + 0.05)
        if s < prev_s:
            s = prev_s
        if e < s:
            e = s + 0.04
        out.append([round(s, 3), round(e, 3)])
        prev_s = s
    return out


async def run_synthesis(cfg: dict) -> None:
    speak_text = str(cfg.get("speakText") or "").strip()
    doc_words = list(cfg.get("docWords") or [])
    voice = str(cfg.get("voice") or "es-ES-AlvaroNeural")
    rate = str(cfg.get("rate") or "+0%")
    doc_hash = str(cfg.get("docHash") or "")
    out_mp3 = str(cfg["outMp3"])
    out_json = str(cfg["outJson"])

    if not speak_text or not doc_words:
        raise ValueError("Texto vacío para síntesis sincronizada.")

    os.makedirs(os.path.dirname(out_mp3), exist_ok=True)
    tmp_mp3 = out_mp3 + ".tmp"

    comm = edge_tts.Communicate(speak_text, voice, rate=rate, boundary="WordBoundary")
    wb_events: list[tuple[str, float, float]] = []
    total_target = max(1, len(doc_words))
    last_pct = -1

    with open(tmp_mp3, "wb") as f_mp3:
        async for chunk in comm.stream():
            ctype = chunk.get("type")
            if ctype == "audio":
                f_mp3.write(chunk["data"])
            elif ctype == "WordBoundary":
                offset_s = float(chunk["offset"]) / 1e7
                dur_s = float(chunk["duration"]) / 1e7
                text = str(chunk.get("text") or "")
                wb_events.append((text, offset_s, offset_s + dur_s))
                pct = min(98, int((len(wb_events) / total_target) * 100))
                if pct >= last_pct + 10:
                    last_pct = pct
                    print(f"PROGRESS {pct}% ({len(wb_events)} marcas de palabra)", flush=True)

    os.replace(tmp_mp3, out_mp3)

    aligned = align_boundaries_to_doc_words(doc_words, wb_events)
    duration = round(wb_events[-1][2], 3) if wb_events else 0.0

    payload = {
        "version": 1,
        "docHash": doc_hash,
        "voice": voice,
        "rate": rate,
        "duration": duration,
        "wordCount": len(aligned),
        "rawBoundaries": len(wb_events),
        "words": aligned,
    }
    tmp_json = out_json + ".tmp"
    with open(tmp_json, "w", encoding="utf-8") as f_json:
        json.dump(payload, f_json, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_json, out_json)

    print(f"DONE duration={duration}s words={len(aligned)} boundaries={len(wb_events)}", flush=True)


def main() -> None:
    if len(sys.argv) < 2:
        print("Usage: sync_tts.py <input.json>", file=sys.stderr)
        sys.exit(2)
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        cfg = json.load(f)
    asyncio.run(run_synthesis(cfg))


if __name__ == "__main__":
    main()
