#!/usr/bin/env python3
"""
Synthesizes verbatim document audio with exact word-level timestamps.
Supports two engines:
  - "gemini": Gemini 2.5 Flash Preview TTS (expressive voice e.g. Orus) + faster-whisper word-level alignment
  - "edge":   Microsoft Edge TTS with native WordBoundary events (default fallback)

Input JSON file:
  {
    "speakText": "...",
    "docWords": ["Palabra1", "palabra2", ...],
    "engine": "gemini" | "edge",
    "geminiVoice": "Orus",
    "voice": "es-ES-AlvaroNeural",
    "rate": "+0%",
    "docHash": "...",
    "outMp3": "/abs/path/Audio/Name.sync.mp3",
    "outJson": "/abs/path/Audio/Name.sync.json"
  }
"""
import asyncio
import base64
import json
import os
import pathlib
import re
import subprocess
import sys
import time
import unicodedata
import urllib.error
import urllib.request
import edge_tts


NUM_WORDS_ES = {
    "0": "cero", "1": "uno", "2": "dos", "3": "tres", "4": "cuatro",
    "5": "cinco", "6": "seis", "7": "siete", "8": "ocho", "9": "nueve",
    "10": "diez", "11": "once", "12": "doce", "13": "trece", "14": "catorce",
    "15": "quince", "16": "dieciseis", "17": "diecisiete", "18": "dieciocho",
    "19": "diecinueve", "20": "veinte", "24": "veinticuatro", "30": "treinta",
    "32": "treintaydos", "50": "cincuenta", "70": "setenta", "100": "cien",
}


def norm_word(s: str) -> str:
    s = unicodedata.normalize("NFKD", str(s or ""))
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = re.sub(r"[^a-z0-9]+", "", s.lower())
    return s


def expand_wb_events(wb_events: list[tuple[str, float, float]]) -> list[tuple[str, float, float]]:
    """
    Splits multi-word WordBoundary events emitted by Edge TTS (e.g. '5 colores', '24 px')
    into individual word events with time proportional to spoken length.
    """
    expanded: list[tuple[str, float, float]] = []
    for text, start, end in wb_events:
        parts = [p for p in str(text or "").strip().split() if p]
        if len(parts) <= 1:
            expanded.append((str(text or "").strip(), float(start), float(end)))
            continue
        weights = [max(3 if re.fullmatch(r"\d+", p) else 1, len(norm_word(p)) or 1) for p in parts]
        total_w = sum(weights)
        span = max(0.0, float(end) - float(start))
        cur = float(start)
        for idx, (p, w) in enumerate(zip(parts, weights)):
            nxt = float(end) if idx == len(parts) - 1 else cur + span * (w / total_w)
            expanded.append((p, cur, max(cur, nxt)))
            cur = nxt
    return expanded


def _words_match_cost(dn: str, wn: str) -> float | None:
    if not dn or not wn:
        return None
    if dn == wn:
        return 0.0
    if NUM_WORDS_ES.get(dn) == wn or NUM_WORDS_ES.get(wn) == dn:
        return 0.1
    if len(dn) >= 4 and len(wn) >= 4:
        if dn.startswith(wn) or wn.startswith(dn):
            return 0.25
        if dn[:4] == wn[:4]:
            return 0.45
    return None


