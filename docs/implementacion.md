# Prometeo — Guía de implementación

Guía paso a paso para dejar el tracker funcionando desde cero en un equipo nuevo:
clonar, configurar, preparar el pipeline local de transcripción/audio, desplegar en
GitHub Pages e instalar la PWA en Android.

Es el complemento operativo del [README](../README.md) (visión general, características,
scripts y seguridad). Aquí está el orden exacto de puesta en marcha.

---

## 1. Qué es (arquitectura en 10 líneas)

- PWA estática: HTML + CSS + JavaScript vanilla, **sin framework, sin build, sin
  `npm install`**. Se sirve desde GitHub Pages o abriendo `index.html`.
- Estado del tracker en `localStorage` del navegador; datos del curso en `data.js`.
- Pipeline local (PC) de apoyo, en `scripts/`:
  - `sync_obsidian_index.py` (Python stdlib) escanea el vault de Obsidian y genera los
    índices y bancos que consume la PWA.
  - `auto_transcribe.mjs` (Node ≥22, cero dependencias) es el motor de Prometeo Auto:
    vigila clases nuevas, extrae transcripciones de Google Drive/Prometeo, redacta
    apuntes con Gemini y genera audio de repaso.
  - `sync_tts.py` sintetiza audio sincronizado (marcas por palabra).
- Un perfil Brave headless (CDP `127.0.0.1:9223`) da acceso a Prometeo/Drive;
  un puente local (`--serve 4173`) permite disparar la transcripción desde el móvil.
- Sync PC↔Android mediante un **Gist privado** de GitHub (token con alcance `gist`).

```
┌─────────────────────────── PC ───────────────────────────┐
│  sync_obsidian_index.py ──▶ src/js/files_index.js         │
│  auto_transcribe.mjs  ──▶  Obsidian (.md) + audio          │
│  sync_tts.py          ──▶  audio sincronizado (mp3)        │
│  Brave headless :9223 ──▶  Prometeo + Google Drive         │
│  node --serve 4173    ──▶  puente local (API para el móvil)│
└───────────────────────────┬───────────────────────────────┘
                            │ push main
                    GitHub Pages (PWA)  ◀── Android (instalada)
                            ▲
                    Gist privado (sync PC↔Android)
```

---

## 2. Requisitos previos

| Herramienta | Versión / paquete | Uso |
|---|---|---|
| Node.js | ≥ 22 | `auto_transcribe.mjs` y tests (WebSocket/fetch nativos) |
| Python 3 | ≥ 3.10 | `sync_obsidian_index.py`, `sync_tts.py` |
| `ffmpeg` | paquete `ffmpeg` | procesado de audio |
| `pdftotext` | paquete `poppler-utils` | extraer texto de los PDF de Drive |
| `notify-send` | paquete `libnotify` | notificaciones de escritorio (opcional) |
| Brave | `/usr/bin/brave` | perfil headless para Prometeo Auto |

Dependencias Python (solo para audio sincronizado, en un venv local, **no commiteado**):

```
edge-tts  faster-whisper  numpy
```

> El frontend no necesita nada: un navegador moderno o GitHub Pages bastan.

---

## 3. Clonar el repositorio

```bash
git clone https://github.com/Dano913/dawFP-tracker.git
cd dawFP-tracker
```

Ruta canónica de trabajo en este equipo: `~/Documentos/GitHub/dawFP-tracker`.

Estructura relevante:

```
index.html, sync_reader.html      # SPA y lectura sincronizada (standalone)
data.js                           # datos oficiales del curso
sw.js, manifest.webmanifest       # PWA
src/js/                           # lógica + bancos generados
src/css/                          # estilos por ámbito (base, views, quiz, …)
scripts/                          # pipeline local
assets/data/                      # auto_config.json, processed_classes.json (estado)
test/smoke.test.mjs               # tests de humo (datos/índices/PWA)
test/quiz_logic.test.mjs          # tests de lógica de quiz (Índice K, conteos, parser)
test/app_logic.test.mjs           # tests de fechas, estado y catálogo
```

---

## 4. Configurar `.env`

```bash
cp .env.example .env
```

Edita `.env` (está en `.gitignore`, **nunca** se sube):

