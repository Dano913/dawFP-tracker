#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
python3 sync_obsidian_index.py
python3 build_shareable_html.py --output ../prometeo.html
git add -A
if git diff --cached --quiet; then
  echo "Sin cambios nuevos que publicar."
else
  git commit -m "Actualizar tracker y cuestionarios ($(date '+%Y-%m-%d %H:%M'))"
fi
git push -u origin main
echo "✓ Publicado en https://github.com/Dano913/dawFP-tracker"
