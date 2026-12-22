"use strict";
// Lógica pura de cuestionarios (Índice K, conteos, etiquetas y parser de importación).
// Se carga antes de quiz.js y expone window.TRACKER_QUIZ_LOGIC.
(() => {
  const DEFAULT_PROGRESS_RESET_AT = "2026-12-08T13:30:00.000Z";
  const LETTERS = ["A", "B", "C", "D", "E", "F"];

  const EVAL_TYPES = {
    kahoot:   { key: "kahoot",   label: "Kahoot del profesor",             short: "Kahoot",    weight: 1.00, isGlobal: true,  color: "#f472b6" },
    ai_unit:  { key: "ai_unit",  label: "Examen IA de unidad (30 preg.)",  short: "IA Unidad", weight: 0.90, isGlobal: true,  color: "#a78bfa" },
    exalumno: { key: "exalumno", label: "Examen de exalumno",              short: "Exalumno",  weight: 0.70, isGlobal: true,  color: "#38bdf8" },
    ai_class: { key: "ai_class", label: "Examen IA de clase (10 preg.)",   short: "IA Clase",  weight: 0.30, isGlobal: false, color: "#2dd4bf" },
  };


  function getAttemptMultiplier(attemptNum) {
    const n = Math.max(1, Number(attemptNum) || 1);
    if (n === 1) return 1.00;
    if (n === 2) return 0.50;
    if (n === 3) return 0.25;
    return 0.15;
  }

  function getAgeFactor(dateIso, nowMs = Date.now()) {
    const ts = Date.parse(dateIso || "");
    if (!Number.isFinite(ts)) return 1.00;
    const days = Math.max(0, (nowMs - ts) / 86400000);
    if (days <= 7) return 1.00;
    if (days <= 14) return 0.90;
    if (days <= 30) return 0.75;
    if (days <= 60) return 0.60;
    return Math.max(0.35, Number((0.60 * Math.pow(0.85, (days - 60) / 30)).toFixed(2)));
  }

  function inferEvalType(rec) {
    if (rec?.evalType && EVAL_TYPES[rec.evalType]) return rec.evalType;
    const ttl = String(rec?.title || "").toLowerCase();
    if (ttl.includes("kahoot")) return "kahoot";
    const details = Array.isArray(rec?.details) ? rec.details : [];
    const sources = new Set(details.map((d) => d?.q?.source).filter(Boolean));
    if (sources.size === 1 && sources.has("exalumno")) return "exalumno";
    if (rec?.classDoc) return "ai_class";
    if ((rec?.total || 0) <= 12 && !ttl.includes("unidad")) return "ai_class";
    return "ai_unit";
  }

  function formatQuizActionLabel(completedCount, scope) {
    const n = Math.max(0, Number(completedCount) || 0);
    const ordinals = ["primer", "segundo", "tercer", "cuarto"];
    const suffix = scope === "class" ? "de clase" : "de la unidad";
    if (n < ordinals.length) {
      return `Realizar ${ordinals[n]} cuestionario ${suffix}`;
    }
    return `Realizar cuestionario ${n + 1}`;
  }

  function countExistingDiskUnitQuizzes(subject, unitId, daw2Questions = []) {
    const normUnit = String(unitId || "").toUpperCase();
    const daw2 = Array.isArray(daw2Questions) ? daw2Questions : [];
    const n = daw2.filter((q) => q.subject === subject && String(q.unit || "").toUpperCase() === normUnit).length;
    return Math.floor(n / 30);
  }

  function isCountedForProgress(r, progressResetAt = DEFAULT_PROGRESS_RESET_AT) {
    if (!r || r.excludeFromProgress) return false;
    const cutoff = progressResetAt || DEFAULT_PROGRESS_RESET_AT;
    if (!cutoff) return true;
    const rMs = Date.parse(r.date || 0);
    const cMs = Date.parse(cutoff);
    if (!Number.isFinite(rMs) || !Number.isFinite(cMs)) return true;
    return rMs >= cMs;
  }

  function countCompletedForTarget({ subject, unitId = "", classDoc = "", evalType = null, onlyAiGenerated = false }, historyList = [], progressResetAt = DEFAULT_PROGRESS_RESET_AT) {
    const normUnit = String(unitId || "").toUpperCase();
    const normClass = String(classDoc || "");
    return (historyList || []).filter((r) => {
      if (!isCountedForProgress(r, progressResetAt)) return false;
      const sKeys = Array.isArray(r.subjectKeys) ? r.subjectKeys : [];
      if (sKeys.length !== 1 || sKeys[0] !== subject) return false;
      if (normUnit && String(r.unitId || "").toUpperCase() !== normUnit) return false;
      if (evalType && inferEvalType(r) !== evalType) return false;
      if (normClass && String(r.classDoc || "") !== normClass) return false;
      if (onlyAiGenerated && !String(r.quizVersionId || "").startsWith("aiq_")) return false;
      return true;
    }).length;
  }

  function countExistingAndCompletedQuizzes(scope, subject, unitId = "", classDoc = "", deps = {}) {
    const { history = [], progressResetAt = DEFAULT_PROGRESS_RESET_AT, daw2 = [] } = deps;
    if (scope === "class") {
      return countCompletedForTarget({ subject, unitId, classDoc, evalType: "ai_class" }, history, progressResetAt);
    }
    const diskCount = countExistingDiskUnitQuizzes(subject, unitId, daw2);
    const aiDoneCount = countCompletedForTarget(
      { subject, unitId, evalType: "ai_unit", onlyAiGenerated: true },
      history,
      progressResetAt
    );
    return diskCount + aiDoneCount;
  }

  function collectPreviousQuestionStems({ subject, unitId = "", classDoc = "" }, deps = {}) {
    const { history = [], daw2: daw2Questions = [] } = deps;
    const normUnit = String(unitId || "").toUpperCase();
    const normClass = String(classDoc || "");
    const stems = [];
    if (!normClass && normUnit) {
      const daw2 = Array.isArray(daw2Questions) ? daw2Questions : [];
      for (const q of daw2) {
        if (q.subject === subject && String(q.unit || "").toUpperCase() === normUnit && q.q) {
          stems.push(q.q);
        }
      }
    }
    for (const r of history) {
      const sKeys = Array.isArray(r.subjectKeys) ? r.subjectKeys : [];
      if (!sKeys.includes(subject)) continue;
      if (normUnit && String(r.unitId || "").toUpperCase() !== normUnit) continue;
      if (normClass && String(r.classDoc || "") !== normClass) continue;
      for (const d of (r.details || [])) {
        if (d?.q?.q) stems.push(d.q.q);
      }
    }
    return stems;
  }

  function computeUnitConsolidation(subject, unitId, historyList = [], nowMs = Date.now(), progressResetAt = DEFAULT_PROGRESS_RESET_AT) {
    const normUnit = String(unitId || "").toUpperCase();
    const matching = (historyList || [])
      .filter((r) => {
        if (!isCountedForProgress(r, progressResetAt)) return false;
        const sKeys = Array.isArray(r.subjectKeys) ? r.subjectKeys : [];
        return sKeys.length === 1 && sKeys[0] === subject && String(r.unitId || "").toUpperCase() === normUnit;
      })
      .sort((a, b) => Date.parse(a.date || 0) - Date.parse(b.date || 0));

    if (matching.length === 0) {
      return {
        subject,
        unitId: normUnit,
        count: 0,
        indexK: null,
        level: { key: "none", label: "Sin evaluar", color: "#94a3b8" },
        confidence: { label: "Sin datos", color: "#64748b", note: "Aún no hay evaluaciones completadas" },
        distinctModalities: 0,
        modalities: [],
        hasGlobalUnitExam: false,
        solidGlobalResults: false,
        pendingConditions: [],
        recommendations: ["Realiza el primer cuestionario de la unidad para iniciar el seguimiento."],
        evaluations: [],
      };
    }

    const bucketCounts = new Map();
    const modalities = new Set();
    let weightedSum = 0;
    let totalWeight = 0;
    let globalSum = 0;
    let globalCount = 0;
    const evaluations = [];
    const grades100 = [];

    for (const r of matching) {
      const eType = inferEvalType(r);
      const tInfo = EVAL_TYPES[eType] || EVAL_TYPES.ai_unit;
      const bucketKey = `${eType}__${r.classDoc || ""}`;
      const attemptNum = (bucketCounts.get(bucketKey) || 0) + 1;
      bucketCounts.set(bucketKey, attemptNum);

      const repeatMult = getAttemptMultiplier(attemptNum);
      const ageFactor = getAgeFactor(r.date, nowMs);
      const effWeight = tInfo.weight * repeatMult * ageFactor;
      const g100 = Math.max(0, Math.min(100, Number(r.grade10 || 0) * 10));

      weightedSum += g100 * effWeight;
      totalWeight += effWeight;
      modalities.add(eType);
      grades100.push(g100);

      if (tInfo.isGlobal) {
        globalSum += g100;
        globalCount++;
      }

      evaluations.push({
        id: r.id,
        date: r.date,
        title: r.title,
        evalType: eType,
        typeInfo: tInfo,
        attemptNum,
        repeatMult,
        ageFactor,
        effWeight: Number(effWeight.toFixed(3)),
        grade10: Number(r.grade10 || 0),
        grade100: Number(g100.toFixed(1)),
      });
    }

    const indexK = totalWeight > 0 ? Number((weightedSum / totalWeight).toFixed(1)) : 0;
    const distinctEvals = matching.length;
    const distinctModalities = modalities.size;
    const hasGlobalUnitExam = globalCount > 0;
    const globalAvg = globalCount > 0 ? globalSum / globalCount : 0;
    const solidGlobalResults = globalCount > 0 && globalAvg >= 80;

    // Knowledge level with Section 6 additional conditions
    const pendingConditions = [];
    let level;
    const meetsConsolidated = indexK >= 75 && distinctEvals >= 3 && distinctModalities >= 2 && hasGlobalUnitExam;
    const meetsMastery = indexK >= 90 && distinctEvals >= 5 && distinctModalities >= 2 && solidGlobalResults;

    if (meetsMastery) {
      level = { key: "dominio", label: "Dominio", color: "#38bdf8" };
    } else if (meetsConsolidated) {
      level = { key: "consolidado", label: "Consolidado", color: "#34d399" };
      if (indexK >= 90) {
        if (distinctEvals < 5) pendingConditions.push(`Faltan ${5 - distinctEvals} evaluaciones para Dominio`);
        if (!solidGlobalResults) pendingConditions.push("Necesita media ≥ 8,0 en exámenes globales para Dominio");
      }
    } else if (indexK >= 60) {
      level = { key: "funcional", label: "Funcional", color: "#fbbf24" };
      if (indexK >= 75) {
        if (distinctEvals < 3) pendingConditions.push(`Faltan ${3 - distinctEvals} eval. para Consolidado`);
        if (distinctModalities < 2) pendingConditions.push("Usa al menos 2 modalidades para Consolidado");
        if (!hasGlobalUnitExam) pendingConditions.push("Falta 1 examen global de unidad para Consolidado");
      }
    } else if (indexK >= 40) {
      level = { key: "desarrollo", label: "En desarrollo", color: "#fb923c" };
    } else {
      level = { key: "inicial", label: "Inicial", color: "#fb7185" };
    }

    // Section 7 Independent Confidence Indicator
    const confLevels = [
      { idx: 0, label: "Muy baja", color: "#fb7185" },
      { idx: 1, label: "Baja",     color: "#fb923c" },
      { idx: 2, label: "Media",    color: "#fbbf24" },
      { idx: 3, label: "Alta",     color: "#34d399" },
      { idx: 4, label: "Muy alta", color: "#38bdf8" },
    ];
    let cIdx = distinctEvals >= 8 ? 4 : distinctEvals >= 5 ? 3 : distinctEvals >= 3 ? 2 : distinctEvals === 2 ? 1 : 0;
    const confNotes = [];
    if (distinctModalities < 2 && cIdx > 2) {
      cIdx = 2;
      confNotes.push("1 sola modalidad");
    }
    const latestTs = Date.parse(matching[matching.length - 1].date || 0);
    const daysSinceLast = Number.isFinite(latestTs) ? Math.floor((nowMs - latestTs) / 86400000) : 0;
    if (daysSinceLast > 30 && cIdx > 0) {
      cIdx = Math.max(0, cIdx - 1);
      confNotes.push(`última eval. hace ${daysSinceLast} días`);
    }
    const confidence = { ...confLevels[cIdx], note: confNotes.join(" · ") };

    // Section 9 Smart Recommendations
    const recommendations = [];
    const maxG = Math.max(...grades100);
    const minG = Math.min(...grades100);
    if (indexK < 60) {
      recommendations.push("Necesita repaso del temario antes de hacer nuevos exámenes.");
    }
    if (grades100.length >= 2 && (maxG - minG) >= 25) {
      recommendations.push("Resultados inestables entre intentos: refuerza los bloques fallados.");
    }
    if (maxG >= 80 && !meetsConsolidated && distinctEvals < 3) {
      recommendations.push("Buena nota puntual, pero aún no consolidada: realiza más evaluaciones.");
    }
    if (distinctModalities < 2) {
      recommendations.push("Combina otra modalidad (p. ej. IA de unidad + exalumno o Kahoot) para subir confianza.");
    }
    if (daysSinceLast > 21) {
      recommendations.push(`Hace ${daysSinceLast} días sin evaluar esta unidad: conviene un repaso.`);
    }
    if (recommendations.length === 0) {
      recommendations.push("Conocimiento estable y bien respaldado. Mantén repasos periódicos.");
    }

    return {
      subject,
      unitId: normUnit,
      count: distinctEvals,
      indexK,
      level,
      confidence,
      distinctModalities,
      modalities: Array.from(modalities),
      hasGlobalUnitExam,
      solidGlobalResults,
      pendingConditions,
      recommendations,
      daysSinceLast,
      evaluations,
    };
  }

  function sourceBadgeInfo(src) {
    if (src === "daw2") return { label: "📚 DAW2", cls: "src-daw2" };
    if (src === "exalumno") return { label: "🎓 Exalumno", cls: "src-ex" };
    return { label: "📥 JSON", cls: "src-json" };
  }

  function modKey(q) {
    return `${q.subject}__${q.source}__${q.unit}__${q.module}`;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function parseImportedJson(rawText, subjectKey, defaultUnit, defaultModule, nowMs = Date.now()) {
    const data = JSON.parse(rawText);
    const items = Array.isArray(data)
      ? data
      : (Array.isArray(data.questions) ? data.questions : (Array.isArray(data.preguntas) ? data.preguntas : null));
    if (!items) throw new Error("El JSON debe ser un array de preguntas o un objeto con 'questions' / 'preguntas'.");

    const parsed = [];
    const stamp = nowMs;
    items.forEach((item, idx) => {
      const qText = item.question || item.pregunta || item.q;
      if (!qText) return;

      let opts = [];
      let ansIdx = 0;

      const rawOpts = item.options || item.opciones;
      if (Array.isArray(rawOpts)) {
        opts = rawOpts.map(String);
        const rawAns = item.correctAnswer ?? item.respuestaCorrecta ?? item.answer;
        if (typeof rawAns === "number") ansIdx = rawAns;
        else if (typeof rawAns === "string") {
          const i = LETTERS.indexOf(rawAns.trim().toUpperCase());
          ansIdx = i >= 0 ? i : 0;
        }
      } else if (rawOpts && typeof rawOpts === "object") {
        // Atlas format: { A: "...", B: "...", C: "...", D: "..." }
        const keys = ["A", "B", "C", "D"].filter((k) => rawOpts[k] !== undefined);
        opts = keys.map((k) => String(rawOpts[k]));
        const rawAns = String(item.correctAnswer ?? item.answer ?? "A").trim().toUpperCase();
        ansIdx = Math.max(0, keys.indexOf(rawAns));
      }

      if (opts.length < 2) return;

      const unitRaw = String(item.unit || item.unitTitle || defaultUnit || "GEN");
      const um = unitRaw.match(/(?:unidad|ut|u)\s*(\d+)/i);
      const unitId = um ? `U${parseInt(um[1], 10)}` : (defaultUnit || "GEN");
      const modName = String(item.source || item.module || item.unitTitle || defaultModule || "Banco JSON importado").trim();

      parsed.push({
        id: `imp_${subjectKey}_${stamp}_${idx}`,
        subject: subjectKey,
        unit: unitId,
        module: modName,
        source: "custom",
        isExam: false,
        q: String(qText).trim(),
        code: String(item.code || ""),
        options: opts,
        answer: Math.min(opts.length - 1, Math.max(0, ansIdx)),
        explanation: String(item.explanation || item.explicacion || "").trim(),
      });
    });

    if (parsed.length === 0) throw new Error("No se encontró ninguna pregunta válida en el JSON.");
    return parsed;
  }

  const api = {
    DEFAULT_PROGRESS_RESET_AT,
    EVAL_TYPES,
    LETTERS,
    getAttemptMultiplier,
    getAgeFactor,
    inferEvalType,
    formatQuizActionLabel,
    countExistingDiskUnitQuizzes,
    isCountedForProgress,
    countCompletedForTarget,
    countExistingAndCompletedQuizzes,
    collectPreviousQuestionStems,
    computeUnitConsolidation,
    sourceBadgeInfo,
    modKey,
    formatDuration,
    parseImportedJson,
  };
  window.TRACKER_QUIZ_LOGIC = api;
})();
