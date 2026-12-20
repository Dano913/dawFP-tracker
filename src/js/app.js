"use strict";

(() => {
  const DATA = window.TRACKER_DATA;
  let FILES_INDEX = window.TRACKER_FILES || { files: [], syncAudios: [], unitDocs: {} };
  let KNOWN_FILES = new Set(FILES_INDEX.files || []);
  let KNOWN_SYNC_AUDIOS = new Set(FILES_INDEX.syncAudios || []);
  let AUTO_DATA = window.TRACKER_AUTOTRANSCRIBE || { items: [], subjects: {}, upcoming: [] };
  const AUTO_BY_SUBJ_DATE = new Map();
  const CLASS_NOTE_BY_SUBJ_DATE = new Map();
  let DISK_UNIT_KEYS = new Set();

  const ICON_PATHS = {
    logo: "M4 8l8-4 8 4-8 4-8-4Zm0 4 8 4 8-4M4 16l8 4 8-4",
    home: "M3 10l9-7 9 7v10H3zM9 20v-6h6v6",
    book: "M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1zm0 0v14",
    cal: "M4 6h16v15H4zM8 3v6m8-6v6M4 11h16",
    bolt: "m13 2-9 12h7l-1 8 10-12h-7z",
    sync: "M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5m-4 8a8 8 0 0 0 14 3l3-3m0 5v-5h-5",
    box: "M4 8h16v12H4zM9 8V4h6v4M4 13h16m-9 0v2h2v-2",
    compact: "M4 5h16M4 10h16M4 15h16M4 20h16",
    flag: "M5 22V3m0 1h13l-3 4 3 4H5",
    plus: "M12 5v14M5 12h14",
    file: "M6 3h8l4 4v14H6zM9 12h6m-6 4h6",
    video: "M3 6h13v12H3zM16 10l5-3v10l-5-3",
    target: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Zm-5 0a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z",
    headphones: "M3 14v-2a9 9 0 0 1 18 0v2M3 13h5v7H5l-2-2zm18 0h-5v7h3l2-2z",
    right: "m9 5 7 7-7 7",
    left: "m15 5-7 7 7 7",
    arrow: "M4 12h15m-6-6 6 6-6 6",
    diagonal: "M6 18 18 6M8 6h10v10",
    check: "m5 12 4 4L19 6",
    close: "m6 6 12 12M18 6 6 18",
    theme: "M12 3a9 9 0 1 0 9 9c0-1-.2-2-.5-3A7 7 0 0 1 12 3Z",
    more: "M5 12h.01M12 12h.01M19 12h.01",
  };

  function iconSvg(name, size = 18) {
    const d = ICON_PATHS[name] || ICON_PATHS.file;
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  }

  function escHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[ch]));
  }

  const THEME_STORAGE_KEY = "daw2_tracker_theme";

  function getSavedTheme() {
    try {
      return localStorage.getItem(THEME_STORAGE_KEY) === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  }

  function applyTheme(theme) {
    const next = theme === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", next === "light" ? "#f4f6f9" : "#0b0e14");
    const label = document.querySelector("#btn-theme-toggle .theme-label");
    if (label) label.textContent = next === "light" ? "Tema oscuro" : "Tema claro";
    const icon = document.querySelector("#btn-theme-toggle .popover-ico");
    if (icon) icon.innerHTML = iconSvg(next === "light" ? "theme" : "theme", 16);
  }

  function toggleTheme() {
    const next = getSavedTheme() === "light" ? "dark" : "light";
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {}
    applyTheme(next);
  }

  function resolveSyncAudioPath(docRelPath) {
    if (!docRelPath || !/\.md$/i.test(docRelPath)) return "";
    const lastSlash = docRelPath.lastIndexOf("/");
    const base = docRelPath.slice(lastSlash + 1).replace(/\.md$/i, "");
    const syncRel = lastSlash !== -1 ? `${docRelPath.slice(0, lastSlash)}/Audio/${base}.sync.mp3` : `Audio/${base}.sync.mp3`;
    return KNOWN_SYNC_AUDIOS.has(syncRel) ? syncRel : "";
  }

  function refreshLiveIndexes() {
    FILES_INDEX = window.TRACKER_FILES || { files: [], syncAudios: [], unitDocs: {} };
    KNOWN_FILES = new Set(FILES_INDEX.files || []);
    KNOWN_SYNC_AUDIOS = new Set(FILES_INDEX.syncAudios || []);
    AUTO_DATA = window.TRACKER_AUTOTRANSCRIBE || { items: [], subjects: {}, upcoming: [] };
    AUTO_BY_SUBJ_DATE.clear();
    for (const it of AUTO_DATA.items || []) {
      if (it.subject && it.date) AUTO_BY_SUBJ_DATE.set(`${it.subject}__${it.date}`, it);
    }
    CLASS_NOTE_BY_SUBJ_DATE.clear();
    for (const [subj, arr] of Object.entries(FILES_INDEX.classNotes || {})) {
      for (const n of arr || []) {
        if (n.date && n.unit) CLASS_NOTE_BY_SUBJ_DATE.set(`${subj}__${n.date}`, n);
      }
    }
    const folderToSubj = {};
    for (const [key, subj] of Object.entries(DATA.subjects)) {
      if (subj.folder) folderToSubj[subj.folder] = key;
    }
    const found = new Set();
    for (const rel of FILES_INDEX.files || []) {
      const parts = rel.split("/");
      if (parts.length >= 3 && folderToSubj[parts[0]] && /^U\d+$/i.test(parts[1])) {
        found.add(`${folderToSubj[parts[0]]}__${parts[1].toUpperCase()}`);
      }
    }
    DISK_UNIT_KEYS = found;
  }
  refreshLiveIndexes();
  const STORAGE_KEY = "daw2_tracker_clases_v1";

  const DAYS_ES = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
  const DAYS_FULL = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
  const MONTHS_ES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  const MONTHS_FULL = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

  const MILESTONE_COLORS = {
    term:     "#f472b6",
    holiday:  "#4ade80",
    delivery: "#38bdf8",
    grades:   "#a78bfa",
    workshop: "#facc15",
    exam:     "#fb7185",
    webinar:  "#60a5fa",
    task:     "#fbbf24",
  };

  const COURSE_MONTHS = [
    { y: 2026, m: 8,  lbl: "Sep" },
    { y: 2026, m: 9,  lbl: "Oct" },
    { y: 2026, m: 10, lbl: "Nov" },
    { y: 2026, m: 11, lbl: "Dic" },
    { y: 2027, m: 0,  lbl: "Ene" },
    { y: 2027, m: 1,  lbl: "Feb" },
    { y: 2027, m: 2,  lbl: "Mar" },
    { y: 2027, m: 3,  lbl: "Abr" },
    { y: 2027, m: 4,  lbl: "May" },
    { y: 2027, m: 5,  lbl: "Jun" },
  ];

  const CLOSURE_ITEMS = [
    { key: "temario",  label: "📖 Temario" },
    { key: "svg",      label: "🎨 Esquemas SVG" },
    { key: "quiz",     label: "📝 Cuestionario" },
    { key: "practica", label: "💻 Práctica / Entrega" },
  ];

  // Generated banks (quizzes/activities) are lazy-loaded on demand to keep the
  // initial shell payload small; they are not part of index.html anymore.
  const BANK_SETS = {
    quizzes: [
      { src: "src/js/quiz_daw2_bank.js", loaded: () => Array.isArray(window.TRACKER_QUIZ_DAW2) },
      { src: "src/js/quiz_exalumno_bank.js", loaded: () => Array.isArray(window.TRACKER_QUIZ_EXALUMNO) },
    ],
    activities: [
      { src: "src/js/activities_bank.js", loaded: () => Array.isArray(window.TRACKER_ACTIVITIES) },
    ],
  };
  const TAB_BANKS = {
    units: ["quizzes", "activities"],
    vault: ["quizzes"],
    quizzes: ["quizzes"],
    activities: ["activities"],
  };
  const bankScriptLoads = new Map();
  const bankLoadErrors = new Set();
  const pendingBankNames = new Set();
  let bankLoadScheduled = false;

  function loadScriptOnce(src) {
    if (!bankScriptLoads.has(src)) {
      bankScriptLoads.set(src, new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = src;
        script.defer = true;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error(`No se pudo cargar ${src}`));
        document.head.appendChild(script);
      }));
    }
    return bankScriptLoads.get(src);
  }

  function banksReady(names) {
    return names.every((name) =>
      bankLoadErrors.has(name) || (BANK_SETS[name] || []).every((spec) => spec.loaded())
    );
  }

  function scheduleBanks(names) {
    names.forEach((name) => pendingBankNames.add(name));
    if (bankLoadScheduled) return;
    const pending = [];
    for (const name of pendingBankNames) {
      if (bankLoadErrors.has(name) || banksReady([name])) continue;
      for (const spec of BANK_SETS[name] || []) {
        if (spec.loaded()) continue;
        pending.push(
          loadScriptOnce(spec.src).catch(() => {
            bankLoadErrors.add(name);
            showToast("No se pudieron cargar los bancos de tests. Recarga la página.");
          })
        );
      }
    }
    pendingBankNames.clear();
    if (!pending.length) return;
    bankLoadScheduled = true;
    Promise.all(pending).then(() => {
      bankLoadScheduled = false;
      renderAll();
    });
  }

  function showTabBankLoading(tab) {
    const targetIds = { quizzes: "quiz-root", activities: "activities-root", units: "units-grid", vault: "vault-tree" };
    const root = document.getElementById(targetIds[tab] || "");
    if (!root) return;
    root.replaceChildren();
    const msg = document.createElement("div");
    msg.className = "empty-state";
    msg.textContent = "Cargando banco de tests…";
    root.appendChild(msg);
  }

  // State persisted in localStorage
  // records[id] = { t, r, p, note, skipped, unit }
  // extras = [{ id, date, start, end, subject }]
  // units["subject__unitId"] = { title, temario, svg, quiz, practica }
  // reminders = [{ id, date, title, subject, type, done }]
  // prefs = { compact: bool }
  let state = loadState();
  const initNow = new Date();
  const NAV_STORAGE_KEY = "daw2_tracker_nav_v2";
  let savedNav = {};
  try {
    savedNav = JSON.parse(sessionStorage.getItem(NAV_STORAGE_KEY) || "{}") || {};
  } catch {}
  const VALID_TABS = new Set(["today", "sessions", "units", "vault", "schedule", "milestones", "quizzes", "activities"]);

  let ui = {
    tab: VALID_TABS.has(savedNav.tab) ? savedNav.tab : "today",
    term: savedNav.term || "ALL",
    unit: savedNav.unit || "ALL",
    status: savedNav.status || "ALL",
    subject: savedNav.subject || "ALL",
    unitsSubject: savedNav.unitsSubject || "ALL",
    unitsReviewFilter: savedNav.unitsReviewFilter || "ALL",
    vaultSubject: savedNav.vaultSubject || "ALL",
    vaultFilter: savedNav.vaultFilter || "ALL",
    vaultSearch: "",
    vaultOpen: new Set(),
    vaultCollapsed: new Set(),
    vaultSvgOpen: new Set(),
    sort: savedNav.sort || "DESC",
    search: "",
    bulkOpen: false,
    collapsedGroups: new Set(),
    calYear: initNow.getFullYear(),
    calMonth: initNow.getMonth(),
    calSelected: `${initNow.getFullYear()}-${String(initNow.getMonth() + 1).padStart(2, "0")}-${String(initNow.getDate()).padStart(2, "0")}`,
    milestoneFilter: savedNav.milestoneFilter || "ALL",
    examCall: "ordinaria",
  };

  function saveNavState() {
    try {
      sessionStorage.setItem(
        NAV_STORAGE_KEY,
        JSON.stringify({
          tab: ui.tab,
          term: ui.term,
          unit: ui.unit,
          status: ui.status,
          subject: ui.subject,
          unitsSubject: ui.unitsSubject,
          unitsReviewFilter: ui.unitsReviewFilter,
          sort: ui.sort,
          milestoneFilter: ui.milestoneFilter,
        })
      );
    } catch {}
  }

  const AREAS = {
    today: {
      title: "Hoy",
      tabs: [{ id: "today", label: "Resumen" }],
    },
    study: {
      title: "Estudio",
      tabs: [
        { id: "sessions", label: "Clases" },
        { id: "units", label: "Unidades" },
        { id: "vault", label: "Directorio" },
      ],
    },
    agenda: {
      title: "Agenda",
      tabs: [
        { id: "milestones", label: "Calendario y Entregas" },
        { id: "schedule", label: "Horario Semanal" },
      ],
    },
    train: {
      title: "Entrenar",
      tabs: [
        { id: "quizzes", label: "Tests" },
        { id: "activities", label: "Práctica" },
      ],
    },
  };

  const TAB_TO_AREA = {};
  for (const [areaKey, cfg] of Object.entries(AREAS)) {
    for (const t of cfg.tabs) TAB_TO_AREA[t.id] = areaKey;
  }
  const areaLastTab = {
    today: "today",
    study: "sessions",
    agenda: "milestones",
    train: "quizzes",
  };

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          records: parsed.records && typeof parsed.records === "object" ? parsed.records : {},
          extras: Array.isArray(parsed.extras) ? parsed.extras : [],
          units: parsed.units && typeof parsed.units === "object" ? parsed.units : {},
          reminders: Array.isArray(parsed.reminders) ? parsed.reminders : [],
          prefs: parsed.prefs && typeof parsed.prefs === "object" ? parsed.prefs : { compact: false },
        };
      }
    } catch {
      // ignore corrupted storage
    }
    return { records: {}, extras: [], units: {}, reminders: [], prefs: { compact: false } };
  }

  function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    if (window.TRACKER_SYNC) window.TRACKER_SYNC.notifyLocalChange();
  }

  // Date helpers (local timezone, YYYY-MM-DD)
  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function toYMD(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function parseYMD(ymd) {
    const [y, m, d] = ymd.split("-").map(Number);
    return new Date(y, m - 1, d, 0, 0, 0, 0);
  }

  function formatShortDate(ymd) {
    const d = parseYMD(ymd);
    return `${DAYS_ES[d.getDay()]} ${pad2(d.getDate())} ${MONTHS_ES[d.getMonth()]}`;
  }

  function formatFullDate(ymd) {
    const d = parseYMD(ymd);
    return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
  }

  function getMondayYMD(ymd) {
    const d = parseYMD(ymd);
    const day = d.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diff);
    return toYMD(d);
  }

  function getTermForDate(ymd) {
    for (const term of DATA.terms) {
      if (ymd >= term.start && ymd <= term.end) return term.id;
    }
    return ymd < DATA.terms[1].start ? "T1" : "T2";
  }

  function isLectivoDate(ymd) {
    if (DATA.holidays[ymd]) return false;
    const inLive = ymd >= DATA.courseStart && ymd <= DATA.liveClassesEnd;
    const inReview = ymd >= DATA.reviewPeriod.start && ymd <= DATA.reviewPeriod.end;
    return inLive || inReview;
  }

  function computeCalendarTotals() {
    const totals = {};
    for (const k of Object.keys(DATA.subjects)) totals[k] = 0;
    const start = parseYMD(DATA.courseStart);
    const end = parseYMD(DATA.liveClassesEnd);
    const cur = new Date(start);
    while (cur <= end) {
      const ymd = toYMD(cur);
      const dow = cur.getDay();
      if (dow >= 1 && dow <= 5 && !DATA.holidays[ymd]) {
        for (const sl of DATA.schedule) {
          if (sl.day !== dow) continue;
          const st = DATA.subjects[sl.subject]?.startDate;
          if (st && ymd < st) continue;
          totals[sl.subject]++;
        }
      }
      cur.setDate(cur.getDate() + 1);
    }
    for (const sp of DATA.specialSessions || []) {
      if (totals[sp.subject] !== undefined) totals[sp.subject]++;
    }
    return totals;
  }

  const CALENDAR_TOTALS = computeCalendarTotals();

  function getSubjectPlannedTotal(subjKey, activeImparted = 0) {
    const custom = state.prefs?.plannedTotals?.[subjKey];
    const base = Number.isInteger(custom) && custom > 0
      ? custom
      : (DATA.subjects[subjKey]?.plannedTotal || CALENDAR_TOTALS[subjKey] || 0);
    return Math.max(base, activeImparted);
  }

  function timeToMinutes(hhmm) {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
  }

  function unitOrderIndex(unitId) {
    if (!unitId) return 999;
    const idx = DATA.unitOptions.findIndex((u) => u.id === unitId);
    return idx === -1 ? 998 : idx;
  }

  function unitLabel(unitId) {
    if (!unitId) return "Sin unidad asignada";
    const found = DATA.unitOptions.find((u) => u.id === unitId);
    return found ? found.label : unitId;
  }

  function unitShort(unitId) {
    if (!unitId) return "—";
    const found = DATA.unitOptions.find((u) => u.id === unitId);
    return found ? found.short : unitId;
  }

  const SKIP_REASONS = [
    { value: "",              label: "— Motivo" },
    { value: "festivo",       label: "🎉 Festivo / puente" },
    { value: "sin_clase",     label: "🚫 No hubo clase" },
    { value: "examen",        label: "📝 Examen / prueba" },
    { value: "practica",      label: "💻 Práctica / entrega" },
    { value: "dudas",         label: "💬 Repaso / dudas" },
    { value: "sin_grabacion", label: "📹 Sin grabación / fallo vídeo" },
    { value: "profesor",      label: "👤 Falta profesor / tutoría" },
    { value: "otro",          label: "📌 Otro motivo" },
  ];

  function skipReasonLabel(val) {
    if (!val) return "";
    return SKIP_REASONS.find((o) => o.value === val)?.label || val;
  }

  function getRecord(id) {
    const r = state.records[id];
    if (!r) return { r: false, p: false, note: "", skipped: false, skipReason: "", unit: "", doc: "" };
    const skipped = Boolean(r.skipped);
    const skipReason = typeof r.skipReason === "string" ? r.skipReason : (skipped ? "sin_clase" : "");
    return {
      r: Boolean(r.r),
      p: Boolean(r.p),
      note: typeof r.note === "string" ? r.note : "",
      skipped,
      skipReason,
      unit: typeof r.unit === "string" ? r.unit : "",
      doc: typeof r.doc === "string" ? r.doc : "",
    };
  }

  // Obsidian URI helpers & auto-resolution (U<N>C<K><SIGLAS>.md)
  function obsidianOpenUrl(relPath) {
    const vault = encodeURIComponent(DATA.obsidianVault || "DAW2");
    return `obsidian://open?vault=${vault}&file=${encodeURIComponent(relPath)}`;
  }

  function vaultAssetUrl(relPath) {
    return `/vault-view?file=${encodeURIComponent(relPath)}`;
  }

  function isDesktopBridge() {
    const isBridge = Boolean(window.TRACKER_AUTO_UI && window.TRACKER_AUTO_UI.isLocalBridge());
    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
    return isBridge && !isMobile;
  }

  async function openVaultFileDesktop(relPath) {
    try {
      const resp = await fetch("/api/open-vault-file", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ relPath }),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.ok) {
        const fname = relPath.split("/").pop();
        showToast(`Abriendo ${fname} en ${data.app || "app nativa"}...`);
        return true;
      }
      showToast(data.error || "No se pudo abrir el archivo");
      return false;
    } catch {
      return false;
    }
  }

  // Intercept vault & Obsidian links on desktop PC to launch Obsidian / Loupe natively via local bridge
  document.addEventListener("click", (ev) => {
    if (ev.defaultPrevented || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
    const a = ev.target.closest("a");
    if (!a || !isDesktopBridge()) return;
    let rel = a.dataset.vaultRel || "";
    if (!rel && a.getAttribute("href") && a.getAttribute("href").startsWith("obsidian://open?")) {
      try {
        rel = new URL(a.href).searchParams.get("file") || "";
      } catch {}
    }
    if (!rel) return;
    ev.preventDefault();
    openVaultFileDesktop(rel);
  });

  function obsidianNewUrl(relPath) {
    const vault = encodeURIComponent(DATA.obsidianVault || "DAW2");
    const clean = relPath.replace(/\.md$/i, "");
    return `obsidian://new?vault=${vault}&file=${encodeURIComponent(clean)}&append=true`;
  }

  function computeAutoDocPath(s) {
    const subj = DATA.subjects[s.subject];
    const unit = s.rec?.unit || "";
    if (!subj || !subj.folder || !subj.code) return "";
    if (!/^U\d+$/i.test(unit) || !s.unitSeq) return "";
    return `${subj.folder}/${unit}/${unit}C${s.unitSeq}${subj.code}.md`;
  }

  function resolveSessionDoc(s) {
    const autoPath = computeAutoDocPath(s);
    const autoRecDoc = AUTO_BY_SUBJ_DATE.get(`${s.subject}__${s.date}`)?.docPath || "";
    const customPath = (s.rec?.doc || "").trim();
    const path = customPath || autoRecDoc || autoPath;
    if (!path) return { path: "", autoPath: autoRecDoc || autoPath, exists: false, isCustom: false, mode: "unset" };
    const exists = KNOWN_FILES.has(path);
    const mode = exists || !/\.md$/i.test(path) ? "open" : "new";
    return { path, autoPath: autoRecDoc || autoPath, exists, isCustom: Boolean(customPath), mode };
  }

  let docModalSession = null;
  function openDocModal(s) {
    docModalSession = s;
    const subj = DATA.subjects[s.subject];
    const resolved = resolveSessionDoc(s);
    document.getElementById("doc-modal-sub").textContent =
      `${formatFullDate(s.date)} · ${subj.name}${s.rec.unit ? ` (${unitShort(s.rec.unit)}${s.unitSeq ? `·C${s.unitSeq}` : ""})` : ""}`;
    document.getElementById("doc-path").value = s.rec.doc || resolved.autoPath || "";
    document.getElementById("doc-auto-hint").textContent = resolved.autoPath
      ? `Ruta automática según unidad: ${resolved.autoPath}`
      : "Asigna una unidad (U1–U10) a esta clase para que se genere su ruta U<N>C<K><SIGLAS>.md automáticamente.";
    document.getElementById("modal-doc").classList.remove("hidden");
    setTimeout(() => document.getElementById("doc-path").focus(), 20);
  }

  function buildObsidianButton(s, compactLabel = false) {
    const doc = resolveSessionDoc(s);
    if (doc.mode === "unset") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = compactLabel ? "btn btn-sm btn-ghost" : "icon-btn obsidian-unset";
      btn.textContent = compactLabel ? "🟣 Vincular" : "🟣";
      btn.title = "Vincular documento en Obsidian (o asigna una unidad U1–U10 para auto-vincular)";
      btn.addEventListener("click", () => openDocModal(s));
      return btn;
    }

    const link = document.createElement("a");
    if (compactLabel) {
      link.className = "btn btn-sm " + (doc.mode === "open" ? "btn-violet" : "btn-ghost");
      link.textContent = doc.mode === "open" ? "🟣 Obsidian" : "🟣+ Crear";
    } else {
      link.className = "icon-btn " + (doc.mode === "open" ? "obsidian" : "obsidian-new");
      link.textContent = doc.mode === "open" ? "🟣" : "🟣+";
    }
    link.href = doc.mode === "open" ? obsidianOpenUrl(doc.path) : obsidianNewUrl(doc.path);
    link.title =
      (doc.mode === "open" ? `Abrir en Obsidian: ${doc.path}` : `Crear/abrir en Obsidian: ${doc.path}`) +
      "\n(Clic derecho para editar ruta)";
    link.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openDocModal(s);
    });
    return link;
  }

  function updateRecord(id, patch) {
    const next = { ...getRecord(id), ...patch, _ts: Date.now() };
    state.records[id] = next;
    saveState();
  }

  function unitKey(subject, unitId) {
    return `${subject}__${unitId}`;
  }

  const MASTERY_MAX = 10;
  const MASTERY_LEVELS = Array.from({ length: MASTERY_MAX + 1 }, (_, count) => {
    const pct = count * 10;
    let label = "Sin repasar";
    let color = "#9aa7b9";
    if (count > 0 && count <= 4) {
      label = `Repaso inicial · ${count}/10`;
      color = "#f6c95b";
    } else if (count >= 5 && count <= 7) {
      label = `En progreso · ${count}/10`;
      color = "#38bdf8";
    } else if (count >= 8 && count < 10) {
      label = `Buen dominio · ${count}/10`;
      color = "#57dfb1";
    } else if (count === 10) {
      label = "¡Dominada!";
      color = "#57dfb1";
    }
    return { count, pct, label, short: `${count}/10`, color };
  });

  function migrateMasteryScale() {
    if (state.prefs?.masteryScale10) return;
    const legacyMap = { 1: 3, 2: 7, 3: 10 };
    for (const u of Object.values(state.units || {})) {
      if (!u) continue;
      const rc = Number.isInteger(u.reviewCount) ? u.reviewCount : (u.repasada ? 1 : 0);
      if (rc >= 1 && rc <= 3) u.reviewCount = legacyMap[rc];
    }
    state.prefs = { ...(state.prefs || {}), masteryScale10: true };
    saveState();
  }

  function getUnitMeta(subject, unitId) {
    const u = state.units[unitKey(subject, unitId)];
    if (!u) return { title: "", temario: false, svg: false, quiz: false, practica: false, reviewCount: 0, repasadaAt: "" };
    const rc = Number.isInteger(u.reviewCount)
      ? Math.max(0, Math.min(MASTERY_MAX, u.reviewCount))
      : (u.repasada ? 1 : 0);
    return {
      title: typeof u.title === "string" ? u.title : "",
      temario: Boolean(u.temario),
      svg: Boolean(u.svg),
      quiz: Boolean(u.quiz),
      practica: Boolean(u.practica),
      reviewCount: rc,
      repasadaAt: typeof u.repasadaAt === "string" ? u.repasadaAt : "",
    };
  }

  function updateUnitMeta(subject, unitId, patch) {
    const k = unitKey(subject, unitId);
    state.units[k] = { ...getUnitMeta(subject, unitId), ...patch, _ts: Date.now() };
    saveState();
  }

  // Auto-discover unit folders present on disk (from files_index.js)
  // DISK_UNIT_KEYS is maintained by refreshLiveIndexes() above.

  // Generate all scheduled + extra sessions up to NOW
  function generateSessions(now = new Date()) {
    const todayYMD = toYMD(now);
    const nowMin = now.getHours() * 60 + now.getMinutes();

    const startDate = parseYMD(DATA.courseStart);
    const maxDate = parseYMD(todayYMD < DATA.reviewPeriod.end ? todayYMD : DATA.reviewPeriod.end);

    const sessions = [];
    const cur = new Date(startDate);
    while (cur <= maxDate) {
      const ymd = toYMD(cur);
      const dow = cur.getDay();
      if (dow >= 1 && dow <= 5 && isLectivoDate(ymd)) {
        for (const slot of DATA.schedule) {
          if (slot.day !== dow) continue;
          const subjStart = DATA.subjects[slot.subject]?.startDate;
          if (subjStart && ymd < subjStart) continue;
          if (ymd === todayYMD && nowMin < timeToMinutes(slot.start)) continue;
          const id = `${ymd}_${slot.start}_${slot.subject}`;
          sessions.push({
            id,
            date: ymd,
            start: slot.start,
            end: slot.end,
            subject: slot.subject,
            meet: slot.meet || "",
            term: getTermForDate(ymd),
            isExtra: false,
          });
        }
      }
      cur.setDate(cur.getDate() + 1);
    }

    for (const sp of DATA.specialSessions || []) {
      if (sp.date > todayYMD) continue;
      if (sp.date === todayYMD && nowMin < timeToMinutes(sp.start)) continue;
      const id = `${sp.date}_${sp.start}_${sp.subject}`;
      if (!sessions.some((x) => x.id === id)) {
        sessions.push({
          id,
          date: sp.date,
          start: sp.start,
          end: sp.end || "",
          subject: sp.subject,
          meet: sp.meet || "",
          term: getTermForDate(sp.date),
          isExtra: false,
        });
      }
    }

    for (const ex of state.extras) {
      sessions.push({
        id: ex.id,
        date: ex.date,
        start: ex.start,
        end: ex.end || "",
        subject: ex.subject,
        meet: "",
        term: getTermForDate(ex.date),
        isExtra: true,
      });
    }

    // Chronological pass: assign per-subject #N AND per-(subject, unit) U5·C1 numbering
    sessions.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    const perSubject = {};
    const perUnit = {};
    for (const s of sessions) {
      const rec = getRecord(s.id);
      const sdKey = `${s.subject}__${s.date}`;
      const autoIt = AUTO_BY_SUBJ_DATE.get(sdKey);
      const noteIt = CLASS_NOTE_BY_SUBJ_DATE.get(sdKey);
      // Auto-classify session unit from auto_status.js / files_index.js / linked doc path when not manually assigned
      if (!rec.unit) {
        if (autoIt?.unit && /^U\d+$/i.test(autoIt.unit)) {
          rec.unit = autoIt.unit.toUpperCase();
          s.unitAuto = true;
        } else if (noteIt?.unit && /^U\d+$/i.test(noteIt.unit)) {
          rec.unit = noteIt.unit.toUpperCase();
          s.unitAuto = true;
        } else if (rec.doc) {
          const dm = rec.doc.match(/(?:^|\/)(U\d+)(?:\/|C\d+)/i);
          if (dm) {
            rec.unit = dm[1].toUpperCase();
            s.unitAuto = true;
          }
        }
      }
      s.rec = rec;
      if (!rec.skipped) {
        perSubject[s.subject] = (perSubject[s.subject] || 0) + 1;
        s.seqNum = perSubject[s.subject];
        if (rec.unit) {
          const uk = unitKey(s.subject, rec.unit);
          perUnit[uk] = (perUnit[uk] || 0) + 1;
          const docRef = autoIt?.docPath || noteIt?.path || "";
          const cm = docRef.match(/U\d+C(\d+)/i);
          s.unitSeq = cm ? parseInt(cm[1], 10) : perUnit[uk];
        } else {
          s.unitSeq = null;
        }
      } else {
        s.seqNum = null;
        s.unitSeq = null;
      }
    }

    return sessions;
  }

  function debounce(fn, wait = 150) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), wait);
    };
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(showToast._tid);
    showToast._tid = setTimeout(() => el.classList.remove("show"), 2300);
  }

  // Filter logic
  function getFilteredSessions(allSessions) {
    const q = ui.search.trim().toLowerCase();
    const list = allSessions.filter((s) => {
      if (ui.term !== "ALL" && s.term !== ui.term) return false;
      if (ui.subject !== "ALL" && s.subject !== ui.subject) return false;

      const { r, p, skipped, skipReason, note, unit } = s.rec;
      if (ui.unit === "NONE" && unit !== "") return false;
      if (ui.unit !== "ALL" && ui.unit !== "NONE" && unit !== ui.unit) return false;

      const isDone = r && p;
      if (ui.status === "SKIPPED") {
        if (!skipped) return false;
      } else if (ui.status !== "ALL") {
        if (skipped) return false;
        if (ui.status === "PENDING" && isDone) return false;
        if (ui.status === "AUTO_NEW") {
          const ar = AUTO_BY_SUBJ_DATE.get(`${s.subject}__${s.date}`);
          if (!ar || (ar.status !== "detected" && ar.status !== "pending_redaction" && ar.status !== "error")) return false;
        }
        if (ui.status === "NO_R" && r) return false;
        if (ui.status === "R_NO_P" && (!r || p)) return false;
        if (ui.status === "NO_P" && p) return false;
        if (ui.status === "DONE" && !isDone) return false;
      }

      if (q) {
        const subj = DATA.subjects[s.subject];
        const uTag = unit && s.unitSeq ? `${unit}c${s.unitSeq}` : "";
        const uMeta = unit ? getUnitMeta(s.subject, unit).title : "";
        const rLbl = skipReasonLabel(skipReason);
        const hay = `${s.date} ${formatShortDate(s.date)} ${subj.name} ${subj.short} ${unit} ${uTag} ${uMeta} ${note} ${rLbl} #${s.seqNum || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (ui.sort === "DESC") {
      list.sort((a, b) => (b.date + b.start).localeCompare(a.date + a.start));
    } else {
      list.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
    }
    return list;
  }

  // Render Hoy: hero, próximas clases, entregas y métricas
  const TODAY_HERO_ART = `<svg class="hero-art" viewBox="0 0 520 200" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
    <defs><pattern id="hero-grid" width="22" height="22" patternUnits="userSpaceOnUse"><path d="M22 0H0v22" fill="none" stroke="currentColor" opacity=".18"/></pattern><linearGradient id="grid-fade"><stop stop-color="white" stop-opacity="0"/><stop offset=".64" stop-color="white"/></linearGradient><mask id="fade"><rect width="520" height="200" fill="url(#grid-fade)"/></mask></defs>
    <rect width="520" height="200" fill="url(#hero-grid)" mask="url(#fade)" opacity=".46"/>
    <g transform="translate(336 100)" stroke="currentColor" fill="none">
      <ellipse rx="150" ry="48" transform="rotate(-15)" opacity=".2" stroke-dasharray="3 5"/><ellipse rx="165" ry="62" transform="rotate(13)" opacity=".16"/>
      <path d="M-124 51 0 107 124 51 0-5Z M-100 47 0 91l100-44L0 1Z" opacity=".13"/>
      <path d="M-94 24 0 67l94-43L0-19Z" fill="currentColor" fill-opacity=".05" opacity=".38"/>
      <path d="M-94 9 0 52l94-43L0-34Z" fill="currentColor" fill-opacity=".06" opacity=".55"/>
      <path d="M-94-9 0 34l94-43L0-52Z" fill="currentColor" fill-opacity=".11" opacity=".83"/>
      <path d="m-23-20-13 10 13 10m46-20 13 10L23 0M9-27-9 7" opacity=".86" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M-132-36h12m-6-6v12M119 44h12m-6-6v12M99-50h8m-4-4v8" opacity=".51"/>
      <circle cx="-153" cy="19" r="2.5" fill="currentColor" opacity=".65"/><circle cx="148" cy="-26" r="2" fill="currentColor" opacity=".6"/>
    </g></svg>`;

  function getUpcomingClasses(now = new Date(), limit = 4) {
    const todayYMD = toYMD(now);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const out = [];
    const cur = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    for (let offset = 0; offset < 28 && out.length < limit; offset++) {
      const ymd = toYMD(cur);
      const dow = cur.getDay();
      if (dow >= 1 && dow <= 5 && !DATA.holidays[ymd] && isLectivoDate(ymd)) {
        const slots = DATA.schedule
          .filter((sl) => sl.day === dow)
          .sort((a, b) => a.start.localeCompare(b.start));
        for (const slot of slots) {
          if (out.length >= limit) break;
          const subjStart = DATA.subjects[slot.subject]?.startDate;
          if (subjStart && ymd < subjStart) continue;
          const startMin = timeToMinutes(slot.start);
          const endMin = timeToMinutes(slot.end);
          const isToday = ymd === todayYMD;
          if (isToday && endMin <= nowMin) continue;
          const id = `${ymd}_${slot.start}_${slot.subject}`;
          const rec = getRecord(id);
          if (rec && rec.skipped) continue;
          out.push({
            id,
            date: ymd,
            start: slot.start,
            end: slot.end,
            subject: slot.subject,
            meet: slot.meet || "",
            isToday,
            isLive: isToday && nowMin >= startMin && nowMin < endMin,
          });
        }
      }
      cur.setDate(cur.getDate() + 1);
    }
    return out;
  }

  function getUpcomingEvents(now = new Date(), limit = 4) {
    const todayYMD = toYMD(now);
    const todayD = parseYMD(todayYMD);
    const events = [];

    for (const m of DATA.milestones || []) {
      const end = m.endDate || m.date;
      if (end < todayYMD) continue;
      const ongoing = m.date < todayYMD;
      events.push({
        date: m.date,
        endDate: m.endDate || "",
        sortDate: ongoing ? todayYMD : m.date,
        label: m.label,
        type: m.type || "milestone",
        ongoing,
        isCustom: false,
      });
    }

    for (const r of state.reminders || []) {
      if (r.done || r.date < todayYMD) continue;
      const prefix = r.subject && DATA.subjects[r.subject] ? `${DATA.subjects[r.subject].short}: ` : "";
      events.push({
        date: r.date,
        sortDate: r.date,
        label: prefix + r.title,
        type: r.type || "delivery",
        isCustom: true,
      });
    }

    const oe = DATA.officialExams;
    if (oe) {
      for (const ex of [...(oe.ordinaria || []), ...(oe.extraordinaria || [])]) {
        if (ex.date < todayYMD) continue;
        const subj = DATA.subjects[ex.subject];
        const call = ex.call || ((oe.extraordinaria || []).includes(ex) ? "extraordinaria" : "ordinaria");
        events.push({
          date: ex.date,
          sortDate: ex.date,
          label: `${subj?.short || subj?.name || ex.module || "Examen"} · Examen ${call}${ex.start ? ` · ${ex.start}` : ""}`,
          type: "exam",
          official: true,
        });
      }
      for (const df of oe.defenses || []) {
        if (df.date < todayYMD) continue;
        events.push({
          date: df.date,
          sortDate: df.date,
          label: df.label,
          type: "exam",
          official: true,
        });
      }
    }

    events.sort((a, b) => a.sortDate.localeCompare(b.sortDate) || a.date.localeCompare(b.date));
    if (limit <= 0) return events;
    return events.slice(0, limit);
  }

  function eventBadgeInfo(type) {
    switch (type) {
      case "delivery": return { text: "Entrega", cls: "warning" };
      case "exam": return { text: "Examen", cls: "danger" };
      case "holiday": return { text: "Festivo", cls: "success" };
      case "grades": return { text: "Notas", cls: "info" };
      case "webinar": return { text: "Webinar", cls: "info" };
      case "workshop": return { text: "Taller", cls: "info" };
      case "term": return { text: "Hito", cls: "info" };
      default: return { text: "Hito", cls: "info" };
    }
  }

  function dayMonthShort(ymd) {
    const d = parseYMD(ymd);
    return { day: pad2(d.getDate()), month: (MONTHS_ES[d.getMonth()] || "").toUpperCase() };
  }

  function renderTodayHero(upcoming) {
    const root = document.getElementById("today-hero");
    if (!root) return;
    const next = upcoming[0];
    const subj = next ? DATA.subjects[next.subject] : null;

    if (!next || !subj) {
      root.innerHTML = `${TODAY_HERO_ART}<div class="hero-content">
        <span class="eyebrow"><span class="dot"></span>Clases al día</span>
        <h2>Buen trabajo</h2>
        <p class="muted">No hay clases próximas pendientes en el calendario.</p>
        <button type="button" class="btn primary" data-hero-action="classes">Ver clases ${iconSvg("book", 16)}</button>
      </div>`;
      root.querySelector("[data-hero-action]")?.addEventListener("click", () => {
        ui.tab = "sessions";
        ui.subject = "ALL";
        ui.unit = "ALL";
        ui.status = "ALL";
        ui.term = "ALL";
        syncTabs();
        renderAll();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
      return;
    }

    const when = next.isToday
      ? `${next.start}–${next.end}`
      : `${formatShortDate(next.date)} · ${next.start}–${next.end}`;
    const eyebrow = next.isLive ? "Clase en directo ahora" : next.isToday ? "Clase de hoy" : "Próxima clase";

    root.innerHTML = `${TODAY_HERO_ART}<div class="hero-content">
      <span class="eyebrow"><span class="dot"></span>${eyebrow}</span>
      <h2>${escHtml(subj.name)}</h2>
      <p class="muted">${escHtml(subj.full || subj.name)} <span aria-hidden="true">·</span> ${escHtml(when)}</p>
      <button type="button" class="btn primary" data-hero-action="open">Abrir clase ${iconSvg("arrow", 16)}</button>
    </div>`;

    root.querySelector("[data-hero-action]")?.addEventListener("click", () => {
      ui.tab = "sessions";
      ui.subject = next.subject;
      ui.unit = "ALL";
      ui.status = "ALL";
      ui.term = "ALL";
      syncTabs();
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
    });
  }

  function renderTodayUpcoming(upcoming) {
    const root = document.getElementById("today-upcoming-list");
    if (!root) return;
    root.replaceChildren();

    if (upcoming.length === 0) {
      const p = document.createElement("p");
      p.className = "today-empty";
      p.textContent = "No hay clases próximas pendientes.";
      root.appendChild(p);
      return;
    }

    for (const c of upcoming) {
      const subj = DATA.subjects[c.subject];
      if (!subj) continue;
      const rec = getRecord(c.id);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "today-event";
      btn.title = `Ver clases de ${subj.name}`;

      const dateObj = parseYMD(c.date);
      const when = c.isLive ? "En directo" : c.isToday ? "Hoy" : `${DAYS_ES[dateObj.getDay()]} ${dayMonthShort(c.date).day}`;
      const subParts = [subj.short];
      if (rec?.unit) subParts.push(rec.unit);

      btn.innerHTML = `
        <span class="today-event-icon" style="color:${subj.bar}">${iconSvg("video", 16)}</span>
        <span class="today-event-main">
          <strong>${escHtml(subj.name)}</strong>
          <span class="today-event-sub">${escHtml(subParts.join(" · "))}</span>
        </span>
        <span class="today-event-when">${escHtml(when)} · ${escHtml(c.start)}</span>
        <span class="today-event-arrow">${iconSvg("right", 15)}</span>`;

      btn.addEventListener("click", () => {
        ui.tab = "sessions";
        ui.subject = c.subject;
        ui.unit = "ALL";
        ui.status = "ALL";
        ui.term = "ALL";
        syncTabs();
        renderAll();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
      root.appendChild(btn);
    }
  }

  function renderTodayDeliveries(events) {
    const root = document.getElementById("today-deliveries-list");
    if (!root) return;
    root.replaceChildren();

    if (events.length === 0) {
      const p = document.createElement("p");
      p.className = "today-empty";
      p.textContent = "Sin entregas ni hitos próximos.";
      root.appendChild(p);
      return;
    }

    for (const ev of events) {
      const badgeInfo = eventBadgeInfo(ev.type);
      const dm = dayMonthShort(ev.date);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "today-delivery";
      btn.title = "Ver en Agenda";
      btn.innerHTML = `
        <span class="datebox"><strong>${dm.day}</strong><span>${dm.month}</span></span>
        <span class="today-delivery-main">
          <strong>${escHtml(ev.label)}</strong>
          <span>${ev.isCustom ? "Recordatorio propio" : ev.ongoing ? "En curso" : ""}</span>
        </span>
        <span class="badge ${badgeInfo.cls}">${badgeInfo.text}</span>`;

      btn.addEventListener("click", () => {
        const d = parseYMD(ev.date);
        ui.tab = "milestones";
        ui.calYear = d.getFullYear();
        ui.calMonth = d.getMonth();
        ui.calSelected = ev.date;
        syncTabs();
        renderAll();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
      root.appendChild(btn);
    }
  }

  function updateClockLabels(now) {
    const dow = now.getDay();
    const clockSub = document.getElementById("clock-subtitle");
    if (clockSub) clockSub.textContent = `${DAYS_ES[dow]} ${pad2(now.getDate())} ${MONTHS_ES[now.getMonth()]} · ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    const wsSub = document.getElementById("workspace-subtitle");
    if (wsSub && ui.tab === "today") {
      wsSub.textContent = `${DAYS_FULL[dow]}, ${formatFullDate(toYMD(now))} · ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    }
  }

  function renderTopBanner(now) {
    updateClockLabels(now);
    const wsSub = document.getElementById("workspace-subtitle");
    if (wsSub && ui.tab !== "today") wsSub.textContent = "";

    const upcoming = getUpcomingClasses(now, 4);
    const liveDotNav = document.getElementById("nav-live-dot");
    if (liveDotNav) liveDotNav.classList.toggle("hidden", !upcoming.some((c) => c.isLive));

    renderTodayHero(upcoming);
    renderTodayUpcoming(upcoming);
    renderTodayDeliveries(getUpcomingEvents(now, 4));
  }

  function countQuizHistory() {
    try {
      const raw = localStorage.getItem("daw2_tracker_quiz_v1");
      if (!raw) return 0;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed?.history) ? parsed.history.length : 0;
    } catch {
      return 0;
    }
  }

  function renderKPIs(allSessions) {
    const grid = document.getElementById("kpi-grid");
    if (!grid) return;
    grid.replaceChildren();

    const active = allSessions.filter((s) => !s.rec.skipped);
    const totalClasses = active.length;
    const doneClasses = active.filter((s) => s.rec.r && s.rec.p).length;

    const seenUnits = new Set();
    for (const s of active) {
      if (s.rec.unit) seenUnits.add(unitKey(s.subject, s.rec.unit));
    }
    for (const [k, u] of Object.entries(state.units || {})) {
      if ((u?.reviewCount || 0) > 0) seenUnits.add(k);
    }
    const totalUnits = seenUnits.size;
    const reviewedUnits = [...seenUnits].filter((k) => (state.units?.[k]?.reviewCount || 0) > 0).length;

    const testsDone = countQuizHistory();
    const upcomingEvents = getUpcomingEvents(new Date(), 0).length;

    const go = (tab, cfg = {}) => {
      ui.tab = tab;
      Object.assign(ui, cfg);
      syncTabs();
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
    };

    const stats = [
      {
        label: "Clases vistas",
        value: `${doneClasses} <small>/ ${totalClasses}</small>`,
        sub: "En el plan de estudio",
        icon: "video",
        tone: "accent",
        onClick: () => go("sessions", { subject: "ALL", unit: "ALL", term: "ALL", status: "ALL" }),
      },
      {
        label: "Unidades repasadas",
        value: `${reviewedUnits} <small>/ ${totalUnits}</small>`,
        sub: "Al menos un repaso",
        icon: "book",
        tone: "info",
        onClick: () => go("units", { unitsSubject: "ALL", unitsReviewFilter: "ALL" }),
      },
      {
        label: "Tests completados",
        value: String(testsDone),
        sub: "En el historial",
        icon: "target",
        tone: "success",
        onClick: () => go("quizzes"),
      },
      {
        label: "Próximas fechas",
        value: String(upcomingEvents),
        sub: "Entregas y exámenes",
        icon: "flag",
        tone: "warning",
        onClick: () => go("milestones"),
      },
    ];

    for (const item of stats) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "today-stat";
      card.innerHTML = `
        <span class="today-stat-label"><span class="glyph ${item.tone}">${iconSvg(item.icon, 16)}</span><span>${item.label}</span></span>
        <span class="today-stat-value">${item.value}</span>
        <span class="today-stat-sub">${item.sub}</span>`;
      card.addEventListener("click", item.onClick);
      grid.appendChild(card);
    }
  }

  function renderSubjectSelect(activeKey) {
    const sel = document.getElementById("subject-select");
    if (!sel) return;

    const newBySubj = {};
    for (const it of AUTO_DATA.items || []) {
      if (it.status === "detected" || it.status === "pending_redaction") {
        newBySubj[it.subject] = (newBySubj[it.subject] || 0) + 1;
      }
    }
    const totalNew = Object.values(newBySubj).reduce((a, b) => a + b, 0);

    sel.replaceChildren();
    const mkOpt = (key, label) => {
      const o = document.createElement("option");
      o.value = key;
      o.textContent = label;
      sel.appendChild(o);
    };
    mkOpt("ALL", `Todas las asignaturas${totalNew > 0 ? ` · ${totalNew} nuevos` : ""}`);
    for (const [key, subj] of Object.entries(DATA.subjects)) {
      const extra = newBySubj[key] ? ` · ${newBySubj[key]} nuevos` : "";
      mkOpt(key, `${subj.short} · ${subj.name}${extra}`);
    }
    sel.value = Object.hasOwn(DATA.subjects, activeKey) || activeKey === "ALL" ? activeKey : "ALL";
  }

  function renderChipStrip(containerId, activeKey, onPick) {
    const wrap = document.getElementById(containerId);
    wrap.replaceChildren();

    const newBySubj = {};
    if (containerId === "subject-chips") {
      for (const it of AUTO_DATA.items || []) {
        if (it.status === "detected" || it.status === "pending_redaction") {
          newBySubj[it.subject] = (newBySubj[it.subject] || 0) + 1;
        }
      }
    }

    const mkChip = (key, label, dotColor, newCount = 0) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "subj-chip" + (activeKey === key ? " active" : "");
      if (dotColor) {
        const dot = document.createElement("span");
        dot.className = "dot";
        dot.style.background = dotColor;
        btn.appendChild(dot);
      }
      btn.appendChild(document.createTextNode(label));
      if (newCount > 0) {
        const badge = document.createElement("span");
        badge.className = "chip-new-badge";
        badge.textContent = `${newCount} 🆕`;
        badge.title = `${newCount} vídeo(s) nuevo(s) en Prometeo`;
        btn.appendChild(badge);
      }
      btn.addEventListener("click", () => onPick(key));
      return btn;
    };

    const totalNew = Object.values(newBySubj).reduce((a, b) => a + b, 0);
    wrap.appendChild(mkChip("ALL", "Todas las asignaturas", null, totalNew));
    for (const [key, subj] of Object.entries(DATA.subjects)) {
      wrap.appendChild(mkChip(key, subj.short, subj.bar, newBySubj[key] || 0));
    }
  }

  function buildSessionRow(s) {
    const subj = DATA.subjects[s.subject];
    const { r, p, skipped, skipReason, unit } = s.rec;
    const isDone = r && p;

    const wrap = document.createElement("div");
    wrap.className = "session-row-wrap";
    const row = document.createElement("div");
    row.className = "session-row" + (isDone ? " is-done" : "") + (skipped ? " is-skipped" : "");
    row.style.borderLeftColor = subj.bar;

    // Col 1: Date & Time
    const dt = document.createElement("div");
    dt.className = "session-date";
    const st = document.createElement("strong");
    st.textContent = formatShortDate(s.date);
    const tm = document.createElement("span");
    tm.textContent = s.end ? `${s.start}–${s.end}` : s.start;
    dt.appendChild(st);
    dt.appendChild(tm);
    row.appendChild(dt);

    // Col 2: Subject tag + smart U5·C1 or #N pill
    const subBox = document.createElement("div");
    subBox.className = "session-subject";
    const tag = document.createElement("span");
    tag.className = "subj-tag";
    tag.style.background = subj.bg;
    tag.style.color = subj.fg;
    tag.style.border = `1px solid ${subj.bar}55`;
    tag.textContent = subj.name;
    tag.title = subj.full;
    subBox.appendChild(tag);

    if (s.seqNum) {
      const num = document.createElement("span");
      num.className = "sess-num";
      if (unit && s.unitSeq) {
        num.textContent = `${unitShort(unit)}·C${s.unitSeq}`;
        num.style.color = "#fcd34d";
        num.style.borderColor = "rgba(251, 191, 36, 0.4)";
        num.title = `Clase ${s.unitSeq} de ${unitLabel(unit)} (sesión global #${s.seqNum} de ${subj.name})`;
      } else {
        num.textContent = `#${s.seqNum}`;
        num.title = `Sesión nº ${s.seqNum} de ${subj.name}`;
      }
      subBox.appendChild(num);
    }
    if (s.isExtra) {
      const exTag = document.createElement("span");
      exTag.className = "sess-num";
      exTag.style.color = "#fbbf24";
      exTag.textContent = "Extra";
      subBox.appendChild(exTag);
    }

    // Inline Auto-Transcripción badge (linked by subject + date)
    const autoRec = AUTO_BY_SUBJ_DATE.get(`${s.subject}__${s.date}`);
    if (autoRec && !skipped) {
      if (autoRec.status === "done") {
        const needsSync = !r || (autoRec.unit && !unit) || (autoRec.docPath && !s.rec.doc);
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "sess-num auto-inline-pill" + (needsSync ? " is-apply" : " is-synced");
        pill.textContent = needsSync ? `🤖 Auto · Aplicar (${autoRec.unit || "MD"})` : "🤖 Auto ✓";
        pill.title = needsSync
          ? `Clase auto-transcrita (${autoRec.docPath}). Pulsa para marcarla como Redactada y asignar ${autoRec.unit || "su archivo"}.`
          : `Auto-transcrita y vinculada (${autoRec.docPath})`;
        pill.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (needsSync) {
            const patch = { r: true };
            if (autoRec.unit && !unit) patch.unit = autoRec.unit;
            if (autoRec.docPath) patch.doc = autoRec.docPath;
            updateRecord(s.id, patch);
            showToast(`✓ Marcada como redactada (${autoRec.docPath || autoRec.unit})`);
            renderAll();
          } else if (window.TRACKER_AUTO_UI) {
            window.TRACKER_AUTO_UI.openPanel();
          }
        });
        subBox.appendChild(pill);
      } else if (autoRec.status === "detected" || autoRec.status === "pending_redaction") {
        const pill = document.createElement("button");
        pill.type = "button";
        const isLocal = window.TRACKER_AUTO_UI && window.TRACKER_AUTO_UI.isLocalBridge();
        pill.className = "sess-num auto-inline-pill " + (autoRec.status === "detected" ? "is-new" : "is-pending");
        pill.textContent = isLocal
          ? "▶ Transcribir y redactar"
          : autoRec.status === "detected"
          ? "🆕 Vídeo subido"
          : "🤖 Pend. IA";
        pill.title = isLocal
          ? "Vídeo detectado en Prometeo — pulsa para extraer transcripción, redactar el .md y guardar en su unidad"
          : "Vídeo detectado en Prometeo — abre http://127.0.0.1:4173 para transcribirlo con 1 clic";
        pill.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (window.TRACKER_AUTO_UI) {
            if (window.TRACKER_AUTO_UI.isLocalBridge()) {
              pill.disabled = true;
              pill.textContent = "⏳ Transcribiendo...";
              window.TRACKER_AUTO_UI.transcribeSingleClass(autoRec.fileId, `${subj.short} ${s.date}`);
            } else {
              window.TRACKER_AUTO_UI.openPanel();
            }
          }
        });
        subBox.appendChild(pill);
      }
    }
    row.appendChild(subBox);

    // Col 3: Compact Unit Selector
    const uSel = document.createElement("select");
    uSel.className = "unit-select" + (unit ? " has-unit" : "");
    uSel.disabled = skipped;
    uSel.title = "Asignar unidad";
    const optEmpty = document.createElement("option");
    optEmpty.value = "";
    optEmpty.textContent = "— Unid.";
    uSel.appendChild(optEmpty);
    for (const uo of DATA.unitOptions) {
      const o = document.createElement("option");
      o.value = uo.id;
      o.textContent = uo.short;
      uSel.appendChild(o);
    }
    uSel.value = unit;
    uSel.addEventListener("change", () => {
      updateRecord(s.id, { unit: uSel.value });
      renderAll();
    });

    // Col 4: Reason dropdown (replaces quick note + skip button; stays visible & disables class when chosen)
    const reasonSel = document.createElement("select");
    reasonSel.className = "reason-select" + (skipped ? " has-reason" : "");
    reasonSel.title = skipped
      ? "Clase desactivada por motivo (selecciona '— Motivo' para reactivar)"
      : "Marcar motivo si no hubo clase / no se redacta";
    for (const opt of SKIP_REASONS) {
      const o = document.createElement("option");
      o.value = opt.value;
      o.textContent = opt.label;
      reasonSel.appendChild(o);
    }
    reasonSel.value = skipped ? (skipReason || "sin_clase") : "";
    reasonSel.addEventListener("change", () => {
      const val = reasonSel.value;
      updateRecord(s.id, { skipped: Boolean(val), skipReason: val });
      showToast(val ? `Clase desactivada · ${skipReasonLabel(val)}` : "Clase reactivada");
      renderAll();
    });

    // Col 5: 3 Phase Buttons
    const phases = document.createElement("div");
    phases.className = "phases";

    const mkPhase = (field, label, doneCls, active) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "phase-btn" + (active ? ` ${doneCls}` : "");
      b.textContent = (active ? "✓ " : "○ ") + label;
      b.disabled = skipped;
      b.addEventListener("click", () => {
        updateRecord(s.id, { [field]: !active });
        renderAll();
      });
      return b;
    };

    phases.appendChild(mkPhase("r", "Redactar", "done-r", r));
    phases.appendChild(mkPhase("p", "Repasar", "done-p", p));
    row.appendChild(phases);

    // Col 6: Tools
    const tools = document.createElement("div");
    tools.className = "row-tools";

    if (!skipped) {
      tools.appendChild(buildObsidianButton(s, false));
      const docInfo = resolveSessionDoc(s);
      if (docInfo.exists && /\.md$/i.test(docInfo.path) && window.TRACKER_SYNC_READER) {
        const hasSyncCls = Boolean(resolveSyncAudioPath(docInfo.path));
        const srBtn = document.createElement("button");
        srBtn.type = "button";
        srBtn.className = "icon-btn" + (hasSyncCls ? " audio-ready-btn" : "");
        srBtn.textContent = "📖";
        srBtn.title = hasSyncCls
          ? `Audio redacción de clase listo (Lectura sincronizada): ${docInfo.path}`
          : `Audio redacción de clase (generar lectura sincronizada): ${docInfo.path}`;
        srBtn.addEventListener("click", () => {
          window.TRACKER_SYNC_READER.open(
            docInfo.path,
            `${subj.short} · ${docInfo.path.split("/").pop().replace(/\.md$/i, "")}`
          );
        });
        tools.appendChild(srBtn);
      }
      if (docInfo.exists && /\.md$/i.test(docInfo.path) && window.TRACKER_AUTO_UI) {
        const lastSlash = docInfo.path.lastIndexOf("/");
        const mp3Base = docInfo.path.slice(lastSlash + 1).replace(/\.md$/i, ".mp3");
        const mp3InAudioDir = lastSlash !== -1 ? `${docInfo.path.slice(0, lastSlash)}/Audio/${mp3Base}` : `Audio/${mp3Base}`;
        const mp3Adjacent = docInfo.path.replace(/\.md$/i, ".mp3");
        const mp3Rel = KNOWN_FILES.has(mp3InAudioDir) ? mp3InAudioDir : (KNOWN_FILES.has(mp3Adjacent) ? mp3Adjacent : "");
        const hasMp3 = Boolean(mp3Rel);
        const isBridge = window.TRACKER_AUTO_UI.isLocalBridge();
        if (hasMp3) {
          const playBtn = document.createElement("button");
          playBtn.type = "button";
          playBtn.className = "icon-btn audio-ready-btn";
          playBtn.title = `Audio resumen de clase (${mp3Rel.split("/").pop()})`;
          playBtn.textContent = "🎧";
          playBtn.addEventListener("click", () => {
            window.TRACKER_AUTO_UI.openAudioPlayer(mp3Rel, `${subj.short} · Audio resumen · ${mp3Rel.split("/").pop()}`);
          });
          tools.appendChild(playBtn);
        } else if (isBridge) {
          const genBtn = document.createElement("button");
          genBtn.type = "button";
          genBtn.className = "icon-btn";
          genBtn.title = `Generar audio resumen de clase (6–8 min · Álvaro) para ${docInfo.path.split("/").pop()}`;
          genBtn.textContent = "🎙️";
          genBtn.addEventListener("click", () => {
            window.TRACKER_AUTO_UI.generateAudioForDoc(docInfo.path, `${subj.short} · ${docInfo.path.split("/").pop()}`);
          });
          tools.appendChild(genBtn);
        }
      }
    }

    if (autoRec && autoRec.driveUrl) {
      const vLink = document.createElement("a");
      vLink.className = "icon-btn";
      vLink.href = autoRec.driveUrl;
      vLink.target = "_blank";
      vLink.rel = "noopener noreferrer";
      vLink.title = "Abrir grabación en Google Drive";
      vLink.textContent = "▶";
      tools.appendChild(vLink);
    }

    if (s.meet) {
      const mLink = document.createElement("a");
      mLink.className = "icon-btn";
      mLink.href = s.meet;
      mLink.target = "_blank";
      mLink.rel = "noopener noreferrer";
      mLink.title = "Abrir Google Meet";
      mLink.textContent = "🎥";
      tools.appendChild(mLink);
    }

    if (s.isExtra) {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "icon-btn danger";
      delBtn.title = "Eliminar clase extra";
      delBtn.textContent = "🗑";
      delBtn.addEventListener("click", () => {
        state.extras = state.extras.filter((x) => x.id !== s.id);
        delete state.records[s.id];
        saveState();
        showToast("Clase extra eliminada");
        renderAll();
      });
      tools.appendChild(delBtn);
    }

    // Menú desplegable de opciones secundarias (unidad, motivo y herramientas)
    const extraId = `session-extra-${String(s.id).replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "icon-btn row-more-btn";
    moreBtn.title = "Más opciones";
    moreBtn.setAttribute("aria-label", "Más opciones");
    moreBtn.setAttribute("aria-expanded", "false");
    moreBtn.setAttribute("aria-controls", extraId);
    moreBtn.innerHTML = iconSvg("more", 16);
    row.appendChild(moreBtn);

    const extra = document.createElement("div");
    extra.id = extraId;
    extra.className = "session-row-extra hidden";

    const unitBox = document.createElement("label");
    unitBox.className = "session-extra-field";
    const unitLbl = document.createElement("span");
    unitLbl.textContent = "Unidad";
    unitBox.appendChild(unitLbl);
    unitBox.appendChild(uSel);
    extra.appendChild(unitBox);

    const reasonBox = document.createElement("label");
    reasonBox.className = "session-extra-field";
    const reasonLbl = document.createElement("span");
    reasonLbl.textContent = "Motivo";
    reasonBox.appendChild(reasonLbl);
    reasonBox.appendChild(reasonSel);
    extra.appendChild(reasonBox);

    if (tools.children.length > 0) {
      const toolsBox = document.createElement("div");
      toolsBox.className = "session-extra-field session-extra-tools";
      const toolsLbl = document.createElement("span");
      toolsLbl.textContent = "Acciones";
      toolsBox.appendChild(toolsLbl);
      toolsBox.appendChild(tools);
      extra.appendChild(toolsBox);
    }

    moreBtn.addEventListener("click", () => {
      const isOpen = !extra.classList.contains("hidden");
      extra.classList.toggle("hidden", isOpen);
      moreBtn.setAttribute("aria-expanded", String(!isOpen));
      moreBtn.classList.toggle("is-open", !isOpen);
    });

    wrap.appendChild(row);
    wrap.appendChild(extra);
    return wrap;
  }

  function countUnappliedAutoSessions(allSessions) {
    let n = 0;
    for (const s of allSessions) {
      if (s.rec.skipped) continue;
      const autoRec = AUTO_BY_SUBJ_DATE.get(`${s.subject}__${s.date}`);
      if (!autoRec || autoRec.status !== "done") continue;
      if (!s.rec.r || (autoRec.unit && !s.rec.unit) || (autoRec.docPath && !s.rec.doc)) n++;
    }
    return n;
  }

  function applyAutoTranscribedToSessions(allSessions, silent = false) {
    let applied = 0;
    for (const s of allSessions) {
      if (s.rec.skipped) continue;
      const autoRec = AUTO_BY_SUBJ_DATE.get(`${s.subject}__${s.date}`);
      if (!autoRec || autoRec.status !== "done" || !autoRec.docPath) continue;
      if (!KNOWN_FILES.has(autoRec.docPath)) continue;
      const needs = !s.rec.r || (autoRec.unit && !s.rec.unit) || (autoRec.docPath && !s.rec.doc);
      if (!needs) continue;
      const patch = { r: true };
      if (autoRec.unit && !s.rec.unit) patch.unit = autoRec.unit;
      if (autoRec.docPath && !s.rec.doc) patch.doc = autoRec.docPath;
      updateRecord(s.id, patch);
      applied++;
    }
    if (applied > 0 && !silent) renderAll();
    return applied;
  }

  // Full reconciliation of all DAW2 subjects directly from vault folders (FILES_INDEX.classNotes)
  function reconcileAllSessionsFromVault(allSessions, opts = {}) {
    const { resetSkipped = false, clearUnmatched = true, silent = false } = opts;
    const classNotesMap = FILES_INDEX.classNotes;
    if (!classNotesMap || typeof classNotesMap !== "object") {
      return { totalSessions: 0, matched: 0, unmatched: 0 };
    }

    // Preserve existing Repasar (p) flags by doc path and by session id
    const reviewedByDoc = new Map();
    const reviewedById = new Map();
    for (const s of allSessions) {
      if (s.rec?.p) {
        reviewedById.set(s.id, true);
        if (s.rec.doc) reviewedByDoc.set(s.rec.doc, true);
      }
    }

    const nowTs = Date.now();
    let totalSessions = 0;
    let matched = 0;
    let unmatched = 0;

    for (const [subjKey, notes] of Object.entries(classNotesMap)) {
      if (!Array.isArray(notes)) continue;
      const subjSessions = allSessions
        .filter((s) => s.subject === subjKey && (resetSkipped || !s.rec.skipped))
        .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));

      totalSessions += subjSessions.length;
      const assigned = new Map(); // sessionId -> note
      const usedPaths = new Set();
      const noteByPath = new Map(notes.map((n) => [n.path, n]));

      // Pass 1: use Prometeo done mapping when it covers all local notes 1-to-1 (avoids date-shift mismatches)
      const doneMatches = subjSessions.filter((s) => {
        const autoRec = AUTO_BY_SUBJ_DATE.get(`${subjKey}__${s.date}`);
        return autoRec && autoRec.status === "done" && autoRec.docPath && noteByPath.has(autoRec.docPath);
      });
      if (doneMatches.length === notes.length) {
        for (const s of doneMatches) {
          const autoRec = AUTO_BY_SUBJ_DATE.get(`${subjKey}__${s.date}`);
          if (!usedPaths.has(autoRec.docPath)) {
            assigned.set(s.id, noteByPath.get(autoRec.docPath));
            usedPaths.add(autoRec.docPath);
          }
        }
      }

      // Pass 2: exact date written inside the .md file
      for (const note of notes) {
        if (usedPaths.has(note.path) || !note.date) continue;
        const hit = subjSessions.find((s) => s.date === note.date && !assigned.has(s.id));
        if (hit) {
          assigned.set(hit.id, note);
          usedPaths.add(note.path);
        }
      }

      // Pass 3: chronological pairing of any remaining .md files ONLY onto sessions
      // that do NOT have a pending/detected un-redacted video in Prometeo
      const remainingNotes = notes.filter((n) => !usedPaths.has(n.path));
      const freeSessions = subjSessions.filter((s) => {
        if (assigned.has(s.id)) return false;
        const autoRec = AUTO_BY_SUBJ_DATE.get(`${subjKey}__${s.date}`);
        if (autoRec && (autoRec.status === "detected" || autoRec.status === "pending_redaction")) return false;
        return true;
      });
      for (let i = 0; i < Math.min(remainingNotes.length, freeSessions.length); i++) {
        assigned.set(freeSessions[i].id, remainingNotes[i]);
        usedPaths.add(remainingNotes[i].path);
      }

      for (const s of subjSessions) {
        const note = assigned.get(s.id);
        if (note) {
          const prev = getRecord(s.id);
          state.records[s.id] = {
            ...prev,
            r: true,
            p: Boolean(reviewedByDoc.get(note.path) || reviewedById.get(s.id)),
            unit: note.unit,
            doc: note.path,
            skipped: false,
            skipReason: "",
            _ts: nowTs,
          };
          matched++;
        } else {
          unmatched++;
          if (clearUnmatched) {
            const prev = getRecord(s.id);
            state.records[s.id] = {
              ...prev,
              r: false,
              p: Boolean(reviewedById.get(s.id)),
              unit: "",
              doc: "",
              skipped: false,
              skipReason: "",
              _ts: nowTs,
            };
          }
        }
      }
    }

    saveState();
    if (!silent) renderAll();
    return { totalSessions, matched, unmatched };
  }

  // Render sessions grouped by Week OR by Unit
  function renderSessions(allSessions) {
    const filtered = getFilteredSessions(allSessions);
    document.getElementById("visible-count").textContent =
      `${filtered.length} ${filtered.length === 1 ? "clase visible" : "clases visibles"}`;

    const applyAutoBtn = document.getElementById("btn-apply-auto-sessions");
    if (applyAutoBtn) {
      const unapplied = countUnappliedAutoSessions(allSessions);
      if (unapplied > 0) {
        applyAutoBtn.style.display = "";
        applyAutoBtn.textContent = `🤖 Aplicar ${unapplied} auto-redactada${unapplied === 1 ? "" : "s"}`;
      } else {
        applyAutoBtn.style.display = "none";
      }
    }

    const container = document.getElementById("sessions-container");
    container.replaceChildren();

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "No hay clases que coincidan con los filtros actuales.";
      container.appendChild(empty);
      return;
    }

    const groups = [];
    const map = new Map();
    for (const s of filtered) {
      const mon = getMondayYMD(s.date);
      if (!map.has(mon)) map.set(mon, []);
      map.get(mon).push(s);
    }
    for (const [monYMD, items] of map.entries()) {
      const friD = parseYMD(monYMD);
      friD.setDate(friD.getDate() + 4);
      groups.push({
        key: `week_${monYMD}`,
        title: `Semana ${formatFullDate(monYMD)} – ${formatFullDate(toYMD(friD))}`,
        badge: items[0].term,
        items,
      });
    }

    for (const g of groups) {
      const grp = document.createElement("div");
      grp.className = "week-group";

      if (!ui.completedExpanded) ui.completedExpanded = new Set();
      const allCompleted = g.items.length > 0 && g.items.every((x) => x.rec.r && x.rec.p);
      const isCollapsed = ui.collapsedGroups.has(g.key) || (allCompleted && !ui.completedExpanded.has(g.key));

      const head = document.createElement("div");
      head.className = "week-header";

      const leftWrap = document.createElement("div");
      const title = document.createElement("div");
      title.className = "week-title";
      const arrow = document.createElement("span");
      arrow.textContent = isCollapsed ? "▸" : "▾";
      title.appendChild(arrow);
      title.appendChild(document.createTextNode(g.title));

      const pill = document.createElement("span");
      pill.className = "term-pill";
      pill.textContent = g.badge;
      title.appendChild(pill);
      leftWrap.appendChild(title);
      head.appendChild(leftWrap);

      const doneInGrp = g.items.filter((x) => x.rec.r && x.rec.p).length;
      const stats = document.createElement("span");
      stats.className = "week-stats";
      stats.textContent = `${doneInGrp}/${g.items.length} completas`;
      head.appendChild(stats);

      head.addEventListener("click", () => {
        if (allCompleted) {
          if (ui.completedExpanded.has(g.key)) {
            ui.completedExpanded.delete(g.key);
            ui.collapsedGroups.add(g.key);
          } else {
            ui.completedExpanded.add(g.key);
            ui.collapsedGroups.delete(g.key);
          }
        } else if (ui.collapsedGroups.has(g.key)) {
          ui.collapsedGroups.delete(g.key);
        } else {
          ui.collapsedGroups.add(g.key);
        }
        renderSessions(allSessions);
      });
      grp.appendChild(head);

      if (!isCollapsed) {
        const listEl = document.createElement("div");
        listEl.className = "session-list";
        for (const s of g.items) {
          listEl.appendChild(buildSessionRow(s));
        }
        grp.appendChild(listEl);
      }
      container.appendChild(grp);
    }
  }

  // Render TAB 2: Units & Closure Checklist
  function renderUnitsSubjectSelect(activeKey) {
    const sel = document.getElementById("units-subject-select");
    if (!sel) return;
    if (sel.options.length === 0) {
      const add = (val, label) => {
        const o = document.createElement("option");
        o.value = val;
        o.textContent = label;
        sel.appendChild(o);
      };
      add("ALL", "Todas las asignaturas");
      for (const [key, subj] of Object.entries(DATA.subjects)) add(key, subj.name);
    }
    sel.value = activeKey === "ALL" || DATA.subjects[activeKey] ? activeKey : "ALL";
  }

  function renderUnits(allSessions) {
    renderUnitsSubjectSelect(ui.unitsSubject);

    document.querySelectorAll("#units-review-filter [data-ufilter]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.ufilter === ui.unitsReviewFilter);
    });

    const grid = document.getElementById("units-grid");
    grid.replaceChildren();

    const active = allSessions.filter((s) => !s.rec.skipped);

    // Collect every (subject, unitId) pair from tagged sessions, manually created cards, AND real folders on disk
    const pairMap = new Map();
    for (const s of active) {
      if (!s.rec.unit) continue;
      const k = unitKey(s.subject, s.rec.unit);
      if (!pairMap.has(k)) pairMap.set(k, { subject: s.subject, unitId: s.rec.unit, sessions: [] });
      pairMap.get(k).sessions.push(s);
    }
    for (const k of [...Object.keys(state.units), ...DISK_UNIT_KEYS]) {
      const [subject, unitId] = k.split("__");
      if (!DATA.subjects[subject] || !unitId) continue;
      if (!pairMap.has(k)) pairMap.set(k, { subject, unitId, sessions: [] });
    }

    let entries = Array.from(pairMap.values());
    if (ui.unitsSubject !== "ALL") {
      entries = entries.filter((e) => e.subject === ui.unitsSubject);
    }

    // Update mastery stats before applying review filter
    const totalUnits = entries.length;
    const counts = entries.map((e) => getUnitMeta(e.subject, e.unitId).reviewCount);
    const masteredUnits = counts.filter((c) => c === MASTERY_MAX).length;
    const inProgUnits = counts.filter((c) => c > 0 && c < MASTERY_MAX).length;
    const avgMastery = totalUnits
      ? Math.round(counts.reduce((acc, c) => acc + MASTERY_LEVELS[c].pct, 0) / totalUnits)
      : 0;
    document.getElementById("units-review-stats").textContent =
      `Dominio medio: ${avgMastery}% · ★ ${masteredUnits}/${totalUnits} dominadas · ${inProgUnits} en repaso`;

    if (ui.unitsReviewFilter === "NONE") {
      entries = entries.filter((e) => getUnitMeta(e.subject, e.unitId).reviewCount === 0);
    } else if (ui.unitsReviewFilter === "IN_PROGRESS") {
      entries = entries.filter((e) => {
        const c = getUnitMeta(e.subject, e.unitId).reviewCount;
        return c > 0 && c < MASTERY_MAX;
      });
    } else if (ui.unitsReviewFilter === "MASTERED") {
      entries = entries.filter((e) => getUnitMeta(e.subject, e.unitId).reviewCount === MASTERY_MAX);
    }

    // Sort by subject order, then unit order (U1..U10, PROY, REP)
    const subjOrder = Object.keys(DATA.subjects);
    entries.sort((a, b) => {
      const ds = subjOrder.indexOf(a.subject) - subjOrder.indexOf(b.subject);
      if (ds !== 0) return ds;
      return unitOrderIndex(a.unitId) - unitOrderIndex(b.unitId);
    });

    if (entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.style.gridColumn = "1 / -1";
      empty.textContent = ui.unitsReviewFilter !== "ALL"
        ? "No hay unidades en este nivel de repaso."
        : "Todavía no hay unidades aquí. Etiqueta clases en «Clases y Pendientes» o pulsa «+ Añadir unidad».";
      grid.appendChild(empty);
      return;
    }

    if (!ui.unitExpanded) ui.unitExpanded = new Set();
    if (!ui.unitsOpenGroups) ui.unitsOpenGroups = new Set();
    const unitGroups = new Map();
    const forceGroupsOpen = ui.unitsSubject !== "ALL" || ui.unitsReviewFilter !== "ALL";
    for (const entry of entries) {
      if (unitGroups.has(entry.subject)) continue;
      const sObj = DATA.subjects[entry.subject];
      const groupItems = entries.filter((e) => e.subject === entry.subject);
      const groupDetails = document.createElement("details");
      groupDetails.className = "units-group";
      groupDetails.open = forceGroupsOpen || ui.unitsOpenGroups.has(entry.subject);
      groupDetails.addEventListener("toggle", () => {
        if (groupDetails.open) ui.unitsOpenGroups.add(entry.subject);
        else ui.unitsOpenGroups.delete(entry.subject);
      });
      const summary = document.createElement("summary");
      summary.className = "units-group-head";
      const avgGroup = Math.round(
        groupItems.reduce((acc, e) => acc + MASTERY_LEVELS[getUnitMeta(e.subject, e.unitId).reviewCount].pct, 0) / groupItems.length
      );
      summary.innerHTML = `<span class="units-group-title"><span class="progress-subject-dot" style="background:${sObj.bar}"></span><strong>${escHtml(sObj.name)}</strong></span><span class="units-group-meta">${groupItems.length} ${groupItems.length === 1 ? "unidad" : "unidades"} · ${avgGroup}% dominio</span>`;
      groupDetails.appendChild(summary);
      const innerGrid = document.createElement("div");
      innerGrid.className = "units-grid";
      groupDetails.appendChild(innerGrid);
      grid.appendChild(groupDetails);
      unitGroups.set(entry.subject, innerGrid);
    }

    for (const item of entries) {
      const subj = DATA.subjects[item.subject];
      const meta = getUnitMeta(item.subject, item.unitId);
      const rc = meta.reviewCount;
      const mInfo = MASTERY_LEVELS[rc];
      const isDiskUnit = DISK_UNIT_KEYS.has(unitKey(item.subject, item.unitId));
      const n = item.sessions.length;
      const rDone = item.sessions.filter((s) => s.rec.r).length;
      const pDone = item.sessions.filter((s) => s.rec.p).length;

      const unitUiKey = unitKey(item.subject, item.unitId);
      const isUnitExpanded = ui.unitExpanded.has(unitUiKey);
      const card = document.createElement("div");
      card.className = "unit-card" + (rc === MASTERY_MAX ? " is-closed is-mastered" : "") + (isUnitExpanded ? " is-expanded" : "");
      card.style.borderLeftColor = subj.bar;

      // Top row: badges + mastery badge
      const top = document.createElement("div");
      top.className = "unit-card-top";
      const badges = document.createElement("div");
      badges.className = "unit-card-badges";

      const isPresUnit = (subj.presentationUnits || []).includes(item.unitId);

      const uBadge = document.createElement("span");
      uBadge.className = "unit-badge";
      uBadge.textContent = isPresUnit ? `${unitLabel(item.unitId)} · Presentación` : unitLabel(item.unitId);
      badges.appendChild(uBadge);

      const sBadge = document.createElement("span");
      sBadge.className = "subj-tag";
      sBadge.style.background = subj.bg;
      sBadge.style.color = subj.fg;
      sBadge.style.border = `1px solid ${subj.bar}55`;
      sBadge.textContent = subj.name;
      badges.appendChild(sBadge);
      top.appendChild(badges);

      const stBadge = document.createElement("span");
      stBadge.className = "unit-status-badge" + (rc === MASTERY_MAX ? " closed" : "");
      if (isPresUnit && rc === 0) {
        stBadge.textContent = "Presentación · Sin docs";
      } else {
        if (rc > 0 && rc < MASTERY_MAX) {
          stBadge.style.color = mInfo.color;
          stBadge.style.borderColor = `${mInfo.color}66`;
        }
        stBadge.textContent = rc === 0 ? "0/10" : mInfo.short;
      }
      const topRight = document.createElement("div");
      topRight.className = "unit-card-top-right";
      topRight.appendChild(stBadge);

      const expandBtn = document.createElement("button");
      expandBtn.type = "button";
      expandBtn.className = "unit-expand-btn";
      expandBtn.setAttribute("aria-expanded", String(isUnitExpanded));
      expandBtn.title = isUnitExpanded ? "Ocultar detalle" : "Ver detalle";
      expandBtn.setAttribute("aria-label", expandBtn.title);
      expandBtn.textContent = isUnitExpanded ? "▾" : "▸";
      expandBtn.addEventListener("click", () => {
        const open = !card.classList.contains("is-expanded");
        card.classList.toggle("is-expanded", open);
        if (open) ui.unitExpanded.add(unitUiKey);
        else ui.unitExpanded.delete(unitUiKey);
        expandBtn.setAttribute("aria-expanded", String(open));
        expandBtn.title = open ? "Ocultar detalle" : "Ver detalle";
        expandBtn.setAttribute("aria-label", expandBtn.title);
        expandBtn.textContent = open ? "▾" : "▸";
      });
      topRight.appendChild(expandBtn);
      top.appendChild(topRight);
      card.appendChild(top);

      // Editable unit title
      const titleInput = document.createElement("input");
      titleInput.type = "text";
      titleInput.className = "unit-title-input";
      titleInput.value = meta.title;
      titleInput.placeholder = isPresUnit
        ? "Presentación del módulo (no requiere documentos)"
        : "Nombre de la unidad (ej. Sesiones, Cookies y ElectroLatino)...";
      titleInput.addEventListener("change", () => {
        updateUnitMeta(item.subject, item.unitId, { title: titleInput.value.trim() });
      });
      card.appendChild(titleInput);

      // Nivel de repaso 0–10 con botones − / +
      const mBox = document.createElement("div");
      mBox.className = "unit-mastery-box";

      const mHead = document.createElement("div");
      mHead.className = "unit-mastery-head";
      const mLbl = document.createElement("span");
      mLbl.style.color = mInfo.color;
      mLbl.textContent = mInfo.label;
      const mDate = document.createElement("span");
      mDate.className = "unit-review-date";
      mDate.textContent = rc > 0 && meta.repasadaAt ? `Últ. ${formatShortDate(meta.repasadaAt)}` : "Nivel 0–10";
      mHead.appendChild(mLbl);
      mHead.appendChild(mDate);
      mBox.appendChild(mHead);

      const stepper = document.createElement("div");
      stepper.className = "unit-mastery-stepper";

      const minusBtn = document.createElement("button");
      minusBtn.type = "button";
      minusBtn.className = "mastery-step-btn";
      minusBtn.textContent = "−";
      minusBtn.title = "Bajar nivel de repaso";
      minusBtn.setAttribute("aria-label", "Bajar nivel de repaso");
      minusBtn.disabled = rc <= 0;

      const valueEl = document.createElement("span");
      valueEl.className = "mastery-step-value";
      valueEl.textContent = `${rc}/10`;

      const plusBtn = document.createElement("button");
      plusBtn.type = "button";
      plusBtn.className = "mastery-step-btn";
      plusBtn.textContent = "+";
      plusBtn.title = "Subir nivel de repaso";
      plusBtn.setAttribute("aria-label", "Subir nivel de repaso");
      plusBtn.disabled = rc >= MASTERY_MAX;

      const setReviewCount = (next) => {
        const clamped = Math.max(0, Math.min(MASTERY_MAX, next));
        updateUnitMeta(item.subject, item.unitId, {
          reviewCount: clamped,
          repasadaAt: clamped > 0 ? toYMD(new Date()) : "",
        });
        showToast(`${subj.short} · ${unitLabel(item.unitId)}: ${MASTERY_LEVELS[clamped].label} (${MASTERY_LEVELS[clamped].pct}%)`);
        renderAll();
      };
      minusBtn.addEventListener("click", () => setReviewCount(rc - 1));
      plusBtn.addEventListener("click", () => setReviewCount(rc + 1));

      stepper.appendChild(minusBtn);
      stepper.appendChild(valueEl);
      stepper.appendChild(plusBtn);
      mBox.appendChild(stepper);

      // Mastery progress bar
      const mTrack = document.createElement("div");
      mTrack.className = "bar-track";
      const mFill = document.createElement("div");
      mFill.className = "bar-fill";
      mFill.style.width = `${mInfo.pct}%`;
      mFill.style.background = mInfo.color;
      mTrack.appendChild(mFill);
      mBox.appendChild(mTrack);

      card.appendChild(mBox);

      // Class progress summary
      const metaLine = document.createElement("div");
      metaLine.className = "unit-meta-line";
      metaLine.style.marginTop = "10px";
      const leftStat = document.createElement("span");
      leftStat.textContent = `${n} ${n === 1 ? "clase vinculada" : "clases vinculadas"}`;
      const rightStat = document.createElement("span");
      rightStat.textContent = `Red:${rDone}/${n} · Rep:${pDone}/${n}`;
      metaLine.appendChild(leftStat);
      metaLine.appendChild(rightStat);
      card.appendChild(metaLine);

      const pct = n ? Math.round(((rDone + pDone) / (n * 2)) * 100) : mInfo.pct;

      // Direct Obsidian links for Unit Temario, Official Prometeo PDF, Unit Quiz, Índice K & Interactive Workbook
      const uFolderKey = subj.folder ? `${subj.folder}/${item.unitId}` : "";
      const uDocs = (FILES_INDEX.unitDocs && FILES_INDEX.unitDocs[uFolderKey]) || {};
      const qCounts = window.TRACKER_QUIZ ? window.TRACKER_QUIZ.countForUnit(item.subject, item.unitId) : { total: 0 };
      const actCount = window.TRACKER_ACTIVITIES_APP ? window.TRACKER_ACTIVITIES_APP.countForUnit(item.subject, item.unitId) : 0;
      const isBridgeLocal = Boolean(window.TRACKER_AUTO_UI && window.TRACKER_AUTO_UI.isLocalBridge());
      const unitCons = window.TRACKER_QUIZ && /^U\d+$/i.test(item.unitId) && !isPresUnit
        ? window.TRACKER_QUIZ.getUnitConsolidation(item.subject, item.unitId)
        : null;
      const canGenUnitQuiz = Boolean(!isPresUnit && /^U\d+$/i.test(item.unitId) && item.subject !== "master" && (n > 0 || uDocs.temario));

      if (uDocs.temario || uDocs.pdf || qCounts.total > 0 || actCount > 0 || canGenUnitQuiz || (unitCons && unitCons.indexK !== null)) {
        const docActions = [];
        const addDocAction = (el, primary = false) => docActions.push({ el, primary });

        if (unitCons && unitCons.indexK !== null) {
          const kBtn = document.createElement("button");
          kBtn.type = "button";
          kBtn.className = "unit-doc-link";
          kBtn.style.color = unitCons.level.color;
          kBtn.style.borderColor = `${unitCons.level.color}55`;
          kBtn.title = `Índice K: ${unitCons.indexK}/100 · Nivel: ${unitCons.level.label} · Confianza: ${unitCons.confidence.label}\nClic para ver evolución y recomendaciones`;
          kBtn.textContent = `K ${unitCons.indexK} · ${unitCons.level.label}`;
          kBtn.addEventListener("click", () => window.TRACKER_QUIZ.openConsolidationView(item.subject));
          addDocAction(kBtn, false);
        }
        if (uDocs.temario) {
          const tLink = document.createElement("a");
          tLink.className = "unit-doc-link";
          tLink.href = obsidianOpenUrl(uDocs.temario);
          tLink.title = `Abrir temario en Obsidian: ${uDocs.temario}`;
          tLink.textContent = "Abrir Temario";
          addDocAction(tLink, true);

          if (window.TRACKER_SYNC_READER) {
            const hasUnitSync = Boolean(uDocs.unitAudioSync || resolveSyncAudioPath(uDocs.temario));
            const srUnitBtn = document.createElement("button");
            srUnitBtn.type = "button";
            srUnitBtn.className = "unit-doc-link is-sync";
            srUnitBtn.title = hasUnitSync
              ? `Audio redacción de unidad listo (lectura sincronizada palabra por palabra): ${uDocs.temario}`
              : `Generar y abrir audio redacción de unidad (lectura sincronizada): ${uDocs.temario}`;
            srUnitBtn.textContent = hasUnitSync ? "Audio redacción ✓" : "Audio redacción";
            srUnitBtn.addEventListener("click", () => {
              window.TRACKER_SYNC_READER.open(uDocs.temario, `${subj.name} · ${item.unitId} (Temario)`);
            });
            addDocAction(srUnitBtn, false);
          }

          if (window.TRACKER_AUTO_UI) {
            if (uDocs.unitAudioResumen) {
              const resUnitBtn = document.createElement("button");
              resUnitBtn.type = "button";
              resUnitBtn.className = "unit-doc-link is-temario";
              resUnitBtn.title = `Escuchar audio resumen de unidad: ${uDocs.unitAudioResumen}`;
              resUnitBtn.textContent = "Audio resumen";
              resUnitBtn.addEventListener("click", () => {
                window.TRACKER_AUTO_UI.openAudioPlayer(uDocs.unitAudioResumen, `${subj.name} · ${item.unitId} (Audio resumen)`);
              });
              addDocAction(resUnitBtn, false);
            } else if (window.TRACKER_AUTO_UI.isLocalBridge()) {
              const genResBtn = document.createElement("button");
              genResBtn.type = "button";
              genResBtn.className = "unit-doc-link";
              genResBtn.title = `Generar audio resumen (podcast explicativo) para la unidad ${item.unitId}`;
              genResBtn.textContent = "Generar resumen";
              genResBtn.addEventListener("click", () => {
                window.TRACKER_AUTO_UI.generateAudioForDoc(uDocs.temario, `${subj.name} · ${item.unitId} (Audio resumen)`);
              });
              addDocAction(genResBtn, false);
            }
          }
        }
        if (uDocs.pdf) {
          const pLink = document.createElement("a");
          pLink.className = "unit-doc-link is-pdf";
          pLink.href = obsidianOpenUrl(uDocs.pdf);
          pLink.title = `Abrir PDF en Obsidian: ${uDocs.pdf}`;
          pLink.textContent = "PDF Prometeo";
          addDocAction(pLink, false);
        }
        if (qCounts.total > 0) {
          const qBtn = document.createElement("button");
          qBtn.type = "button";
          qBtn.className = "unit-doc-link is-quiz";
          const prefN = qCounts.daw2 > 0 ? qCounts.daw2 : qCounts.total;
          qBtn.title = `Lanzar test de ${subj.short} ${item.unitId} (${qCounts.daw2} tuyas · ${qCounts.exalumno} exalumno)`;
          qBtn.textContent = `Test (${prefN})`;
          qBtn.addEventListener("click", () => window.TRACKER_QUIZ.launchUnitTest(item.subject, item.unitId));
          addDocAction(qBtn, true);
        }
        if (canGenUnitQuiz && window.TRACKER_QUIZ?.generateAndLaunchQuiz) {
          const aiBtn = document.createElement("button");
          aiBtn.type = "button";
          aiBtn.className = "unit-doc-link is-quiz";
          const dynLbl = window.TRACKER_QUIZ.getQuizActionLabel("unit", item.subject, item.unitId);
          aiBtn.textContent = `✨ ${dynLbl}`;
          aiBtn.title = "Generar cuestionario nuevo de 30 preguntas con Gemini a partir de tus apuntes y temario";
          aiBtn.addEventListener("click", () => window.TRACKER_QUIZ.generateAndLaunchQuiz({
            scope: "unit",
            subject: item.subject,
            unit: item.unitId,
            mode: "exam",
          }));
          addDocAction(aiBtn, false);
        }
        if (actCount > 0) {
          const aBtn = document.createElement("button");
          aBtn.type = "button";
          aBtn.className = "unit-doc-link is-act";
          aBtn.title = `Abrir workbook interactivo de ${subj.short} ${item.unitId} (${actCount} actividades)`;
          aBtn.textContent = `Práctica (${actCount})`;
          aBtn.addEventListener("click", () => window.TRACKER_ACTIVITIES_APP.launchUnitPack(item.subject, item.unitId));
          addDocAction(aBtn, true);
        }

        if (docActions.length > 0) {
          let primaryActions = docActions.filter((a) => a.primary).slice(0, 3);
          if (primaryActions.length === 0) primaryActions = docActions.slice(0, Math.min(2, docActions.length));
          const restActions = docActions.filter((a) => !primaryActions.includes(a));

          const docsWrap = document.createElement("div");
          docsWrap.className = "unit-docs-wrap";
          const docsRow = document.createElement("div");
          docsRow.className = "unit-docs-row";
          primaryActions.forEach((a) => docsRow.appendChild(a.el));
          docsWrap.appendChild(docsRow);

          if (restActions.length > 0) {
            const more = document.createElement("details");
            more.className = "unit-more";
            const sum = document.createElement("summary");
            sum.textContent = `Más acciones (${restActions.length})`;
            more.appendChild(sum);
            const moreRow = document.createElement("div");
            moreRow.className = "unit-docs-row unit-more-row";
            restActions.forEach((a) => moreRow.appendChild(a.el));
            more.appendChild(moreRow);
            docsWrap.appendChild(more);
          }
          card.appendChild(docsWrap);
        }
      }

      // 4 Closure Checklist buttons (visible en escritorio, plegable en móvil)
      const closureKey = `${item.subject}__${item.unitId}`;
      if (!ui.unitClosureOpen) ui.unitClosureOpen = new Set();
      const doneClosure = CLOSURE_ITEMS.filter((ci) => meta[ci.key]).length;
      const closureDetails = document.createElement("details");
      closureDetails.className = "unit-closure";
      closureDetails.open = !window.matchMedia("(max-width: 680px)").matches || ui.unitClosureOpen.has(closureKey);
      closureDetails.addEventListener("toggle", () => {
        if (closureDetails.open) ui.unitClosureOpen.add(closureKey);
        else ui.unitClosureOpen.delete(closureKey);
      });
      const closureSummary = document.createElement("summary");
      closureSummary.textContent = `Checklist de cierre (${doneClosure}/${CLOSURE_ITEMS.length})`;
      closureDetails.appendChild(closureSummary);

      const clGrid = document.createElement("div");
      clGrid.className = "closure-grid";
      for (const ci of CLOSURE_ITEMS) {
        const cb = document.createElement("button");
        cb.type = "button";
        cb.className = "closure-btn" + (meta[ci.key] ? " checked" : "");
        const sp1 = document.createElement("span");
        sp1.textContent = ci.label;
        const sp2 = document.createElement("span");
        sp2.textContent = meta[ci.key] ? "✓" : "○";
        cb.appendChild(sp1);
        cb.appendChild(sp2);
        cb.addEventListener("click", () => {
          updateUnitMeta(item.subject, item.unitId, { [ci.key]: !meta[ci.key] });
          renderAll();
        });
        clGrid.appendChild(cb);
      }
      closureDetails.appendChild(clGrid);
      card.appendChild(closureDetails);

      // Footer actions
      const foot = document.createElement("div");
      foot.className = "unit-card-footer";

      if (n === 0 && !isDiskUnit) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn btn-sm btn-ghost";
        delBtn.textContent = "🗑 Quitar ficha";
        delBtn.addEventListener("click", () => {
          delete state.units[unitKey(item.subject, item.unitId)];
          saveState();
          showToast("Ficha de unidad eliminada");
          renderAll();
        });
        foot.appendChild(delBtn);
      } else {
        const info = document.createElement("span");
        info.style.fontSize = "0.78rem";
        info.style.color = "#94a3b8";
        info.textContent = n > 0 ? `${pct}% progreso de clases` : "Detectada en DAW2";
        foot.appendChild(info);
      }

      const jumpBtn = document.createElement("button");
      jumpBtn.type = "button";
      jumpBtn.className = "btn btn-sm btn-primary";
      jumpBtn.textContent = "Ver clases →";
      jumpBtn.addEventListener("click", () => {
        ui.tab = "sessions";
        ui.subject = item.subject;
        ui.unit = item.unitId;
        ui.term = "ALL";
        ui.status = "ALL";
        ui.search = "";
        const searchEl = document.getElementById("search-input");
        if (searchEl) searchEl.value = "";
        syncTabs();
        renderAll();
      });
      foot.appendChild(jumpBtn);
      card.appendChild(foot);

      unitGroups.get(item.subject)?.appendChild(card);
    }
  }

  // Render Weekly Activity Stats (inside Tab 3)
  function renderWeeklyStats(allSessions) {
    const card = document.getElementById("weekly-stats-card");
    card.replaceChildren();

    const active = allSessions.filter((s) => !s.rec.skipped);
    const byWeek = new Map();
    for (const s of active) {
      const mon = getMondayYMD(s.date);
      if (!byWeek.has(mon)) byWeek.set(mon, { total: 0, r: 0, done: 0 });
      const w = byWeek.get(mon);
      w.total++;
      if (s.rec.r) w.r++;
      if (s.rec.r && s.rec.p) w.done++;
    }

    const weeks = Array.from(byWeek.entries()).sort((a, b) => a[0].localeCompare(b[0])).slice(-12);
    const totalW = weeks.length;
    const completedWeeks = weeks.filter(([, w]) => w.total > 0 && w.done === w.total).length;
    const avgPct = totalW
      ? Math.round(weeks.reduce((acc, [, w]) => acc + (w.done / Math.max(1, w.total)) * 100, 0) / totalW)
      : 0;

    const head = document.createElement("div");
    head.className = "weekly-stats-head";
    const h3 = document.createElement("h3");
    h3.textContent = "📈 Ritmo Semanal (últimas 12 semanas)";
    const meta = document.createElement("span");
    meta.className = "weekly-stats-meta";
    meta.textContent = `Media completado: ${avgPct}% · Semanas al 100%: ${completedWeeks}/${totalW} · Verde=2/2 · Morado=Redactadas`;
    head.appendChild(h3);
    head.appendChild(meta);
    card.appendChild(head);

    const bars = document.createElement("div");
    bars.className = "week-bars";
    for (const [monYMD, w] of weeks) {
      const col = document.createElement("div");
      col.className = "wbar-col";
      col.title = `Semana ${formatFullDate(monYMD)}: ${w.done}/${w.total} completas · ${w.r}/${w.total} redactadas`;

      const val = document.createElement("span");
      val.className = "wbar-val";
      val.textContent = `${w.done}/${w.total}`;
      col.appendChild(val);

      const track = document.createElement("div");
      track.className = "wbar-track";
      const donePct = w.total ? (w.done / w.total) * 100 : 0;
      const rOnlyPct = w.total ? Math.max(0, ((w.r - w.done) / w.total) * 100) : 0;

      if (rOnlyPct > 0) {
        const fR = document.createElement("div");
        fR.className = "wbar-fill-r";
        fR.style.height = `${rOnlyPct}%`;
        track.appendChild(fR);
      }
      if (donePct > 0) {
        const fD = document.createElement("div");
        fD.className = "wbar-fill-done";
        fD.style.height = `${donePct}%`;
        track.appendChild(fD);
      }
      col.appendChild(track);

      const d = parseYMD(monYMD);
      const lbl = document.createElement("span");
      lbl.className = "wbar-lbl";
      lbl.textContent = `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
      col.appendChild(lbl);

      bars.appendChild(col);
    }
    card.appendChild(bars);
  }

  // Render TAB 3: Progreso simplificado (3 métricas + resumen por asignatura)
  function renderSubjects(allSessions) {
    const statsRoot = document.getElementById("weekly-stats-card");
    const grid = document.getElementById("subjects-grid");

    const active = allSessions.filter((s) => !s.rec.skipped);
    const totalClasses = active.length;
    const doneClasses = active.filter((s) => s.rec.r && s.rec.p).length;

    const seenUnits = new Set();
    for (const s of active) {
      if (s.rec.unit) seenUnits.add(unitKey(s.subject, s.rec.unit));
    }
    for (const [k, u] of Object.entries(state.units || {})) {
      if ((u?.reviewCount || 0) > 0) seenUnits.add(k);
    }
    const totalUnits = seenUnits.size;
    const reviewedUnits = [...seenUnits].filter((k) => (state.units?.[k]?.reviewCount || 0) > 0).length;
    const testsDone = countQuizHistory();

    if (statsRoot) {
      statsRoot.className = "progress-stats-grid";
      statsRoot.replaceChildren();
      const stats = [
        { label: "Clases vistas", value: `${doneClasses} <small>/ ${totalClasses}</small>`, sub: "En el plan de estudio", icon: "video", tone: "accent" },
        { label: "Unidades repasadas", value: `${reviewedUnits} <small>/ ${totalUnits}</small>`, sub: "Al menos un repaso", icon: "book", tone: "info" },
        { label: "Tests completados", value: String(testsDone), sub: "En el historial", icon: "target", tone: "success" },
      ];
      for (const item of stats) {
        const card = document.createElement("div");
        card.className = "today-stat is-static";
        card.innerHTML = `
          <span class="today-stat-label"><span class="glyph ${item.tone}">${iconSvg(item.icon, 16)}</span><span>${item.label}</span></span>
          <span class="today-stat-value">${item.value}</span>
          <span class="today-stat-sub">${item.sub}</span>`;
        statsRoot.appendChild(card);
      }
    }

    grid.className = "progress-summary-panel";
    grid.replaceChildren();
    const head = document.createElement("div");
    head.className = "progress-summary-head";
    head.innerHTML = "<h2>Resumen por asignatura</h2>";
    grid.appendChild(head);

    const listWrap = document.createElement("div");
    listWrap.className = "progress-subject-list";

    for (const [key, subj] of Object.entries(DATA.subjects)) {
      const list = active.filter((s) => s.subject === key);
      const total = list.length;
      const done = list.filter((s) => s.rec.r && s.rec.p).length;

      const row = document.createElement("button");
      row.type = "button";
      row.className = "progress-subject-row";
      row.innerHTML = `
        <span class="progress-subject-dot" style="background:${subj.bar}"></span>
        <span class="progress-subject-name">${escHtml(subj.name)}</span>
        <span class="progress-subject-meta">${done} de ${total} clases vistas</span>`;
      row.addEventListener("click", () => {
        ui.tab = "sessions";
        ui.subject = key;
        ui.unit = "ALL";
        ui.status = "ALL";
        ui.term = "ALL";
        syncTabs();
        renderAll();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
      listWrap.appendChild(row);
    }

    grid.appendChild(listWrap);
  }

  function renderVaultSubjectSelect(activeKey) {
    const sel = document.getElementById("vault-subject-select");
    if (!sel) return;
    if (sel.options.length === 0) {
      const add = (val, label) => {
        const o = document.createElement("option");
        o.value = val;
        o.textContent = label;
        sel.appendChild(o);
      };
      add("ALL", "Todas las asignaturas");
      for (const [key, subj] of Object.entries(DATA.subjects)) add(key, subj.name);
    }
    sel.value = activeKey === "ALL" || DATA.subjects[activeKey] ? activeKey : "ALL";
  }

  // Render AREA 2 · SUBTAB 4: Directorio DAW2 (Vault Explorer & Missing Files Audit)
  function renderVaultDirectory() {
    const kpiRoot = document.getElementById("vault-kpis");
    const treeRoot = document.getElementById("vault-tree");
    if (!kpiRoot || !treeRoot) return;

    renderVaultSubjectSelect(ui.vaultSubject);
    document.querySelectorAll("#vault-filter-pills [data-vfilter]").forEach((b) => {
      b.classList.toggle("active", b.dataset.vfilter === ui.vaultFilter);
    });
    const vaultFilterCount = document.getElementById("vault-filters-active-count");
    if (vaultFilterCount) {
      vaultFilterCount.textContent = ui.vaultFilter !== "ALL" ? "1" : "";
      vaultFilterCount.classList.toggle("hidden", ui.vaultFilter === "ALL");
    }
    document.getElementById("btn-vault-filters")?.classList.toggle("is-active-filter", ui.vaultFilter !== "ALL");

    const allFiles = FILES_INDEX.files || [];
    const isBridge = Boolean(window.TRACKER_AUTO_UI && window.TRACKER_AUTO_UI.isLocalBridge());
    const q = (ui.vaultSearch || "").trim().toLowerCase();

    // Build structured vault model per subject (DAW2 subjects only)
    const subjKeys = Object.keys(DATA.subjects).filter((k) => k !== "master");
    const model = [];
    let gClasses = 0, gClassesForAudio = 0, gAudios = 0, gClsSyncAudios = 0, gUnitAudioResumen = 0, gUnitAudioSync = 0, gMissingUnitAudio = 0, gUnits = 0, gUnitsForPdf = 0, gUnitsWithClasses = 0, gTemarios = 0, gTemariosExpected = 0, gMissingTemarios = 0, gPdfs = 0, gQuizUnits = 0, gQuizExpected = 0, gMissingQuiz = 0, gSvgUnits = 0, gSvgExpected = 0, gMissingSvg = 0, gSvgFiles = 0, gPacks = 0;

    for (const subjKey of subjKeys) {
      const subj = DATA.subjects[subjKey];
      const folder = subj.folder;
      const code = subj.code;
      const prefix = `${folder}/`;
      const sFiles = allFiles.filter((f) => f.startsWith(prefix));
      const presSet = new Set((subj.presentationUnits || []).map((x) => x.toUpperCase()));

      const unitMap = new Map();
      const ensureUnit = (uId) => {
        if (!unitMap.has(uId)) {
          unitMap.set(uId, {
            id: uId,
            num: Number(uId.slice(1)),
            classes: [],
            audios: new Map(), // baseName -> relPath
            temario: null,
            quiz: null,
            svgs: [],
            pdf: null,
            activity: null,
            exercises: [],
            other: [],
          });
        }
        return unitMap.get(uId);
      };

      const rootQuizzes = [];
      const rootSvgs = [];
      const pizarra = [];
      const rootOther = [];
      const classRe = new RegExp(`^(U\\d+)C(\\d+)${code}\\.md$`, "i");
      const temarioRe = /^(?:u\d+tema[a-z0-9]+|.*temario.*)\.md$/i;
      const quizRe = /^(?:u\d+cuest[a-z0-9]+|.*cuestionario.*)\.md$/i;
      const ejRe = new RegExp(`^(U\\d+)EJ(\\d+)${code}\\.md$`, "i");

      for (const rel of sFiles) {
        const parts = rel.slice(prefix.length).split("/");
        const top = parts[0];
        const fname = parts[parts.length - 1];
        const lower = fname.toLowerCase();

        if (parts.length === 1) {
          if (quizRe.test(fname)) rootQuizzes.push(rel);
          else rootOther.push(rel);
          continue;
        }
        if (/^svgs?$/i.test(top)) {
          rootSvgs.push(rel);
          continue;
        }
        if (/^pizarra$/i.test(top)) {
          pizarra.push(rel);
          continue;
        }
        if (/^U\d+$/i.test(top)) {
          const u = ensureUnit(top.toUpperCase());
          if (parts.length === 3 && /^audio$/i.test(parts[1]) && lower.endsWith(".mp3")) {
            u.audios.set(fname.replace(/\.mp3$/i, "").toUpperCase(), rel);
          } else if (parts.length === 2 && lower.endsWith(".mp3")) {
            u.audios.set(fname.replace(/\.mp3$/i, "").toUpperCase(), rel);
          } else if (parts.length === 3 && /^svgs?$/i.test(parts[1]) && lower.endsWith(".svg")) {
            u.svgs.push(rel);
          } else if (parts.length === 2 && classRe.test(fname)) {
            const cm = fname.match(classRe);
            u.classes.push({ rel, name: fname, seq: Number(cm[2]), key: fname.replace(/\.md$/i, "").toUpperCase() });
          } else if (parts.length === 2 && temarioRe.test(fname)) {
            u.temario = rel;
          } else if (parts.length === 2 && quizRe.test(fname)) {
            u.quiz = rel;
          } else if (parts.length === 2 && lower.endsWith(".pdf")) {
            if (lower === "pdfprom.pdf" || !u.pdf) u.pdf = rel;
          } else if (parts.length === 2 && lower.endsWith(".json") && lower.includes("actividades")) {
            u.activity = rel;
          } else if (parts.length === 2 && ejRe.test(fname)) {
            u.exercises.push(rel);
          } else {
            u.other.push(rel);
          }
          continue;
        }
        rootOther.push(rel);
      }

      const units = Array.from(unitMap.values()).sort((a, b) => a.num - b.num);
      let maxUnitNumWithClass = -1;
      for (const u of units) {
        if (!presSet.has(u.id) && u.classes.length > 0 && u.num > maxUnitNumWithClass) {
          maxUnitNumWithClass = u.num;
        }
      }
      let sClasses = 0, sClassesForAudio = 0, sAudios = 0, sClsSyncAudios = 0, sUnitAudioResumen = 0, sUnitAudioSync = 0, sMissingUnitAudio = 0, sUnitsForPdf = 0, sUnitsWithClasses = 0, sTemarios = 0, sTemariosExpected = 0, sMissingTemarios = 0, sPdfs = 0, sQuizUnits = 0, sQuizExpected = 0, sMissingQuiz = 0, sSvgUnits = 0, sSvgExpected = 0, sMissingSvg = 0, sSvgFiles = 0, sPacks = 0;
      for (const u of units) {
        u.isPresentation = presSet.has(u.id);
        u.classes.sort((a, b) => a.seq - b.seq);
        u.svgs.sort();
        u.classesWithAudio = 0;
        u.classesWithSyncAudio = 0;
        for (const c of u.classes) {
          c.audio = u.audios.get(c.key) || null;
          c.syncAudio = resolveSyncAudioPath(c.rel) || null;
          if (c.audio) u.classesWithAudio++;
          if (c.syncAudio) u.classesWithSyncAudio++;
        }
        const temaKey = u.temario ? u.temario.split("/").pop().replace(/\.md$/i, "").toUpperCase() : "";
        u.unitAudioResumen = temaKey ? (u.audios.get(temaKey) || null) : null;
        u.unitAudioSync = u.temario ? (resolveSyncAudioPath(u.temario) || null) : null;
        const hasClasses = u.classes.length > 0;
        const hasNextUnitClass = maxUnitNumWithClass > u.num;
        if (u.isPresentation) {
          // Unidad de presentación: no requiere temario, cuestionario, SVGs, audio ni PDF
          u.missingAudio = 0;
          u.missingUnitAudio = false;
          u.temarioRequired = false;
          u.missingTemario = false;
          u.quizRequired = false;
          u.missingQuiz = false;
          u.svgRequired = false;
          u.missingSvg = false;
          u.missingPdf = false;
          u.hasMissing = false;
        } else {
          u.missingAudio = u.classes.length - u.classesWithAudio;
          // Temario, cuestionario, SVGs y audios de unidad solo se contabilizan como faltantes en unidades cerradas
          u.temarioRequired = hasClasses && (hasNextUnitClass || Boolean(u.temario));
          u.missingTemario = hasClasses && !u.temario && hasNextUnitClass;
          u.missingUnitAudio = u.temarioRequired && (!u.unitAudioResumen || !u.unitAudioSync);
          u.quizRequired = hasClasses && (hasNextUnitClass || Boolean(u.quiz));
          u.missingQuiz = hasClasses && !u.quiz && hasNextUnitClass;
          u.svgRequired = hasClasses && (hasNextUnitClass || u.svgs.length > 0);
          u.missingSvg = hasClasses && u.svgs.length === 0 && hasNextUnitClass;
          u.missingPdf = !u.pdf;
          u.hasMissing = u.missingAudio > 0 || u.missingTemario || u.missingQuiz || u.missingSvg || u.missingPdf;
        }
        sClasses += u.classes.length;
        if (!u.isPresentation) {
          sClassesForAudio += u.classes.length;
          sAudios += u.classesWithAudio;
          sClsSyncAudios += u.classesWithSyncAudio;
          sUnitsForPdf++;
          if (hasClasses) sUnitsWithClasses++;
          if (u.temario) sTemarios++;
          if (u.temarioRequired) sTemariosExpected++;
          if (u.missingTemario) sMissingTemarios++;
          if (u.unitAudioResumen) sUnitAudioResumen++;
          if (u.unitAudioSync) sUnitAudioSync++;
          if (u.missingUnitAudio) sMissingUnitAudio++;
          if (u.quiz) sQuizUnits++;
          if (u.quizRequired) sQuizExpected++;
          if (u.missingQuiz) sMissingQuiz++;
          if (u.svgs.length > 0) sSvgUnits++;
          if (u.svgRequired) sSvgExpected++;
          if (u.missingSvg) sMissingSvg++;
          if (u.pdf) sPdfs++;
        }
        sSvgFiles += u.svgs.length;
        if (u.activity) sPacks++;
      }

      gClasses += sClasses;
      gClassesForAudio += sClassesForAudio;
      gAudios += sAudios;
      gClsSyncAudios += sClsSyncAudios;
      gUnitAudioResumen += sUnitAudioResumen;
      gUnitAudioSync += sUnitAudioSync;
      gMissingUnitAudio += sMissingUnitAudio;
      gUnits += units.length;
      gUnitsForPdf += sUnitsForPdf;
      gUnitsWithClasses += sUnitsWithClasses;
      gTemarios += sTemarios;
      gTemariosExpected += sTemariosExpected;
      gMissingTemarios += sMissingTemarios;
      gPdfs += sPdfs;
      gQuizUnits += sQuizUnits;
      gQuizExpected += sQuizExpected;
      gMissingQuiz += sMissingQuiz;
      gSvgUnits += sSvgUnits;
      gSvgExpected += sSvgExpected;
      gMissingSvg += sMissingSvg;
      gSvgFiles += sSvgFiles;
      gPacks += sPacks;

      model.push({
        key: subjKey,
        subj,
        units,
        rootQuizzes,
        rootSvgs,
        pizarra,
        rootOther,
        sClasses,
        sClassesForAudio,
        sAudios,
        sClsSyncAudios,
        sUnitAudioResumen,
        sUnitAudioSync,
        sMissingUnitAudio,
        sUnitsForPdf,
        sUnitsWithClasses,
        sTemarios,
        sTemariosExpected,
        sMissingTemarios,
        sQuizUnits,
        sQuizExpected,
        sMissingQuiz,
        sSvgUnits,
        sSvgExpected,
        sMissingSvg,
        sSvgFiles,
        sPdfs,
        sPacks,
      });
    }

    kpiRoot.replaceChildren();

    // Filter & render subject directory cards
    treeRoot.replaceChildren();
    let renderedCount = 0;

    for (const entry of model) {
      if (ui.vaultSubject !== "ALL" && entry.key !== ui.vaultSubject) continue;

      const filteredUnits = entry.units.filter((u) => {
        if (ui.vaultFilter === "MISSING" && !u.hasMissing) return false;
        if (ui.vaultFilter === "NO_AUDIO" && u.missingAudio === 0) return false;
        if (ui.vaultFilter === "NO_UNIT_AUDIO" && !u.missingUnitAudio) return false;
        if (ui.vaultFilter === "NO_TEMARIO" && !u.missingTemario) return false;
        if (ui.vaultFilter === "NO_QUIZ" && !u.missingQuiz) return false;
        if (ui.vaultFilter === "NO_SVG" && !u.missingSvg) return false;
        if (ui.vaultFilter === "NO_PDF" && !u.missingPdf) return false;
        if (q) {
          const hay = [
            entry.subj.name,
            entry.subj.folder,
            u.id,
            u.temario || "",
            u.quiz || "",
            u.pdf || "",
            u.activity || "",
            ...u.svgs,
            ...u.classes.map((c) => c.name),
          ].join(" ").toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      const showSubject =
        filteredUnits.length > 0 ||
        (ui.vaultFilter === "ALL" && !q);

      if (!showSubject) continue;
      renderedCount++;

      if (!ui.vaultSubjectOpen) ui.vaultSubjectOpen = new Set();
      const subjectKey = entry.key;
      const forceSubjectOpen = Boolean(q) || ui.vaultFilter !== "ALL" || ui.vaultSubject !== "ALL";
      const card = document.createElement("details");
      card.className = "vault-subj-card";
      card.style.borderLeftColor = entry.subj.bar;
      card.open = forceSubjectOpen || ui.vaultSubjectOpen.has(subjectKey);
      card.addEventListener("toggle", () => {
        if (card.open) ui.vaultSubjectOpen.add(subjectKey);
        else ui.vaultSubjectOpen.delete(subjectKey);
      });

      // Cabecera desplegable de asignatura
      const head = document.createElement("summary");
      head.className = "vault-subj-head";

      const titleSide = document.createElement("div");
      titleSide.className = "vault-subj-title";
      titleSide.innerHTML = `<strong>${escHtml(entry.subj.folder)}/</strong><span class="vault-subj-sub">${escHtml(entry.subj.name)}</span>`;
      head.appendChild(titleSide);

      const badgesSide = document.createElement("div");
      badgesSide.className = "vault-subj-badges";
      const summaryPill = document.createElement("span");
      summaryPill.className = "vault-pill is-dim";
      summaryPill.textContent = `${filteredUnits.length} ${filteredUnits.length === 1 ? "unidad" : "unidades"} · ${entry.sClasses} .md`;
      badgesSide.appendChild(summaryPill);
      head.appendChild(badgesSide);
      card.appendChild(head);

      const body = document.createElement("div");
      body.className = "vault-subj-body";
      if (isBridge && entry.sPdfs < entry.sUnitsForPdf) {
        const pdfBtn = document.createElement("button");
        pdfBtn.type = "button";
        pdfBtn.className = "btn btn-sm btn-ghost";
        pdfBtn.title = `Descargar PDFs oficiales de ${entry.subj.name}`;
        pdfBtn.textContent = "Descargar PDFs";
        pdfBtn.addEventListener("click", () => window.TRACKER_AUTO_UI.triggerPdfs(entry.key));
        body.appendChild(pdfBtn);
      }

      // Units list
      const uList = document.createElement("div");
      uList.className = "vault-units-list";

      if (filteredUnits.length === 0) {
        const emptyU = document.createElement("div");
        emptyU.className = "vault-empty-row";
        emptyU.textContent = entry.units.length === 0 ? "Carpeta sin unidades todavía." : "Sin faltantes en las unidades de esta asignatura.";
        uList.appendChild(emptyU);
      }

      for (const u of filteredUnits) {
        const uKey = `${entry.key}__${u.id}`;
        const autoExpand = ui.vaultSubject !== "ALL" || Boolean(q) || ui.vaultFilter === "NO_AUDIO";
        const isOpen = autoExpand ? !ui.vaultCollapsed.has(uKey) : ui.vaultOpen.has(uKey);

        const toggleUnitOpen = (forceOpen = null) => {
          const next = forceOpen === null ? !isOpen : forceOpen;
          if (next) {
            ui.vaultOpen.add(uKey);
            ui.vaultCollapsed.delete(uKey);
          } else {
            ui.vaultOpen.delete(uKey);
            if (autoExpand) ui.vaultCollapsed.add(uKey);
          }
          renderVaultDirectory();
        };

        const uWrap = document.createElement("div");
        uWrap.className = "vault-unit-row";

        const uHead = document.createElement("div");
        uHead.className = "vault-unit-head";
        uHead.addEventListener("click", (ev) => {
          if (ev.target.closest("a, button")) return;
          toggleUnitOpen();
        });

        const uLeft = document.createElement("div");
        uLeft.className = "vault-unit-left";
        uLeft.innerHTML = `<span class="vault-caret">${isOpen ? "▾" : "▸"}</span><strong class="vault-unit-tag">${u.id}/</strong>${u.isPresentation ? `<span class="vault-pill is-accent">👋 Presentación</span>` : ""}`;

        if (u.classes.length > 0) {
          const clsBtn = document.createElement("button");
          clsBtn.type = "button";
          clsBtn.className = "vault-pill is-dim is-clickable";
          clsBtn.title = isOpen ? "Ocultar apuntes de clase" : `Ver y abrir las ${u.classes.length} clases de ${u.id}`;
          clsBtn.textContent = `${u.classes.length} ${u.classes.length === 1 ? "clase" : "clases"}`;
          clsBtn.addEventListener("click", () => toggleUnitOpen());
          uLeft.appendChild(clsBtn);
        } else {
          const cnt = document.createElement("span");
          cnt.className = "vault-unit-count";
          cnt.textContent = "0 clases";
          uLeft.appendChild(cnt);
        }
        uHead.appendChild(uLeft);

        const uRight = document.createElement("div");
        uRight.className = "vault-unit-pills";

        if (u.isPresentation) {
          const pInfo = document.createElement("span");
          pInfo.className = "vault-pill is-dim";
          pInfo.title = "Unidad de presentación: no es necesario tener temario, cuestionario, SVGs, audio ni PDF";
          pInfo.textContent = "✓ Presentación · No requiere documentos";
          uRight.appendChild(pInfo);

          if (u.pdf) {
            const pl = document.createElement("a");
            pl.className = "vault-pill is-ok is-clickable";
            pl.href = obsidianOpenUrl(u.pdf);
            pl.title = `Abrir PDF en Obsidian: ${u.pdf}`;
            pl.textContent = "📕 pdfPROM";
            uRight.appendChild(pl);
          }
        } else {
          // Audio status pill (clickable -> expands unit classes/audios)
          const aCls = u.classes.length === 0 ? "is-dim" : u.missingAudio === 0 ? "is-ok" : u.classesWithAudio > 0 ? "is-warn" : "is-miss";
          const aPill = document.createElement("button");
          aPill.type = "button";
          aPill.className = `vault-pill ${aCls} is-clickable`;
          aPill.title = "Desplegar clases y audios de esta unidad";
          aPill.textContent = `🎙️ ${u.classesWithAudio}/${u.classes.length} · 📖🎧 ${u.classesWithSyncAudio}/${u.classes.length}`;
          aPill.addEventListener("click", () => toggleUnitOpen(true));
          uRight.appendChild(aPill);

          // Temario pill
          if (u.temario) {
            const tl = document.createElement("a");
            tl.className = "vault-pill is-ok is-clickable";
            tl.href = obsidianOpenUrl(u.temario);
            tl.title = `Abrir en Obsidian: ${u.temario}`;
            tl.textContent = `📖 ${u.temario.split("/").pop()}`;
            uRight.appendChild(tl);

            if (window.TRACKER_SYNC_READER) {
              const srT = document.createElement("button");
              srT.type = "button";
              srT.className = "vault-pill " + (u.unitAudioSync ? "is-ok" : "is-accent") + " is-clickable";
              srT.title = u.unitAudioSync
                ? `Audio redacción de unidad listo (lectura sincronizada): ${u.temario}`
                : `Generar audio redacción de unidad (lectura sincronizada): ${u.temario}`;
              srT.textContent = u.unitAudioSync ? "📖🎧 Redacción U ✓" : "📖🎧 Redacción U";
              srT.addEventListener("click", () => {
                window.TRACKER_SYNC_READER.open(u.temario, `${entry.subj.name} · ${u.id} (Temario)`);
              });
              uRight.appendChild(srT);
            }

            if (u.unitAudioResumen) {
              const urB = document.createElement("button");
              urB.type = "button";
              urB.className = "vault-pill is-ok is-clickable";
              urB.title = `Escuchar audio resumen de unidad: ${u.unitAudioResumen}`;
              urB.textContent = "🎧 Resumen U";
              urB.addEventListener("click", () => window.TRACKER_AUTO_UI?.openAudioPlayer(u.unitAudioResumen, `${entry.subj.name} · ${u.id} (Audio resumen)`));
              uRight.appendChild(urB);
            } else if (isBridge) {
              const ugB = document.createElement("button");
              ugB.type = "button";
              ugB.className = "vault-pill is-dim is-clickable";
              ugB.title = `Generar audio resumen de unidad (podcast explicativo) para ${u.temario}`;
              ugB.textContent = "🎙️ Resumen U";
              ugB.addEventListener("click", () => window.TRACKER_AUTO_UI.generateAudioForDoc(u.temario, `${entry.subj.name} · ${u.id} (Audio resumen)`));
              uRight.appendChild(ugB);
            }
          } else if (u.missingTemario) {
            const tm = document.createElement("span");
            tm.className = "vault-pill is-miss";
            tm.title = "Ya existe una clase en la siguiente unidad y falta redactar este temario";
            tm.textContent = "✗ Sin temario";
            uRight.appendChild(tm);
          } else if (u.classes.length > 0) {
            const tp = document.createElement("span");
            tp.className = "vault-pill is-dim";
            tp.title = "Unidad en curso (aún no hay clases de la siguiente unidad)";
            tp.textContent = "⏳ Temario en curso";
            uRight.appendChild(tp);
          }

          // Cuestionario pill (per unit)
          if (u.quiz) {
            const ql = document.createElement("a");
            ql.className = "vault-pill is-ok is-clickable";
            ql.href = obsidianOpenUrl(u.quiz);
            ql.title = `Abrir cuestionario en Obsidian: ${u.quiz}`;
            ql.textContent = `🧪 ${u.quiz.split("/").pop()}`;
            uRight.appendChild(ql);
          } else if (u.missingQuiz) {
            const qm = document.createElement("span");
            qm.className = "vault-pill is-miss";
            qm.title = "Ya existe una clase en la siguiente unidad y falta el cuestionario de esta unidad";
            qm.textContent = "✗ Sin cuest.";
            uRight.appendChild(qm);
          } else if (u.classes.length > 0) {
            const qp = document.createElement("span");
            qp.className = "vault-pill is-dim";
            qp.title = "Unidad en curso (aún no hay clases de la siguiente unidad)";
            qp.textContent = "⏳ Cuest. en curso";
            uRight.appendChild(qp);
          }

          // SVGs pill (per unit) — clickable: opens single SVG or expands SVG gallery
          if (u.svgs.length > 0) {
            const sp = document.createElement("button");
            sp.type = "button";
            sp.className = "vault-pill is-ok is-clickable";
            sp.title = `Abrir/desplegar ${u.svgs.length} SVG${u.svgs.length === 1 ? "" : "s"} de ${entry.subj.folder}/${u.id}/SVGs/`;
            sp.textContent = `🎨 ${u.svgs.length} SVG${u.svgs.length === 1 ? "" : "s"}`;
            sp.addEventListener("click", () => {
              if (u.svgs.length === 1) {
                if (isDesktopBridge()) {
                  openVaultFileDesktop(u.svgs[0]);
                } else {
                  window.open(isBridge ? vaultAssetUrl(u.svgs[0]) : obsidianOpenUrl(u.svgs[0]), "_blank", "noopener");
                }
                return;
              }
              ui.vaultSvgOpen.add(uKey);
              toggleUnitOpen(true);
            });
            uRight.appendChild(sp);
          } else if (u.missingSvg) {
            const sm = document.createElement("span");
            sm.className = "vault-pill is-warn";
            sm.title = "Ya existe una clase en la siguiente unidad y faltan los SVGs de esta unidad";
            sm.textContent = "✗ Sin SVGs";
            uRight.appendChild(sm);
          } else if (u.classes.length > 0) {
            const spg = document.createElement("span");
            spg.className = "vault-pill is-dim";
            spg.title = "Unidad en curso (aún no hay clases de la siguiente unidad)";
            spg.textContent = "⏳ SVGs en curso";
            uRight.appendChild(spg);
          }

          // PDF pill
          if (u.pdf) {
            const pl = document.createElement("a");
            pl.className = "vault-pill is-ok is-clickable";
            pl.href = obsidianOpenUrl(u.pdf);
            pl.title = `Abrir PDF en Obsidian: ${u.pdf}`;
            pl.textContent = "📕 pdfPROM";
            uRight.appendChild(pl);
          } else {
            const pm = document.createElement("span");
            pm.className = "vault-pill is-warn";
            pm.textContent = "✗ Sin PDF";
            uRight.appendChild(pm);
          }

          if (u.activity) {
            const ac = document.createElement("span");
            ac.className = "vault-pill is-accent";
            ac.textContent = "🎮 Práctica";
            uRight.appendChild(ac);
          }
        }

        uHead.appendChild(uRight);
        uWrap.appendChild(uHead);

        // Expanded file tree inside unit
        if (isOpen) {
          const fList = document.createElement("div");
          fList.className = "vault-files-list";

          for (const c of u.classes) {
            if (ui.vaultFilter === "NO_AUDIO" && c.audio) continue;
            const fRow = document.createElement("div");
            fRow.className = "vault-file-row";

            const link = document.createElement("a");
            link.className = "vault-file-link";
            link.href = obsidianOpenUrl(c.rel);
            link.title = `Abrir en Obsidian: ${c.rel}`;
            link.innerHTML = `<span>🟣</span><span>${c.name}</span>`;
            fRow.appendChild(link);

            // Estado de audios de la clase (resumen corto + lectura sincronizada larga)
            const fAudioStatus = document.createElement("div");
            fAudioStatus.className = "vault-file-audio-status";
            const clsResumenOk = Boolean(c.audio);
            const clsLargoOk = Boolean(c.syncAudio);
            fAudioStatus.innerHTML = `
              <span class="audio-pill ${clsResumenOk ? 'is-ok' : 'is-dim'}" title="Audio resumen">${clsResumenOk ? '🎙️' : '🎙️✗'}</span>
              <span class="audio-pill ${clsLargoOk ? 'is-ok' : 'is-dim'}" title="Audio lectura sincronizada (largo)">${clsLargoOk ? '📖🎧' : '📖🎧✗'}</span>
            `;
            fRow.appendChild(fAudioStatus);

            const fActs = document.createElement("div");
            fActs.className = "vault-file-actions";
            if (window.TRACKER_SYNC_READER) {
              const srClsBtn = document.createElement("button");
              srClsBtn.type = "button";
              srClsBtn.className = "vault-mini-btn " + (c.syncAudio ? "is-ok" : "is-sync");
              srClsBtn.textContent = c.syncAudio ? "📖🎧 Audio redacción ✓" : "📖🎧 Audio redacción";
              srClsBtn.title = c.syncAudio
                ? `Abrir audio redacción de clase (ya generado): ${c.name}`
                : `Generar y abrir audio redacción de clase: ${c.name}`;
              srClsBtn.addEventListener("click", () => {
                window.TRACKER_SYNC_READER.open(c.rel, `${entry.subj.short} · ${c.name.replace(/\.md$/i, "")}`);
              });
              fActs.appendChild(srClsBtn);
            }
            if (!u.isPresentation && window.TRACKER_QUIZ?.generateAndLaunchQuiz) {
              const qClsBtn = document.createElement("button");
              qClsBtn.type = "button";
              qClsBtn.className = "vault-mini-btn";
              const clsLbl = window.TRACKER_QUIZ.getQuizActionLabel("class", entry.key, u.id, c.rel);
              qClsBtn.textContent = `✨ ${clsLbl}`;
              qClsBtn.title = "Generar cuestionario nuevo de 10 preguntas con Gemini sobre esta clase";
              qClsBtn.addEventListener("click", () => window.TRACKER_QUIZ.generateAndLaunchQuiz({
                scope: "class",
                subject: entry.key,
                unit: u.id,
                classDoc: c.rel,
                mode: "exam",
              }));
              fActs.appendChild(qClsBtn);
            }
            if (c.audio) {
              const playB = document.createElement("button");
              playB.type = "button";
              playB.className = "vault-mini-btn is-ok";
              playB.textContent = "🎧 Audio resumen";
              playB.addEventListener("click", () => window.TRACKER_AUTO_UI?.openAudioPlayer(c.audio, `${entry.subj.short} · Audio resumen · ${c.name}`));
              fActs.appendChild(playB);
            } else if (u.isPresentation) {
              const optA = document.createElement("span");
              optA.className = "vault-pill is-dim";
              optA.textContent = "Opcional (presentación)";
              fActs.appendChild(optA);
            } else {
              const noA = document.createElement("span");
              noA.className = "vault-miss-txt";
              noA.textContent = "Sin resumen";
              fActs.appendChild(noA);
              if (isBridge) {
                const genB = document.createElement("button");
                genB.type = "button";
                genB.className = "vault-mini-btn";
                genB.textContent = "🎙️ Generar resumen";
                genB.addEventListener("click", () => window.TRACKER_AUTO_UI.generateAudioForDoc(c.rel, `${entry.subj.short} · ${c.name}`));
                fActs.appendChild(genB);
              }
            }
            fRow.appendChild(fActs);
            fList.appendChild(fRow);
          }

          for (const ej of u.exercises) {
            const fRow = document.createElement("div");
            fRow.className = "vault-file-row";
            fRow.innerHTML = `<a class="vault-file-link" href="${obsidianOpenUrl(ej)}"><span>💻</span><span>${ej.split("/").pop()}</span></a><span class="vault-pill is-dim">Ejercicio</span>`;
            fList.appendChild(fRow);
          }

          if (u.svgs.length > 0 && ui.vaultFilter !== "NO_AUDIO") {
            const svgDet = document.createElement("details");
            svgDet.className = "vault-extras-det";
            svgDet.open = ui.vaultSvgOpen.has(uKey);
            svgDet.addEventListener("toggle", () => {
              if (svgDet.open) ui.vaultSvgOpen.add(uKey);
              else ui.vaultSvgOpen.delete(uKey);
            });
            svgDet.innerHTML = `<summary>🎨 SVGs/ (${u.svgs.length})</summary>`;
            const svgGrid = document.createElement("div");
            svgGrid.className = "vault-extras-list";
            for (const s of u.svgs) {
              const a = document.createElement("a");
              a.className = "vault-extra-link";
              a.dataset.vaultRel = s;
              if (isBridge) {
                a.href = vaultAssetUrl(s);
                a.target = "_blank";
                a.rel = "noopener";
                a.title = isDesktopBridge()
                  ? `Abrir SVG en Visor de imágenes (Loupe): ${s}`
                  : `Ver diagrama SVG: ${s}`;
              } else {
                a.href = obsidianOpenUrl(s);
                a.title = `Abrir SVG en Obsidian: ${s}`;
              }
              a.textContent = `🎨 ${s.split("/").pop()}`;
              svgGrid.appendChild(a);
            }
            svgDet.appendChild(svgGrid);
            fList.appendChild(svgDet);
          }

          if (fList.children.length === 0) {
            const emp = document.createElement("div");
            emp.className = "vault-empty-row";
            emp.textContent = "Solo PDF oficial en esta carpeta (sin clases todavía).";
            fList.appendChild(emp);
          }
          uWrap.appendChild(fList);
        }

        uList.appendChild(uWrap);
      }

      // Optional collapsible Pizarra (or legacy root SVGs) assets
      const rootAssets = [...entry.rootSvgs, ...entry.pizarra];
      if (ui.vaultFilter === "ALL" && rootAssets.length > 0) {
        const extrasDet = document.createElement("details");
        extrasDet.className = "vault-extras-det";
        extrasDet.innerHTML = `<summary>🖼️ Pizarra (${entry.pizarra.length}${entry.rootSvgs.length ? ` · ${entry.rootSvgs.length} SVGs raíz` : ""})</summary>`;
        const gridEx = document.createElement("div");
        gridEx.className = "vault-extras-list";
        for (const r of rootAssets) {
          const a = document.createElement("a");
          a.className = "vault-extra-link";
          a.dataset.vaultRel = r;
          if (isBridge) {
            a.href = vaultAssetUrl(r);
            a.target = "_blank";
            a.rel = "noopener";
          } else {
            a.href = obsidianOpenUrl(r);
          }
          a.textContent = (r.endsWith(".svg") ? "🎨 " : "🖼️ ") + r.split("/").pop();
          gridEx.appendChild(a);
        }
        extrasDet.appendChild(gridEx);
        uList.appendChild(extrasDet);
      }

      body.appendChild(uList);
      card.appendChild(body);
      treeRoot.appendChild(card);
    }

    if (renderedCount === 0) {
      const emp = document.createElement("div");
      emp.className = "empty-state";
      emp.textContent = "No hay elementos que coincidan con este filtro en tu directorio DAW2.";
      treeRoot.appendChild(emp);
    }
  }

  // Render TAB 4: Live Weekly Schedule
  function renderSchedule(now) {
    const wrap = document.getElementById("schedule-wrap");
    wrap.replaceChildren();

    const hours = ["15:00", "16:00", "17:00", "18:00", "19:00", "20:00"];
    const dow = now.getDay();
    const nowMin = now.getHours() * 60 + now.getMinutes();

    const grid = document.createElement("div");
    grid.className = "sched-grid";

    const corner = document.createElement("div");
    corner.className = "sched-head";
    corner.textContent = "Horario";
    grid.appendChild(corner);

    for (let d = 1; d <= 5; d++) {
      const h = document.createElement("div");
      h.className = "sched-head" + (dow === d ? " is-today" : "");
      h.textContent = DAYS_FULL[d] + (dow === d ? " (Hoy)" : "");
      grid.appendChild(h);
    }

    for (const hr of hours) {
      const endHr = `${pad2(Number(hr.slice(0, 2)) + 1)}:00`;
      const tc = document.createElement("div");
      tc.className = "sched-time";
      tc.textContent = `${hr} - ${endHr}`;
      grid.appendChild(tc);

      for (let d = 1; d <= 5; d++) {
        const cell = document.createElement("div");
        cell.className = "sched-cell";
        const slot = DATA.schedule.find((s) => s.day === d && s.start === hr);
        if (slot) {
          const subj = DATA.subjects[slot.subject];
          const isNow = dow === d && nowMin >= timeToMinutes(slot.start) && nowMin < timeToMinutes(slot.end);
          const box = document.createElement(slot.meet ? "a" : "div");
          box.className = "sched-slot" + (isNow ? " is-now" : "");
          box.style.background = subj.bg;
          box.style.borderLeftColor = subj.bar;
          box.style.color = subj.fg;
          if (slot.meet) {
            box.href = slot.meet;
            box.target = "_blank";
            box.rel = "noopener noreferrer";
          }
          const nm = document.createElement("div");
          nm.className = "sched-slot-name";
          nm.textContent = subj.full;
          box.appendChild(nm);

          if (slot.meet) {
            const lk = document.createElement("span");
            lk.className = "sched-slot-link";
            lk.textContent = isNow ? "● Abrir Meet ahora" : "Google Meet ↗";
            box.appendChild(lk);
          }
          cell.appendChild(box);
        }
        grid.appendChild(cell);
      }
    }

    // Vista compacta de la semana completa para móvil (5 días de un vistazo)
    const mobileWeek = document.createElement("div");
    mobileWeek.className = "sched-mobile-week";
    mobileWeek.setAttribute("aria-label", "Horario semanal compacto");

    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const mondayOffset = (dow + 6) % 7;
    monday.setDate(monday.getDate() - mondayOffset);

    for (let d = 1; d <= 5; d++) {
      const dDate = new Date(monday);
      dDate.setDate(monday.getDate() + d - 1);
      const dayCard = document.createElement("section");
      dayCard.className = "sched-mweek-day" + (dow === d ? " is-today" : "");

      const head = document.createElement("div");
      head.className = "sched-mweek-head";
      head.innerHTML = `<strong>${DAYS_FULL[d]}</strong><span>${pad2(dDate.getDate())} ${MONTHS_ES[dDate.getMonth()]}</span>${dow === d ? '<span class="badge info">Hoy</span>' : ""}`;
      dayCard.appendChild(head);

      const list = document.createElement("div");
      list.className = "sched-mweek-list";
      const slots = DATA.schedule
        .filter((s) => s.day === d)
        .sort((a, b) => a.start.localeCompare(b.start));

      if (slots.length === 0) {
        const empty = document.createElement("span");
        empty.className = "sched-mweek-empty";
        empty.textContent = "Sin clases";
        list.appendChild(empty);
      } else {
        for (const slot of slots) {
          const subj = DATA.subjects[slot.subject];
          if (!subj) continue;
          const isNow = dow === d && nowMin >= timeToMinutes(slot.start) && nowMin < timeToMinutes(slot.end);
          const row = document.createElement("div");
          row.className = "sched-mweek-row" + (isNow ? " is-now" : "");
          row.innerHTML = `
            <span class="sched-mweek-time">${slot.start}–${slot.end}</span>
            <span class="sched-mweek-dot" style="background:${subj.bar}"></span>
            <span class="sched-mweek-subj">${escHtml(subj.name)}</span>
            ${isNow ? '<span class="badge info">Ahora</span>' : ""}
            ${slot.meet ? `<a class="sched-mweek-meet" href="${escHtml(slot.meet)}" target="_blank" rel="noopener noreferrer">Meet ↗</a>` : ""}`;
          list.appendChild(row);
        }
      }
      dayCard.appendChild(list);
      mobileWeek.appendChild(dayCard);
    }

    wrap.appendChild(grid);
    wrap.appendChild(mobileWeek);
  }

  // Helper: get events (official milestones + custom reminders) falling on a given YMD date
  function getEventsForDate(ymd) {
    const out = [];
    for (const m of DATA.milestones) {
      const end = m.endDate || m.date;
      if (ymd >= m.date && ymd <= end) {
        out.push({ label: m.label, type: m.type, isCustom: false });
      }
    }
    for (const r of state.reminders) {
      if (r.date === ymd) {
        const prefix = r.subject && DATA.subjects[r.subject] ? `${DATA.subjects[r.subject].short}: ` : "";
        out.push({ id: r.id, label: prefix + r.title, type: r.type, isCustom: true, done: Boolean(r.done) });
      }
    }
    return out;
  }

  function openReminderModal(prefillDate) {
    document.getElementById("rem-title").value = "";
    document.getElementById("rem-date").value = prefillDate || toYMD(new Date());
    document.getElementById("rem-type").value = "delivery";
    document.getElementById("rem-subject").value = ui.subject !== "ALL" ? ui.subject : "";
    document.getElementById("modal-reminder").classList.remove("hidden");
    setTimeout(() => document.getElementById("rem-title").focus(), 20);
  }

  function getDayDeliveryItems(ymd) {
    const out = [];
    const doneDelivMap = (state.prefs && state.prefs.doneDeliveries && typeof state.prefs.doneDeliveries === "object")
      ? state.prefs.doneDeliveries
      : {};

    for (const m of DATA.milestones || []) {
      const end = m.endDate || m.date;
      if (ymd < m.date || ymd > end || m.type === "holiday") continue;
      const delivKey = `${m.date}__${m.subject || m.label}`;
      out.push({
        kind: "milestone",
        label: m.label,
        type: m.type || "milestone",
        isCustom: false,
        delivKey,
        done: m.type === "delivery" ? Boolean(doneDelivMap[delivKey]) : false,
        ongoing: m.date < ymd && end > m.date,
      });
    }

    for (const r of state.reminders || []) {
      if (r.date !== ymd) continue;
      const prefix = r.subject && DATA.subjects[r.subject] ? `${DATA.subjects[r.subject].short}: ` : "";
      out.push({
        kind: "reminder",
        id: r.id,
        label: prefix + r.title,
        type: r.type || "delivery",
        isCustom: true,
        done: Boolean(r.done),
      });
    }

    const oe = DATA.officialExams;
    if (oe) {
      for (const df of oe.defenses || []) {
        if (df.date !== ymd) continue;
        out.push({
          kind: "defense",
          label: df.label,
          sublabel: `${df.time || ""}${oe.sede ? ` · Sede ${oe.sede}` : ""}`,
          type: "exam",
          official: true,
        });
      }
      for (const [callKey, callLbl] of [["ordinaria", "Ordinaria"], ["extraordinaria", "Extraordinaria"]]) {
        for (const ex of oe[callKey] || []) {
          if (ex.date !== ymd) continue;
          const subj = DATA.subjects[ex.subject];
          out.push({
            kind: "exam",
            label: subj?.name || ex.module || "Examen",
            sublabel: `Examen ${callLbl}${ex.start ? ` · ${ex.start}${ex.end ? `–${ex.end}` : ""}` : ""}`,
            type: "exam",
            subjectColor: subj?.bar || "#fb7185",
            official: true,
          });
        }
      }
    }

    return out;
  }

  // Render Monthly Calendar + Day Detail Panel (inside Tab 5)
  function renderCalendar(allSessions, now) {
    const todayYMD = toYMD(now);
    const y = ui.calYear;
    const m = ui.calMonth;

    document.getElementById("cal-month-title").textContent = `${MONTHS_FULL[m]} ${y}`;

    // Compatibilidad: el JS cacheado antiguo rellena la tira de meses; el nuevo diseño no la muestra.
    const strip = document.getElementById("cal-months-strip");
    if (strip) strip.replaceChildren();

    const grid = document.getElementById("cal-grid");
    grid.replaceChildren();
    for (const dname of ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"]) {
      const dh = document.createElement("div");
      dh.className = "cal-dow";
      dh.textContent = dname;
      grid.appendChild(dh);
    }

    const firstDay = new Date(y, m, 1);
    const startOffset = (firstDay.getDay() + 6) % 7; // 0=Mon..6=Sun
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

    for (let i = 0; i < totalCells; i++) {
      const dayNum = i - startOffset + 1;
      const cellDate = new Date(y, m, dayNum);
      const inMonth = dayNum >= 1 && dayNum <= daysInMonth;
      const ymd = toYMD(cellDate);

      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "cal-day" +
        (!inMonth ? " is-out" : "") +
        (ymd === todayYMD ? " is-today" : "") +
        (ymd === ui.calSelected ? " is-selected" : "");

      if (inMonth) {
        const hasEvents = getDayDeliveryItems(ymd).length > 0;
        cell.setAttribute("aria-label", `${formatFullDate(ymd)}${hasEvents ? " · con entregas o exámenes" : ""}`);
        cell.addEventListener("click", () => {
          ui.calSelected = ymd;
          renderAll();
        });
      } else {
        cell.disabled = true;
      }

      const numEl = document.createElement("span");
      numEl.className = "cal-day-num";
      numEl.textContent = String(cellDate.getDate());
      cell.appendChild(numEl);

      if (inMonth && getDayDeliveryItems(ymd).length > 0) {
        const dot = document.createElement("span");
        dot.className = "cal-event-dot";
        dot.setAttribute("aria-hidden", "true");
        cell.appendChild(dot);
      }

      grid.appendChild(cell);
    }

    // Right Detail Panel: solo entregas, exámenes y festivos del día seleccionado
    const detail = document.getElementById("cal-detail");
    detail.replaceChildren();
    const selDate = ui.calSelected;
    const selD = parseYMD(selDate);

    const head = document.createElement("div");
    head.className = "cal-detail-head";
    head.innerHTML = `<div class="section-label">Entregas y exámenes</div><h3>${formatFullDate(selDate)}</h3><div class="cal-detail-weekday">${DAYS_FULL[selD.getDay()]}</div>`;
    detail.appendChild(head);

    const dlist = document.createElement("div");
    dlist.className = "cal-detail-list";

    if (DATA.holidays[selDate]) {
      const hc = document.createElement("div");
      hc.className = "cal-detail-card is-holiday";
      hc.innerHTML = `<div class="cal-detail-main"><div class="cal-detail-title"><span class="badge success">Festivo</span><strong>${escHtml(DATA.holidays[selDate])}</strong></div></div>`;
      dlist.appendChild(hc);
    }

    const items = getDayDeliveryItems(selDate);
    for (const item of items) {
      const badge = item.kind === "defense"
        ? { text: "Defensa", cls: "info" }
        : eventBadgeInfo(item.type);
      const card = document.createElement("div");
      card.className = "cal-detail-card" + (item.done ? " is-done" : "");
      const borderCol = item.subjectColor || MILESTONE_COLORS[item.type] || "#38bdf8";
      card.style.borderLeftColor = borderCol;

      const main = document.createElement("div");
      main.className = "cal-detail-main";
      const title = document.createElement("div");
      title.className = "cal-detail-title";
      title.innerHTML = `<span class="badge ${badge.cls}">${badge.text}</span><strong>${escHtml(item.label)}</strong>`;
      main.appendChild(title);
      if (item.sublabel || item.ongoing) {
        const sub = document.createElement("div");
        sub.className = "cal-detail-sub";
        sub.textContent = [item.sublabel, item.ongoing ? "En curso" : ""].filter(Boolean).join(" · ");
        main.appendChild(sub);
      }
      card.appendChild(main);

      const actions = document.createElement("div");
      actions.className = "cal-detail-actions";

      if (item.kind === "reminder") {
        const doneBtn = document.createElement("button");
        doneBtn.type = "button";
        doneBtn.className = "icon-btn";
        doneBtn.title = item.done ? "Marcar pendiente" : "Marcar hecha";
        doneBtn.setAttribute("aria-label", doneBtn.title);
        doneBtn.innerHTML = iconSvg(item.done ? "close" : "check", 15);
        doneBtn.addEventListener("click", () => {
          const target = state.reminders.find((r) => r.id === item.id);
          if (target) { target.done = !target.done; saveState(); renderAll(); }
        });
        actions.appendChild(doneBtn);

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "icon-btn danger";
        delBtn.title = "Eliminar recordatorio";
        delBtn.setAttribute("aria-label", "Eliminar recordatorio");
        delBtn.textContent = "×";
        delBtn.addEventListener("click", () => {
          state.reminders = state.reminders.filter((r) => r.id !== item.id);
          saveState();
          showToast("Recordatorio eliminado");
          renderAll();
        });
        actions.appendChild(delBtn);
      } else if (item.kind === "milestone" && item.type === "delivery") {
        const doneBtn = document.createElement("button");
        doneBtn.type = "button";
        doneBtn.className = "icon-btn";
        doneBtn.title = item.done ? "Marcar como pendiente" : "Marcar como entregada";
        doneBtn.setAttribute("aria-label", doneBtn.title);
        doneBtn.innerHTML = iconSvg(item.done ? "close" : "check", 15);
        doneBtn.addEventListener("click", () => {
          if (!state.prefs) state.prefs = {};
          if (!state.prefs.doneDeliveries || typeof state.prefs.doneDeliveries !== "object") state.prefs.doneDeliveries = {};
          state.prefs.doneDeliveries[item.delivKey] = !item.done;
          saveState();
          showToast(!item.done ? "Entrega marcada como hecha" : "Entrega marcada como pendiente");
          renderAll();
        });
        actions.appendChild(doneBtn);
      }

      if (actions.children.length > 0) card.appendChild(actions);
      dlist.appendChild(card);
    }

    if (dlist.children.length === 0) {
      const empty = document.createElement("p");
      empty.className = "cal-detail-empty";
      empty.textContent = "Sin entregas ni hitos este día.";
      dlist.appendChild(empty);
    }

    detail.appendChild(dlist);
  }

  function renderOfficialExams(now) {
    const root = document.getElementById("official-exams-section");
    const oe = DATA.officialExams;
    if (!root || !oe) return;
    root.replaceChildren();

    const todayYMD = toYMD(now);
    const todayD = parseYMD(todayYMD);
    const call = ui.examCall === "extraordinaria" ? "extraordinaria" : "ordinaria";
    const examsList = oe[call] || [];
    const defensesList = (oe.defenses || []).filter((d) => d.call === call);

    const jumpCalTo = (ymd) => {
      const d = parseYMD(ymd);
      ui.calYear = d.getFullYear();
      ui.calMonth = d.getMonth();
      ui.calSelected = ymd;
      renderAll();
      document.getElementById("cal-detail")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    };

    // Header + Ordinaria/Extraordinaria segmented toggle
    const head = document.createElement("div");
    head.className = "exams-board-head";

    const titleWrap = document.createElement("div");
    titleWrap.innerHTML = `<div class="exams-board-title">Exámenes y defensas oficiales · ${oe.cycle} <span class="exams-sede-pill">Sede ${oe.sede}</span></div><div class="exams-board-sub">Calendario oficial Prometeo · Pulsa cualquier fecha para verla en el calendario</div>`;
    head.appendChild(titleWrap);

    const toggle = document.createElement("div");
    toggle.className = "segmented";
    for (const [key, lbl] of [["ordinaria", "Ordinaria (May)"], ["extraordinaria", "Extraordinaria (Jun)"]]) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "seg-btn" + (call === key ? " active" : "");
      b.textContent = lbl;
      b.addEventListener("click", () => {
        ui.examCall = key;
        renderOfficialExams(now);
      });
      toggle.appendChild(b);
    }
    head.appendChild(toggle);
    root.appendChild(head);

    // Defenses strip
    if (defensesList.length > 0) {
      const defStrip = document.createElement("div");
      defStrip.className = "exams-defenses-strip";
      for (const df of defensesList) {
        const diff = Math.round((parseYMD(df.date) - todayD) / 86400000);
        const card = document.createElement("button");
        card.type = "button";
        card.className = "exam-defense-chip";
        card.addEventListener("click", () => jumpCalTo(df.date));
        const dBadge = diff > 0 ? `en ${diff}d` : diff === 0 ? "Hoy" : "Pasada";
        card.innerHTML = `
          <div class="exam-def-top">
            <span class="exam-def-date">${formatShortDate(df.date)} · ${df.time}</span>
            <span class="days-badge">${dBadge}</span>
          </div>
          <div class="exam-def-lbl">${df.label}</div>
        `;
        defStrip.appendChild(card);
      }
      root.appendChild(defStrip);
    }

    // Group exams by date (Day 1 & Day 2)
    const byDate = new Map();
    for (const ex of examsList) {
      if (!byDate.has(ex.date)) byDate.set(ex.date, []);
      byDate.get(ex.date).push(ex);
    }

    const daysGrid = document.createElement("div");
    daysGrid.className = "exams-days-grid";
    let dayIdx = 1;
    for (const [ymd, items] of byDate.entries()) {
      const d = parseYMD(ymd);
      const diff = Math.round((d - todayD) / 86400000);
      const dayCard = document.createElement("div");
      dayCard.className = "exam-day-card";

      const dHead = document.createElement("button");
      dHead.type = "button";
      dHead.className = "exam-day-head";
      dHead.title = "Ir a este día en el calendario";
      dHead.addEventListener("click", () => jumpCalTo(ymd));
      dHead.innerHTML = `
        <span><strong>Día ${dayIdx++}</strong> · ${DAYS_FULL[d.getDay()]} ${formatFullDate(ymd)}</span>
        <span class="days-badge">${diff > 0 ? `en ${diff}d` : diff === 0 ? "Hoy" : "Pasado"}</span>
      `;
      dayCard.appendChild(dHead);

      const list = document.createElement("div");
      list.className = "exam-slots-list";
      for (const ex of items) {
        const subj = DATA.subjects[ex.subject];
        const row = document.createElement("div");
        row.className = "exam-slot-row";
        row.innerHTML = `
          <span class="exam-slot-time">${ex.start}–${ex.end}</span>
          <span class="exam-slot-dot" style="background:${subj?.bar || "#fb7185"}"></span>
          <span class="exam-slot-name">${subj?.name || ex.module}</span>
          <span class="exam-slot-code">${subj?.short || ""}</span>
        `;
        list.appendChild(row);
      }
      dayCard.appendChild(list);
      daysGrid.appendChild(dayCard);
    }
    root.appendChild(daysGrid);
  }

  // Render TAB 5: Monthly Calendar + Official Exams (entregas en el panel del día)
  function renderMilestones(allSessions, now) {
    renderCalendar(allSessions, now);
    renderOfficialExams(now);
  }

  function applyCompactMode() {
    const on = Boolean(state.prefs?.compact);
    document.body.classList.toggle("compact", on);
    const btn = document.getElementById("btn-compact");
    if (btn) btn.classList.toggle("is-active-toggle", on);
  }

  function syncTabs() {
    const areaKey = TAB_TO_AREA[ui.tab] || "today";
    areaLastTab[areaKey] = ui.tab;
    saveNavState();
    const areaCfg = AREAS[areaKey];

    // Sidebar + Mobile bottom nav active area
    document.querySelectorAll("#sidebar-nav .nav-item, #mobile-nav .mnav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.area === areaKey);
    });

    // Workspace & mobile title
    const wsTitle = document.getElementById("workspace-title");
    if (wsTitle) wsTitle.textContent = areaCfg.title;
    const mobTitle = document.getElementById("mobile-title");
    if (mobTitle) mobTitle.textContent = areaCfg.title;

    // Contextual horizontal sub-tabs (shown when area has >1 sub-tab)
    const subWrap = document.getElementById("area-subtabs");
    if (subWrap) {
      subWrap.replaceChildren();
      if (areaCfg.tabs.length > 1) {
        subWrap.style.display = "";
        for (const t of areaCfg.tabs) {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "subtab-btn" + (t.id === ui.tab ? " active" : "");
          b.dataset.tab = t.id;
          b.textContent = t.label;
          b.addEventListener("click", () => {
            ui.tab = t.id;
            syncTabs();
            renderAll();
          });
          subWrap.appendChild(b);
        }
      } else {
        subWrap.style.display = "none";
      }
    }

    // Show active section only
    for (const name of ["today", "sessions", "units", "subjects", "vault", "schedule", "milestones", "quizzes", "activities"]) {
      const sec = document.getElementById(`view-${name}`);
      if (sec) sec.style.display = ui.tab === name ? "" : "none";
    }
  }

  function syncFilterControls() {
    // Status pills (inside Filtros popover)
    document.querySelectorAll("#status-pills .fp-pill").forEach((b) => {
      b.classList.toggle("active", b.dataset.status === ui.status);
    });
    // Sort button
    const sortBtn = document.getElementById("btn-sort-toggle");
    if (sortBtn) {
      sortBtn.textContent = ui.sort === "DESC" ? "↓ Recientes" : "↑ Antiguas";
    }
    // Filter popover pills
    document.querySelectorAll("#term-pills .fp-pill").forEach((b) => {
      b.classList.toggle("active", b.dataset.term === ui.term);
    });
    const unitFilterSel = document.getElementById("unit-filter-select");
    if (unitFilterSel) unitFilterSel.value = ui.unit;
    const chkSkip = document.getElementById("chk-show-skipped");
    if (chkSkip) chkSkip.checked = ui.status === "SKIPPED";

    // Contador de filtros del popover (estado/unidad están visibles en la barra)
    let activeCount = 0;
    if (ui.term !== "ALL") activeCount++;
    if (ui.status === "SKIPPED") activeCount++;
    const countBadge = document.getElementById("filters-active-count");
    if (countBadge) {
      countBadge.textContent = `${activeCount}`;
      countBadge.classList.toggle("hidden", activeCount === 0);
    }
    const fBtn = document.getElementById("btn-filters-popover");
    if (fBtn) fBtn.classList.toggle("is-active-filter", activeCount > 0);

    // Etiquetas solo para filtros que no se ven en la barra principal
    const tagsWrap = document.getElementById("active-filter-tags");
    if (tagsWrap) {
      tagsWrap.replaceChildren();
      const mkTag = (label, onRemove) => {
        const span = document.createElement("button");
        span.type = "button";
        span.className = "active-ftag";
        span.innerHTML = `<span>${label}</span><span class="ftag-x">×</span>`;
        span.addEventListener("click", onRemove);
        tagsWrap.appendChild(span);
      };
      if (ui.term !== "ALL") {
        const tMap = { T1: "1º Trim", T2: "2º Trim", REP: "Repaso" };
        mkTag(`Trim: ${tMap[ui.term] || ui.term}`, () => { ui.term = "ALL"; renderAll(); });
      }
      if (ui.status === "SKIPPED") {
        mkTag("Solo desactivadas", () => { ui.status = "ALL"; renderAll(); });
      }
    }

    // Batch drawer visibility
    const bulkDrawer = document.getElementById("bulk-drawer");
    if (bulkDrawer) bulkDrawer.classList.toggle("hidden", !ui.bulkOpen);
    const bulkBtn = document.getElementById("btn-toggle-bulk");
    if (bulkBtn) bulkBtn.classList.toggle("is-active-filter", ui.bulkOpen);
  }

  function renderAll(fromClock = false) {
    const now = new Date();
    const allSessions = generateSessions(now);
    if (!fromClock) saveNavState();
    applyCompactMode();
    syncTabs();
    renderTopBanner(now);
    renderKPIs(allSessions);
    renderSubjectSelect(ui.subject);
    const requiredBanks = TAB_BANKS[ui.tab] || [];
    if (requiredBanks.length && !banksReady(requiredBanks)) {
      showTabBankLoading(ui.tab);
      scheduleBanks(requiredBanks);
      return;
    }
    if (ui.tab === "sessions") {
      syncFilterControls();
      renderSessions(allSessions);
    }
    if (ui.tab === "units") renderUnits(allSessions);
    if (ui.tab === "vault") renderVaultDirectory();
    if (ui.tab === "schedule") renderSchedule(now);
    if (ui.tab === "milestones") renderMilestones(allSessions, now);
    if (ui.tab === "quizzes" && !fromClock && window.TRACKER_QUIZ) {
      window.TRACKER_QUIZ.render();
    }
    if (ui.tab === "activities" && !fromClock && window.TRACKER_ACTIVITIES_APP) {
      window.TRACKER_ACTIVITIES_APP.render();
    }
    if (!fromClock && window.TRACKER_AUTO_UI) {
      window.TRACKER_AUTO_UI.render();
    }
  }

  function populateSelects() {
    // Modal Subject Selects
    const exSel = document.getElementById("extra-subject");
    const cuSel = document.getElementById("cu-subject");
    const muSubj = document.getElementById("mu-subject");
    const remSubj = document.getElementById("rem-subject");
    exSel.replaceChildren();
    cuSel.replaceChildren();
    muSubj.replaceChildren();
    remSubj.replaceChildren();

    const optAll = document.createElement("option");
    optAll.value = "ALL";
    optAll.textContent = "Todas las asignaturas";
    cuSel.appendChild(optAll);

    const optNone = document.createElement("option");
    optNone.value = "";
    optNone.textContent = "General / Sin asignatura";
    remSubj.appendChild(optNone);

    for (const [key, subj] of Object.entries(DATA.subjects)) {
      for (const sel of [exSel, cuSel, muSubj, remSubj]) {
        const o = document.createElement("option");
        o.value = key;
        o.textContent = subj.name;
        sel.appendChild(o);
      }
    }

    // Modal Unit Selects
    const extraUnit = document.getElementById("extra-unit");
    const cuUnit = document.getElementById("cu-unit");
    const muUnit = document.getElementById("mu-unit");
    extraUnit.replaceChildren();
    cuUnit.replaceChildren();
    muUnit.replaceChildren();

    const addOpt = (sel, val, txt) => {
      const o = document.createElement("option");
      o.value = val;
      o.textContent = txt;
      sel.appendChild(o);
    };

    addOpt(extraUnit, "", "Sin unidad");
    addOpt(cuUnit, "__KEEP__", "No cambiar unidad");
    addOpt(cuUnit, "", "Quitar unidad");

    for (const uo of DATA.unitOptions) {
      addOpt(extraUnit, uo.id, uo.label);
      addOpt(cuUnit, uo.id, uo.label);
      addOpt(muUnit, uo.id, uo.label);
    }

    // Inline unit filter select (inside Clases)
    const unitFilterSelect = document.getElementById("unit-filter-select");
    if (unitFilterSelect) {
      unitFilterSelect.replaceChildren();
      const addUnitOpt = (val, label) => {
        const o = document.createElement("option");
        o.value = val;
        o.textContent = label;
        unitFilterSelect.appendChild(o);
      };
      addUnitOpt("ALL", "Todas las unidades");
      addUnitOpt("NONE", "Sin unidad");
      for (const uo of DATA.unitOptions) addUnitOpt(uo.id, uo.label);
      unitFilterSelect.value = ui.unit;
    }

    const bulkPills = document.getElementById("bulk-unit-pills");
    if (bulkPills) {
      bulkPills.replaceChildren();
      const mkBulkPill = (val, label) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "fp-pill";
        b.dataset.bulkunit = val;
        b.textContent = label;
        bulkPills.appendChild(b);
      };
      for (const uo of DATA.unitOptions) mkBulkPill(uo.id, uo.short);
      mkBulkPill("", "Quitar");
    }

    // Autocomplete list for Obsidian document picker
    const dl = document.getElementById("obsidian-files-datalist");
    if (dl) {
      dl.replaceChildren();
      for (const f of FILES_INDEX.files || []) {
        const o = document.createElement("option");
        o.value = f;
        dl.appendChild(o);
      }
    }
  }

  function initEvents() {
    const closePopovers = () => {
      document.querySelectorAll(".popover-menu, .filter-popover").forEach((el) => el.classList.add("hidden"));
      document.querySelectorAll('[aria-expanded="true"]').forEach((el) => el.setAttribute("aria-expanded", "false"));
    };

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".quick-add-wrap, .tools-menu-wrap, .filter-popover-wrap")) {
        closePopovers();
      }
    });

    // Primary Sidebar & Mobile Bottom Nav (4 Areas)
    const handleAreaClick = (e) => {
      const btn = e.target.closest("[data-area]");
      if (!btn) return;
      const areaKey = btn.dataset.area;
      ui.tab = areaLastTab[areaKey] || AREAS[areaKey]?.tabs?.[0]?.id || "today";
      closePopovers();
      syncTabs();
      renderAll();
      window.scrollTo({ top: 0, behavior: "instant" });
    };
    document.getElementById("sidebar-nav").addEventListener("click", handleAreaClick);
    document.getElementById("mobile-nav").addEventListener("click", handleAreaClick);

    // Quick-jump tiles on Hoy dashboard
    document.querySelectorAll("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.tab = btn.dataset.jump;
        syncTabs();
        renderAll();
      });
    });

    // Quick-add & Tools popovers in Desktop Sidebar
    const bindPopover = (btnId, menuId) => {
      const btn = document.getElementById(btnId);
      const menu = document.getElementById(menuId);
      if (!btn || !menu) return;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const willOpen = menu.classList.contains("hidden");
        closePopovers();
        if (willOpen) {
          menu.classList.remove("hidden");
          btn.setAttribute("aria-expanded", "true");
        }
      });
    };
    bindPopover("btn-quick-add", "menu-quick-add");
    bindPopover("btn-tools-menu", "menu-tools");
    bindPopover("btn-filters-popover", "filter-popover-panel");
    bindPopover("btn-vault-filters", "vault-filter-popover");

    // Prometeo Modal trigger (Desktop + Mobile)
    const openPrometeo = () => {
      closePopovers();
      if (window.TRACKER_AUTO_UI) window.TRACKER_AUTO_UI.openModal();
    };
    const btnPrometeo = document.getElementById("btn-prometeo");
    if (btnPrometeo) btnPrometeo.addEventListener("click", openPrometeo);
    const btnMobPrometeo = document.getElementById("btn-mobile-prometeo");
    if (btnMobPrometeo) btnMobPrometeo.addEventListener("click", openPrometeo);

    // Mobile Topbar quick actions
    const mobSync = document.getElementById("btn-mobile-sync");
    if (mobSync) mobSync.addEventListener("click", () => document.getElementById("btn-sync")?.click());

    const openMobileSheet = (title, items) => {
      const sheet = document.getElementById("modal-mobile-sheet");
      const ttl = document.getElementById("mobile-sheet-title");
      const body = document.getElementById("mobile-sheet-body");
      if (!sheet || !body) return;
      ttl.textContent = title;
      body.replaceChildren();
      for (const it of items) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "sheet-item";
        b.innerHTML = `<span class="sheet-ico">${iconSvg(it.icon || "file", 16)}</span><span>${escHtml(it.label)}</span>`;
        b.addEventListener("click", () => {
          sheet.classList.add("hidden");
          it.action();
        });
        body.appendChild(b);
      }
      sheet.classList.remove("hidden");
    };

    const btnMobTools = document.getElementById("btn-mobile-tools");
    if (btnMobTools) {
      btnMobTools.addEventListener("click", () => {
        openMobileSheet("Herramientas", [
          { icon: "book", label: "Añadir clase extra / tutoría", action: () => document.getElementById("btn-add-extra")?.click() },
          { icon: "bolt", label: "Ponerse al día (rango de fechas)", action: () => document.getElementById("btn-catchup")?.click() },
          { icon: "bolt", label: "Configurar Prometeo Auto", action: openPrometeo },
          { icon: "sync", label: "Sincronización PC ↔ Android", action: () => document.getElementById("btn-sync")?.click() },
          { icon: "sync", label: "Re-sincronizar carpetas DAW2", action: () => document.getElementById("btn-resync-vault")?.click() },
          { icon: "file", label: "Copiar script FP (copiaFP.js)", action: () => document.getElementById("btn-copy-fp")?.click() },
          { icon: "file", label: "Copiar script Máster (copiaMASTER.js)", action: () => document.getElementById("btn-copy-master")?.click() },
          { icon: "compact", label: "Alternar modo compacto", action: () => document.getElementById("btn-compact")?.click() },
          { icon: "theme", label: "Cambiar tema claro / oscuro", action: () => document.getElementById("btn-theme-toggle")?.click() },
          { icon: "file", label: "Atajos de teclado", action: () => document.getElementById("btn-shortcuts")?.click() },
        ]);
      });
    }

    const btnResyncVault = document.getElementById("btn-resync-vault");
    if (btnResyncVault) {
      btnResyncVault.addEventListener("click", () => {
        closePopovers();
        if (!confirm("¿Re-sincronizar todas las clases activas contra los apuntes .md existentes en tus carpetas DAW2?\n\n(Se respetan las clases ya marcadas con Motivo y tus checks de Repasar.)")) {
          return;
        }
        const res = reconcileAllSessionsFromVault(generateSessions(new Date()), {
          resetSkipped: false,
          clearUnmatched: true,
          silent: false,
        });
        showToast(`📂 Sincronizado: ${res.matched} redactadas · ${res.unmatched} sin redactar`);
      });
    }

    // Zero-Select Controls inside Clases
    document.getElementById("status-pills").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-status]");
      if (!btn) return;
      ui.status = btn.dataset.status;
      renderAll();
    });

    document.getElementById("btn-sort-toggle").addEventListener("click", () => {
      ui.sort = ui.sort === "DESC" ? "ASC" : "DESC";
      renderAll();
    });

    document.getElementById("term-pills").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-term]");
      if (!btn) return;
      ui.term = btn.dataset.term;
      renderAll();
    });

    const unitFilterSelect = document.getElementById("unit-filter-select");
    if (unitFilterSelect) {
      unitFilterSelect.addEventListener("change", (e) => {
        ui.unit = e.target.value;
        renderAll();
      });
    }

    const subjectSelect = document.getElementById("subject-select");
    if (subjectSelect) {
      subjectSelect.addEventListener("change", (e) => {
        ui.subject = e.target.value;
        renderAll();
      });
    }

    document.getElementById("chk-show-skipped").addEventListener("change", (e) => {
      ui.status = e.target.checked ? "SKIPPED" : "ALL";
      renderAll();
    });

    document.getElementById("btn-filters-reset").addEventListener("click", () => {
      ui.status = "ALL";
      ui.term = "ALL";
      ui.unit = "ALL";
      closePopovers();
      renderAll();
    });

    document.getElementById("btn-quick-watch").addEventListener("click", () => {
      if (!window.TRACKER_AUTO_UI) return;
      if (!window.TRACKER_AUTO_UI.isLocalBridge()) {
        window.TRACKER_AUTO_UI.openModal();
        return;
      }
      const subj = ui.subject !== "ALL" && window.TRACKER_AUTOTRANSCRIBE?.subjects?.[ui.subject]?.enabled ? ui.subject : "ALL";
      window.TRACKER_AUTO_UI.triggerWatch(subj);
    });

    const runSearchFilter = debounce(() => renderAll(), 150);
    document.getElementById("filter-search").addEventListener("input", (e) => {
      ui.search = e.target.value;
      runSearchFilter();
    });

    // Collapsible Batch Drawer
    document.getElementById("btn-toggle-bulk").addEventListener("click", () => {
      ui.bulkOpen = !ui.bulkOpen;
      syncFilterControls();
    });

    document.getElementById("bulk-unit-pills").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-bulkunit]");
      if (!btn) return;
      const targetUnit = btn.dataset.bulkunit;
      const visible = getFilteredSessions(generateSessions(new Date())).filter((s) => !s.rec.skipped);
      if (visible.length === 0) return;
      const msg = targetUnit
        ? `¿Asignar "${unitLabel(targetUnit)}" a las ${visible.length} clases visibles?`
        : `¿Quitar la unidad asignada a las ${visible.length} clases visibles?`;
      if (!confirm(msg)) return;
      for (const s of visible) updateRecord(s.id, { unit: targetUnit });
      showToast(`${visible.length} clases etiquetadas (${targetUnit ? unitShort(targetUnit) : "sin unidad"})`);
      renderAll();
    });

    // Bulk phase actions
    document.querySelector(".bulk-actions").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-bulk]");
      if (!btn) return;
      const action = btn.dataset.bulk;
      const visible = getFilteredSessions(generateSessions(new Date())).filter((s) => !s.rec.skipped);
      if (visible.length === 0) return;

      const labelMap = { r: "redactadas", p: "repasadas", clear: "desmarcadas" };
      if (!confirm(`¿Aplicar "${labelMap[action]}" a las ${visible.length} clases visibles ahora mismo?`)) return;

      for (const s of visible) {
        if (action === "clear") updateRecord(s.id, { r: false, p: false });
        else updateRecord(s.id, { [action]: true });
      }
      showToast(`${visible.length} clases actualizadas`);
      renderAll();
    });

    // Modal helpers
    const closeAllModals = () => {
      closePopovers();
      const actModal = document.getElementById("modal-activity");
      if (actModal && !actModal.classList.contains("hidden")) {
        document.getElementById("act-close-btn")?.click();
      }
      document.querySelectorAll(".modal-backdrop").forEach((m) => m.classList.add("hidden"));
    };
    document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", closeAllModals));
    document.querySelectorAll(".modal-backdrop").forEach((bd) => {
      bd.addEventListener("click", (e) => {
        if (e.target !== bd) return;
        if (bd.id === "modal-activity") {
          document.getElementById("act-close-btn")?.click();
          return;
        }
        closeAllModals();
      });
    });

    // Add Extra Class
    document.getElementById("btn-add-extra").addEventListener("click", () => {
      closePopovers();
      document.getElementById("extra-date").value = toYMD(new Date());
      document.getElementById("extra-note").value = "";
      document.getElementById("extra-unit").value = ui.unit !== "ALL" && ui.unit !== "NONE" ? ui.unit : "";
      if (ui.subject !== "ALL") document.getElementById("extra-subject").value = ui.subject;
      document.getElementById("modal-extra").classList.remove("hidden");
    });

    document.getElementById("form-extra").addEventListener("submit", (e) => {
      e.preventDefault();
      const date = document.getElementById("extra-date").value;
      const start = document.getElementById("extra-time").value;
      const subject = document.getElementById("extra-subject").value;
      const unit = document.getElementById("extra-unit").value;
      const note = document.getElementById("extra-note").value.trim();
      const id = `extra_${date}_${start}_${subject}_${Date.now()}`;
      state.extras.push({ id, date, start, end: "", subject });
      if (note || unit) state.records[id] = { r: false, p: false, note, skipped: false, unit, doc: "" };
      saveState();
      closeAllModals();
      showToast("Clase extra añadida");
      renderAll();
    });

    // Quick Catch-up / Date-range Tagging Modal
    const openCatchupModal = () => {
      closePopovers();
      document.getElementById("cu-from").value = DATA.courseStart;
      document.getElementById("cu-until").value = toYMD(new Date());
      document.getElementById("cu-unit").value = "__KEEP__";
      if (ui.subject !== "ALL") document.getElementById("cu-subject").value = ui.subject;
      document.getElementById("modal-catchup").classList.remove("hidden");
    };
    document.getElementById("btn-catchup").addEventListener("click", openCatchupModal);
    const todayCatchup = document.getElementById("btn-today-catchup");
    if (todayCatchup) todayCatchup.addEventListener("click", openCatchupModal);

    document.getElementById("form-catchup").addEventListener("submit", (e) => {
      e.preventDefault();
      const subj = document.getElementById("cu-subject").value;
      const from = document.getElementById("cu-from").value;
      const until = document.getElementById("cu-until").value;
      const cuUnit = document.getElementById("cu-unit").value;
      const setR = document.getElementById("cu-r").checked;
      const setP = document.getElementById("cu-p").checked;
      if (!setR && !setP && cuUnit === "__KEEP__") {
        showToast("Selecciona al menos una fase o una unidad");
        return;
      }
      const all = generateSessions(new Date()).filter(
        (s) => !s.rec.skipped && s.date >= from && s.date <= until && (subj === "ALL" || s.subject === subj)
      );
      for (const s of all) {
        const patch = {};
        if (setR) patch.r = true;
        if (setP) patch.p = true;
        if (cuUnit !== "__KEEP__") patch.unit = cuUnit;
        updateRecord(s.id, patch);
      }
      closeAllModals();
      showToast(`Actualizadas ${all.length} clases (${formatFullDate(from)} – ${formatFullDate(until)})`);
      renderAll();
    });

    // Add Unit Card Modal
    document.getElementById("btn-add-unit").addEventListener("click", () => {
      if (ui.unitsSubject !== "ALL") document.getElementById("mu-subject").value = ui.unitsSubject;
      document.getElementById("mu-title").value = "";
      document.getElementById("modal-unit").classList.remove("hidden");
    });

    document.getElementById("form-unit").addEventListener("submit", (e) => {
      e.preventDefault();
      const subj = document.getElementById("mu-subject").value;
      const unitId = document.getElementById("mu-unit").value;
      const title = document.getElementById("mu-title").value.trim();
      updateUnitMeta(subj, unitId, title ? { title } : {});
      closeAllModals();
      showToast(`${DATA.subjects[subj].short} · ${unitLabel(unitId)} guardada`);
      renderAll();
    });

    // Copy transcript helper scripts to clipboard (with file:// fallback)
    async function copyScript(text, label) {
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(text);
        } else {
          throw new Error("fallback");
        }
      } catch {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      showToast(`✓ Script ${label} copiado — pégalo en Consola (F12)`);
    }

    document.getElementById("btn-copy-fp").addEventListener("click", () => {
      copyScript(DATA.copyScripts.fp, "FP (copiaFP.js)");
    });

    document.getElementById("btn-copy-master").addEventListener("click", () => {
      copyScript(DATA.copyScripts.master, "Máster (copiaMASTER.js)");
    });

    // Calendar navigation & milestone filter
    document.getElementById("cal-prev").addEventListener("click", () => {
      ui.calMonth--;
      if (ui.calMonth < 0) { ui.calMonth = 11; ui.calYear--; }
      renderAll();
    });
    document.getElementById("cal-next").addEventListener("click", () => {
      ui.calMonth++;
      if (ui.calMonth > 11) { ui.calMonth = 0; ui.calYear++; }
      renderAll();
    });
    document.getElementById("cal-today").addEventListener("click", () => {
      const d = new Date();
      ui.calYear = d.getFullYear();
      ui.calMonth = d.getMonth();
      ui.calSelected = toYMD(d);
      renderAll();
    });
    document.getElementById("milestones-filter").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-mfilter]");
      if (!btn) return;
      ui.milestoneFilter = btn.dataset.mfilter;
      renderAll();
    });

    document.getElementById("units-review-filter").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-ufilter]");
      if (!btn) return;
      ui.unitsReviewFilter = btn.dataset.ufilter;
      renderAll();
    });

    const unitsSubjectSelect = document.getElementById("units-subject-select");
    if (unitsSubjectSelect) {
      unitsSubjectSelect.addEventListener("change", (e) => {
        ui.unitsSubject = e.target.value;
        renderAll();
      });
    }

    document.getElementById("vault-filter-pills")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-vfilter]");
      if (!btn) return;
      ui.vaultFilter = btn.dataset.vfilter;
      closePopovers();
      renderVaultDirectory();
    });

    const vaultSubjectSelect = document.getElementById("vault-subject-select");
    if (vaultSubjectSelect) {
      vaultSubjectSelect.addEventListener("change", (e) => {
        ui.vaultSubject = e.target.value;
        renderVaultDirectory();
      });
    }

    const runVaultSearch = debounce(() => renderVaultDirectory(), 150);
    document.getElementById("vault-search")?.addEventListener("input", (e) => {
      ui.vaultSearch = e.target.value;
      runVaultSearch();
    });

    // Custom Reminder Modal
    document.getElementById("btn-add-reminder").addEventListener("click", () => openReminderModal());
    document.getElementById("btn-add-reminder-2").addEventListener("click", () => openReminderModal());
    document.getElementById("form-reminder").addEventListener("submit", (e) => {
      e.preventDefault();
      const title = document.getElementById("rem-title").value.trim();
      const date = document.getElementById("rem-date").value;
      const type = document.getElementById("rem-type").value;
      const subject = document.getElementById("rem-subject").value;
      if (!title || !date) return;
      state.reminders.push({
        id: `rem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        date,
        title,
        subject,
        type,
        done: false,
      });
      saveState();
      closeAllModals();
      showToast("Recordatorio añadido al calendario");
      renderAll();
    });

    // Obsidian Document Link Modal
    document.getElementById("form-doc").addEventListener("submit", (e) => {
      e.preventDefault();
      if (!docModalSession) return;
      const val = document.getElementById("doc-path").value.trim().replace(/^\/+/, "");
      const auto = computeAutoDocPath(docModalSession);
      updateRecord(docModalSession.id, { doc: val === auto ? "" : val });
      closeAllModals();
      showToast(val ? `Vínculo Obsidian guardado: ${val}` : "Vínculo Obsidian borrado");
      renderAll();
    });

    document.getElementById("btn-doc-reset").addEventListener("click", () => {
      if (!docModalSession) return;
      updateRecord(docModalSession.id, { doc: "" });
      closeAllModals();
      showToast("Ruta restaurada a automática (U<N>C<K><SIGLAS>.md)");
      renderAll();
    });

    // Compact Mode toggle
    const toggleCompact = () => {
      closePopovers();
      state.prefs = { ...(state.prefs || {}), compact: !state.prefs?.compact };
      saveState();
      applyCompactMode();
      showToast(state.prefs.compact ? "Modo compacto activado" : "Modo normal activado");
    };
    document.getElementById("btn-compact").addEventListener("click", toggleCompact);

    const themeBtn = document.getElementById("btn-theme-toggle");
    if (themeBtn) {
      themeBtn.addEventListener("click", () => {
        closePopovers();
        toggleTheme();
      });
    }

    // Shortcuts Help Modal
    document.getElementById("btn-shortcuts").addEventListener("click", () => {
      closePopovers();
      document.getElementById("modal-shortcuts").classList.remove("hidden");
    });

    const applyAutoSessionsBtn = document.getElementById("btn-apply-auto-sessions");
    if (applyAutoSessionsBtn) {
      applyAutoSessionsBtn.addEventListener("click", () => {
        const applied = applyAutoTranscribedToSessions(generateSessions(new Date()));
        showToast(applied > 0 ? `✓ ${applied} clase(s) marcadas como Redactadas y vinculadas` : "Ya estaban todas aplicadas");
      });
    }

    const AREA_KEYS = { "1": "today", "2": "study", "3": "agenda", "4": "train" };
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeAllModals();
        return;
      }
      const tgt = e.target;
      if (tgt && (tgt.tagName === "INPUT" || tgt.tagName === "TEXTAREA" || tgt.tagName === "SELECT" || tgt.isContentEditable)) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (window.TRACKER_QUIZ && window.TRACKER_QUIZ.isQuizActive()) return;

      if (e.key === "/") {
        e.preventDefault();
        ui.tab = "sessions";
        syncTabs();
        renderAll();
        document.getElementById("filter-search").focus();
      } else if (AREA_KEYS[e.key]) {
        const areaKey = AREA_KEYS[e.key];
        ui.tab = areaLastTab[areaKey] || AREAS[areaKey].tabs[0].id;
        syncTabs();
        renderAll();
      } else if (e.key.toLowerCase() === "c") {
        toggleCompact();
      } else if (e.key.toLowerCase() === "f") {
        copyScript(DATA.copyScripts.fp, "FP (copiaFP.js)");
      } else if (e.key.toLowerCase() === "m") {
        copyScript(DATA.copyScripts.master, "Máster (copiaMASTER.js)");
      } else if (e.key.toLowerCase() === "a") {
        if (window.TRACKER_AUTO_UI) window.TRACKER_AUTO_UI.openModal();
      } else if (e.key === "?") {
        document.getElementById("modal-shortcuts").classList.toggle("hidden");
      }
    });
  }

  populateSelects();
  initEvents();
  applyTheme(getSavedTheme());
  if (window.TRACKER_QUIZ) {
    window.TRACKER_QUIZ.init({
      getSubjects: () => DATA.subjects,
      showToast,
      getUnitMastery: (subj, unitId) => getUnitMeta(subj, unitId),
      bumpUnitMastery: (subj, unitId) => {
        const cur = getUnitMeta(subj, unitId).reviewCount || 0;
        const next = Math.min(MASTERY_MAX, cur + 1);
        updateUnitMeta(subj, unitId, { reviewCount: next, repasadaAt: toYMD(new Date()) });
        showToast(`✓ ${DATA.subjects[subj]?.short || subj} · ${unitId}: ${MASTERY_LEVELS[next].label} (${MASTERY_LEVELS[next].pct}%)`);
      },
      switchToQuizTab: () => {
        ui.tab = "quizzes";
        syncTabs();
      },
    });
  }
  if (window.TRACKER_ACTIVITIES_APP) {
    window.TRACKER_ACTIVITIES_APP.init({
      getSubjects: () => DATA.subjects,
      showToast,
      switchToActivitiesTab: () => {
        ui.tab = "activities";
        syncTabs();
      },
    });
  }
  if (window.TRACKER_AUTO_UI) {
    window.TRACKER_AUTO_UI.init({
      showToast,
      vaultName: DATA.obsidianVault || "DAW2",
      getActiveSubject: () => ui.subject,
      jumpToAutoVideos: () => {
        ui.tab = "sessions";
        ui.subject = "ALL";
        ui.status = "ALL";
        syncTabs();
        renderAll();
      },
      countUnappliedAuto: () => countUnappliedAutoSessions(generateSessions(new Date())),
      applyAutoToSessions: () => applyAutoTranscribedToSessions(generateSessions(new Date())),
      onBridgeReady: () => {
        refreshLiveIndexes();
        const applied = applyAutoTranscribedToSessions(generateSessions(new Date()), true);
        const activeEl = document.activeElement;
        const typingInModal = activeEl && activeEl.closest && activeEl.closest("#modal-prometeo");
        if (!typingInModal) renderAll();
        if (applied > 0) {
          showToast(`✓ Sincronizadas ${applied} clases redactadas desde tu PC`);
        }
      },
    });
  }
  if (window.TRACKER_SYNC) {
    window.TRACKER_SYNC.init({
      showToast,
      onRemoteApplied: () => {
        state = loadState();
        if (window.TRACKER_QUIZ) window.TRACKER_QUIZ.reloadFromStorage();
        if (window.TRACKER_ACTIVITIES_APP) window.TRACKER_ACTIVITIES_APP.reloadFromStorage();
        renderAll();
      },
    });
  }
  // Migrate any legacy camelCase/lowercase folder prefixes stored in localStorage
  const LEGACY_FOLDER_PREFIXES = [
    ["entornoServidor/", "EntornoServidor/"],
    ["entornoCliente/", "EntornoCliente/"],
    ["computacionNube/", "ComputacionNube/"],
    ["sostenibilidad/", "Sostenibilidad/"],
  ];
  let migratedDocs = 0;
  for (const rec of Object.values(state.records || {})) {
    if (!rec || typeof rec.doc !== "string" || !rec.doc) continue;
    for (const [oldP, newP] of LEGACY_FOLDER_PREFIXES) {
      if (rec.doc.startsWith(oldP)) {
        rec.doc = newP + rec.doc.slice(oldP.length);
        rec._ts = Date.now();
        migratedDocs++;
        break;
      }
    }
  }
  if (migratedDocs > 0) saveState();

  // One-time full clean registration of all DAW2 classes from Prometeo + vault folders (DAW2/<subject>/U*/*.md)
  const VAULT_RESYNC_VERSION = "2026-12-01-full-v3";
  if (FILES_INDEX.classNotes && state.prefs?.vaultResyncVersion !== VAULT_RESYNC_VERSION) {
    const res = reconcileAllSessionsFromVault(generateSessions(new Date()), {
      resetSkipped: true,
      clearUnmatched: true,
      silent: true,
    });
    state.prefs = { ...(state.prefs || {}), vaultResyncVersion: VAULT_RESYNC_VERSION };
    saveState();
    if (res.matched > 0) {
      showToast(`📂 Registradas ${res.matched} clases redactadas desde tus carpetas DAW2`);
    }
  } else {
    // Automatically link & mark completed auto-transcribed notes on load
    applyAutoTranscribedToSessions(generateSessions(new Date()), true);
  }
  const TIME_BOUNDARY_MINUTES = new Set();
  for (const slot of DATA.schedule || []) {
    TIME_BOUNDARY_MINUTES.add(timeToMinutes(slot.start));
    TIME_BOUNDARY_MINUTES.add(timeToMinutes(slot.end));
  }
  for (const sp of DATA.specialSessions || []) {
    if (sp.start) TIME_BOUNDARY_MINUTES.add(timeToMinutes(sp.start));
    if (sp.end) TIME_BOUNDARY_MINUTES.add(timeToMinutes(sp.end));
  }
  let lastClockTick = new Date();

  function clockTick() {
    const now = new Date();
    const prev = lastClockTick;
    lastClockTick = now;
    updateClockLabels(now);
    const dayChanged = toYMD(prev) !== toYMD(now);
    let crossedBoundary = dayChanged;
    if (!crossedBoundary) {
      const prevMin = prev.getHours() * 60 + prev.getMinutes();
      const nowMin = now.getHours() * 60 + now.getMinutes();
      for (const boundary of TIME_BOUNDARY_MINUTES) {
        if (boundary > prevMin && boundary <= nowMin) {
          crossedBoundary = true;
          break;
        }
      }
    }
    if (crossedBoundary) renderAll(true);
  }

  migrateMasteryScale();
  renderAll();
  setInterval(clockTick, 60000);
})();
