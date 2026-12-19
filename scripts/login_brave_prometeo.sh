#!/usr/bin/env bash
set -euo pipefail

PROFILE_DIR="${DAW2_BRAVE_PROFILE_DIR:-/home/dano/.config/BraveSoftware/Brave-Prometeo}"
SERVICE_NAME="daw2-brave-prometeo.service"

mkdir -p "$PROFILE_DIR"
chmod 700 "$PROFILE_DIR"

echo "1) Pausando servicio headless ($SERVICE_NAME) si estaba activo..."
systemctl --user stop "$SERVICE_NAME" 2>/dev/null || true

echo "2) Abriendo perfil dedicado Brave-Prometeo..."
echo "   → Inicia sesión en Prometeo (app.thepowermba.com) y en Google Drive (drive.google.com)."
echo "   → Cuando hayas iniciado sesión en ambos, cierra completamente esa ventana de Brave."

/usr/bin/brave \
  --user-data-dir="$PROFILE_DIR" \
  --password-store=basic \
  --no-first-run \
  --no-default-browser-check \
  "https://app.thepowermba.com" \
  "https://drive.google.com"

echo "3) Activando $SERVICE_NAME en segundo plano (puerto 127.0.0.1:9223, sin avisos CDP)..."
systemctl --user daemon-reload
systemctl --user enable --now "$SERVICE_NAME"

for _ in $(seq 1 20); do
  if curl -sf http://127.0.0.1:9223/json/version >/dev/null 2>&1; then
    echo "✓ Brave-Prometeo activo en segundo plano en 127.0.0.1:9223 (0 avisos CDP)."
    if command -v notify-send >/dev/null 2>&1; then
      notify-send "DAW2 Prometeo Auto" "Brave-Prometeo activo en segundo plano (sin avisos CDP). Ya puedes transcribir desde el móvil."
    fi
    exit 0
  fi
  sleep 0.5
done

echo "⚠ El servicio arrancó pero aún no respondió en 127.0.0.1:9223. Comprueba: systemctl --user status $SERVICE_NAME"
