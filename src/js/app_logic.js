"use strict";
// Utilidades puras de fechas, formato y catálogo (sin DOM ni estado global).
// Se carga antes de app.js y expone window.TRACKER_APP_LOGIC.
(() => {
  const DAYS_ES = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
  const MONTHS_ES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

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


  function escHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[ch]));
  }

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

  function getTermForDate(ymd, data) {
    for (const term of data.terms) {
      if (ymd >= term.start && ymd <= term.end) return term.id;
    }
    return ymd < data.terms[1].start ? "T1" : "T2";
  }

  function isLectivoDate(ymd, data) {
    if (data.holidays[ymd]) return false;
    const inLive = ymd >= data.courseStart && ymd <= data.liveClassesEnd;
    const inReview = ymd >= data.reviewPeriod.start && ymd <= data.reviewPeriod.end;
    return inLive || inReview;
  }

  function timeToMinutes(hhmm) {
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
  }

  function unitOrderIndex(unitId, unitOptions) {
    if (!unitId) return 999;
    const idx = unitOptions.findIndex((u) => u.id === unitId);
    return idx === -1 ? 998 : idx;
  }

  function unitLabel(unitId, unitOptions) {
    if (!unitId) return "Sin unidad asignada";
    const found = unitOptions.find((u) => u.id === unitId);
    return found ? found.label : unitId;
  }

  function unitShort(unitId, unitOptions) {
    if (!unitId) return "—";
    const found = unitOptions.find((u) => u.id === unitId);
    return found ? found.short : unitId;
  }

  function emptyState() {
    return { records: {}, extras: [], units: {}, reminders: [], prefs: { compact: false } };
  }

  function normalizeState(parsed) {
    if (!parsed || typeof parsed !== "object") return emptyState();
    return {
      records: parsed.records && typeof parsed.records === "object" ? parsed.records : {},
      extras: Array.isArray(parsed.extras) ? parsed.extras : [],
      units: parsed.units && typeof parsed.units === "object" ? parsed.units : {},
      reminders: Array.isArray(parsed.reminders) ? parsed.reminders : [],
      prefs: parsed.prefs && typeof parsed.prefs === "object" ? parsed.prefs : { compact: false },
    };
  }

  function skipReasonLabel(val) {
    if (!val) return "";
    return SKIP_REASONS.find((o) => o.value === val)?.label || val;
  }

  const api = {
    DAYS_ES,
    MONTHS_ES,
    SKIP_REASONS,
    escHtml,
    pad2,
    toYMD,
    parseYMD,
    formatShortDate,
    formatFullDate,
    getMondayYMD,
    getTermForDate,
    isLectivoDate,
    timeToMinutes,
    unitOrderIndex,
    unitLabel,
    unitShort,
    skipReasonLabel,
    emptyState,
    normalizeState,
  };
  window.TRACKER_APP_LOGIC = api;
})();