```
GEMINI_API_KEY=            # clave gratuita de Google AI Studio (https://aistudio.google.com/apikey)
# GEMINI_MODEL=gemini-3.8-flash   # opcional; modelo para redactar apuntes
# NTFY_TOPIC=              # opcional; notificaciones push en Android vía ntfy.sh
# DAW2_VAULT_ROOT=/ruta/a/tu/vault/DAW2              # opcional; por defecto ~/Escritorio/DAW2
# DAW2_BRAVE_PROFILE_DIR=/ruta/a/tu/perfil/Brave-Prometeo   # opcional
```

Rutas externalizables (por si el equipo no es `dano`):

- `DAW2_VAULT_ROOT` — vault de Obsidian que escanea `sync_obsidian_index.py` y
  `auto_transcribe.mjs`. Por defecto `/home/dano/Escritorio/DAW2`.
- `DAW2_BRAVE_PROFILE_DIR` — perfil Brave de Prometeo Auto. Por defecto
  `/home/dano/.config/BraveSoftware/Brave-Prometeo`.

---

## 5. Preparar el entorno Python (venv TTS)

Solo si vas a usar el audio de repaso (resumen 🎙️ y lectura sincronizada 📖🎧):

```bash
python3 -m venv .venv-tts
.venv-tts/bin/pip install edge-tts faster-whisper numpy
```

`.venv-tts/` está en `.gitignore`. El resto del pipeline no necesita venv
(`sync_obsidian_index.py` es stdlib y `auto_transcribe.mjs` no usa Python).

---

## 6. Generar el índice del vault de Obsidian

```bash
python3 scripts/sync_obsidian_index.py
```

Escanea `DAW2_VAULT_ROOT` y escribe en `src/js/`:

- `files_index.js` — índice de notas/temarios/PDFs/audios.
- `quiz_daw2_bank.js` — banco de preguntas parseado de los `CUESTIONARIO*.md`.
- `activities_bank.js` — actividades/prácticas.

Estos archivos se commitean **a propósito**: la PWA es estática y los carga
directamente desde GitHub Pages (se cargan bajo demanda al abrir las vistas).

---

## 7. Configurar Prometeo Auto (transcripción + redacción)

### 7.1 Perfil Brave con sesión iniciada

```bash
scripts/login_brave_prometeo.sh
```

El script:

1. Pausa el servicio headless si estaba activo.
2. Abre un Brave **con ventana** en el perfil dedicado (`Brave-Prometeo`) con
   `app.thepowermba.com` y `drive.google.com` para que inicies sesión **tú**.
3. Al cerrar esa ventana, arranca el perfil en segundo plano headless
   (CDP `127.0.0.1:9223`, sin avisos CDP).

> El login de Prometeo/Google es manual: no se puede automatizar de forma fiable.

### 7.2 Unidades systemd (usuario)

Tres unidades en `~/.config/systemd/user/`:

`daw2-brave-prometeo.service` — perfil headless de Brave:

```ini
[Unit]
Description=DAW2 Brave-Prometeo Headless CDP Profile (127.0.0.1:9223)
After=network-online.target

[Service]
Type=simple
ExecStart=/usr/bin/brave --headless=new --remote-debugging-port=9223 --remote-debugging-address=127.0.0.1 --user-data-dir=/home/dano/.config/BraveSoftware/Brave-Prometeo --password-store=basic --no-first-run --no-default-browser-check "--user-agent=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36"
Restart=on-failure
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=default.target
```

`daw2-tracker-bridge.service` — puente local para disparar desde el móvil:

```ini
[Unit]
Description=DAW2 Tracker Local Bridge (http://127.0.0.1:4173)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/home/dano/Documentos/GitHub/dawFP-tracker
ExecStart=/usr/bin/node /home/dano/Documentos/GitHub/dawFP-tracker/scripts/auto_transcribe.mjs --serve 4173
Restart=on-failure
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=default.target
```

`daw2-auto-transcribe.service` (oneshot) + `daw2-auto-transcribe.timer` — vigilante
periódico que solo detecta clases nuevas y notifica:

```ini
# daw2-auto-transcribe.service
[Unit]
Description=DAW2 Vigilante de clases nuevas en Prometeo (solo detectar + notificar)
After=network-online.target

[Service]
Type=oneshot
WorkingDirectory=/home/dano/Documentos/GitHub/dawFP-tracker
ExecStart=/home/dano/Documentos/GitHub/dawFP-tracker/scripts/auto_transcribe.sh --watch
StandardOutput=journal
StandardError=journal
```

