#!/usr/bin/env python3
"""Escanea /home/dano/Documentos/Estudios/DAW2 y genera:
1) files_index.js   -> índice de notas/temarios/PDFs para Obsidian
2) quiz_daw2_bank.js -> banco de preguntas parseado desde todos los CUESTIONARIO*.md
"""
import datetime
import json
import os
import pathlib
import re

VAULT_ROOT = pathlib.Path(os.environ.get("DAW2_VAULT_ROOT", "/home/dano/Documentos/Estudios/DAW2"))
# Los archivos generados se escriben en src/js/ de ESTE repo (no en tracker_clases/ del vault).
OUT_DIR = pathlib.Path(__file__).resolve().parent.parent / "src" / "js"
OUT_FILES = OUT_DIR / "files_index.js"
OUT_QUIZ = OUT_DIR / "quiz_daw2_bank.js"
OUT_ACTS = OUT_DIR / "activities_bank.js"
SKIP_DIRS = {"tracker_clases", "scripts", ".obsidian", ".git", "node_modules"}
VALID_EXTS = {".md", ".pdf", ".svg", ".mp3", ".jpg", ".jpeg", ".png", ".webp"}

FOLDER_TO_SUBJECT = {
    "EntornoServidor": "servidor",
    "EntornoCliente": "cliente",
    "Despliegue": "despliegue",
    "Interfaces": "interfaces",
    "ComputacionNube": "nube",
    "Sostenibilidad": "sostenib",
    "Ingles": "ingles",
    "Digitalizacion": "digitaliz",
    "IPE2": "ipe",
    "Master": "master",
}

SUBJECT_CODE = {
    "servidor": "ES",
    "cliente": "EC",
    "despliegue": "DAW",
    "interfaces": "DIW",
    "nube": "CN",
    "sostenib": "SOS",
    "ingles": "ING",
    "digitaliz": "DIG",
    "ipe": "IPE2",
    "master": "MDA",
}


def extract_note_date(path: pathlib.Path):
    """Extrae la fecha YYYY-MM-DD si aparece al inicio de un apunte .md."""
    try:
        head = path.read_text(encoding="utf-8", errors="ignore")[:1500]
    except Exception:
        return None
    m1 = re.search(r"\b(\d{1,2})[\/\-](\d{1,2})[\/\-](20\d{2})\b", head)
    if m1:
        d, mo, y = int(m1.group(1)), int(m1.group(2)), int(m1.group(3))
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return f"{y:04d}-{mo:02d}-{d:02d}"
    m2 = re.search(r"\b(20\d{2})-(\d{2})-(\d{2})\b", head)
    if m2:
        y, mo, d = int(m2.group(1)), int(m2.group(2)), int(m2.group(3))
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return f"{y:04d}-{mo:02d}-{d:02d}"
    return None

LETTER_IDX = {"A": 0, "B": 1, "C": 2, "D": 3}


def extract_unit_id(text: str, fallback: str = "GEN") -> str:
    m = re.search(r"(?:unidad|ut)\s*(\d+)", text, re.IGNORECASE)
    if m:
        return f"U{int(m.group(1))}"
    m2 = re.search(r"\bU(\d+)(?:C\d+)?\b", text, re.IGNORECASE)
    if m2:
        return f"U{int(m2.group(1))}"
    return fallback


