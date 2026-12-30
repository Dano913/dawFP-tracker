#!/usr/bin/env python3
"""
build_shareable_html.py — Genera un único archivo HTML offline autocontenido
con todos los apuntes de DAW2 (unidades y clases) y el banco de tests (DAW2 + exalumno).

Uso:
  python3 build_shareable_html.py [--output /ruta/salida.html]
"""

import argparse
import datetime
import json
import os
import re
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(SCRIPT_DIR)
DEFAULT_VAULT = os.environ.get("DAW2_VAULT_ROOT", "/home/dano/Documentos/Estudios/DAW2")
DEFAULT_OUTPUT = os.path.join(DEFAULT_VAULT, "DAW2_Apuntes_y_Tests.html")

SUBJECTS = [
    {"key": "servidor",   "folder": "EntornoServidor", "code": "ES",   "name": "Entorno Servidor",      "color": "#38bdf8"},
    {"key": "cliente",    "folder": "EntornoCliente",  "code": "EC",   "name": "Entorno Cliente",       "color": "#f59e0b"},
    {"key": "despliegue", "folder": "Despliegue",      "code": "DAW",  "name": "Despliegue Web",        "color": "#a78bfa"},
    {"key": "interfaces", "folder": "Interfaces",      "code": "DIW",  "name": "Diseño de Interfaces",  "color": "#f472b6"},
    {"key": "nube",       "folder": "ComputacionNube", "code": "CN",   "name": "Computación en la Nube","color": "#2dd4bf"},
    {"key": "digitaliz",  "folder": "Digitalizacion",  "code": "DIG",  "name": "Digitalización",        "color": "#60a5fa"},
    {"key": "sostenib",   "folder": "Sostenibilidad",  "code": "SOS",  "name": "Sostenibilidad",        "color": "#4ade80"},
    {"key": "ipe",        "folder": "IPE2",            "code": "IPE2", "name": "IPE II",                "color": "#fb923c"},
    {"key": "ingles",     "folder": "Ingles",          "code": "ING",  "name": "Inglés Profesional",    "color": "#e879f9"},
    {"key": "master",     "folder": "Master",          "code": "MDA",  "name": "Máster Data Analytics", "color": "#94a3b8"},
]


def clean_markdown(raw: str) -> str:
    """Elimina bloques solo-Obsidian (audio embed, metadatos residuales) manteniendo el contenido intacto."""
    text = raw.replace("\r\n", "\n")
    # Limpia posibles cabeceras de depuración tipo REASON:/UNIT:/TOPIC:/===MARKDOWN5
    m_marker = re.search(r"^===MARKDOWN\d*\s*\n", text, flags=re.MULTILINE)
    if m_marker and m_marker.start() < 600:
        text = text[m_marker.end():]
    # Elimina callouts de audio de Obsidian: > [!tip] 🎧 Audio... seguido de > ![[*.mp3]]
    text = re.sub(
        r"^>\s*\[!tip\]\s*[^\n]*Audio[^\n]*\n(?:>\s*!\[\[[^\]]+\.mp3\]\]\s*\n?)?",
        "",
        text,
        flags=re.MULTILINE | re.IGNORECASE,
    )
    text = re.sub(r"^\s*!\[\[[^\]]+\.mp3\]\]\s*$", "", text, flags=re.MULTILINE)
    # Limpia enlaces locales a pdfPROM.pdf que no existen offline dentro del HTML
    text = re.sub(r"\[([^\]]*pdfPROM\.pdf[^\]]*)\]\([^)]+\)", r"`\1`", text)
    return text.strip()


def extract_title(md: str, fallback: str) -> str:
    in_code = False
    for raw in md.splitlines():
        s = raw.strip()
        if s.startswith("```"):
            in_code = not in_code
            continue
        if in_code:
            continue
        if s.startswith("# "):
            return s[2:].strip()
    return fallback


def collect_notes(vault_root: str):
    notes = []
    for subj in SUBJECTS:
        subj_dir = os.path.join(vault_root, subj["folder"])
        if not os.path.isdir(subj_dir):
            continue
        code = subj["code"]
        unit_dirs = []
        for entry in os.listdir(subj_dir):
            m = re.match(r"^U(\d+)$", entry)
            if m and os.path.isdir(os.path.join(subj_dir, entry)):
                unit_dirs.append((int(m.group(1)), entry))
        unit_dirs.sort(key=lambda x: x[0])

        for u_num, u_name in unit_dirs:
            u_path = os.path.join(subj_dir, u_name)
            files = sorted(os.listdir(u_path))

            # Primero el resumen de unidad (U*Tema*)
            tema_re = re.compile(rf"^{u_name}Tema{code}\.md$", re.I)
            clase_re = re.compile(rf"^{u_name}C(\d+){code}\.md$", re.I)

            tema_files = [f for f in files if tema_re.match(f)]
            clase_files = []
            for f in files:
                cm = clase_re.match(f)
                if cm:
                    clase_files.append((int(cm.group(1)), f))
            clase_files.sort(key=lambda x: x[0])

            for f in tema_files:
                full = os.path.join(u_path, f)
                with open(full, encoding="utf-8", errors="ignore") as fh:
                    content = clean_markdown(fh.read())
                title = extract_title(content, f"{u_name} · Resumen de unidad")
                notes.append({
                    "id": f"{subj['key']}_{u_name}_tema",
                    "subject": subj["key"],
                    "unit": u_name,
                    "unitNum": u_num,
                    "kind": "unit",
                    "order": 0,
                    "file": f,
                    "title": title,
                    "content": content,
                })

            for seq, f in clase_files:
                full = os.path.join(u_path, f)
                with open(full, encoding="utf-8", errors="ignore") as fh:
                    content = clean_markdown(fh.read())
                title = extract_title(content, f"{u_name} · Clase {seq}")
                notes.append({
                    "id": f"{subj['key']}_{u_name}_c{seq}",
                    "subject": subj["key"],
                    "unit": u_name,
                    "unitNum": u_num,
                    "kind": "class",
                    "order": seq,
                    "file": f,
                    "title": title,
                    "content": content,
                })
    return notes


def load_quiz_bank(js_path: str):
    if not os.path.isfile(js_path):
        return []
    with open(js_path, encoding="utf-8") as fh:
        raw = fh.read()
    eq = raw.find("=")
    if eq == -1:
        return []
    payload = raw[eq + 1:].strip()
    if payload.endswith(";"):
        payload = payload[:-1].strip()
    return json.loads(payload)


def safe_json_for_script(obj) -> str:
    """Serializa JSON seguro para incrustar dentro de <script type="application/json">."""
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")


