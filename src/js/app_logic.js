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

  // Generate all scheduled + extra sessions up to NOW
  function generateSessions(now = new Date(), deps = {}) {
    const {
      data,
      extras = [],
      getRecord,
      autoByKey = new Map(),
      noteByKey = new Map(),
      unitKey = (subject, unitId) => `${subject}__${unitId}`,
    } = deps;
    const todayYMD = toYMD(now);
    const nowMin = now.getHours() * 60 + now.getMinutes();

    const startDate = parseYMD(data.courseStart);
    const maxDate = parseYMD(todayYMD < data.reviewPeriod.end ? todayYMD : data.reviewPeriod.end);

    const sessions = [];
    const cur = new Date(startDate);
    while (cur <= maxDate) {
      const ymd = toYMD(cur);
      const dow = cur.getDay();
      if (dow >= 1 && dow <= 5 && isLectivoDate(ymd, data)) {
        for (const slot of data.schedule) {
          if (slot.day !== dow) continue;
          const subjStart = data.subjects[slot.subject]?.startDate;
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
            term: getTermForDate(ymd, data),
            isExtra: false,
          });
        }
      }
      cur.setDate(cur.getDate() + 1);
    }

    for (const sp of data.specialSessions || []) {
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
          term: getTermForDate(sp.date, data),
          isExtra: false,
        });
      }
    }

    for (const ex of extras) {
      sessions.push({
        id: ex.id,
        date: ex.date,
        start: ex.start,
        end: ex.end || "",
        subject: ex.subject,
        meet: "",
        term: getTermForDate(ex.date, data),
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
      const autoIt = autoByKey.get(sdKey);
      const noteIt = noteByKey.get(sdKey);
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

  function getFilteredSessions(allSessions, ui, deps = {}) {
    const { data, autoByKey = new Map(), getUnitMeta } = deps;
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
          const ar = autoByKey.get(`${s.subject}__${s.date}`);
          if (!ar || (ar.status !== "detected" && ar.status !== "pending_redaction" && ar.status !== "error")) return false;
        }
        if (ui.status === "NO_R" && r) return false;
        if (ui.status === "R_NO_P" && (!r || p)) return false;
        if (ui.status === "NO_P" && p) return false;
        if (ui.status === "DONE" && !isDone) return false;
      }

      if (q) {
        const subj = data.subjects[s.subject];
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
    generateSessions,
    getFilteredSessions,
  };
  window.TRACKER_APP_LOGIC = api;
})();