def parse_questionnaire_md(path: pathlib.Path, subject_key: str):
    """Parsea un CUESTIONARIO*.md en una lista de preguntas estructuradas."""
    text = path.read_text(encoding="utf-8", errors="ignore")
    file_unit_fallback = extract_unit_id(f"{path.parent.name} {path.name}", "GEN")

    # Split into battery sections on `# 📝 ...` (or `## 📝 ...`, with optional `<a id="..."></a>`)
    section_re = re.compile(r"^#{1,2}\s*(?:<a[^>]*>\s*</a>\s*)?📝\s*(.+)$", re.MULTILINE)
    matches = list(section_re.finditer(text))
    if not matches:
        sections = [(path.stem, text)]
    else:
        sections = []
        for i, m in enumerate(matches):
            start = m.end()
            end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
            sections.append((m.group(1).strip(), text[start:end]))

    results = []
    for sec_idx, (sec_title, body) in enumerate(sections, start=1):
        # Skip global summary matrix if matched
        if "matriz resumen" in sec_title.lower():
            continue

        unit_id = extract_unit_id(sec_title, file_unit_fallback)
        clean_title = re.sub(r"\s*\(\d+\s*Preguntas\)", "", sec_title, flags=re.IGNORECASE).strip()

        # 1. Extract solutions from <details> table(s) inside this section
        solutions = {}
        for det in re.finditer(r"<details>(.*?)</details>", body, re.DOTALL | re.IGNORECASE):
            for row in re.finditer(
                r"^\|\s*\*\*(\d+)\*\*\s*\|\s*\*\*([A-D])\*\*\s*\|\s*(.+?)\s*\|$",
                det.group(1),
                re.MULTILINE,
            ):
                qnum = int(row.group(1))
                solutions[qnum] = (LETTER_IDX[row.group(2)], row.group(3).strip())

        # Remove <details> blocks before parsing questions
        q_body = re.sub(r"<details>.*?</details>", "", body, flags=re.DOTALL | re.IGNORECASE)

        # 2. Parse each question: #### N. Text
        q_re = re.compile(r"^####\s*(\d+)\.\s*(.+)$", re.MULTILINE)
        q_matches = list(q_re.finditer(q_body))
        for qi, qm in enumerate(q_matches):
            qnum = int(qm.group(1))
            q_headline = qm.group(2).strip()
            q_start = qm.end()
            q_end = q_matches[qi + 1].start() if qi + 1 < len(q_matches) else len(q_body)
            block = q_body[q_start:q_end]

            # Extract optional fenced code block before options
            code = ""
            code_m = re.search(r"```[a-zA-Z0-9_-]*\n(.*?)```", block, re.DOTALL)
            if code_m:
                code = code_m.group(1).rstrip()
                block_no_code = block[: code_m.start()] + block[code_m.end() :]
            else:
                block_no_code = block

            # Extract options A, B, C, D
            opts = {}
            for om in re.finditer(r"^\s*[\*\-]\s*([A-D])\)\s*(.+)$", block_no_code, re.MULTILINE):
                opts[om.group(1)] = om.group(2).strip()

            if len(opts) < 2 or qnum not in solutions:
                continue

            ordered_opts = [opts[k] for k in ("A", "B", "C", "D") if k in opts]
            ans_idx, expl = solutions[qnum]
            if ans_idx >= len(ordered_opts):
                continue

            results.append(
                {
                    "id": f"daw2_{subject_key}_s{sec_idx}_q{qnum}",
                    "subject": subject_key,
                    "unit": unit_id,
                    "module": clean_title,
                    "source": "daw2",
                    "isExam": "oficial" in clean_title.lower() or "examen" in clean_title.lower(),
                    "q": q_headline,
                    "code": code,
                    "options": ordered_opts,
                    "answer": ans_idx,
                    "explanation": expl,
                }
            )
    return results