HTML_TEMPLATE = r"""<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Prometeo · 2º DAW</title>
<style>
@layer tokens, base, layout, components, print;

@layer tokens {
  :root {
    color-scheme: dark;
    --bg: #0b0e14;
    --surface: #11151d;
    --surface-2: #171c26;
    --surface-3: #1e2533;
    --border: #1e2632;
    --border-strong: #3f4d62;
    --text: #eef2f8;
    --text-muted: #9aa7b9;
    --text-dim: #728196;
    --accent: #38bdf8;
    --on-accent: #07131d;
    --active: #102b3a;
    --focus: #67d3ff;
    --success: #57dfb1;
    --warning: #f6c95b;
    --danger: #ff91a2;
    --info: #9fbaff;
    --success-bg: #102a26;
    --warning-bg: #2b2316;
    --danger-bg: #321e27;
    --info-bg: #1b263c;
    --radius-sm: 8px;
    --radius: 10px;
    --radius-lg: 12px;
    --font: Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    --mono: ui-monospace, "Cascadia Code", "JetBrains Mono", Menlo, Consolas, monospace;
    --motion: 150ms ease;
    --header-h: 58px;
    --sidebar-w: 320px;
  }

  [data-theme="light"] {
    color-scheme: light;
    --bg: #f5f0e6;
    --surface: #fbf8f1;
    --surface-2: #ede6d6;
    --surface-3: #e2d9c5;
    --border: #d5cab4;
    --border-strong: #8d7f66;
    --text: #231f1a;
    --text-muted: #554c40;
    --text-dim: #6e6456;
    --accent: #0f6278;
    --on-accent: #fbf8f1;
    --active: #e6dcc8;
    --focus: #0f6278;
    --success: #1b6548;
    --warning: #805200;
    --danger: #9e2a43;
    --info: #2d558e;
    --success-bg: #e4f1ea;
    --warning-bg: #f7ebd2;
    --danger-bg: #f6e2e6;
    --info-bg: #e5ecf6;
  }
}

@layer base {
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; height: 100%; }
  body {
    font-family: var(--font);
    font-size: 0.9375rem;
    line-height: 1.6;
    background: var(--bg);
    color: var(--text);
    -webkit-font-smoothing: antialiased;
  }
  [hidden] { display: none !important; }
  :focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  button, input, select { font: inherit; color: inherit; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  .sr-only {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; }
  }
}

@layer layout {
  .topbar {
    position: sticky; top: 0; z-index: 30;
    height: var(--header-h);
    display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 12px;
    padding: 0 16px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
  }
  .topbar-left {
    display: flex; align-items: center; justify-content: flex-start;
  }
  .brand {
    display: flex; flex-direction: column; align-items: center; text-align: center; min-width: 0;
  }
  .topbar-right {
    display: flex; align-items: center; justify-content: flex-end;
  }
  .brand-title {
    font-size: 1.05rem; font-weight: 700; letter-spacing: 0.01em; white-space: nowrap;
  }
  .brand-meta {
    font-size: 0.72rem; color: var(--text-dim); white-space: nowrap;
  }
  .tabs {
    display: inline-flex; gap: 4px; padding: 3px;
    background: var(--surface-2); border: 1px solid var(--border); border-radius: var(--radius);
  }
  .tab-btn {
    min-height: 34px; padding: 0 14px; border: 0; border-radius: 7px;
    background: transparent; color: var(--text-muted); font-size: 0.85rem; font-weight: 600;
    cursor: pointer; display: inline-flex; align-items: center; gap: 7px;
    transition: background var(--motion), color var(--motion);
  }
  .tab-btn:hover { color: var(--text); }
  .tab-btn[aria-selected="true"] {
    background: var(--active); color: var(--accent);
  }
  .tools-menu {
    position: relative;
  }
  .tools-menu > summary {
    list-style: none;
  }
  .tools-menu > summary::-webkit-details-marker {
    display: none;
  }
  .tools-popover {
    position: absolute; top: calc(100% + 8px); right: 0; z-index: 50;
    width: 280px; padding: 8px;
    background: var(--surface); border: 1px solid var(--border-strong);
    border-radius: var(--radius); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.38);
    display: flex; flex-direction: column; gap: 4px;
  }
  .menu-section-lbl {
    padding: 4px 8px 2px;
    font-size: 0.68rem; font-weight: 700; letter-spacing: 0.06em;
    text-transform: uppercase; color: var(--text-dim);
  }
  .menu-item {
    width: 100%; text-align: left; border: 1px solid transparent; border-radius: 7px;
    background: transparent; color: var(--text);
    padding: 8px 10px; cursor: pointer;
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    transition: background var(--motion), border-color var(--motion);
  }
  .menu-item:hover:not(:disabled) { background: var(--surface-2); }
  .menu-item:disabled { opacity: 0.45; cursor: not-allowed; }
  .menu-item[aria-current="page"] {
    background: var(--active); color: var(--accent);
    border-color: color-mix(in srgb, var(--accent) 40%, transparent);
  }
  .menu-item-main { display: flex; flex-direction: column; gap: 1px; }
  .menu-item-title { font-size: 0.85rem; font-weight: 600; }
  .menu-item-sub { font-size: 0.73rem; color: var(--text-dim); }
  .menu-item-danger .menu-item-title { color: var(--danger); }
  .menu-sep { height: 1px; background: var(--border); margin: 4px 2px; }

  dialog.confirm-dialog {
    padding: 0; border: 1px solid var(--border-strong); border-radius: var(--radius-lg);
    background: var(--surface); color: var(--text); max-width: 400px; width: calc(100vw - 32px);
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
  }
  dialog.confirm-dialog::backdrop { background: rgba(0, 0, 0, 0.6); }
  .dialog-body { padding: 20px; }
  .dialog-body h2 { margin: 0 0 8px; font-size: 1.05rem; }
  .dialog-body p { margin: 0 0 18px; font-size: 0.88rem; color: var(--text-muted); line-height: 1.5; }
  .dialog-actions { display: flex; justify-content: flex-end; gap: 8px; }
  .btn-danger {
    background: var(--danger-bg); border-color: var(--danger); color: var(--danger);
  }
  .btn-danger:hover:not(:disabled) { filter: brightness(1.08); background: var(--danger-bg); border-color: var(--danger); }

  .notes-shell {
    display: grid;
    grid-template-columns: var(--sidebar-w) minmax(0, 1fr);
    min-height: calc(100vh - var(--header-h));
  }
  .sidebar {
    background: var(--surface);
    border-right: 1px solid var(--border);
    display: flex; flex-direction: column;
    height: calc(100vh - var(--header-h));
    position: sticky; top: var(--header-h);
  }
  .sidebar-controls {
    padding: 12px; border-bottom: 1px solid var(--border);
    display: flex; flex-direction: column; gap: 8px;
  }
  .sidebar-list {
    flex: 1; overflow-y: auto; padding: 8px;
  }
  .reader-wrap {
    min-width: 0; padding: 24px clamp(16px, 4vw, 48px) 64px;
  }
  .reader-inner {
    max-width: 820px; margin: 0 auto;
  }
  .quiz-shell {
    max-width: 840px; margin: 0 auto;
    padding: 24px clamp(16px, 4vw, 32px) 64px;
  }
  .mobile-menu-btn { display: none; }
  .sidebar-backdrop { display: none; }

  @media (max-width: 860px) {
    .brand-meta { display: none; }
    .mobile-menu-btn { display: inline-flex; }
    .notes-shell { grid-template-columns: 1fr; }
    .sidebar {
      position: fixed; top: var(--header-h); left: 0; bottom: 0;
      width: min(88vw, 340px); z-index: 40;
      transform: translateX(-100%); transition: transform var(--motion);
    }
    .sidebar.open { transform: translateX(0); }
    .sidebar-backdrop.open {
      display: block; position: fixed; inset: var(--header-h) 0 0 0;
      background: rgba(0, 0, 0, 0.55); z-index: 35;
    }
  }
}

@layer components {
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 7px;
    min-height: 36px; padding: 0 12px;
    border: 1px solid var(--border); border-radius: var(--radius-sm);
    background: var(--surface-2); color: var(--text);
    font-size: 0.84rem; font-weight: 600; cursor: pointer; white-space: nowrap;
    transition: background var(--motion), border-color var(--motion), color var(--motion);
  }
  .btn:hover:not(:disabled) { background: var(--surface-3); border-color: var(--border-strong); }
  .btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .btn-primary {
    background: var(--accent); border-color: var(--accent); color: var(--on-accent);
  }
  .btn-primary:hover:not(:disabled) { filter: brightness(1.06); background: var(--accent); border-color: var(--accent); }
  .btn-ghost { background: transparent; border-color: transparent; color: var(--text-muted); }
  .btn-ghost:hover:not(:disabled) { background: var(--surface-2); color: var(--text); border-color: var(--border); }
  .btn-icon { width: 36px; padding: 0; }

  .input, .select {
    width: 100%; min-height: 36px; padding: 0 10px;
    border: 1px solid var(--border); border-radius: var(--radius-sm);
    background: var(--surface-2); color: var(--text); font-size: 0.85rem;
  }
  .input:focus, .select:focus { border-color: var(--accent); }
  .seg-group {
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px;
    padding: 3px; background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius-sm);
  }
  .seg-btn {
    min-height: 30px; border: 0; border-radius: 6px; background: transparent;
    color: var(--text-muted); font-size: 0.78rem; font-weight: 600; cursor: pointer;
  }
  .seg-btn[aria-pressed="true"] { background: var(--active); color: var(--accent); }

  .group-header {
    display: flex; align-items: center; gap: 8px;
    padding: 10px 8px 4px; font-size: 0.72rem; font-weight: 700;
    text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-dim);
  }
  .dot { width: 8px; height: 8px; border-radius: 99px; flex: 0 0 auto; }
  .note-item {
    width: 100%; text-align: left; border: 1px solid transparent; border-radius: var(--radius-sm);
    background: transparent; padding: 8px 10px; margin-bottom: 2px;
    cursor: pointer; display: flex; align-items: flex-start; gap: 8px;
    transition: background var(--motion), border-color var(--motion);
  }
  .note-item:hover { background: var(--surface-2); }
  .note-item[aria-current="page"] {
    background: var(--active); border-color: color-mix(in srgb, var(--accent) 40%, transparent);
  }
  .badge {
    display: inline-flex; align-items: center; padding: 2px 6px; border-radius: 5px;
    font-size: 0.68rem; font-weight: 700; letter-spacing: 0.02em; flex: 0 0 auto;
    background: var(--surface-3); color: var(--text-muted);
  }
  .badge-unit { background: var(--info-bg); color: var(--info); }
  .badge-class { background: var(--surface-3); color: var(--text-muted); }
  .badge-success { background: var(--success-bg); color: var(--success); }
  .badge-danger { background: var(--danger-bg); color: var(--danger); }
  .badge-warning { background: var(--warning-bg); color: var(--warning); }
  .note-item-title {
    font-size: 0.83rem; line-height: 1.35; color: var(--text);
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  }

  .reader-toolbar {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;
    padding-bottom: 14px; margin-bottom: 20px; border-bottom: 1px solid var(--border);
  }
  .reader-crumb { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 0.82rem; color: var(--text-muted); }
  .reader-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

  /* Markdown typography */
  .md-body h1 { font-size: clamp(1.45rem, 3vw, 1.85rem); line-height: 1.25; margin: 0 0 14px; letter-spacing: -0.02em; }
  .md-body h2 { font-size: 1.25rem; line-height: 1.3; margin: 28px 0 10px; padding-bottom: 6px; border-bottom: 1px solid var(--border); scroll-margin-top: 72px; }
  .md-body h3 { font-size: 1.05rem; line-height: 1.35; margin: 20px 0 8px; scroll-margin-top: 72px; }
  .md-body h4 { font-size: 0.95rem; margin: 16px 0 6px; color: var(--text-muted); }
  .md-body p { margin: 0 0 12px; }
  .md-body ul, .md-body ol { margin: 0 0 14px; padding-left: 22px; }
  .md-body li > ul, .md-body li > ol { margin: 4px 0 6px; padding-left: 20px; }
  .md-body li { margin-bottom: 4px; }
  .md-body hr { border: 0; border-top: 1px solid var(--border); margin: 22px 0; }
  .md-body blockquote {
    margin: 14px 0; padding: 10px 14px; border-left: 3px solid var(--accent);
    background: var(--surface-2); border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
    color: var(--text-muted);
  }
  .md-body blockquote.callout-warning { border-left-color: var(--warning); background: var(--warning-bg); color: var(--text); }
  .md-body blockquote.callout-tip { border-left-color: var(--success); background: var(--success-bg); color: var(--text); }
  .md-body blockquote.callout-info { border-left-color: var(--info); background: var(--info-bg); color: var(--text); }
  .md-body blockquote.callout-danger { border-left-color: var(--danger); background: var(--danger-bg); color: var(--text); }
  .md-body .callout-title { font-weight: 700; margin-bottom: 4px; color: var(--text); }
  .md-body blockquote p:last-child { margin-bottom: 0; }
  .md-body code {
    font-family: var(--mono); font-size: 0.85em;
    padding: 2px 5px; border-radius: 5px; background: var(--surface-2); border: 1px solid var(--border);
  }
  .code-wrap { position: relative; margin: 14px 0; }
  .md-body pre {
    margin: 0; padding: 14px 16px; overflow-x: auto;
    background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
    font-family: var(--mono); font-size: 0.84rem; line-height: 1.5;
  }
  .md-body pre code { padding: 0; border: 0; background: transparent; font-size: inherit; }
  .copy-btn {
    position: absolute; top: 8px; right: 8px; min-height: 28px; padding: 0 8px;
    font-size: 0.72rem; opacity: 0.85;
  }
  .table-wrap { overflow-x: auto; margin: 14px 0; border: 1px solid var(--border); border-radius: var(--radius); }
  .md-body table { width: 100%; border-collapse: collapse; font-size: 0.87rem; }
  .md-body th, .md-body td { padding: 9px 12px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
  .md-body th { background: var(--surface-2); font-weight: 600; color: var(--text); }
  .md-body tr:last-child td { border-bottom: 0; }

  .reader-pager {
    display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    margin-top: 32px; padding-top: 18px; border-top: 1px solid var(--border);
  }

  /* Quiz UI */
  .card {
    background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg);
    padding: 20px; margin-bottom: 16px;
  }
  .quiz-stats {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px;
    margin-bottom: 16px;
  }
  .stat-box {
    background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
    padding: 12px 14px;
  }
  .stat-label { font-size: 0.74rem; color: var(--text-dim); text-transform: uppercase; letter-spacing: 0.05em; }
  .stat-value { font-size: 1.35rem; font-weight: 700; margin-top: 2px; }
  .form-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px;
    margin-bottom: 16px;
  }
  .field label {
    display: block; font-size: 0.78rem; font-weight: 600; color: var(--text-muted); margin-bottom: 5px;
  }
  .origin-bars {
    display: flex; flex-direction: column; gap: 8px;
    margin: 4px 0 18px;
  }
  .origin-bars-title {
    font-size: 0.78rem; font-weight: 600; color: var(--text-muted); margin-bottom: 2px;
  }
  .origin-row {
    width: 100%; padding: 12px 14px;
    border: 1px solid var(--border); border-radius: var(--radius);
    background: var(--surface-2); color: var(--text);
    display: flex; flex-direction: column; gap: 8px;
    transition: border-color var(--motion), background var(--motion), opacity var(--motion);
  }
  .origin-row.active {
    border-color: color-mix(in srgb, var(--origin-color, var(--accent)) 55%, var(--border));
    background: color-mix(in srgb, var(--origin-color, var(--accent)) 10%, var(--surface-2));
  }
  .origin-row.empty { opacity: 0.45; }
  .origin-row-top {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
  }
  .origin-row-left {
    display: inline-flex; align-items: center; gap: 8px; min-width: 0;
  }
  .origin-name { font-size: 0.87rem; font-weight: 600; }
  .origin-count { font-size: 0.82rem; color: var(--text-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .origin-count strong { color: var(--text); }
  .origin-slider {
    width: 100%; margin: 0; cursor: pointer;
    accent-color: var(--origin-color, var(--accent));
    height: 6px;
  }
  .origin-slider:disabled { cursor: not-allowed; }
  .quiz-progress-row {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    font-size: 0.82rem; color: var(--text-muted); margin-bottom: 8px;
  }
  progress.q-prog {
    width: 100%; height: 6px; border: 0; border-radius: 99px;
    background: var(--surface-3); overflow: hidden; margin-bottom: 18px;
  }
  progress.q-prog::-webkit-progress-bar { background: var(--surface-3); }
  progress.q-prog::-webkit-progress-value { background: var(--accent); }
  progress.q-prog::-moz-progress-bar { background: var(--accent); }
  .q-text { font-size: 1.05rem; font-weight: 600; line-height: 1.5; margin: 10px 0 16px; }
  .q-options { display: flex; flex-direction: column; gap: 8px; }
  .opt-btn {
    width: 100%; text-align: left; padding: 12px 14px;
    border: 1px solid var(--border); border-radius: var(--radius);
    background: var(--surface-2); color: var(--text);
    display: flex; align-items: flex-start; gap: 12px; cursor: pointer;
    transition: background var(--motion), border-color var(--motion);
  }
  .opt-btn:hover:not(:disabled) { border-color: var(--border-strong); background: var(--surface-3); }
  .opt-btn:disabled { cursor: default; }
  .opt-key {
    width: 26px; height: 26px; border-radius: 6px; flex: 0 0 auto;
    display: inline-flex; align-items: center; justify-content: center;
    background: var(--surface-3); color: var(--text-muted); font-size: 0.78rem; font-weight: 700;
  }
  .opt-btn.selected { border-color: var(--accent); background: var(--active); }
  .opt-btn.selected .opt-key { background: var(--accent); color: var(--on-accent); }
  .opt-btn.correct { border-color: var(--success); background: var(--success-bg); }
  .opt-btn.correct .opt-key { background: var(--success); color: var(--on-accent); }
  .opt-btn.wrong { border-color: var(--danger); background: var(--danger-bg); }
  .opt-btn.wrong .opt-key { background: var(--danger); color: var(--on-accent); }
  .q-explain {
    margin-top: 14px; padding: 12px 14px; border-radius: var(--radius);
    border: 1px solid var(--border); background: var(--surface-2); font-size: 0.88rem;
  }
  .q-footer {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--border); flex-wrap: wrap;
  }
  .review-item {
    padding: 14px; border: 1px solid var(--border); border-radius: var(--radius);
    background: var(--surface-2); margin-bottom: 10px;
  }
  .review-item.ok { border-left: 3px solid var(--success); }
  .review-item.ko { border-left: 3px solid var(--danger); }
  .empty-state {
    text-align: center; padding: 36px 20px; color: var(--text-muted);
    border: 1px dashed var(--border); border-radius: var(--radius-lg);
  }
  .toast {
    position: fixed; right: 16px; bottom: 16px; z-index: 60;
    max-width: min(400px, calc(100vw - 32px));
    padding: 11px 14px; border-radius: var(--radius);
    background: var(--surface); border: 1px solid var(--border-strong);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.4);
    font-size: 0.84rem; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  }
  .toast-actions { display: inline-flex; align-items: center; gap: 8px; }
  .toast a, .toast button { font-weight: 700; white-space: nowrap; background: none; border: 0; padding: 0; color: var(--accent); cursor: pointer; font-size: 0.84rem; }
}

@layer print {
  @media print {
    .topbar, .sidebar, .sidebar-backdrop, .reader-toolbar, .reader-pager, .copy-btn { display: none !important; }
    .notes-shell { display: block; }
    .reader-wrap { padding: 0; }
    .reader-inner { max-width: 100%; }
    body { background: #fff; color: #000; }
    .md-body pre, .md-body blockquote, .table-wrap { break-inside: avoid; }
  }
}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-left">
    <button type="button" id="mobileMenuBtn" class="btn btn-icon mobile-menu-btn" aria-label="Abrir índice de apuntes" aria-expanded="false">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>
    </button>
  </div>

  <div class="brand">
    <div class="brand-title">Prometeo</div>
    <div class="brand-meta" id="brandMeta"></div>
  </div>

  <div class="topbar-right">
    <details id="toolsMenu" class="tools-menu">
      <summary class="btn btn-icon" aria-label="Herramientas" title="Herramientas">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
      </summary>
      <div class="tools-popover" role="menu">
        <div class="menu-section-lbl">Sección</div>
        <button type="button" id="tabNotes" class="menu-item" role="menuitem" aria-current="page">
          <span class="menu-item-main">
            <span class="menu-item-title">Apuntes</span>
            <span class="menu-item-sub">Unidades y clases</span>
          </span>
        </button>
        <button type="button" id="tabQuiz" class="menu-item" role="menuitem">
          <span class="menu-item-main">
            <span class="menu-item-title">Tests</span>
            <span class="menu-item-sub">Exámenes y repaso</span>
          </span>
        </button>

        <div class="menu-sep"></div>
        <div class="menu-section-lbl">Color</div>
        <button type="button" id="themeBtn" class="menu-item" role="menuitem">
          <span class="menu-item-main">
            <span class="menu-item-title" id="themeBtnTitle">Cambiar a tema beige</span>
            <span class="menu-item-sub">Alternar oscuro / beige</span>
          </span>
        </button>

        <div class="menu-sep"></div>
        <div class="menu-section-lbl">Descargas</div>
        <button type="button" id="btnDownloadNoteMd" class="menu-item" role="menuitem">
          <span class="menu-item-main">
            <span class="menu-item-title">Apunte actual (.md)</span>
            <span class="menu-item-sub" id="dlCurrentNoteSub">Documento abierto</span>
          </span>
        </button>
        <button type="button" id="btnDownloadNotesZip" class="menu-item" role="menuitem">
          <span class="menu-item-main">
            <span class="menu-item-title">Todos los apuntes (.zip)</span>
            <span class="menu-item-sub" id="dlNotesZipSub">Carpetas Markdown</span>
          </span>
        </button>
        <button type="button" id="btnDownloadQuizMd" class="menu-item" role="menuitem">
          <span class="menu-item-main">
            <span class="menu-item-title">Preguntas de test (.md)</span>
            <span class="menu-item-sub" id="dlQuizMdSub">Con soluciones</span>
          </span>
        </button>
        <button type="button" id="btnDownloadAllZip" class="menu-item" role="menuitem">
          <span class="menu-item-main">
            <span class="menu-item-title">Pack completo (.zip)</span>
            <span class="menu-item-sub">Apuntes + tests en Markdown</span>
          </span>
        </button>

        <div class="menu-sep"></div>
        <button type="button" id="btnResetStats" class="menu-item menu-item-danger" role="menuitem">
          <span class="menu-item-main">
            <span class="menu-item-title">Reiniciar progreso local</span>
            <span class="menu-item-sub">Borra historial y falladas</span>
          </span>
        </button>
      </div>
    </details>
  </div>
</header>

<dialog id="resetDialog" class="confirm-dialog" aria-labelledby="resetDialogTitle">
  <div class="dialog-body">
    <h2 id="resetDialogTitle">¿Reiniciar el progreso local?</h2>
    <p>Se borrarán tus estadísticas de tests y las preguntas falladas guardadas en este navegador. Esta acción no se puede deshacer.</p>
    <div class="dialog-actions">
      <button type="button" id="btnCancelReset" class="btn">Cancelar</button>
      <button type="button" id="btnConfirmReset" class="btn btn-danger">Sí, reiniciar</button>
    </div>
  </div>
</dialog>

<div id="liveStatus" class="sr-only" role="status" aria-live="polite"></div>
<div id="toast" class="toast" hidden role="status" aria-live="polite"></div>

<!-- ==================== APUNTES ==================== -->
<section id="panelNotes" role="tabpanel" aria-labelledby="tabNotes">
  <div id="sidebarBackdrop" class="sidebar-backdrop"></div>
  <div class="notes-shell">
    <aside id="sidebar" class="sidebar" aria-label="Índice de apuntes">
      <div class="sidebar-controls">
        <label for="noteSubject" class="sr-only">Asignatura</label>
        <select id="noteSubject" class="select"></select>

        <div class="seg-group" role="group" aria-label="Tipo de documento">
          <button type="button" class="seg-btn" data-kind="all" aria-pressed="true">Todo</button>
          <button type="button" class="seg-btn" data-kind="unit" aria-pressed="false">Unidades</button>
          <button type="button" class="seg-btn" data-kind="class" aria-pressed="false">Clases</button>
        </div>

        <label for="noteSearch" class="sr-only">Buscar apuntes</label>
        <input type="search" id="noteSearch" class="input" placeholder="Buscar por título, tema o unidad...">
      </div>
      <div id="noteList" class="sidebar-list"></div>
    </aside>

    <main class="reader-wrap">
      <div class="reader-inner">
        <div id="readerToolbar" class="reader-toolbar">
          <div id="readerCrumb" class="reader-crumb"></div>
          <div class="reader-actions">
            <button type="button" id="btnPracticeUnit" class="btn" hidden>Practicar test de esta unidad</button>
          </div>
        </div>
        <article id="readerContent" class="md-body"></article>
        <nav id="readerPager" class="reader-pager" aria-label="Navegación entre apuntes"></nav>
      </div>
    </main>
  </div>
</section>

<!-- ==================== TESTS ==================== -->
<section id="panelQuiz" role="tabpanel" aria-labelledby="tabQuiz" hidden>
  <main class="quiz-shell">
    <div class="quiz-stats" id="quizStats"></div>

    <div id="quizSetup" class="card">
      <h1 style="font-size:1.25rem;margin:0 0 14px;">Configurar test</h1>
      <div class="form-grid">
        <div class="field">
          <label for="qSubject">1. Asignatura</label>
          <select id="qSubject" class="select"></select>
        </div>
        <div class="field">
          <label for="qUnit">2. Unidad</label>
          <select id="qUnit" class="select"></select>
        </div>
        <div class="field">
          <label for="qMode">3. Modalidad</label>
          <select id="qMode" class="select">
            <option value="study">Práctica (corrección inmediata)</option>
            <option value="exam">Simulacro examen (nota al final)</option>
            <option value="wrong">Repasar falladas guardadas</option>
          </select>
        </div>
      </div>

      <div class="origin-bars">
        <div class="origin-bars-title">4. Elige cuántas preguntas de cada origen</div>
        <div id="originBarsList" style="display:flex;flex-direction:column;gap:8px;"></div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
        <span id="qAvailableInfo" style="font-size:0.84rem;color:var(--text-muted);"></span>
        <button type="button" id="btnStartQuiz" class="btn btn-primary">Empezar test</button>
      </div>
    </div>

    <div id="quizRunner" class="card" hidden></div>
    <div id="quizResults" class="card" hidden></div>
  </main>
</section>

<script id="app-data" type="application/json">__APP_DATA_JSON__</script>
<script>
(() => {
  "use strict";
  const DATA = JSON.parse(document.getElementById("app-data").textContent);
  const SUBJECT_MAP = Object.fromEntries(DATA.subjects.map(s => [s.key, s]));
  const LETTERS = ["A", "B", "C", "D", "E", "F"];
  const LS_KEY = "daw2_shareable_state_v1";

  const state = {
    tab: "notes",
    theme: "dark",
    noteSubject: "all",
    noteKind: "all",
    noteQuery: "",
    currentNoteId: null,
    stats: { answered: 0, correct: 0, wrongIds: [] },
    quizCounts: { ia: 20, profesor: 0, exalumno: 0 },
    quiz: null,
  };

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
      if (saved.theme === "light" || saved.theme === "dark") state.theme = saved.theme;
      if (saved.stats && typeof saved.stats === "object") {
        state.stats = {
          answered: Number(saved.stats.answered) || 0,
          correct: Number(saved.stats.correct) || 0,
          wrongIds: Array.isArray(saved.stats.wrongIds) ? saved.stats.wrongIds : [],
        };
      }
    } catch {}
    applyTheme();
  }

  function saveState() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({ theme: state.theme, stats: state.stats }));
    } catch {}
  }

  function applyTheme() {
    document.documentElement.setAttribute("data-theme", state.theme);
    const lbl = document.getElementById("themeBtnTitle");
    if (lbl) lbl.textContent = state.theme === "dark" ? "Cambiar a tema beige" : "Cambiar a tema oscuro";
  }

  function announce(msg) {
    const el = document.getElementById("liveStatus");
    el.textContent = "";
    requestAnimationFrame(() => { el.textContent = msg; });
  }

  function esc(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* ---------- Pure-JS Download & ZIP (STORE, CRC32) Helpers ---------- */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function buildZipBlob(files) {
    const enc = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const f of files) {
      const nameBytes = enc.encode(f.path);
      const dataBytes = enc.encode(f.content);
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      const lh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8 flag
      lv.setUint16(8, 0, true);      // STORE
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lh.set(nameBytes, 30);
      localParts.push(lh, dataBytes);

      const ch = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);
      centralParts.push(ch);

      offset += lh.length + size;
    }

    const centralSize = centralParts.reduce((a, b) => a + b.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    return new Blob([...localParts, ...centralParts, eocd], { type: "application/zip" });
  }

  let toastTimer = null;
  function showDownloadToast(filename, url, fileObj, rawText) {
    const el = document.getElementById("toast");
    if (!el) return;
    const canShareFile = Boolean(fileObj && navigator.canShare && navigator.canShare({ files: [fileObj] }));
    el.innerHTML =
      `<span>Listo: <strong>${esc(filename)}</strong></span>` +
      `<span class="toast-actions">` +
      (canShareFile ? `<button type="button" id="toastShareBtn">Compartir</button>` : "") +
      (rawText ? `<button type="button" id="toastCopyBtn">Copiar</button>` : "") +
      `<a href="${url}" download="${esc(filename)}">Guardar</a>` +
      `</span>`;
    el.hidden = false;
    const shBtn = document.getElementById("toastShareBtn");
    if (shBtn) {
      shBtn.onclick = () => {
        navigator.share({ files: [fileObj], title: filename }).catch(() => {});
      };
    }
    const cpBtn = document.getElementById("toastCopyBtn");
    if (cpBtn) {
      cpBtn.onclick = () => {
        navigator.clipboard?.writeText(rawText).then(() => {
          cpBtn.textContent = "Copiado";
          setTimeout(() => { cpBtn.textContent = "Copiar"; }, 1500);
        }).catch(() => {});
      };
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 12000);
  }

  function clickDownloadLink(href, filename) {
    const a = document.createElement("a");
    a.href = href;
    a.download = filename;
    a.rel = "noopener";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 60000);
  }

  function triggerDownload(blob, filename, rawText = null) {
    const mime = filename.endsWith(".zip") ? "application/zip" : "text/markdown";
    const fileObj = typeof File === "function" ? new File([blob], filename, { type: mime }) : null;
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");

    const dlBlob = new Blob([blob], { type: "application/octet-stream" });
    const blobUrl = URL.createObjectURL(dlBlob);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);

    // En móvil (content:// o WebView), blob: suele fallar: usar Web Share nativo si está disponible
    if (isMobile && fileObj && navigator.share && navigator.canShare && navigator.canShare({ files: [fileObj] })) {
      showDownloadToast(filename, blobUrl, fileObj, rawText);
      navigator.share({ files: [fileObj], title: filename }).catch(err => {
        if (err && err.name === "AbortError") return;
        // Fallback a data: URL para archivos pequeños o blob:
        if (blob.size <= 2 * 1024 * 1024) {
          const fr = new FileReader();
          fr.onload = () => clickDownloadLink(String(fr.result || blobUrl), filename);
          fr.readAsDataURL(dlBlob);
        } else {
          clickDownloadLink(blobUrl, filename);
        }
      });
      return;
    }

    // En móvil sin Web Share (p. ej. visor HTML de Android), data: URL funciona mejor para .md
    if (isMobile && blob.size <= 2 * 1024 * 1024) {
      const fr = new FileReader();
      fr.onload = () => {
        const dataUrl = String(fr.result || blobUrl);
        clickDownloadLink(dataUrl, filename);
        showDownloadToast(filename, dataUrl, fileObj, rawText);
      };
      fr.readAsDataURL(dlBlob);
      return;
    }

    clickDownloadLink(blobUrl, filename);
    showDownloadToast(filename, blobUrl, fileObj, rawText);
  }

  function closeToolsMenu() {
    const m = document.getElementById("toolsMenu");
    if (m) m.open = false;
  }

  const ORIGIN_META = {
    ia:       { label: "IA",       full: "IA · Apuntes DAW2",     badge: "badge-unit",    color: "#a78bfa" },
    profesor: { label: "Profesor", full: "Profesor / Kahoot",     badge: "badge-warning", color: "#f472b6" },
    exalumno: { label: "Exalumno", full: "Exalumno (kubaliski)",  badge: "badge-class",   color: "#38bdf8" },
  };
  const ORIGIN_ORDER = ["ia", "profesor", "exalumno"];

  function originBadgeHtml(origin) {
    const m = ORIGIN_META[origin] || ORIGIN_META.ia;
    return `<span class="badge ${m.badge}">${m.label}</span>`;
  }

  function buildQuestionsMarkdown(pool, titleLabel, srcLbl, unitLbl) {
    const lines = [
      `# Cuestionario Prometeo DAW2 · ${titleLabel}`,
      "",
      `- **Banco:** ${srcLbl}`,
      `- **Unidad:** ${unitLbl}`,
      `- **Total preguntas:** ${pool.length}`,
      `- **Generado:** ${DATA.generatedAt}`,
      "",
      "---",
      "",
    ];

    pool.forEach((q, idx) => {
      const sName = SUBJECT_MAP[q.subject]?.name || q.subject;
      const oLbl = (ORIGIN_META[q.origin] || ORIGIN_META.ia).label;
      lines.push(`## ${idx + 1}. ${q.q}`);
      lines.push(`*${sName} · ${q.unit || "GEN"} · Origen: ${oLbl}*`);
      lines.push("");
      if (q.code) {
        lines.push("```");
        lines.push(q.code);
        lines.push("```");
        lines.push("");
      }
      (q.options || []).forEach((opt, oi) => {
        lines.push(`- **${LETTERS[oi] || oi + 1}.** ${opt}`);
      });
      lines.push("");
      lines.push(`> **Respuesta correcta:** ${LETTERS[q.answer] || q.answer + 1}`);
      if (q.explanation) lines.push(`> **Explicación:** ${q.explanation}`);
      lines.push("");
    });
    return lines.join("\n");
  }

  function downloadCurrentNoteMd() {
    const note = DATA.notes.find(n => n.id === state.currentNoteId);
    if (!note) return;
    const text = note.content + "\n";
    triggerDownload(new Blob([text], { type: "text/markdown;charset=utf-8" }), note.file, text);
    closeToolsMenu();
    announce(`Descargado ${note.file}`);
  }

  function downloadNotesZip() {
    const notes = DATA.notes;
    if (!notes.length) return;
    const files = notes.map(n => {
      const folder = SUBJECT_MAP[n.subject]?.folder || n.subject;
      return { path: `Prometeo_DAW2_Apuntes/${folder}/${n.unit}/${n.file}`, content: n.content + "\n" };
    });
    const blob = buildZipBlob(files);
    triggerDownload(blob, `Prometeo_DAW2_Apuntes.zip`);
    closeToolsMenu();
    announce(`ZIP generado con ${files.length} archivos Markdown.`);
  }

  function downloadQuestionsMd() {
    const pool = getQuizPool();
    if (!pool.length) return;
    const activeOrigins = ORIGIN_ORDER.filter(k => (state.quizCounts[k] || 0) > 0).map(k => `${ORIGIN_META[k].label} (${state.quizCounts[k]})`);
    const srcLbl = activeOrigins.length ? activeOrigins.join(" + ") : "Tests";
    const subjVal = document.getElementById("qSubject").value;
    const subjLbl = subjVal === "all" ? "Todas las asignaturas" : (SUBJECT_MAP[subjVal]?.name || subjVal);
    const unitVal = document.getElementById("qUnit").value;
    const unitLbl = unitVal === "all" ? "Todas las unidades" : unitVal;
    const md = buildQuestionsMarkdown(pool, subjLbl, srcLbl, unitLbl);
    const slugSubj = subjVal === "all" ? "Todas" : (SUBJECT_MAP[subjVal]?.folder || subjVal);
    const slugUnit = unitVal === "all" ? "" : `_${unitVal}`;
    const fname = `Prometeo_DAW2_Tests_${slugSubj}${slugUnit}.md`;
    triggerDownload(new Blob([md], { type: "text/markdown;charset=utf-8" }), fname, md);
    closeToolsMenu();
    announce(`Descargado ${fname} con ${pool.length} preguntas.`);
  }

  function downloadAllZip() {
    const files = DATA.notes.map(n => {
      const folder = SUBJECT_MAP[n.subject]?.folder || n.subject;
      return { path: `Prometeo_DAW2/Apuntes/${folder}/${n.unit}/${n.file}`, content: n.content + "\n" };
    });
    const daw2Qs = DATA.questions.filter(q => q.source === "daw2");
    if (daw2Qs.length) {
      files.push({
        path: "Prometeo_DAW2/Tests/DAW2_2026_27_Preguntas.md",
        content: buildQuestionsMarkdown(daw2Qs, "Todas las asignaturas", "DAW2 2026/27", "Todas"),
      });
    }
    const exQs = DATA.questions.filter(q => q.source === "exalumno");
    if (exQs.length) {
      files.push({
        path: "Prometeo_DAW2/Tests/DAW2_Exalumno_Preguntas.md",
        content: buildQuestionsMarkdown(exQs, "Todas las asignaturas", "Exalumno", "Todas"),
      });
    }
    triggerDownload(buildZipBlob(files), "Prometeo_DAW2_Completo.zip");
    closeToolsMenu();
    announce(`Pack completo ZIP generado con ${files.length} archivos.`);
  }

  function slugify(s) {
    return String(s || "")
      .toLowerCase()
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[`*_~()[\]{}.,:;!?/\\'"«»·—–+=<>@#$%^&|]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-");
  }

  /* ---------- Lightweight Markdown Renderer ---------- */
  function renderInline(text) {
    let s = esc(text);
    // Inline code first (protect content)
    const codes = [];
    s = s.replace(/`([^`]+)`/g, (_, c) => {
      codes.push(`<code>${c}</code>`);
      return `\u0000CODE${codes.length - 1}\u0000`;
    });
    // Obsidian wikilinks [[target|label]] or [[target]]
    s = s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, (_, _t, label) => `<strong>${label}</strong>`);
    s = s.replace(/\[\[([^\]]+)\]\]/g, (_, target) => `<code>${target}</code>`);
    // Links [text](url)
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
      const safeHref = /^(https?:\/\/|#|mailto:)/i.test(href) ? href : "#";
      const target = safeHref.startsWith("http") ? ' target="_blank" rel="noopener noreferrer"' : "";
      return `<a href="${safeHref}"${target}>${label}</a>`;
    });
    // Bold + italic
    s = s.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>");
    s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codes[Number(i)]);
    return s;
  }

  function renderNestedList(lines, startIdx) {
    const itemRe = /^([ \t]*)([-*+]|\d+\.)\s+(.*)$/;
    const stack = []; // [{ tag, indent }]
    const out = [];
    let i = startIdx;

    while (i < lines.length) {
      const m = lines[i].match(itemRe);
      if (!m) break;
      const indent = m[1].replace(/\t/g, "  ").length;
      const tag = /^\d+\.$/.test(m[2]) ? "ol" : "ul";
      const content = m[3];

      if (stack.length === 0) {
        stack.push({ tag, indent });
        out.push(`<${tag}><li>${renderInline(content)}`);
      } else {
        const top = stack[stack.length - 1];
        if (indent > top.indent) {
          stack.push({ tag, indent });
          out.push(`<${tag}><li>${renderInline(content)}`);
        } else {
          out.push("</li>");
          while (stack.length > 1 && indent < stack[stack.length - 1].indent) {
            const closed = stack.pop();
            out.push(`</${closed.tag}></li>`);
          }
          if (stack[stack.length - 1].tag !== tag) {
            const closed = stack.pop();
            out.push(`</${closed.tag}>`);
            stack.push({ tag, indent });
            out.push(`<${tag}><li>${renderInline(content)}`);
          } else {
            out.push(`<li>${renderInline(content)}`);
          }
        }
      }
      i++;
    }

    if (stack.length > 0) {
      out.push("</li>");
      while (stack.length > 0) {
        const closed = stack.pop();
        out.push(`</${closed.tag}>`);
        if (stack.length > 0) out.push("</li>");
      }
    }
    return { html: out.join(""), nextIdx: i };
  }

  function renderMarkdown(md) {
    const lines = String(md || "").replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      const fence = line.match(/^```([\w-]*)\s*$/);
      if (fence) {
        const codeLines = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        i++;
        out.push(`<div class="code-wrap"><button type="button" class="btn copy-btn">Copiar</button><pre><code>${esc(codeLines.join("\n"))}</code></pre></div>`);
        continue;
      }

      // Horizontal rule
      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
        out.push("<hr>");
        i++;
        continue;
      }

      // Heading
      const hm = line.match(/^(#{1,4})\s+(.+)$/);
      if (hm) {
        const lvl = hm[1].length;
        const txt = hm[2].trim();
        out.push(`<h${lvl} id="${slugify(txt)}">${renderInline(txt)}</h${lvl}>`);
        i++;
        continue;
      }

      // Table
      if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])) {
        const parseRow = r => r.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => c.trim());
        const headers = parseRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
          rows.push(parseRow(lines[i]));
          i++;
        }
        let tbl = '<div class="table-wrap"><table><thead><tr>' +
          headers.map(h => `<th>${renderInline(h)}</th>`).join("") +
          "</tr></thead><tbody>";
        for (const r of rows) {
          tbl += "<tr>" + headers.map((_, ci) => `<td>${renderInline(r[ci] || "")}</td>`).join("") + "</tr>";
        }
        tbl += "</tbody></table></div>";
        out.push(tbl);
        continue;
      }

      // Blockquote & Obsidian callouts
      if (/^\s*>\s?/.test(line)) {
        const bq = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          bq.push(lines[i].replace(/^\s*>\s?/, ""));
          i++;
        }
        const calloutM = bq[0] && bq[0].match(/^\[!(\w+)\]\s*(.*)$/i);
        if (calloutM) {
          const kind = calloutM[1].toLowerCase();
          const cTitle = calloutM[2].trim() || kind.toUpperCase();
          const cls = kind === "warning" || kind === "caution" ? "callout-warning"
            : kind === "tip" || kind === "success" ? "callout-tip"
            : kind === "danger" || kind === "error" ? "callout-danger"
            : "callout-info";
          const body = bq.slice(1).filter(Boolean).map(renderInline).join("<br>");
          out.push(`<blockquote class="${cls}"><div class="callout-title">${renderInline(cTitle)}</div>${body ? `<p>${body}</p>` : ""}</blockquote>`);
        } else {
          out.push(`<blockquote><p>${bq.map(renderInline).join("<br>")}</p></blockquote>`);
        }
        continue;
      }

      // Nested unordered / ordered list
      if (/^[ \t]*([-*+]|\d+\.)\s+/.test(line)) {
        const res = renderNestedList(lines, i);
        out.push(res.html);
        i = res.nextIdx;
        continue;
      }

      // Blank line
      if (line.trim() === "") {
        i++;
        continue;
      }

      // Paragraph
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() !== "" &&
        !/^(#{1,4}\s|```|\s*>\s?|\s*([-*+]|\d+\.)\s+|\s*([-*_])\1{2,}\s*$)/.test(lines[i])
      ) {
        pLines.push(lines[i]);
        i++;
      }
      out.push(`<p>${pLines.map(renderInline).join("<br>")}</p>`);
    }
    return out.join("\n");
  }

  /* ---------- Tabs ---------- */
  function setTab(tab) {
    closeToolsMenu();
    state.tab = tab;
    const isNotes = tab === "notes";
    const tNotes = document.getElementById("tabNotes");
    const tQuiz = document.getElementById("tabQuiz");
    if (isNotes) {
      tNotes.setAttribute("aria-current", "page");
      tQuiz.removeAttribute("aria-current");
    } else {
      tQuiz.setAttribute("aria-current", "page");
      tNotes.removeAttribute("aria-current");
    }
    document.getElementById("panelNotes").hidden = !isNotes;
    document.getElementById("panelQuiz").hidden = isNotes;
    document.getElementById("mobileMenuBtn").hidden = !isNotes;
    if (!isNotes) {
      closeSidebar();
      renderQuizStats();
      updateAvailableCount();
    }
  }

  /* ---------- Notes Sidebar & Reader ---------- */
  function getFilteredNotes() {
    const q = state.noteQuery.trim().toLowerCase();
    return DATA.notes.filter(n => {
      if (state.noteSubject !== "all" && n.subject !== state.noteSubject) return false;
      if (state.noteKind !== "all" && n.kind !== state.noteKind) return false;
      if (q) {
        const subjName = (SUBJECT_MAP[n.subject]?.name || "").toLowerCase();
        const hay = `${n.title} ${n.unit} ${n.file} ${subjName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderNoteList() {
    const list = document.getElementById("noteList");
    const filtered = getFilteredNotes();
    const zipSub = document.getElementById("dlNotesZipSub");
    if (zipSub) zipSub.textContent = `${DATA.notes.length} archivos .md en carpetas`;
    if (!filtered.length) {
      list.innerHTML = '<div class="empty-state" style="padding:20px 12px;font-size:0.84rem;">Sin apuntes con este filtro.</div>';
      return;
    }

    const grouped = new Map();
    for (const n of filtered) {
      if (!grouped.has(n.subject)) grouped.set(n.subject, []);
      grouped.get(n.subject).push(n);
    }

    const html = [];
    for (const [subjKey, items] of grouped.entries()) {
      const subj = SUBJECT_MAP[subjKey] || { name: subjKey, color: "#38bdf8" };
      html.push(`<div class="group-header"><span class="dot" style="background:${subj.color}"></span><span>${esc(subj.name)} (${items.length})</span></div>`);
      const hasUnitTema = new Set(DATA.notes.filter(x => x.subject === subjKey && x.kind === "unit").map(x => x.unit));
      const shownInProgress = new Set();
      for (const n of items) {
        if (state.noteKind !== "class" && n.kind === "class" && n.unitNum >= 1 && !hasUnitTema.has(n.unit) && !shownInProgress.has(n.unit)) {
          shownInProgress.add(n.unit);
          const pid = `inprogress_${subjKey}_${n.unit}`;
          const isCurP = pid === state.currentNoteId;
          html.push(
            `<button type="button" class="note-item" data-inprogress="${esc(subjKey)}|${esc(n.unit)}|${n.unitNum}" ${isCurP ? 'aria-current="page"' : ""}>` +
            `<span class="badge badge-warning">En curso</span>` +
            `<span class="note-item-title">Unidad ${n.unitNum}. Unidad en curso</span>` +
            `</button>`
          );
        }
        const isCurrent = n.id === state.currentNoteId;
        const badgeCls = n.kind === "unit" ? "badge badge-unit" : "badge badge-class";
        const badgeTxt = n.kind === "unit" ? "Tema" : n.unit;
        html.push(
          `<button type="button" class="note-item" data-note-id="${n.id}" ${isCurrent ? 'aria-current="page"' : ""}>` +
          `<span class="${badgeCls}">${esc(badgeTxt)}</span>` +
          `<span class="note-item-title">${esc(n.title)}</span>` +
          `</button>`
        );
      }
    }
    list.innerHTML = html.join("");
  }

  function openInProgressUnit(subjKey, unit, unitNum) {
    const pid = `inprogress_${subjKey}_${unit}`;
    state.currentNoteId = pid;
    const dlNoteSub = document.getElementById("dlCurrentNoteSub");
    if (dlNoteSub) dlNoteSub.textContent = "Unidad en curso (sin .md aún)";
    const dlNoteBtn = document.getElementById("btnDownloadNoteMd");
    if (dlNoteBtn) dlNoteBtn.disabled = true;
    renderNoteList();

    const subj = SUBJECT_MAP[subjKey] || { name: subjKey, color: "#38bdf8" };
    const classes = DATA.notes.filter(n => n.subject === subjKey && n.unit === unit && n.kind === "class");
    document.getElementById("readerCrumb").innerHTML =
      `<span class="dot" style="background:${subj.color}"></span>` +
      `<strong>${esc(subj.name)}</strong><span>/</span>` +
      `<span class="badge badge-warning">${esc(unit)} · Unidad en curso</span>`;
    document.getElementById("btnPracticeUnit").hidden = true;

    const listHtml = classes.map(c =>
      `<button type="button" class="note-item" data-jump-note="${c.id}" style="border:1px solid var(--border);margin-bottom:6px;">` +
      `<span class="badge badge-class">${esc(c.unit)}</span>` +
      `<span class="note-item-title">${esc(c.title)}</span>` +
      `</button>`
    ).join("");

    const contentEl = document.getElementById("readerContent");
    contentEl.innerHTML =
      `<h1>Unidad ${unitNum}. Unidad en curso</h1>` +
      `<p style="color:var(--text-muted);">Esta unidad todavía está en curso y aún no tiene resumen unificado de tema. Puedes consultar directamente las <strong>${classes.length} clase(s)</strong> disponibles hasta ahora:</p>` +
      `<div style="margin-top:16px;">${listHtml}</div>`;
    contentEl.querySelectorAll("[data-jump-note]").forEach(btn => {
      btn.onclick = () => { openNote(btn.dataset.jumpNote); window.scrollTo({ top: 0 }); };
    });
    document.getElementById("readerPager").innerHTML = "";
    closeSidebar();
  }

  function openNote(noteId) {
    const note = DATA.notes.find(n => n.id === noteId) || getFilteredNotes()[0] || DATA.notes[0];
    if (!note) return;
    state.currentNoteId = note.id;
    const dlNoteSub = document.getElementById("dlCurrentNoteSub");
    if (dlNoteSub) dlNoteSub.textContent = note.file;
    const dlNoteBtn = document.getElementById("btnDownloadNoteMd");
    if (dlNoteBtn) dlNoteBtn.disabled = false;
    renderNoteList();

    const subj = SUBJECT_MAP[note.subject] || { name: note.subject, color: "#38bdf8" };
    const crumb = document.getElementById("readerCrumb");
    crumb.innerHTML =
      `<span class="dot" style="background:${subj.color}"></span>` +
      `<strong>${esc(subj.name)}</strong>` +
      `<span>/</span>` +
      `<span class="badge ${note.kind === "unit" ? "badge-unit" : "badge-class"}">${esc(note.kind === "unit" ? `${note.unit} · Resumen de unidad` : `${note.unit} · Clase ${note.order}`)}</span>` +
      `<span style="color:var(--text-dim);font-size:0.78rem;">${esc(note.file)}</span>`;

    // Check if there are quiz questions for this subject + unit
    const unitQs = DATA.questions.filter(q => q.subject === note.subject && String(q.unit || "").toUpperCase() === note.unit.toUpperCase());
    const btnPractice = document.getElementById("btnPracticeUnit");
    if (unitQs.length > 0) {
      btnPractice.hidden = false;
      btnPractice.textContent = `Practicar test ${note.unit} (${unitQs.length} preg.)`;
      btnPractice.onclick = () => {
        document.getElementById("qSubject").value = note.subject;
        populateQuizUnits();
        document.getElementById("qUnit").value = note.unit;
        document.getElementById("qMode").value = "study";
        resetDefaultOriginCounts();
        setTab("quiz");
        startQuiz();
      };
    } else {
      btnPractice.hidden = true;
    }

    const contentEl = document.getElementById("readerContent");
    contentEl.innerHTML = renderMarkdown(note.content);

    // Copy buttons in code blocks
    contentEl.querySelectorAll(".copy-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const code = btn.nextElementSibling?.textContent || "";
        navigator.clipboard?.writeText(code).then(() => {
          btn.textContent = "Copiado";
          setTimeout(() => { btn.textContent = "Copiar"; }, 1400);
        }).catch(() => {});
      });
    });

    // Smooth smart anchor navigation for TOC links
    contentEl.querySelectorAll('a[href^="#"]').forEach(a => {
      a.addEventListener("click", ev => {
        const rawHash = decodeURIComponent(a.getAttribute("href").slice(1));
        if (!rawHash) return;
        ev.preventDefault();
        const normTarget = slugify(rawHash.replace(/-/g, " "));
        const headings = [...contentEl.querySelectorAll("h1, h2, h3, h4")];
        const hit =
          headings.find(h => h.id === rawHash) ||
          headings.find(h => h.id === normTarget) ||
          headings.find(h => h.id.includes(normTarget) || normTarget.includes(h.id));
        if (hit) hit.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });

    // Prev / Next pager within current filtered list
    const filtered = getFilteredNotes();
    const idx = filtered.findIndex(n => n.id === note.id);
    const prev = idx > 0 ? filtered[idx - 1] : null;
    const next = idx >= 0 && idx < filtered.length - 1 ? filtered[idx + 1] : null;
    const pager = document.getElementById("readerPager");
    pager.innerHTML =
      (prev ? `<button type="button" class="btn" id="btnPrevNote">&larr; ${esc(prev.unit)} ${prev.kind === "unit" ? "Tema" : "C" + prev.order}</button>` : "<span></span>") +
      (next ? `<button type="button" class="btn" id="btnNextNote">${esc(next.unit)} ${next.kind === "unit" ? "Tema" : "C" + next.order} &rarr;</button>` : "<span></span>");
    if (prev) document.getElementById("btnPrevNote").onclick = () => { openNote(prev.id); window.scrollTo({ top: 0 }); };
    if (next) document.getElementById("btnNextNote").onclick = () => { openNote(next.id); window.scrollTo({ top: 0 }); };

    closeSidebar();
  }

  function openSidebar() {
    document.getElementById("sidebar").classList.add("open");
    document.getElementById("sidebarBackdrop").classList.add("open");
    document.getElementById("mobileMenuBtn").setAttribute("aria-expanded", "true");
  }
  function closeSidebar() {
    document.getElementById("sidebar").classList.remove("open");
    document.getElementById("sidebarBackdrop").classList.remove("open");
    document.getElementById("mobileMenuBtn").setAttribute("aria-expanded", "false");
  }

  /* ---------- Quiz Engine ---------- */
  function getBaseQuizPool() {
    const subj = document.getElementById("qSubject").value;
    const unit = document.getElementById("qUnit").value;
    const mode = document.getElementById("qMode").value;
    const wrongSet = new Set(state.stats.wrongIds);

    return DATA.questions.filter(q => {
      if (subj !== "all" && q.subject !== subj) return false;
      if (unit !== "all" && String(q.unit || "").toUpperCase() !== unit.toUpperCase()) return false;
      if (mode === "wrong" && !wrongSet.has(q.uid)) return false;
      return true;
    });
  }

  function getBasePoolsByOrigin() {
    const pools = { ia: [], profesor: [], exalumno: [] };
    for (const q of getBaseQuizPool()) {
      if (q.origin in pools) pools[q.origin].push(q);
    }
    return pools;
  }

  function resetDefaultOriginCounts() {
    const pools = getBasePoolsByOrigin();
    let remaining = 30;
    for (const k of ORIGIN_ORDER) {
      const avail = pools[k].length;
      const take = Math.min(avail, remaining);
      state.quizCounts[k] = take;
      remaining -= take;
    }
  }

  function getQuizPool() {
    const pools = getBasePoolsByOrigin();
    const out = [];
    for (const k of ORIGIN_ORDER) {
      const n = Math.min(Number(state.quizCounts[k]) || 0, pools[k].length);
      if (n > 0) out.push(...pools[k].slice(0, n));
    }
    return out;
  }

  function renderOriginBars() {
    const pools = getBasePoolsByOrigin();
    const container = document.getElementById("originBarsList");
    if (!container) return;

    container.innerHTML = ORIGIN_ORDER.map(key => {
      const m = ORIGIN_META[key];
      const max = pools[key].length;
      const val = Math.min(Math.max(0, Number(state.quizCounts[key]) || 0), max);
      state.quizCounts[key] = val;
      const rowCls = `origin-row${val > 0 ? " active" : ""}${max === 0 ? " empty" : ""}`;
      return `<div class="${rowCls}" style="--origin-color:${m.color}">` +
        `<div class="origin-row-top">` +
        `<label for="slider_${key}" class="origin-row-left">` +
        `<span class="dot" style="background:${m.color}"></span>` +
        `<span class="origin-name">${esc(m.full)}</span>` +
        `</label>` +
        `<span class="origin-count" id="count_${key}"><strong>${val}</strong> / ${max}</span>` +
        `</div>` +
        `<input type="range" id="slider_${key}" class="origin-slider" min="0" max="${max}" value="${val}" ${max === 0 ? "disabled" : ""} aria-label="Preguntas de ${esc(m.full)}">` +
        `</div>`;
    }).join("");

    ORIGIN_ORDER.forEach(key => {
      const sl = document.getElementById(`slider_${key}`);
      if (!sl) return;
      sl.oninput = () => {
        const val = Number(sl.value) || 0;
        state.quizCounts[key] = val;
        const max = Number(sl.max) || 0;
        const cntEl = document.getElementById(`count_${key}`);
        if (cntEl) cntEl.innerHTML = `<strong>${val}</strong> / ${max}`;
        sl.closest(".origin-row")?.classList.toggle("active", val > 0);
        refreshQuizTotals();
      };
    });
  }

  function refreshQuizTotals() {
    const total = ORIGIN_ORDER.reduce((acc, k) => acc + (Number(state.quizCounts[k]) || 0), 0);
    document.getElementById("qAvailableInfo").textContent = `Total seleccionadas: ${total} pregunta(s).`;
    document.getElementById("btnStartQuiz").disabled = total === 0;
    document.getElementById("btnDownloadQuizMd").disabled = total === 0;
    const qSub = document.getElementById("dlQuizMdSub");
    if (qSub) qSub.textContent = `${total} pregunta(s) seleccionadas`;
  }

  function populateQuizUnits() {
    const subj = document.getElementById("qSubject").value;
    const unitSel = document.getElementById("qUnit");
    const units = new Set();
    for (const q of DATA.questions) {
      if (subj !== "all" && q.subject !== subj) continue;
      if (q.unit) units.add(String(q.unit).toUpperCase());
    }
    const sorted = [...units].sort((a, b) => {
      const ma = a.match(/^U(\d+)$/), mb = b.match(/^U(\d+)$/);
      if (ma && mb) return Number(ma[1]) - Number(mb[1]);
      return a.localeCompare(b);
    });
    unitSel.innerHTML = `<option value="all">Todas las unidades</option>` +
      sorted.map(u => `<option value="${esc(u)}">${esc(u)}</option>`).join("");
    resetDefaultOriginCounts();
    updateAvailableCount();
  }

  function updateAvailableCount() {
    renderOriginBars();
    refreshQuizTotals();
  }

  function renderQuizStats() {
    const acc = state.stats.answered > 0 ? Math.round((state.stats.correct / state.stats.answered) * 100) : 0;
    document.getElementById("quizStats").innerHTML =
      `<div class="stat-box"><div class="stat-label">Preguntas en banco</div><div class="stat-value">${DATA.questions.length}</div></div>` +
      `<div class="stat-box"><div class="stat-label">Respondidas</div><div class="stat-value">${state.stats.answered}</div></div>` +
      `<div class="stat-box"><div class="stat-label">Acierto global</div><div class="stat-value">${acc}%</div></div>` +
      `<div class="stat-box"><div class="stat-label">Falladas pendientes</div><div class="stat-value">${state.stats.wrongIds.length}</div></div>`;
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function startQuiz() {
    const pools = getBasePoolsByOrigin();
    const picked = [];
    for (const k of ORIGIN_ORDER) {
      const want = Math.min(Number(state.quizCounts[k]) || 0, pools[k].length);
      if (want > 0) picked.push(...shuffle(pools[k]).slice(0, want));
    }
    if (!picked.length) return;
    const mode = document.getElementById("qMode").value;
    const items = shuffle(picked);
    state.quiz = {
      mode,
      items,
      index: 0,
      answers: new Array(items.length).fill(null),
      finished: false,
    };
    document.getElementById("quizSetup").hidden = true;
    document.getElementById("quizResults").hidden = true;
    document.getElementById("quizRunner").hidden = false;
    renderQuizQuestion();
    announce(`Test iniciado con ${items.length} preguntas.`);
  }

  function renderQuizQuestion() {
    const qz = state.quiz;
    if (!qz) return;
    const q = qz.items[qz.index];
    const picked = qz.answers[qz.index];
    const isStudy = qz.mode !== "exam";
    const revealed = isStudy && picked !== null;
    const subj = SUBJECT_MAP[q.subject] || { name: q.subject, color: "#38bdf8" };
    const answeredCount = qz.answers.filter(a => a !== null).length;

    const optsHtml = (q.options || []).map((opt, idx) => {
      let cls = "opt-btn";
      if (revealed) {
        if (idx === q.answer) cls += " correct";
        else if (idx === picked) cls += " wrong";
      } else if (picked === idx) {
        cls += " selected";
      }
      return `<button type="button" class="${cls}" data-opt="${idx}" ${revealed ? "disabled" : ""}>` +
        `<span class="opt-key">${LETTERS[idx] || idx + 1}</span>` +
        `<span>${renderInline(opt)}</span>` +
        `</button>`;
    }).join("");

    const codeHtml = q.code ? `<pre style="margin:0 0 14px;padding:12px;background:var(--bg);border:1px solid var(--border);border-radius:var(--radius-sm);overflow-x:auto;font-family:var(--mono);font-size:0.84rem;"><code>${esc(q.code)}</code></pre>` : "";

    const explainHtml = revealed
      ? `<div class="q-explain"><strong>${picked === q.answer ? "Correcto." : `Incorrecto (correcta: ${LETTERS[q.answer]}).`}</strong> ${renderInline(q.explanation || "")}</div>`
      : "";

    const runner = document.getElementById("quizRunner");
    runner.innerHTML =
      `<div class="quiz-progress-row">` +
      `<span style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;"><span class="dot" style="background:${subj.color}"></span><strong>${esc(subj.name)}</strong> <span class="badge">${esc(q.unit || "GEN")}</span> ${originBadgeHtml(q.origin)}</span>` +
      `<span>Pregunta ${qz.index + 1} de ${qz.items.length}</span>` +
      `</div>` +
      `<progress class="q-prog" value="${qz.index + 1}" max="${qz.items.length}"></progress>` +
      `<div class="q-text">${renderInline(q.q)}</div>` +
      codeHtml +
      `<div class="q-options">${optsHtml}</div>` +
      explainHtml +
      `<div class="q-footer">` +
      `<button type="button" id="btnQuitQuiz" class="btn btn-ghost">Salir</button>` +
      `<div style="display:flex;gap:8px;">` +
      `<button type="button" id="btnPrevQ" class="btn" ${qz.index === 0 ? "disabled" : ""}>Anterior</button>` +
      (qz.index < qz.items.length - 1
        ? `<button type="button" id="btnNextQ" class="btn btn-primary" ${isStudy && picked === null ? "disabled" : ""}>Siguiente</button>`
        : `<button type="button" id="btnFinishQ" class="btn btn-primary" ${answeredCount === 0 ? "disabled" : ""}>Ver resultado</button>`) +
      `</div></div>`;

    runner.querySelectorAll("[data-opt]").forEach(btn => {
      btn.addEventListener("click", () => selectOption(Number(btn.dataset.opt)));
    });
    document.getElementById("btnQuitQuiz").onclick = exitQuiz;
    document.getElementById("btnPrevQ").onclick = () => { qz.index = Math.max(0, qz.index - 1); renderQuizQuestion(); };
    const btnNext = document.getElementById("btnNextQ");
    if (btnNext) btnNext.onclick = () => { qz.index++; renderQuizQuestion(); };
    const btnFin = document.getElementById("btnFinishQ");
    if (btnFin) btnFin.onclick = finishQuiz;
  }

  function selectOption(optIdx) {
    const qz = state.quiz;
    if (!qz) return;
    const isStudy = qz.mode !== "exam";
    if (isStudy && qz.answers[qz.index] !== null) return;
    qz.answers[qz.index] = optIdx;
    if (isStudy) {
      const q = qz.items[qz.index];
      recordAnswer(q, optIdx === q.answer);
    }
    renderQuizQuestion();
  }

  function recordAnswer(q, isCorrect) {
    state.stats.answered++;
    if (isCorrect) {
      state.stats.correct++;
      state.stats.wrongIds = state.stats.wrongIds.filter(id => id !== q.uid);
    } else if (!state.stats.wrongIds.includes(q.uid)) {
      state.stats.wrongIds.push(q.uid);
    }
    saveState();
    renderQuizStats();
  }

  function finishQuiz() {
    const qz = state.quiz;
    if (!qz) return;
    qz.finished = true;
    let ok = 0;
    const wrongNow = [];
    qz.items.forEach((q, idx) => {
      const picked = qz.answers[idx];
      const isOk = picked === q.answer;
      if (isOk) ok++;
      else wrongNow.push(q);
      if (qz.mode === "exam" && picked !== null) recordAnswer(q, isOk);
    });
    const pct = Math.round((ok / qz.items.length) * 100);
    const nota10 = ((ok / qz.items.length) * 10).toFixed(2);

    document.getElementById("quizRunner").hidden = true;
    const resEl = document.getElementById("quizResults");
    resEl.hidden = false;

    const reviewHtml = qz.items.map((q, idx) => {
      const picked = qz.answers[idx];
      const isOk = picked === q.answer;
      const pickedTxt = picked === null ? "Sin responder" : `${LETTERS[picked]}. ${q.options[picked]}`;
      const corrTxt = `${LETTERS[q.answer]}. ${q.options[q.answer]}`;
      return `<div class="review-item ${isOk ? "ok" : "ko"}">` +
        `<div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:6px;">` +
        `<strong>${idx + 1}. ${renderInline(q.q)}</strong>` +
        `<span style="display:inline-flex;gap:6px;flex:0 0 auto;">${originBadgeHtml(q.origin)}<span class="badge ${isOk ? "badge-success" : "badge-danger"}">${isOk ? "Correcta" : "Fallada"}</span></span>` +
        `</div>` +
        `<div style="font-size:0.84rem;color:var(--text-muted);margin-bottom:4px;">Tu respuesta: ${renderInline(pickedTxt)}</div>` +
        (!isOk ? `<div style="font-size:0.84rem;color:var(--success);margin-bottom:4px;">Correcta: ${renderInline(corrTxt)}</div>` : "") +
        (q.explanation ? `<div style="font-size:0.83rem;color:var(--text-muted);">${renderInline(q.explanation)}</div>` : "") +
        `</div>`;
    }).join("");

    resEl.innerHTML =
      `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px;">` +
      `<div><h2 style="margin:0 0 4px;">Resultado: ${ok}/${qz.items.length} (${pct}% · Nota ${nota10}/10)</h2>` +
      `<div style="font-size:0.85rem;color:var(--text-muted);">${wrongNow.length} fallada(s) guardadas para repaso.</div></div>` +
      `<div style="display:flex;gap:8px;flex-wrap:wrap;">` +
      (wrongNow.length ? `<button type="button" id="btnRetryWrong" class="btn">Repetir falladas (${wrongNow.length})</button>` : "") +
      `<button type="button" id="btnNewQuiz" class="btn btn-primary">Nuevo test</button>` +
      `</div></div>` +
      `<details open><summary style="cursor:pointer;font-weight:600;margin-bottom:10px;">Revisión detallada</summary>${reviewHtml}</details>`;

    document.getElementById("btnNewQuiz").onclick = exitQuiz;
    const retryBtn = document.getElementById("btnRetryWrong");
    if (retryBtn) {
      retryBtn.onclick = () => {
        state.quiz = { mode: "study", items: shuffle(wrongNow), index: 0, answers: new Array(wrongNow.length).fill(null), finished: false };
        resEl.hidden = true;
        document.getElementById("quizRunner").hidden = false;
        renderQuizQuestion();
      };
    }
    announce(`Test finalizado: ${ok} de ${qz.items.length} correctas.`);
  }

  function exitQuiz() {
    state.quiz = null;
    document.getElementById("quizRunner").hidden = true;
    document.getElementById("quizResults").hidden = true;
    document.getElementById("quizSetup").hidden = false;
    renderQuizStats();
    updateAvailableCount();
  }

  /* ---------- Init ---------- */
  function init() {
    loadState();
    const unitCount = DATA.notes.filter(n => n.kind === "unit").length;
    const classCount = DATA.notes.filter(n => n.kind === "class").length;
    document.getElementById("brandMeta").textContent =
      `2º DAW · ${unitCount} unidades · ${classCount} clases · ${DATA.questions.length} preguntas`;

    // Populate subject selects
    const subjOpts = `<option value="all">Todas las asignaturas</option>` +
      DATA.subjects.map(s => `<option value="${esc(s.key)}">${esc(s.name)}</option>`).join("");
    document.getElementById("noteSubject").innerHTML = subjOpts;
    document.getElementById("qSubject").innerHTML = subjOpts;

    // Events
    document.getElementById("tabNotes").onclick = () => setTab("notes");
    document.getElementById("tabQuiz").onclick = () => setTab("quiz");
    document.getElementById("themeBtn").onclick = () => {
      state.theme = state.theme === "dark" ? "light" : "dark";
      applyTheme();
      saveState();
      closeToolsMenu();
    };
    document.getElementById("mobileMenuBtn").onclick = () => {
      const sb = document.getElementById("sidebar");
      sb.classList.contains("open") ? closeSidebar() : openSidebar();
    };
    document.getElementById("sidebarBackdrop").onclick = closeSidebar;
    document.getElementById("btnDownloadNoteMd").onclick = downloadCurrentNoteMd;
    document.getElementById("btnDownloadNotesZip").onclick = downloadNotesZip;
    document.getElementById("btnDownloadQuizMd").onclick = downloadQuestionsMd;
    document.getElementById("btnDownloadAllZip").onclick = downloadAllZip;
    document.addEventListener("click", e => {
      const m = document.getElementById("toolsMenu");
      if (m && m.open && !m.contains(e.target)) m.open = false;
    });

    document.getElementById("noteSubject").onchange = e => {
      state.noteSubject = e.target.value;
      renderNoteList();
      const first = getFilteredNotes()[0];
      if (first) openNote(first.id);
    };
    document.getElementById("noteSearch").oninput = e => {
      state.noteQuery = e.target.value;
      renderNoteList();
    };
    document.querySelectorAll(".seg-btn").forEach(btn => {
      btn.onclick = () => {
        state.noteKind = btn.dataset.kind;
        document.querySelectorAll(".seg-btn").forEach(b => b.setAttribute("aria-pressed", String(b === btn)));
        renderNoteList();
      };
    });
    document.getElementById("noteList").onclick = e => {
      const ipBtn = e.target.closest("[data-inprogress]");
      if (ipBtn) {
        const [sk, u, un] = ipBtn.dataset.inprogress.split("|");
        openInProgressUnit(sk, u, Number(un));
        window.scrollTo({ top: 0 });
        return;
      }
      const btn = e.target.closest("[data-note-id]");
      if (btn) { openNote(btn.dataset.noteId); window.scrollTo({ top: 0 }); }
    };

    // Quiz filters
    document.getElementById("qSubject").onchange = populateQuizUnits;
    document.getElementById("qUnit").onchange = () => { resetDefaultOriginCounts(); updateAvailableCount(); };
    document.getElementById("qMode").onchange = () => { resetDefaultOriginCounts(); updateAvailableCount(); };
    document.getElementById("btnStartQuiz").onclick = startQuiz;
    const resetDialog = document.getElementById("resetDialog");
    document.getElementById("btnResetStats").onclick = () => {
      closeToolsMenu();
      if (resetDialog?.showModal) resetDialog.showModal();
    };
    document.getElementById("btnCancelReset").onclick = () => resetDialog?.close();
    document.getElementById("btnConfirmReset").onclick = () => {
      state.stats = { answered: 0, correct: 0, wrongIds: [] };
      saveState();
      renderQuizStats();
      updateAvailableCount();
      resetDialog?.close();
      announce("Progreso local reiniciado.");
    };
    resetDialog?.addEventListener("click", e => {
      if (e.target === resetDialog) resetDialog.close();
    });

    // Keyboard shortcuts
    document.addEventListener("keydown", e => {
      if (e.key === "Escape") { closeSidebar(); closeToolsMenu(); }
      if (state.tab === "quiz" && state.quiz && !state.quiz.finished) {
        if (["1", "2", "3", "4"].includes(e.key)) {
          const idx = Number(e.key) - 1;
          const q = state.quiz.items[state.quiz.index];
          if (idx < (q.options || []).length) selectOption(idx);
        } else if (e.key === "Enter") {
          const nextBtn = document.getElementById("btnNextQ") || document.getElementById("btnFinishQ");
          if (nextBtn && !nextBtn.disabled) nextBtn.click();
        }
      }
    });

    populateQuizUnits();
    renderQuizStats();
    // Open first unit summary by default
    const firstUnit = DATA.notes.find(n => n.kind === "unit") || DATA.notes[0];
    if (firstUnit) openNote(firstUnit.id);
    else renderNoteList();
  }

  init();
})();
</script>
</body>
</html>
"""