```ini
# daw2-auto-transcribe.timer
[Unit]
Description=Comprobar clases nuevas en Prometeo (L-V cada 2h por la tarde/noche)

[Timer]
OnCalendar=Mon..Fri 16,18,20,22:15:00
Persistent=true
RandomizedDelaySec=120

[Install]
WantedBy=timers.target
```

Actívalas:

```bash
systemctl --user daemon-reload
systemctl --user enable --now daw2-brave-prometeo.service
systemctl --user enable --now daw2-tracker-bridge.service
systemctl --user enable --now daw2-auto-transcribe.timer
```

### 7.3 Uso manual de `auto_transcribe.mjs`

```bash
node scripts/auto_transcribe.mjs --watch                 # solo detecta y notifica
node scripts/auto_transcribe.mjs --file <fileId>         # transcribe+redacta UNA clase
node scripts/auto_transcribe.mjs --subject nube          # clases nuevas de una asignatura
node scripts/auto_transcribe.mjs                         # flujo completo (todas las asignaturas)
node scripts/auto_transcribe.mjs --scan|--redact|--sync|--discover|--publish|--test-notify
node scripts/auto_transcribe.mjs --serve 4173            # puente local permanente
```

`auto_transcribe.sh` es un wrapper que añade log (`tee -a auto_transcribe.log`).

---

## 8. Audio sincronizado

El motor genera un JSON de entrada que `sync_tts.py` convierte en mp3 con marcas
por palabra:

```bash
.venv-tts/bin/python scripts/sync_tts.py <input.json>
```

Usa Gemini (TTS) o Edge TTS. Requiere el venv de la sección 5 y `ffmpeg`.

---

## 9. Sync PC ↔ Android (Gist privado)

1. Crea un token de GitHub con **solo** el alcance `gist` (Settings → Developer
   settings → Personal access tokens).
2. En la app (Utilidades → Sync), pega ese token.
3. El token se guarda en `localStorage` del navegador y solo se usa contra
   `api.github.com/gists`. No hay servidor propio.

---

## 10. Verificar con los tests de humo

```bash
node --test test/*.test.mjs
```

Valida integridad de `data.js`, `files_index.js`, bancos de preguntas/actividades,
JSON de config/estado, hojas CSS (existen + llaves balanceadas) y que `index.html`
no referencie scripts inexistentes.

---

## 11. Publicar en GitHub Pages

```bash
scripts/publicar.sh
```

Regenera el índice del vault, hace `git add -A` + commit + `git push origin main`.
GitHub Pages sirve la rama `main` (hay `.nojekyll`).

---

## 12. Instalar la PWA en Android

1. Abre la URL de GitHub Pages en Chrome.
2. Menú → "Añadir a pantalla de inicio" (o "Instalar aplicación").
3. Se instala con `manifest.webmanifest` + `sw.js` (network-first + ETag).

---

## 13. Seguridad

- Claves (`GEMINI_API_KEY`, `NTFY_TOPIC`) solo en `.env`, ignorado por Git.
- Token de GitHub en `localStorage`, alcance mínimo `gist`, solo contra `api.github.com`.
- Enlaces `meet.google.com` de `data.js`: restringidos al dominio del centro.
- No subir `.env`, `auto_transcribe.log`, `.auto_cache/`, `.venv-tts/` ni secretos.

---

## 14. Resolución de problemas

```bash
# ¿Está el perfil Brave headless arriba?
curl -sf http://127.0.0.1:9223/json/version && echo OK

# ¿Está el puente local arriba?
curl -sf http://127.0.0.1:4173/ && echo OK

# Estado de los servicios
systemctl --user status daw2-brave-prometeo.service
systemctl --user status daw2-tracker-bridge.service
systemctl --user list-timers daw2-auto-transcribe.timer

# Logs
journalctl --user -u daw2-brave-prometeo.service -n 50
journalctl --user -u daw2-tracker-bridge.service -n 50
```

Síntomas habituales:

- **"Clase no detectada"** → revisa que `daw2-brave-prometeo` responda en `:9223`
  y que la sesión de Prometeo/Drive siga válida (vuelve a `login_brave_prometeo.sh`
  si caducó).
- **Sin audio** → venv `.venv-tts` instalado, `ffmpeg` presente y `GEMINI_API_KEY`
  válida en `.env`.
- **El móvil no dispara** → `daw2-tracker-bridge` activo y el móvil en la misma red.
- **Índice desactualizado** → vuelve a correr `scripts/sync_obsidian_index.py` y publica.