def align_boundaries_to_doc_words(doc_words: list[str], wb_events: list[tuple[str, float, float]]) -> list[list[float]]:
    """
    Global banded dynamic-programming alignment of word-boundary events onto exact DOM doc_words.
    Handles multi-word Edge TTS events ('5 colores'), compound technical tokens split across
    multiple boundaries ('clamp()/min()/max()', 'AA/AAA', 'U2/pdfPROM.pdf'), and punctuation.
    Returns list of [start_sec, end_sec] with length == len(doc_words).
    """
    n_doc = len(doc_words)
    if n_doc == 0:
        return []
    wb = expand_wb_events(wb_events)
    n_wb = len(wb)
    if n_wb == 0:
        return [[0.0, 0.0] for _ in range(n_doc)]

    doc_norm = [norm_word(w) for w in doc_words]
    wb_norm = [norm_word(ev[0]) for ev in wb]

    # Banded Needleman-Wunsch with 1-to-k (k <= 8) compound token transitions
    INF = 1e9
    ratio = n_wb / max(1, n_doc)
    band = max(80, abs(n_wb - n_doc) + 40)

    dp: list[dict[int, float]] = [dict() for _ in range(n_doc + 1)]
    back: list[dict[int, tuple[int, int]]] = [dict() for _ in range(n_doc + 1)]
    dp[0][0] = 0.0

    for i in range(n_doc + 1):
        center = int(round(i * ratio))
        j_lo = max(0, center - band)
        j_hi = min(n_wb, center + band)
        row = dp[i]

        # Skip wb_event transitions within the same row i
        for j in range(j_lo, j_hi):
            c = row.get(j)
            if c is None:
                continue
            skip_wb_cost = 0.05 if not wb_norm[j] else 1.25
            nc = c + skip_wb_cost
            if nc < row.get(j + 1, INF):
                row[j + 1] = nc
                back[i][j + 1] = (i, j)

        if i == n_doc:
            break

        dn = doc_norm[i]
        next_row = dp[i + 1]
        next_back = back[i + 1]
        next_center = int(round((i + 1) * ratio))
        nj_lo = max(0, next_center - band)
        nj_hi = min(n_wb, next_center + band)

        for j in range(j_lo, j_hi + 1):
            c = row.get(j)
            if c is None:
                continue

            # Skip doc_word
            skip_doc_cost = 0.05 if not dn else 1.6
            if nj_lo <= j <= nj_hi:
                nc = c + skip_doc_cost
                if nc < next_row.get(j, INF):
                    next_row[j] = nc
                    next_back[j] = (i, j)

            if j >= n_wb or not dn:
                continue

            # 1-to-1 match
            mcost = _words_match_cost(dn, wb_norm[j])
            if mcost is not None and nj_lo <= j + 1 <= nj_hi:
                nc = c + mcost
                if nc < next_row.get(j + 1, INF):
                    next_row[j + 1] = nc
                    next_back[j + 1] = (i, j)

            # 1-to-k match (compound tokens like AA/AAA, clamp()/min()/max(), U2/pdfPROM.pdf)
            if wb_norm[j] and len(dn) > len(wb_norm[j]) and dn.startswith(wb_norm[j]):
                comb = wb_norm[j]
                max_k = min(n_wb - j, 8)
                for k in range(2, max_k + 1):
                    wn_k = wb_norm[j + k - 1]
                    if wn_k:
                        comb += wn_k
                    if comb == dn or (len(dn) >= 5 and len(comb) >= len(dn) and (comb.startswith(dn) or dn.startswith(comb[:len(dn)]))):
                        if nj_lo <= j + k <= nj_hi:
                            nc = c + (0.15 if comb == dn else 0.4)
                            if nc < next_row.get(j + k, INF):
                                next_row[j + k] = nc
                                next_back[j + k] = (i, j)
                        if len(comb) >= len(dn):
                            break
                    elif len(comb) > len(dn) + 2 or not dn.startswith(comb):
                        break

    # Backtrack optimal alignment path
    mapped: list[tuple[float, float] | None] = [None] * n_doc
    ci, cj = n_doc, n_wb
    if cj not in dp[ci] and dp[ci]:
        cj = min(dp[ci].keys(), key=lambda jj: dp[ci][jj])

    while ci > 0 or cj > 0:
        prev = back[ci].get(cj)
        if prev is None:
            break
        pi, pj = prev
        if pi == ci - 1 and cj > pj:
            # Find first and last non-empty sub-event in [pj, cj)
            sub_start = wb[pj][1]
            sub_end = wb[cj - 1][2]
            mapped[pi] = (sub_start, sub_end)
        ci, cj = pi, pj

    total_end = wb[-1][2]
    i = 0
    while i < n_doc:
        if mapped[i] is not None:
            i += 1
            continue
        gap_start = i
        while i < n_doc and mapped[i] is None:
            i += 1
        gap_end = i

        t0 = mapped[gap_start - 1][1] if gap_start > 0 and mapped[gap_start - 1] is not None else 0.0
        t1 = mapped[gap_end][0] if gap_end < n_doc and mapped[gap_end] is not None else total_end
        if t1 < t0:
            t1 = t0
        span = max(0.0, t1 - t0)
        weights = [max(1, len(doc_norm[idx])) for idx in range(gap_start, gap_end)]
        total_w = sum(weights) or 1
        cur = t0
        for offset, w in enumerate(weights):
            s = cur
            e = t1 if offset == len(weights) - 1 else cur + span * (w / total_w)
            if span == 0.0:
                e = s + 0.05
            mapped[gap_start + offset] = (s, max(s, e))
            cur = e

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


def chunk_speak_text(speak_text: str, max_words: int = 380) -> list[str]:
    """Splits text along paragraph boundaries into chunks of <= max_words."""
    paras = [p.strip() for p in re.split(r"\n\s*\n+", speak_text) if p.strip()]
    chunks: list[str] = []
    cur: list[str] = []
    cur_words = 0

    for p in paras:
        pw = len(p.split())
        if cur and cur_words + pw > max_words:
            chunks.append("\n\n".join(cur))
            cur = [p]
            cur_words = pw
        else:
            cur.append(p)
            cur_words += pw

    if cur:
        chunks.append("\n\n".join(cur))
    return chunks