def scan():
    files = []
    sync_audios = []
    unit_docs = {}
    class_notes = {k: [] for k in SUBJECT_CODE}
    daw2_questions = []
    activity_packs = []

    for path in sorted(VAULT_ROOT.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(VAULT_ROOT)
        if any(part in SKIP_DIRS or part.startswith(".") for part in rel.parts):
            continue

        # Bundle interactive workbook packs (Actividades*.json)
        if path.suffix.lower() == ".json" and "actividades" in path.name.lower():
            files.append(rel.as_posix())
            try:
                pack = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(pack, dict) and isinstance(pack.get("activities"), list):
                    activity_packs.append(pack)
            except Exception as err:
                print(f"Warning: failed to load {rel}: {err}")
            continue

        lower_name = path.name.lower()
        if lower_name.endswith(".sync.mp3"):
            if path.with_suffix(".json").is_file():
                rel_sync = rel.as_posix()
                sync_audios.append(rel_sync)
                if len(rel.parts) == 4 and rel.parts[2].lower() == "audio" and re.match(r"^u\d+tema[a-z0-9]+\.sync\.mp3$", lower_name):
                    unit_key = f"{rel.parts[0]}/{rel.parts[1]}"
                    unit_docs.setdefault(unit_key, {})["unitAudioSync"] = rel_sync
            continue
        if lower_name.endswith(".sync.json"):
            continue
        if path.suffix.lower() not in VALID_EXTS:
            continue

        rel_str = rel.as_posix()
        files.append(rel_str)

        # Detect per-unit summary audio Audio/U<N>Tema<CODE>.mp3
        if len(rel.parts) == 4 and rel.parts[2].lower() == "audio" and re.match(r"^u\d+tema[a-z0-9]+\.mp3$", lower_name):
            unit_key = f"{rel.parts[0]}/{rel.parts[1]}"
            unit_docs.setdefault(unit_key, {})["unitAudioResumen"] = rel_str

        # Detect per-unit Temario, PDF and transcribed class notes U<N>C<K><CODE>.md inside <SubjectFolder>/<UnitFolder>/
        if len(rel.parts) == 3:
            unit_key = f"{rel.parts[0]}/{rel.parts[1]}"
            fname = rel.parts[2]
            lower = fname.lower()
            if lower.endswith(".md") and ("temario" in lower or re.match(r"^u\d+tema[a-z0-9]+\.md$", lower)):
                unit_docs.setdefault(unit_key, {})["temario"] = rel_str
            elif lower == "pdfprom.pdf" or (lower.endswith(".pdf") and "pdf" not in unit_docs.get(unit_key, {})):
                unit_docs.setdefault(unit_key, {})["pdf"] = rel_str

            subj_key = FOLDER_TO_SUBJECT.get(rel.parts[0])
            code = SUBJECT_CODE.get(subj_key) if subj_key else None
            if subj_key and code and re.match(r"^U\d+$", rel.parts[1], re.IGNORECASE):
                cm = re.match(rf"^(U\d+)C(\d+){re.escape(code)}\.md$", fname, re.IGNORECASE)
                if cm:
                    unit_id = cm.group(1).upper()
                    class_notes[subj_key].append(
                        {
                            "unit": unit_id,
                            "unitNum": int(unit_id[1:]),
                            "seq": int(cm.group(2)),
                            "path": rel_str,
                            "date": extract_note_date(path),
                        }
                    )

        # Parse CUESTIONARIO*.md and U<N>Cuest<SIGLAS>.md files anywhere inside a subject folder
        if path.suffix.lower() == ".md" and (
            "cuestionario" in path.name.lower() or re.match(r"^u\d+cuest[a-z0-9]+\.md$", path.name, re.IGNORECASE)
        ):
            subj_key = FOLDER_TO_SUBJECT.get(rel.parts[0])
            if subj_key:
                parsed = parse_questionnaire_md(path, subj_key)
                daw2_questions.extend(parsed)

    for subj_key in class_notes:
        class_notes[subj_key].sort(key=lambda x: (x["unitNum"], x["seq"]))

    now_iso = datetime.datetime.now().isoformat(timespec="seconds")

    # Write files_index.js
    payload_files = {
        "generatedAt": now_iso,
        "files": files,
        "syncAudios": sync_audios,
        "unitDocs": unit_docs,
        "classNotes": class_notes,
    }
    OUT_FILES.write_text(
        "// Generado automáticamente por sync_obsidian_index.py\n"
        f"window.TRACKER_FILES = {json.dumps(payload_files, ensure_ascii=False, indent=2)};\n",
        encoding="utf-8",
    )

    # Write quiz_daw2_bank.js
    OUT_QUIZ.write_text(
        f"// Generado automáticamente por sync_obsidian_index.py ({len(daw2_questions)} preguntas)\n"
        f"window.TRACKER_QUIZ_DAW2 = {json.dumps(daw2_questions, ensure_ascii=False)};\n",
        encoding="utf-8",
    )

    # Write activities_bank.js
    total_acts = sum(len(p.get("activities", [])) for p in activity_packs)
    OUT_ACTS.write_text(
        f"// Generado automáticamente por sync_obsidian_index.py ({len(activity_packs)} packs, {total_acts} actividades)\n"
        f"window.TRACKER_ACTIVITIES = {json.dumps(activity_packs, ensure_ascii=False)};\n",
        encoding="utf-8",
    )

    print(
        f"Indexed {len(files)} files, {len(unit_docs)} unit folders, "
        f"{len(daw2_questions)} DAW2 quiz questions, {len(activity_packs)} activity packs ({total_acts} activities)"
    )


if __name__ == "__main__":
    scan()
