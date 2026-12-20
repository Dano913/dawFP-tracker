# DAW Tracker — Contexto de diseño para Figma free / generador visual

Fecha: 2026-12-19
Estado: decisiones de diseño cerradas en entrevista; **pendiente de diseñar e implementar**.
Uso: copiar el brief y el prompt cerrado en Figma free (o en la IA de diseño que se use) junto con las capturas y tokens actuales.

---

## 1. Brief de diseño (decisiones cerradas)

1. **Dirección visual**: profundizar en el dark minimalista tipo Linear/Notion, sobrio, profesional y elegante; reducir ruido visual.
2. **Temas**: tokens semánticos para **dark y light** desde el inicio; oscuro por defecto; acento **cian** actual; sin selector manual en esta fase.
3. **Densidad**: denso pero ordenado; conservar la información visible actual y el modo compacto, mejorando jerarquía y espaciado.
4. **Tipografía**: sans del sistema (`Inter`/`system-ui`/`Noto Sans`/`Segoe UI`), escala disciplinada, pesos 400/500/600/700, números tabulares; sin fuentes externas.
5. **Iconografía**: SVG inline propio para navegación, acciones y estados; emojis solo como acento puntual o de contenido.
6. **Componentes**: planos y sobrios; separación por superficies y bordes de 1px, sombras mínimas, radios 8–12px; cian solo para acción principal/estado activo; colores semánticos solo para estados.
7. **Móvil**: versión simplificada; información secundaria en desplegables, una columna, bottom nav + topbar, objetivos táctiles ≥44px.
8. **Accesibilidad**: WCAG AA (contraste), foco de teclado visible, `prefers-reduced-motion`.
9. **Restricciones**: HTML + CSS vanilla, PWA estática, sin build, frameworks, librerías ni fuentes externas; preservar funcionalidad y hooks JS (clases/IDs/`data-*`).
10. **Pantallas prioritarias**: Hoy, Clases, Unidades, Entrenar (setup y test activo), Agenda y modal Prometeo Auto; escritorio y móvil; estados vacío/carga/error/foco.
11. **Entregable**: sistema de diseño, especificación de componentes, mockups escritorio/móvil, reglas responsive (≤900px y ≤680px) y checklist de implementación.

---

## 2. Prompt cerrado (copiar/pegar)

