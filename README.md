# Prometeo — 2º DAW + Máster · Tracker

Seguimiento de clases, unidades, Obsidian y tests del curso **2º DAW Online + Máster Data Analytics** (Prometeo 2026/27).

PWA estática (HTML + CSS + JavaScript vanilla, sin framework ni build) desplegada en GitHub Pages, con scripts locales de apoyo para transcripción, redacción con IA y audio de repaso sincronizado.

> Puesta en marcha desde cero: [docs/implementacion.md](docs/implementacion.md).

## Características

- **Hoy** — dashboard con la clase del día, KPIs y acciones rápidas.
- **Estudio** — clases (búsqueda, filtros, estados), unidades (seguimiento de repaso), progreso y explorador del vault DAW2 (auditoría de faltantes).
- **Agenda** — calendario, entregas, exámenes oficiales y horario semanal.
- **Entrenar** — entrenador de tests (900+ preguntas) y actividades/práctica.
- **Prometeo Auto** — vigilante y motor de auto-transcripción de clases grabadas (Drive → PDFs → redacción IA → Obsidian → audio).
- **Lectura sincronizada** — audio de repaso con marcas de tiempo por palabra (resumen 🎙️ y lectura larga 📖🎧).
- **Sync** — sincronización PC ↔ Android mediante un Gist privado de GitHub.

## Uso

Abre `index.html` (o la URL de GitHub Pages). En Android se instala como PWA (service worker `sw.js` + `manifest.webmanifest`).

Atajos de teclado: `1`–`4` cambiar de área · `/` buscar · `A` Prometeo Auto · `N` nueva entrega/examen · `F`/`M` copiar script de transcripción FP/Máster · `C` modo compacto · `?` ayuda.

## Requisitos (solo para los scripts locales)

- Node ≥ 22 (para `scripts/auto_transcribe.mjs`, sin `npm install`).
- Python 3 (para `scripts/sync_obsidian_index.py` y `scripts/sync_tts.py`).
- `ffmpeg`, `pdftotext` y, para audio Gemini, `edge-tts`, `faster-whisper` y `numpy`.
- Brave (perfil dedicado) para Prometeo Auto.

## Configuración

Copia `.env.example` a `.env` y rellena:

```
GEMINI_API_KEY=          # clave gratuita de Google AI Studio (https://aistudio.google.com/apikey)
GEMINI_MODEL=gemini-3.8-flash   # opcional; modelo para redactar apuntes
NTFY_TOPIC=              # opcional; notificaciones push en Android vía ntfy.sh
# DAW2_VAULT_ROOT=       # opcional; ruta al vault de Obsidian (por defecto: la de este equipo)
# DAW2_BRAVE_PROFILE_DIR= # opcional; perfil Brave para Prometeo Auto
```

> `.env` está en `.gitignore` y **nunca** se sube a GitHub.

## Scripts

| Script | Función |
|---|---|
| `scripts/publicar.sh` | Regenera el índice del vault, commitea y publica a `main` (GitHub Pages). |
| `scripts/sync_obsidian_index.py` | Escanea el vault Obsidian (`~/Escritorio/DAW2`) y genera `files_index.js`, el banco de tests y las actividades. |
| `scripts/auto_transcribe.mjs` | Prometeo Auto: `--watch` (detectar vídeos nuevos), `--file <id>`, `--subject <x>`, `--scan/--redact/--sync/--discover/--publish/--test-notify`, `--serve 4173` (puente local). |
| `scripts/sync_tts.py <input.json>` | Sintetiza audio sincronizado (Gemini o Edge TTS) con marcas por palabra. |
| `scripts/login_brave_prometeo.sh` | Prepara el perfil Brave headless para Prometeo Auto (CDP `127.0.0.1:9223`). |
| `scripts/auto_transcribe.sh` | Wrapper de `auto_transcribe.mjs` con log. |

## Estructura

```
index.html               # SPA principal
sync_reader.html         # lectura sincronizada (standalone)
src/css/                 # estilos por ámbito (base, views, quiz, activities, auto, layout, components)
data.js                  # datos oficiales del curso (trimestres, asignaturas, horario, hitos, exámenes)
sw.js                    # service worker (network-first + ETag)
manifest.webmanifest     # metadatos PWA
src/js/                  # lógica de la app + bancos generados
scripts/                 # scripts locales de apoyo
assets/                  # imágenes, config y estado
```

### Archivos generados (commiteados a propósito)

`src/js/files_index.js`, `src/js/quiz_daw2_bank.js`, `src/js/quiz_exalumno_bank.js`, `src/js/activities_bank.js`, `src/js/auto_status.js` y `assets/data/processed_classes.json` son **generados** por `sync_obsidian_index.py` y `auto_transcribe.mjs`, pero se commitean **a propósito**: la PWA es un sitio estático y los carga directamente desde GitHub Pages. Los bancos de preguntas y actividades se cargan **bajo demanda** al abrir las vistas que los usan (Unidades, Vault, Tests, Práctica). `scripts/publicar.sh` los regenera antes de cada publicación para evitar drift con el vault de Obsidian.

## Tests

Tests de humo (sin dependencias, usan `node:test` de Node):

```
node --test test/smoke.test.mjs
```

Validan la integridad de `data.js`, el índice del vault, los bancos de preguntas/actividades, los JSON de configuración/estado y que `index.html` no referencie scripts inexistentes.

## Seguridad

- Las claves (`GEMINI_API_KEY`, `NTFY_TOPIC`) viven solo en `.env`, ignorado por Git.
- El token de GitHub para Sync se guarda en `localStorage` del navegador, con el alcance mínimo (`gist`). No se envía a ningún servidor propio; solo se usa contra `api.github.com`.
- Los enlaces `meet.google.com` del horario (`data.js`) son de acceso restringido al dominio del centro (requieren la cuenta Google del curso); se mantienen en el repo por simplicidad y porque la PWA los necesita para el botón "unirse".
- No introduzcas claves, tokens ni secretos en archivos versionados.

## Estado

Proyecto personal en uso diario. Sin tests automatizados ni README previo (mejoras pendientes en el roadmap de Personal OS Engineering).