def load_gemini_key() -> str:
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if key:
        return key
    env_p = pathlib.Path(__file__).resolve().parent.parent / ".env"
    if env_p.is_file():
        for line in env_p.read_text(encoding="utf-8", errors="ignore").splitlines():
            if line.startswith("GEMINI_API_KEY="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    return ""


def call_gemini_tts_chunk(text: str, api_key: str, voice_name: str = "Orus") -> bytes:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key={api_key}"
    prompt = (
        "Lee el siguiente texto en español de España (castellano peninsular natural) como un profesor "
        "cercano, expresivo y dinámico, variando la entonación, el ritmo y la intensidad según el sentido "
        "(pausas naturales en títulos y apartados, énfasis en preguntas y conceptos clave). "
        "Lee exactamente el texto proporcionado de forma literal, sin añadir introducciones ni comentarios:\n\n"
        + text
    )
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {
                    "prebuiltVoiceConfig": {"voiceName": voice_name}
                }
            },
        },
    }
    data_bytes = json.dumps(payload).encode("utf-8")

    last_err = None
    for attempt in range(1, 5):
        req = urllib.request.Request(url, data=data_bytes, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=240) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            cands = body.get("candidates") or []
            if not cands:
                raise RuntimeError("Gemini TTS devolvió respuesta sin candidatos")
            parts = cands[0].get("content", {}).get("parts") or []
            for part in parts:
                inline = part.get("inlineData")
                if inline and inline.get("data"):
                    return base64.b64decode(inline["data"])
            raise RuntimeError("Gemini TTS no devolvió audio inlineData")
        except urllib.error.HTTPError as he:
            err_txt = ""
            try:
                err_txt = he.read().decode("utf-8", errors="ignore")[:300]
            except Exception:
                pass
            last_err = RuntimeError(f"HTTP {he.code}: {err_txt}")
            if he.code == 429:
                wait_s = 22 * attempt
                print(f"PROGRESS Límite temporal Gemini (429), reintentando en {wait_s}s...", flush=True)
                time.sleep(wait_s)
                continue
            if he.code >= 500:
                time.sleep(5 * attempt)
                continue
            raise last_err
        except Exception as exc:
            last_err = exc
            if attempt < 4:
                time.sleep(5 * attempt)
                continue
            raise
    raise last_err or RuntimeError("Fallo desconocido en Gemini TTS")