def main():
    parser = argparse.ArgumentParser(description="Genera el HTML autocontenido de Apuntes y Tests DAW2.")
    parser.add_argument("--vault", default=DEFAULT_VAULT, help="Ruta al vault DAW2")
    parser.add_argument("--output", default=DEFAULT_OUTPUT, help="Ruta del archivo HTML de salida")
    args = parser.parse_args()

    notes = collect_notes(args.vault)
    daw2_qs = load_quiz_bank(os.path.join(REPO_ROOT, "src", "js", "quiz_daw2_bank.js"))
    ex_qs = load_quiz_bank(os.path.join(REPO_ROOT, "src", "js", "quiz_exalumno_bank.js"))

    def infer_origin(q, default_src):
        mod = str(q.get("module") or "").lower()
        if "kahoot" in mod or "profesor" in mod:
            return "profesor"
        if default_src == "daw2" and q.get("isExam"):
            return "profesor"
        return "ia" if default_src == "daw2" else "exalumno"

    questions = []
    for idx, q in enumerate(daw2_qs):
        questions.append({
            "uid": f"d_{idx}_{q.get('id', idx)}",
            "source": "daw2",
            "origin": infer_origin(q, "daw2"),
            "subject": q.get("subject", ""),
            "unit": q.get("unit", ""),
            "q": q.get("q", ""),
            "code": q.get("code", ""),
            "options": q.get("options", []),
            "answer": q.get("answer", 0),
            "explanation": q.get("explanation", ""),
        })
    for idx, q in enumerate(ex_qs):
        questions.append({
            "uid": f"e_{idx}_{q.get('id', idx)}",
            "source": "exalumno",
            "origin": infer_origin(q, "exalumno"),
            "subject": q.get("subject", ""),
            "unit": q.get("unit", ""),
            "q": q.get("q", ""),
            "code": q.get("code", ""),
            "options": q.get("options", []),
            "answer": q.get("answer", 0),
            "explanation": q.get("explanation", ""),
        })

    payload = {
        "generatedAt": datetime.date.today().isoformat(),
        "subjects": SUBJECTS,
        "notes": notes,
        "questions": questions,
    }

    html = HTML_TEMPLATE.replace("__APP_DATA_JSON__", safe_json_for_script(payload))
    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    with open(args.output, "w", encoding="utf-8") as fh:
        fh.write(html)

    unit_cnt = sum(1 for n in notes if n["kind"] == "unit")
    class_cnt = sum(1 for n in notes if n["kind"] == "class")
    size_mb = os.path.getsize(args.output) / (1024 * 1024)
    print(f"✓ Generado: {args.output}")
    print(f"  Apuntes: {unit_cnt} unidades + {class_cnt} clases = {len(notes)} documentos")
    print(f"  Tests:   {len(daw2_qs)} DAW2 + {len(ex_qs)} exalumno = {len(questions)} preguntas")
    print(f"  Tamaño:  {size_mb:.2f} MB")


if __name__ == "__main__":
    main()