```text
Actúa como diseñador senior de producto especializado en dashboards de productividad y apps de estudio. Genera el sistema de diseño y los mockups de alta fidelidad para "DAW Tracker" siguiendo estas decisiones ya cerradas. No hagas preguntas: asume el brief y entrega directamente.

CONTEXTO
- PWA personal en español, uso diario en escritorio y Android instalada como PWA.
- Solo HTML + CSS vanilla, sin frameworks, sin build, sin librerías ni fuentes externas de pago.
- Debe conservarse toda la funcionalidad y navegación actual.
- Secciones: Hoy (dashboard), Estudio (clases, unidades con repaso, progreso, vault de Obsidian), Agenda (calendario, entregas, exámenes, horario), Entrenar (tests de 900+ preguntas y actividades interactivas), Prometeo Auto (modal de automatización), Lectura sincronizada (modal de audio/markdown) y Sync.
- Navegación: sidebar fija en escritorio; topbar + bottom nav en móvil. Existe modo compacto.

DECISIONES CERRADAS
1. Dirección: dark minimalista tipo Linear/Notion, sobrio, profesional y elegante; reducir ruido visual.
2. Temas: definir tokens semánticos para dark y light desde el inicio, con oscuro por defecto y acento cian actual. Sin selector manual de tema.
3. Densidad: densa pero ordenada; conservar la información visible actual y el modo compacto, con jerarquía y espaciado consistentes.
4. Tipografía: sans del sistema (Inter/system-ui/Noto Sans/Segoe UI), escala disciplinada, pesos 400/500/600/700, números tabulares en KPIs, fechas y contadores.
5. Iconografía: proponer un set propio de iconos SVG inline coherente (trazo fino, mismo tamaño y color) para navegación, acciones principales y estados; los emojis quedan solo como acento puntual o de contenido.
6. Componentes: planos y sobrios; separación por superficies y bordes de 1px, sombras mínimas, radios moderados (8–12px). El cian se reserva para acción principal/estado activo; los colores semánticos solo para estados.
7. Móvil: versión simplificada; ocultar información secundaria en desplegables, una columna, bottom nav + topbar, objetivos táctiles ≥44px.
8. Accesibilidad: WCAG AA, foco de teclado visible y respeto a prefers-reduced-motion.
9. Restricciones: sin cambio de arquitectura ni dependencias; preservar clases/IDs/data-* existentes.

ENTREGABLES
1. Sistema de design tokens en dos temas (dark y light): fondos y superficies 1–3, bordes, texto y texto atenuado, acentos, estados success/warning/danger/info, espaciado base 4/8, radios, sombras, tipografía y transiciones. Preséntalos como variables CSS listas para base.css.
2. Especificación de componentes con estados normal/hover/focus/active/disabled/empty/loading/error: sidebar y nav, topbar móvil y bottom nav, header de sección, tabs, filtros en pills, cards KPI, filas de clase, tarjetas de unidad, calendario, badges, inputs, botones primario/secundario/ghost, modales, quiz y tarjetas de resultado.
3. Mockups de alta fidelidad en escritorio y móvil para: Hoy, Clases, Unidades, Entrenar (setup y test activo), Agenda y modal Prometeo Auto. Si tu herramienta no genera imágenes, entrega una descripción de layout precisa por pantalla (estructura, jerarquía, espaciado y componentes).
4. Reglas responsive para ≤900px y ≤680px, incluyendo qué información pasa a desplegables en móvil.
5. Checklist final de implementación: qué cambios son solo CSS, cuáles requieren HTML (iconos SVG, desplegables móviles) y cuáles requieren JS, sin renombrar hooks existentes.

ORGANIZACIÓN DE LA ENTREGA EN EL LIENZO (para poder exportarla)
Organiza el archivo en páginas y frames con nombres claros y exportables por separado:
- Página "00 · Referencias": capturas actuales aportadas como contexto.
- Página "01 · Brief y decisiones": brief resumido y decisiones cerradas.
- Página "02 · Tokens": variables/tablas de tokens dark y light, tipografía, espaciado, radios, sombras y estados; incluye un frame "tokens.css" con las variables CSS listas para copiar.
- Página "03 · Componentes": cada componente con sus estados normal/hover/focus/active/disabled/empty/loading/error, agrupados y nombrados.
- Página "04 · Pantallas escritorio": un frame por pantalla (Hoy, Clases, Unidades, Entrenar setup, Entrenar test activo, Agenda, Prometeo Auto) a ~1440px de ancho.
- Página "05 · Pantallas móvil": los mismos frames a ~390px de ancho, indicando qué información pasa a desplegables.
- Página "06 · Handoff": reglas responsive (≤900px y ≤680px), checklist de cambios solo-CSS / HTML / JS y un resumen en texto/JSON de tokens y medidas clave.
Usa auto-layout y componentes reutilizables para que todo sea exportable y editable. Deja cada pantalla en un frame independiente y con nombre de archivo válido (hoy.png, clases.png, unidades.png, entrenar-setup.png, entrenar-test.png, agenda.png, prometeo-auto.png; versión móvil con sufijo -mobile.png).

Mantén una estética de herramienta de estudio premium: sobria, rápida de escanear y sin estética corporativa genérica ni recargada.
```

---

## 3. Contexto de la aplicación (para acompañar al prompt)

### 3.1 Secciones y navegación

- **Hoy**: Resumen (dashboard con clase del día, KPIs y accesos rápidos).
- **Estudio**:
  - Clases (búsqueda, filtros por estado/trimestre/unidad, agrupación semanal, acciones en lote).
  - Unidades (seguimiento de repaso 0–3, tests y prácticas por unidad).
  - Progreso (estadísticas semanales y resumen por asignatura).
  - Directorio (explorador del vault de Obsidian y auditoría de archivos faltantes).
- **Agenda**:
  - Calendario y Entregas (calendario mensual, entregas/exámenes, exámenes oficiales).
  - Horario Semanal.
- **Entrenar**:
  - Tests (configuración, test activo, resultados, historial, fallos).
  - Práctica (actividades interactivas).