def extract_whisper_word_boundaries(mp3_path: str) -> list[tuple[str, float, float]]:
    import numpy as np
    from faster_whisper import WhisperModel

    print("PROGRESS 78% Alineando marcas palabra por palabra (faster-whisper local)...", flush=True)
    # Decode MP3 -> 16kHz mono float32 via ffmpeg (avoids PyAV metadata_errors incompatibility on Python 3.14)
    proc = subprocess.run(
        [
            "ffmpeg", "-v", "error",
            "-i", mp3_path,
            "-f", "f32le", "-ar", "16000", "-ac", "1",
            "pipe:1",
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    audio = np.frombuffer(proc.stdout, dtype=np.float32)

    model = WhisperModel("base", device="cpu", compute_type="int8")
    segments, _info = model.transcribe(
        audio,
        language="es",
        word_timestamps=True,
        vad_filter=False,
        beam_size=1,
    )
    wb_events: list[tuple[str, float, float]] = []
    for seg in segments:
        if not seg.words:
            continue
        for w in seg.words:
            txt = (w.word or "").strip()
            if txt:
                wb_events.append((txt, float(w.start), float(w.end)))
    return wb_events


def run_gemini_synthesis(cfg: dict) -> tuple[list[tuple[str, float, float]], str]:
    speak_text = str(cfg.get("speakText") or "").strip()
    out_mp3 = str(cfg["outMp3"])
    doc_hash = str(cfg.get("docHash") or "nohash")[:12]
    gemini_voice = str(cfg.get("geminiVoice") or "Orus")
    api_key = load_gemini_key()
    if not api_key:
        raise RuntimeError("Falta GEMINI_API_KEY para síntesis con Gemini TTS.")

    # ~850 words/chunk (~5-6 min of audio per call) cuts API requests by >50% and fits inside free-tier RPD
    chunks = chunk_speak_text(speak_text, max_words=850)
    total_chunks = len(chunks)
    out_dir = os.path.dirname(out_mp3)
    base_stem = os.path.basename(out_mp3).replace(".sync.mp3", "")
    chunk_dir = os.path.join(out_dir, f".{base_stem}.gemini_chunks")
    os.makedirs(chunk_dir, exist_ok=True)

    tmp_pcm = out_mp3 + ".tmp.pcm"
    tmp_mp3 = out_mp3 + ".tmp"
    silence_pcm = b"\x00\x00" * int(24000 * 0.45)  # 450ms natural silence between chunks

    os.makedirs(out_dir, exist_ok=True)
    chunk_files: list[str] = []
    for idx, ch in enumerate(chunks, start=1):
        cpath = os.path.join(chunk_dir, f"{doc_hash}_{gemini_voice}_part_{idx:03d}.pcm")
        chunk_files.append(cpath)
        pct = int(((idx - 1) / max(1, total_chunks)) * 72)
        if os.path.isfile(cpath) and os.path.getsize(cpath) > 4000:
            print(f"PROGRESS {pct}% Reutilizando bloque {idx}/{total_chunks} en caché...", flush=True)
            continue
        print(f"PROGRESS {pct}% Sintetizando bloque {idx}/{total_chunks} con Gemini {gemini_voice}...", flush=True)
        pcm = call_gemini_tts_chunk(ch, api_key, gemini_voice)
        tmp_c = cpath + ".tmp"
        with open(tmp_c, "wb") as fc:
            fc.write(pcm)
        os.replace(tmp_c, cpath)

    try:
        with open(tmp_pcm, "wb") as f_pcm:
            for idx, cpath in enumerate(chunk_files, start=1):
                with open(cpath, "rb") as fc:
                    f_pcm.write(fc.read())
                if idx < total_chunks:
                    f_pcm.write(silence_pcm)

        print("PROGRESS 74% Codificando MP3 optimizado (64 kbps voz)...", flush=True)
        subprocess.run(
            [
                "ffmpeg", "-y",
                "-f", "s16le", "-ar", "24000", "-ac", "1",
                "-i", tmp_pcm,
                "-c:a", "libmp3lame", "-b:a", "64k",
                "-f", "mp3",
                tmp_mp3,
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        os.replace(tmp_mp3, out_mp3)
        # Clean up chunk cache once the final MP3 is complete
        for cpath in chunk_files:
            if os.path.exists(cpath):
                os.unlink(cpath)
        try:
            os.rmdir(chunk_dir)
        except OSError:
            pass
    finally:
        if os.path.exists(tmp_pcm):
            os.unlink(tmp_pcm)
        if os.path.exists(tmp_mp3):
            os.unlink(tmp_mp3)

    wb_events = extract_whisper_word_boundaries(out_mp3)
    return wb_events, f"gemini-2.5-flash-tts:{gemini_voice}"


async def run_edge_synthesis(cfg: dict) -> tuple[list[tuple[str, float, float]], str]:
    speak_text = str(cfg.get("speakText") or "").strip()
    doc_words = list(cfg.get("docWords") or [])
    voice = str(cfg.get("voice") or "es-ES-AlvaroNeural")
    rate = str(cfg.get("rate") or "+0%")
    out_mp3 = str(cfg["outMp3"])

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
    return wb_events, voice


async def run_synthesis(cfg: dict) -> None:
    speak_text = str(cfg.get("speakText") or "").strip()
    doc_words = list(cfg.get("docWords") or [])
    engine = str(cfg.get("engine") or "edge").lower()
    rate = str(cfg.get("rate") or "+0%")
    doc_hash = str(cfg.get("docHash") or "")
    out_json = str(cfg["outJson"])
    allow_fallback = bool(cfg.get("allowFallback", True))

    if not speak_text or not doc_words:
        raise ValueError("Texto vacío para síntesis sincronizada.")

    if engine == "gemini":
        try:
            wb_events, used_voice = run_gemini_synthesis(cfg)
        except Exception as err:
            if not allow_fallback:
                raise
            print(f"PROGRESS Aviso Gemini ({err}); usando respaldo Edge TTS...", flush=True)
            wb_events, used_voice = await run_edge_synthesis(cfg)
    else:
        wb_events, used_voice = await run_edge_synthesis(cfg)

    aligned = align_boundaries_to_doc_words(doc_words, wb_events)
    duration = round(wb_events[-1][2], 3) if wb_events else 0.0

    payload = {
        "version": 1,
        "docHash": doc_hash,
        "voice": used_voice,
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

    print(f"DONE voice={used_voice} duration={duration}s words={len(aligned)} boundaries={len(wb_events)}", flush=True)


def main() -> None:
    if len(sys.argv) < 2:
        print("Usage: sync_tts.py <input.json>", file=sys.stderr)
        sys.exit(2)
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        cfg = json.load(f)
    asyncio.run(run_synthesis(cfg))


if __name__ == "__main__":
    main()