- **Utilidades**: Prometeo Auto (modal), Lectura sincronizada (modal), Sync (modal), Herramientas, modo compacto.
- **Escritorio**: sidebar fija (≈236px) + panel principal.
- **Móvil**: topbar fija + bottom nav de 4 áreas; sub-tabs horizontales.

### 3.2 Tokens actuales (dark) — `src/css/base.css`

```css
--bg: #0b0e14;
--surface: #11151d;
--surface-2: #171c26;
--surface-3: #1e2533;
--border: rgba(255, 255, 255, 0.08);
--border-strong: rgba(255, 255, 255, 0.14);
--text: #eef2f8;
--text-muted: #93a0b4;
--text-dim: #647187;
--cyan: #38bdf8;
--emerald: #34d399;
--amber: #fbbf24;
--violet: #a78bfa;
--rose: #fb7185;
--radius: 10px;
```

Tipografía actual: `'Inter', 'Noto Sans', 'Segoe UI', system-ui, -apple-system, sans-serif`.

### 3.3 Estructura técnica

- PWA estática sin build: `index.html`, `sync_reader.html`, `src/js/*.js` vanilla.
- CSS dividido por ámbito en `src/css/`: `base`, `views`, `quiz`, `activities`, `auto`, `layout`, `components` (cargados en ese orden).
- Los bancos de tests/actividades se cargan bajo demanda; no afecta al diseño.
- No hay framework de componentes: el HTML se genera parcialmente por JS con `createElement` e `innerHTML`.

### 3.4 Restricciones prácticas

- No renombrar clases, IDs ni atributos `data-*` existentes sin proponer el mapeo.
- Los principales cambios de HTML/JS previstos son: iconos SVG inline y desplegables de información secundaria en móvil.
- Evitar sombras/efectos costosos en móvil; el rendimiento y el modo offline importan.

---

## 4. Paquete de capturas recomendado

Capturar la app real en escritorio (~1440×900) y móvil (~390×844):

| Pantalla | Escritorio | Móvil | Notas |
|---|---|---|---|
| Hoy | sí | sí | con datos de ejemplo y estado normal |
| Clases | sí | sí | con filtros visibles |
| Unidades | sí | sí | con un par de unidades |
| Entrenar · setup | sí | sí | configuración de test |
| Entrenar · test activo | sí | sí | pregunta con opciones |
| Agenda | sí | sí | calendario + entregas |
| Prometeo Auto (modal) | sí | sí | estado normal |
| Estados vacío / error / carga | opcional | opcional | si se pueden provocar |

Añadir también una captura del modo compacto y otra del tema oscuro actual como referencia base.

---

## 5. Cómo usar en Figma free

1. Crear un archivo nuevo y una página **“00 · Referencias”** con las capturas etiquetadas por pantalla/dispositivo.
2. Crear una página **“01 · Brief y decisiones”** con el brief y el prompt de este documento.
3. Diseñar la página **“02 · Tokens”** (dark y light), la página **“03 · Componentes”** y las páginas **“04 · Pantallas escritorio”** y **“05 · Pantallas móvil”**.
4. Añadir la página **“06 · Handoff”** con tokens CSS/listos para `base.css`, notas de responsive y checklist de cambios.

**Nota sobre exportación**: el prompt pide que todo quede organizado en páginas y frames exportables, pero **Figma no genera ni descarga automáticamente un `.zip`**. La exportación la haces tú:
- Selecciona cada frame → Export → PNG (o PDF).
- Exporta la página de tokens/componentes como PNG o PDF.
- Empaqueta todo en un `.zip` con la estructura de la sección 4 de este documento (o súbelo a una carpeta del repo).

Si usas una herramienta externa de IA que sí genere archivos (HTML/CSS/zip), pídele directamente esa misma estructura.

## 6. Privacidad

- No subir `.env`, tokens, `GITHUB_TOKEN` ni credenciales.
- Las capturas pueden contener datos personales del curso: usar datos de ejemplo o recortar info sensible si se comparte con un servicio externo.

## 7. Qué NO debe hacer el diseño

- No convertir la app en un panel corporativo genérico ni recargar con degradados/sombras.
- No introducir fuentes, iconos o librerías externas.
- No eliminar densidad útil ni el modo compacto.
- No plantear componentes que exijan cambiar la arquitectura JS.
