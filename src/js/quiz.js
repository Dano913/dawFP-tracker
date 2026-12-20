"use strict";

(() => {
  const STORAGE_KEY = "daw2_tracker_quiz_v1";
  const GUIDES_STORAGE_KEY = "daw2_mistake_guides_v1";
  // Corte de progreso: los intentos anteriores se conservan íntegros en el historial pero no cuentan para la valoración/Índice K
  const DEFAULT_PROGRESS_RESET_AT = "2026-12-08T13:30:00.000Z";
  const TAILSCALE_BRIDGE_BASE = "https://cachyos-dano.taildff672.ts.net";
  const LOCAL_BRIDGE_BASE = "http://127.0.0.1:4173";
  let resolvedBridgeBase = null;

  function getBridgeCandidates() {
    if (resolvedBridgeBase !== null) return [resolvedBridgeBase];
    const host = location.hostname || "";
    const isDirectBridge =
      host === "127.0.0.1" ||
      host === "localhost" ||
      host.endsWith(".ts.net");
    if (isDirectBridge) return [""];
    // Desde GitHub Pages (PC o móvil): probar Tailscale HTTPS primero y luego localhost en PC
    return [TAILSCALE_BRIDGE_BASE, LOCAL_BRIDGE_BASE];
  }

  async function bridgeFetch(apiPath, options = {}, timeoutMs = 8000) {
    const candidates = getBridgeCandidates();
    let lastErr = null;
    for (const base of candidates) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const resp = await fetch(`${base}${apiPath}`, { ...options, signal: ctrl.signal });
        clearTimeout(t);
        if (resp.ok || (resp.status >= 400 && resp.status < 500)) {
          resolvedBridgeBase = base;
          return resp;
        }
        lastErr = new Error(`HTTP ${resp.status}`);
      } catch (err) {
        clearTimeout(t);
        lastErr = err;
      }
    }
    throw lastErr || new Error("No se pudo conectar con el servidor local/Tailscale");
  }

  let mistakeGuides = (() => {
    try {
      const raw = localStorage.getItem(GUIDES_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  })();

  function saveMistakeGuidesLocal() {
    try {
      localStorage.setItem(GUIDES_STORAGE_KEY, JSON.stringify(mistakeGuides));
    } catch {}
  }

  async function syncMistakeGuidesWithBridge() {
    try {
      const resp = await bridgeFetch("/api/mistake-guides", { method: "GET" }, 6000);
      if (!resp.ok) return;
      const data = await resp.json().catch(() => null);
      if (data?.ok && data.guides && typeof data.guides === "object") {
        mistakeGuides = { ...mistakeGuides, ...data.guides };
        saveMistakeGuidesLocal();
      }
    } catch {}
  }

  function createDeepStudySection(q, selectedIndex = null) {
    const wrap = document.createElement("div");
    wrap.className = "mistake-deep-wrap";

    const bar = document.createElement("div");
    bar.className = "mistake-deep-bar";

    const notesBtn = document.createElement("button");
    notesBtn.type = "button";
    notesBtn.className = "btn btn-sm btn-ghost";
    notesBtn.textContent = "📖 Ver apuntes (0 IA)";
    notesBtn.title = "Muestra al instante el extracto de tus apuntes de la unidad sin gastar IA";
    bar.appendChild(notesBtn);

    const hasCached = Boolean(mistakeGuides[q.id]);
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "btn btn-sm " + (hasCached ? "btn-emerald" : "btn-violet");
    toggleBtn.textContent = hasCached ? "🧠 Ver estudio IA ✓" : "🧠 Explicar con IA";
    bar.appendChild(toggleBtn);
    wrap.appendChild(bar);

    const notesPanel = document.createElement("div");
    notesPanel.className = "mistake-deep-panel hidden";
    wrap.appendChild(notesPanel);

    const panel = document.createElement("div");
    panel.className = "mistake-deep-panel hidden";
    wrap.appendChild(panel);

    const renderGuideContent = (g) => {
      panel.replaceChildren();
      const head = document.createElement("div");
      head.className = "mistake-deep-head";
      const hTitle = document.createElement("strong");
      hTitle.textContent = `🧠 ${g.conceptTitle || "Estudio profundo del fallo"}`;
      head.appendChild(hTitle);

      const regenBtn = document.createElement("button");
      regenBtn.type = "button";
      regenBtn.className = "btn btn-sm btn-ghost";
      regenBtn.textContent = "🔄 Regenerar";
      regenBtn.title = "Generar una nueva explicación y ejemplos prácticos con Gemini";
      regenBtn.addEventListener("click", () => loadOrGenerate(true));
      head.appendChild(regenBtn);
      panel.appendChild(head);

      // 1. Por qué es correcta
      if (g.whyCorrect) {
        const s1 = document.createElement("div");
        s1.className = "mistake-deep-sec";
        const lbl = document.createElement("div");
        lbl.className = "mistake-deep-lbl is-ok";
        lbl.textContent = `🎯 Por qué la correcta es la ${LETTERS[q.answer]}`;
        const body = document.createElement("div");
        body.className = "mistake-deep-txt";
        appendFormattedText(body, g.whyCorrect);
        s1.append(lbl, body);
        panel.appendChild(s1);
      }

      // 2. Trampa habitual
      if (g.userTrapNote) {
        const sTrap = document.createElement("div");
        sTrap.className = "mistake-deep-trap";
        const lbl = document.createElement("strong");
        lbl.textContent = "⚠️ Trampa habitual: ";
        sTrap.appendChild(lbl);
        appendFormattedText(sTrap, g.userTrapNote);
        panel.appendChild(sTrap);
      }

      // 3. Análisis opción por opción (A, B, C, D)
      if (Array.isArray(g.optionsBreakdown) && g.optionsBreakdown.length > 0) {
        const s2 = document.createElement("div");
        s2.className = "mistake-deep-sec";
        const lbl = document.createElement("div");
        lbl.className = "mistake-deep-lbl";
        lbl.textContent = "🔎 Por qué las demás opciones son incorrectas (análisis A–D)";
        s2.appendChild(lbl);
        const oList = document.createElement("div");
        oList.className = "mistake-deep-opts";
        for (const item of g.optionsBreakdown) {
          const row = document.createElement("div");
          const isOk = Boolean(item.isCorrect);
          row.className = "mistake-deep-opt " + (isOk ? "is-ok" : "is-bad");
          const badge = document.createElement("span");
          badge.className = "mistake-deep-opt-key";
          badge.textContent = `${isOk ? "✓" : "✕"} ${item.letter}`;
          const txt = document.createElement("div");
          appendFormattedText(txt, item.analysis || "");
          row.append(badge, txt);
          oList.appendChild(row);
        }
        s2.appendChild(oList);
        panel.appendChild(s2);
      }

      // 4. Referencia a tus apuntes + accesos directos
      if (g.notesReference || g.notesDoc) {
        const sRef = document.createElement("div");
        sRef.className = "mistake-deep-ref";
        const refTxt = document.createElement("div");
        refTxt.innerHTML = `<strong>📖 En tus apuntes:</strong> `;
        refTxt.appendChild(document.createTextNode(g.notesReference || g.notesDoc));
        sRef.appendChild(refTxt);

        if (g.notesDoc) {
          const refBtns = document.createElement("div");
          refBtns.style.display = "flex";
          refBtns.style.gap = "6px";
          refBtns.style.flexWrap = "wrap";

          const vault = encodeURIComponent(window.TRACKER_DATA?.obsidianVault || "DAW2");
          const obsA = document.createElement("a");
          obsA.className = "btn btn-sm btn-ghost";
          obsA.href = `obsidian://open?vault=${vault}&file=${encodeURIComponent(g.notesDoc)}`;
          obsA.textContent = "🟣 Abrir en Obsidian";
          refBtns.appendChild(obsA);

          if (window.TRACKER_SYNC_READER) {
            const srB = document.createElement("button");
            srB.type = "button";
            srB.className = "btn btn-sm btn-primary";
            srB.textContent = "📖🎧 Audio redacción";
            srB.addEventListener("click", () => {
              window.TRACKER_SYNC_READER.open(g.notesDoc, `${q.unit || ""} · Temario`);
            });
            refBtns.appendChild(srB);
          }
          sRef.appendChild(refBtns);
        }
        panel.appendChild(sRef);
      }

      // 5. Ejemplo práctico comentado
      if (g.exampleBody || g.exampleCode) {
        const sEx = document.createElement("div");
        sEx.className = "mistake-deep-sec";
        const lbl = document.createElement("div");
        lbl.className = "mistake-deep-lbl is-info";
        lbl.textContent = `💻 ${g.exampleTitle || "Ejemplo práctico"}`;
        sEx.appendChild(lbl);
        if (g.exampleBody) {
          const eb = document.createElement("div");
          eb.className = "mistake-deep-txt";
          appendFormattedText(eb, g.exampleBody);
          sEx.appendChild(eb);
        }
        if (g.exampleCode && g.exampleCode.trim()) {
          const pre = document.createElement("pre");
          pre.className = "quiz-code-block";
          const codeEl = document.createElement("code");
          codeEl.textContent = g.exampleCode;
          pre.appendChild(codeEl);
          sEx.appendChild(pre);
        }
        panel.appendChild(sEx);
      }

      // 6. Ejercicios cortos para practicar (bajo demanda para ahorrar tokens)
      const sPr = document.createElement("div");
      sPr.className = "mistake-deep-sec";
      const prHead = document.createElement("div");
      prHead.className = "mistake-deep-head";
      const prLbl = document.createElement("div");
      prLbl.className = "mistake-deep-lbl is-warn";
      prLbl.style.marginBottom = "0";
      prLbl.textContent = "🧪 Mini-ejercicios para practicar";
      prHead.appendChild(prLbl);

      const hasEx = Array.isArray(g.practiceExercises) && g.practiceExercises.length > 0;
      const exBtn = document.createElement("button");
      exBtn.type = "button";
      exBtn.className = "btn btn-sm " + (hasEx ? "btn-ghost" : "btn-amber");
      exBtn.textContent = hasEx ? "🔄 Nuevos ejercicios" : "🧪 Generar 2 ejercicios (IA)";
      exBtn.addEventListener("click", () => loadOrGenerateExercises(hasEx));
      prHead.appendChild(exBtn);
      sPr.appendChild(prHead);

      if (hasEx) {
        g.practiceExercises.forEach((ex, idx) => {
          const card = document.createElement("div");
          card.className = "mistake-deep-ex";
          const p = document.createElement("div");
          p.className = "mistake-deep-txt";
          const strong = document.createElement("strong");
          strong.textContent = `Práctica ${idx + 1}: `;
          p.appendChild(strong);
          appendFormattedText(p, ex.prompt || "");
          card.appendChild(p);

          if (ex.hint) {
            const dh = document.createElement("details");
            dh.className = "mistake-deep-det";
            const sh = document.createElement("summary");
            sh.textContent = "💡 Ver pista";
            const bh = document.createElement("div");
            appendFormattedText(bh, ex.hint);
            dh.append(sh, bh);
            card.appendChild(dh);
          }
          if (ex.solution) {
            const ds = document.createElement("details");
            ds.className = "mistake-deep-det is-sol";
            const ss = document.createElement("summary");
            ss.textContent = "✅ Ver solución explicada";
            const bs = document.createElement("div");
            appendFormattedText(bs, ex.solution);
            ds.append(ss, bs);
            card.appendChild(ds);
          }
          sPr.appendChild(card);
        });
      }
      panel.appendChild(sPr);
    };

    const loadOrGenerateExercises = async (force = false) => {
      const statusEl = document.createElement("div");
      statusEl.className = "mistake-deep-loading";
      statusEl.textContent = "⏳ Generando 2 mini-ejercicios prácticos con Gemini...";
      panel.appendChild(statusEl);
      try {
        const resp = await bridgeFetch("/api/mistake-guide/exercises", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ q, force }),
        }, 45000);
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok || !data.guide) {
          throw new Error(data.error || "No se pudieron generar los ejercicios.");
        }
        mistakeGuides[q.id] = { ...(mistakeGuides[q.id] || {}), ...data.guide };
        saveMistakeGuidesLocal();
        renderGuideContent(mistakeGuides[q.id]);
      } catch (err) {
        statusEl.className = "mistake-deep-err";
        statusEl.textContent = `✗ ${String(err.message || err)}`;
      }
    };

    let notesLoaded = false;
    notesBtn.addEventListener("click", async () => {
      if (!notesPanel.classList.contains("hidden")) {
        notesPanel.classList.add("hidden");
        notesBtn.textContent = "📖 Ver apuntes (0 IA)";
        return;
      }
      notesPanel.classList.remove("hidden");
      notesBtn.textContent = "📖 Ocultar apuntes";
      if (notesLoaded) return;
      notesPanel.innerHTML = `<div class="mistake-deep-loading">📖 Buscando en tus apuntes de ${q.unit || "la unidad"} (0 IA)...</div>`;
      try {
        const resp = await bridgeFetch("/api/mistake-guide/notes-excerpt", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ q }),
        }, 8000);
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) throw new Error(data.error || "No se pudieron leer los apuntes locales.");
        notesPanel.replaceChildren();
        const head = document.createElement("div");
        head.className = "mistake-deep-head";
        const hT = document.createElement("strong");
        hT.textContent = `📖 Apuntes locales (0 IA) · ${data.notesDoc || q.unit || "Unidad"}`;
        head.appendChild(hT);
        if (data.notesDoc) {
          const btns = document.createElement("div");
          btns.style.display = "flex";
          btns.style.gap = "6px";
          btns.style.flexWrap = "wrap";
          const vault = encodeURIComponent(window.TRACKER_DATA?.obsidianVault || "DAW2");
          const obsA = document.createElement("a");
          obsA.className = "btn btn-sm btn-ghost";
          obsA.href = `obsidian://open?vault=${vault}&file=${encodeURIComponent(data.notesDoc)}`;
          obsA.textContent = "🟣 Obsidian";
          btns.appendChild(obsA);
          if (window.TRACKER_SYNC_READER) {
            const srB = document.createElement("button");
            srB.type = "button";
            srB.className = "btn btn-sm btn-primary";
            srB.textContent = "📖🎧 Audio redacción";
            srB.addEventListener("click", () => window.TRACKER_SYNC_READER.open(data.notesDoc, `${q.unit || ""} · Temario`));
            btns.appendChild(srB);
          }
          head.appendChild(btns);
        }
        notesPanel.appendChild(head);
        if (Array.isArray(data.sections) && data.sections.length > 0) {
          for (const sec of data.sections) {
            const box = document.createElement("div");
            box.className = "mistake-deep-ex";
            const sh = document.createElement("div");
            sh.className = "mistake-deep-lbl is-info";
            sh.textContent = `📌 ${sec.heading}`;
            const st = document.createElement("div");
            st.className = "mistake-deep-txt";
            st.style.whiteSpace = "pre-wrap";
            st.textContent = sec.excerpt;
            box.append(sh, st);
            notesPanel.appendChild(box);
          }
        } else {
          const empty = document.createElement("div");
          empty.className = "mistake-deep-txt";
          empty.textContent = "No se encontró temario local indexado para esta unidad.";
          notesPanel.appendChild(empty);
        }
        notesLoaded = true;
      } catch (err) {
        notesPanel.innerHTML = `<div class="mistake-deep-err">✗ ${String(err.message || err)}</div>`;
      }
    });

    const loadOrGenerate = async (force = false) => {
      if (!force && mistakeGuides[q.id]) {
        panel.classList.remove("hidden");
        renderGuideContent(mistakeGuides[q.id]);
        toggleBtn.textContent = "🧠 Ocultar estudio IA";
        return;
      }
      panel.classList.remove("hidden");
      panel.innerHTML = `<div class="mistake-deep-loading">⏳ Consultando tus apuntes de ${q.unit || "la unidad"} y generando explicación ligera con Gemini...</div>`;
      toggleBtn.disabled = true;
      try {
        const resp = await bridgeFetch("/api/mistake-guide/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ q, selectedIndex, force }),
        }, 60000);
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok || !data.guide) {
          throw new Error(data.error || "Conecta desde el servidor local (PC o Tailscale) para generar estudios profundos con IA.");
        }
        mistakeGuides[q.id] = data.guide;
        saveMistakeGuidesLocal();
        renderGuideContent(data.guide);
        toggleBtn.className = "btn btn-sm btn-emerald";
        toggleBtn.textContent = "🧠 Ocultar estudio IA";
      } catch (err) {
        panel.innerHTML = `<div class="mistake-deep-err">✗ ${String(err.message || err)}</div>`;
      } finally {
        toggleBtn.disabled = false;
      }
    };

    toggleBtn.addEventListener("click", () => {
      if (!panel.classList.contains("hidden") && mistakeGuides[q.id]) {
        panel.classList.add("hidden");
        toggleBtn.textContent = "🧠 Ver estudio IA ✓";
      } else {
        loadOrGenerate(false);
      }
    });

    return wrap;
  }
  const LETTERS = ["A", "B", "C", "D", "E", "F"];

  let hooks = {
    getSubjects: () => ({}),
    showToast: () => {},
    bumpUnitMastery: () => {},
    getUnitMastery: () => ({ reviewCount: 0 }),
    switchToQuizTab: () => {},
  };

  let qState = loadQuizState();
  let timerId = null;

  // Volatile UI state
  const qui = {
    view: "setup", // setup | active | results | history | mistakes | consolidation
    sources: { daw2: true, exalumno: true, custom: true },
    selectedSubjects: [], // subject keys
    // moduleCounts[moduleKey] = number of selected questions
    moduleCounts: {},
    mode: "practice", // practice | exam
    evalTypeSetup: "auto", // auto | kahoot | exalumno | ai_unit | ai_class
    consolidationSubject: "ALL",
    generatingQuiz: false,
    mistakesMode: "exam", // practice | exam
    mistakesSubject: "ALL",
    mistakesLimit: 0, // 0 = all
    shuffleQuestions: true,
    shuffleOptions: true,
    navigatorOpen: false,
    navOnlyUnanswered: false,
    simpleSubject: "ALL",
    simpleCount: 20,
    builderActive: false,
    advancedOpen: false,
    reviewFilter: "ALL", // ALL | WRONG | CORRECT | FAV
    activeRun: null, // { id, title, mode, subjectKeys, unitId, classDoc, evalType, quizVersionId, attemptNumber, questions, currentIndex, answers, elapsed, startedAt }
    lastResult: null,
  };

  // ==================== INDICE K (CONSOLIDACIÓN DE CONOCIMIENTOS) ====================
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

  function countExistingDiskUnitQuizzes(subject, unitId) {
    const normUnit = String(unitId || "").toUpperCase();
    const daw2 = Array.isArray(window.TRACKER_QUIZ_DAW2) ? window.TRACKER_QUIZ_DAW2 : [];
    const n = daw2.filter((q) => q.subject === subject && String(q.unit || "").toUpperCase() === normUnit).length;
    return Math.floor(n / 30);
  }

  function isCountedForProgress(r) {
    if (!r || r.excludeFromProgress) return false;
    const cutoff = qState.progressResetAt || DEFAULT_PROGRESS_RESET_AT;
    if (!cutoff) return true;
    const rMs = Date.parse(r.date || 0);
    const cMs = Date.parse(cutoff);
    if (!Number.isFinite(rMs) || !Number.isFinite(cMs)) return true;
    return rMs >= cMs;
  }

  function countCompletedForTarget({ subject, unitId = "", classDoc = "", evalType = null, onlyAiGenerated = false }) {
    const normUnit = String(unitId || "").toUpperCase();
    const normClass = String(classDoc || "");
    return qState.history.filter((r) => {
      if (!isCountedForProgress(r)) return false;
      const sKeys = Array.isArray(r.subjectKeys) ? r.subjectKeys : [];
      if (sKeys.length !== 1 || sKeys[0] !== subject) return false;
      if (normUnit && String(r.unitId || "").toUpperCase() !== normUnit) return false;
      if (evalType && inferEvalType(r) !== evalType) return false;
      if (normClass && String(r.classDoc || "") !== normClass) return false;
      if (onlyAiGenerated && !String(r.quizVersionId || "").startsWith("aiq_")) return false;
      return true;
    }).length;
  }

  function countExistingAndCompletedQuizzes(scope, subject, unitId = "", classDoc = "") {
    if (scope === "class") {
      return countCompletedForTarget({ subject, unitId, classDoc, evalType: "ai_class" });
    }
    const diskCount = countExistingDiskUnitQuizzes(subject, unitId);
    const aiDoneCount = countCompletedForTarget({ subject, unitId, evalType: "ai_unit", onlyAiGenerated: true });
    return diskCount + aiDoneCount;
  }

  function collectPreviousQuestionStems({ subject, unitId = "", classDoc = "" }) {
    const normUnit = String(unitId || "").toUpperCase();
    const normClass = String(classDoc || "");
    const stems = [];
    if (!normClass && normUnit) {
      const daw2 = Array.isArray(window.TRACKER_QUIZ_DAW2) ? window.TRACKER_QUIZ_DAW2 : [];
      for (const q of daw2) {
        if (q.subject === subject && String(q.unit || "").toUpperCase() === normUnit && q.q) {
          stems.push(q.q);
        }
      }
    }
    for (const r of qState.history) {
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

  function computeUnitConsolidation(subject, unitId, historyList = qState.history, nowMs = Date.now()) {
    const normUnit = String(unitId || "").toUpperCase();
    const matching = (historyList || [])
      .filter((r) => {
        if (!isCountedForProgress(r)) return false;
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

  async function generateAndLaunchQuiz({ scope = "unit", subject, unit, classDoc = "", mode = "exam" }) {
    const isBridge = Boolean(window.TRACKER_AUTO_UI && window.TRACKER_AUTO_UI.isLocalBridge());
    if (!isBridge) {
      hooks.showToast("Conecta desde el servidor local (PC o Tailscale) para generar cuestionarios con IA.");
      return false;
    }
    if (qui.generatingQuiz) {
      hooks.showToast("Ya se está generando un cuestionario con Gemini, espera unos segundos...");
      return false;
    }
    const evalType = scope === "class" ? "ai_class" : "ai_unit";
    const completed = countExistingAndCompletedQuizzes(scope, subject, unit, classDoc);
    const attemptNumber = completed + 1;
    const previousQuestions = collectPreviousQuestionStems({ subject, unitId: unit, classDoc });

    const targetDesc = scope === "class"
      ? `${classDoc.split("/").pop()} (10 preg.)`
      : `${unit} (30 preg.)`;
    const termTitle = `✨ Generando cuestionario #${attemptNumber} · ${targetDesc}`;
    const term = window.TRACKER_AUTO_UI?.openCustomConsole
      ? window.TRACKER_AUTO_UI.openCustomConsole(termTitle, "Conectando con Gemini y recopilando apuntes...")
      : null;

    qui.generatingQuiz = true;
    hooks.showToast(`${termTitle}...`);
    render();

    try {
      const resp = await fetch("/api/generate-quiz?stream=1", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          scope,
          subject,
          unit,
          classDoc,
          attemptNumber,
          previousQuestions,
        }),
      });

      let data = null;
      const ctype = resp.headers.get("content-type") || "";
      if (ctype.includes("text/event-stream") && resp.body) {
        const reader = resp.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        let curEvt = "message";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const parts = buf.split("\n\n");
          buf = parts.pop() || "";
          for (const block of parts) {
            let evName = "message";
            let dataStr = "";
            for (const line of block.split("\n")) {
              if (line.startsWith("event:")) evName = line.slice(6).trim();
              else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
            }
            if (!dataStr) continue;
            let payload = null;
            try { payload = JSON.parse(dataStr); } catch { continue; }
            if (evName === "log" && payload?.line) {
              term?.log(payload.line);
            } else if (evName === "done") {
              data = payload;
            } else if (evName === "error_evt") {
              throw new Error(payload?.error || "Error generando el cuestionario");
            }
            curEvt = evName;
          }
        }
        void curEvt;
      } else {
        data = await resp.json().catch(() => ({}));
      }

      if (!resp.ok || !data?.ok || !Array.isArray(data.questions) || data.questions.length === 0) {
        throw new Error(data?.error || "Error generando el cuestionario con Gemini");
      }
      qui.generatingQuiz = false;
      term?.finish(true, `✓ Listo: ${data.questions.length} preguntas generadas (${data.model}). Abriendo examen...`, 1100);
      hooks.switchToQuizTab();
      startTestRun({
        questions: data.questions,
        mode,
        title: data.title,
        subjectKeys: [subject],
        unitId: unit,
        classDoc,
        evalType,
        quizVersionId: data.quizId,
        attemptNumber,
        skipShuffle: true, // Preserves exact balanced A/B/C/D distribution
      });
      hooks.showToast(`✓ ${data.questions.length} preguntas generadas (${data.model}) · Intento #${attemptNumber}`);
      return true;
    } catch (err) {
      qui.generatingQuiz = false;
      term?.finish(false, `✗ Error: ${err.message}`);
      hooks.showToast(`✗ ${err.message}`);
      render();
      return false;
    }
  }

  function recordTeacherKahoot({ subject, unitId, title, correct, wrong, unanswered = 0 }) {
    const c = Math.max(0, Number(correct) || 0);
    const w = Math.max(0, Number(wrong) || 0);
    const b = Math.max(0, Number(unanswered) || 0);
    const total = c + w + b;
    if (total <= 0) {
      hooks.showToast("Introduce al menos 1 pregunta válida para el Kahoot");
      return false;
    }
    const penaltyRaw = w * 0.3;
    const netRaw = c - penaltyRaw;
    const grade10 = Number(Math.max(0, (netRaw / total) * 10).toFixed(2));
    const pct = Math.max(0, Math.round((netRaw / total) * 100));
    const attemptNumber = countCompletedForTarget({ subject, unitId, evalType: "kahoot" }) + 1;
    const repeatMult = getAttemptMultiplier(attemptNumber);
    const effWeight = Number((EVAL_TYPES.kahoot.weight * repeatMult * 1.0).toFixed(3));

    const record = {
      id: `kahoot_${Date.now()}`,
      date: new Date().toISOString(),
      title: title?.trim() || `Kahoot del profesor · ${unitId} (#${attemptNumber})`,
      mode: "exam",
      subjectKeys: [subject],
      unitId: String(unitId || "").toUpperCase(),
      classDoc: "",
      evalType: "kahoot",
      quizVersionId: `kahoot_${subject}_${unitId}_${attemptNumber}`,
      attemptNumber,
      repeatMult,
      effectiveWeight: effWeight,
      score: c,
      wrong: w,
      unanswered: b,
      total,
      pointsCorrect: c,
      penalty: Number(penaltyRaw.toFixed(2)),
      netScore: Number(netRaw.toFixed(2)),
      pct,
      grade10,
      duration: 0,
      clearedCount: 0,
      details: [],
    };
    qState.history.unshift(record);
    const cons = computeUnitConsolidation(subject, record.unitId);
    record.indexKAfter = cons.indexK;
    record.levelAfter = cons.level.label;
    saveQuizState();
    hooks.showToast(`✓ Kahoot registrado (${grade10.toFixed(2)}/10) · Índice K ${record.unitId}: ${cons.indexK}`);
    return true;
  }

  function loadQuizState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        const savedReset = typeof p.progressResetAt === "string" ? p.progressResetAt : "";
        const progressResetAt = savedReset >= DEFAULT_PROGRESS_RESET_AT ? savedReset : DEFAULT_PROGRESS_RESET_AT;
        return {
          favorites: Array.isArray(p.favorites) ? p.favorites : [],
          wrongIds: Array.isArray(p.wrongIds) ? p.wrongIds : [],
          wrongLog: p.wrongLog && typeof p.wrongLog === "object" ? p.wrongLog : {},
          history: Array.isArray(p.history) ? p.history : [],
          pending: p.pending && typeof p.pending === "object" ? p.pending : null,
          customQuestions: Array.isArray(p.customQuestions) ? p.customQuestions : [],
          progressResetAt,
        };
      }
    } catch {
      // ignore corrupted storage
    }
    return {
      favorites: [],
      wrongIds: [],
      wrongLog: {},
      history: [],
      pending: null,
      customQuestions: [],
      progressResetAt: DEFAULT_PROGRESS_RESET_AT,
    };
  }

  let bridgeSyncTimer = null;
  async function syncQuizWithBridge(silent = true) {
    try {
      const resp = await bridgeFetch("/api/quiz-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state: qState }),
      }, 8000);
      if (!resp.ok) {
        if (!silent) hooks.showToast("⚠️ Error del servidor al sincronizar tests");
        return false;
      }
      const data = await resp.json().catch(() => null);
      if (!data?.ok || !data.state) {
        if (!silent) hooks.showToast("⚠️ Respuesta inválida al sincronizar tests");
        return false;
      }
      const m = data.state;
      const stateSig = (s) => JSON.stringify({
        h: (s.history || []).map((x) => x.id),
        w: [...(s.wrongIds || [])].sort(),
        f: [...(s.favorites || [])].sort(),
        r: s.progressResetAt || "",
      });
      const prevSig = stateSig(qState);
      const nextReset = (typeof m.progressResetAt === "string" && m.progressResetAt >= DEFAULT_PROGRESS_RESET_AT)
        ? m.progressResetAt
        : DEFAULT_PROGRESS_RESET_AT;
      qState = {
        favorites: Array.isArray(m.favorites) ? m.favorites : qState.favorites,
        wrongIds: Array.isArray(m.wrongIds) ? m.wrongIds : qState.wrongIds,
        wrongLog: m.wrongLog && typeof m.wrongLog === "object" ? m.wrongLog : qState.wrongLog,
        history: Array.isArray(m.history) ? m.history : qState.history,
        pending: m.pending && typeof m.pending === "object" ? m.pending : null,
        customQuestions: Array.isArray(m.customQuestions) ? m.customQuestions : qState.customQuestions,
        progressResetAt: nextReset,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(qState));
      const changed = stateSig(qState) !== prevSig;
      if (changed && qui.view !== "active") {
        render();
        if (window.TRACKER_APP_RENDER) window.TRACKER_APP_RENDER();
      }
      if (!silent) {
        hooks.showToast(`✓ Sincronizado: ${qState.history.length} tests · ${qState.wrongIds.length} en estudio`);
      }
      return true;
    } catch {
      if (!silent) {
        hooks.showToast("⚠️ No se pudo conectar con el PC (activa Tailscale o abre https://cachyos-dano.taildff672.ts.net)");
      }
      return false;
    }
  }

  function recordWrongEvent(qid, isWrong) {
    if (!qState.wrongLog || typeof qState.wrongLog !== "object") qState.wrongLog = {};
    qState.wrongLog[qid] = { wrong: Boolean(isWrong), ts: Date.now() };
  }

  function saveQuizState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(qState));
    if (window.TRACKER_SYNC) window.TRACKER_SYNC.notifyLocalChange();
    clearTimeout(bridgeSyncTimer);
    bridgeSyncTimer = setTimeout(() => syncQuizWithBridge(true), 600);
  }

  function getAllQuestions() {
    const daw2 = Array.isArray(window.TRACKER_QUIZ_DAW2) ? window.TRACKER_QUIZ_DAW2 : [];
    const ex = Array.isArray(window.TRACKER_QUIZ_EXALUMNO) ? window.TRACKER_QUIZ_EXALUMNO : [];
    const custom = Array.isArray(qState.customQuestions) ? qState.customQuestions : [];
    return [...daw2, ...ex, ...custom];
  }

  function getSourceFilteredQuestions() {
    return getAllQuestions().filter((q) => Boolean(qui.sources[q.source]));
  }

  function sourceBadgeInfo(src) {
    if (src === "daw2") return { label: "📚 DAW2", cls: "src-daw2" };
    if (src === "exalumno") return { label: "🎓 Exalumno", cls: "src-ex" };
    return { label: "📥 JSON", cls: "src-json" };
  }

  function modKey(q) {
    return `${q.subject}__${q.source}__${q.unit}__${q.module}`;
  }

  function shuffleArr(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function isFav(qid) {
    return qState.favorites.includes(qid);
  }

  function toggleFav(qid) {
    if (isFav(qid)) {
      qState.favorites = qState.favorites.filter((id) => id !== qid);
    } else {
      qState.favorites.push(qid);
    }
    saveQuizState();
  }

  function isInStudyNotebook(qid) {
    return Array.isArray(qState.wrongIds) && qState.wrongIds.includes(qid);
  }

  function toggleStudyNotebook(qid, run = null) {
    if (isInStudyNotebook(qid)) {
      qState.wrongIds = qState.wrongIds.filter((id) => id !== qid);
      recordWrongEvent(qid, false);
      if (run && Array.isArray(run.manualStudyIds)) {
        run.manualStudyIds = run.manualStudyIds.filter((id) => id !== qid);
      }
      saveQuizState();
      hooks.showToast("Quitada del cuaderno de estudio profundo");
    } else {
      const s = new Set(qState.wrongIds);
      s.add(qid);
      qState.wrongIds = Array.from(s);
      recordWrongEvent(qid, true);
      if (run) {
        if (!Array.isArray(run.manualStudyIds)) run.manualStudyIds = [];
        if (!run.manualStudyIds.includes(qid)) run.manualStudyIds.push(qid);
      }
      saveQuizState();
      hooks.showToast("🧠 Añadida al cuaderno de estudio profundo");
    }
  }

  // Safe rich text rendering for `inline code`, **bold**, and *italic*
  function appendFormattedText(container, text) {
    const str = String(text || "");
    const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
    let last = 0;
    let m;
    while ((m = tokenRe.exec(str)) !== null) {
      if (m.index > last) {
        container.appendChild(document.createTextNode(str.slice(last, m.index)));
      }
      const tok = m[0];
      if (tok.startsWith("`")) {
        const el = document.createElement("code");
        el.className = "quiz-inline-code";
        el.textContent = tok.slice(1, -1);
        container.appendChild(el);
      } else if (tok.startsWith("**")) {
        const el = document.createElement("strong");
        el.textContent = tok.slice(2, -2);
        container.appendChild(el);
      } else {
        const el = document.createElement("em");
        el.textContent = tok.slice(1, -1);
        container.appendChild(el);
      }
      last = tokenRe.lastIndex;
    }
    if (last < str.length) {
      container.appendChild(document.createTextNode(str.slice(last)));
    }
  }

  function stopTimer() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function startTimer() {
    stopTimer();
    timerId = setInterval(() => {
      if (qui.view !== "active" || !qui.activeRun) {
        stopTimer();
        return;
      }
      qui.activeRun.elapsed = (qui.activeRun.elapsed || 0) + 1;
      const el = document.getElementById("quiz-timer");
      if (el) el.textContent = `⏱ ${formatDuration(qui.activeRun.elapsed)}`;
    }, 1000);
  }

  function persistPending() {
    if (qui.activeRun) {
      qState.pending = {
        ...qui.activeRun,
        savedAt: new Date().toISOString(),
      };
      saveQuizState();
    }
  }

  // Prepare questions (optionally shuffle questions & options while tracking correct index)
  function buildRunQuestions(rawQuestions, { shuffleQ, shuffleOpts }) {
    const list = shuffleQ ? shuffleArr(rawQuestions) : [...rawQuestions];
    return list.map((q) => {
      const indexed = q.options.map((txt, idx) => ({ txt, isCorrect: idx === q.answer }));
      const finalOpts = shuffleOpts ? shuffleArr(indexed) : indexed;
      const newAnswer = finalOpts.findIndex((o) => o.isCorrect);
      return {
        ...q,
        options: finalOpts.map((o) => o.txt),
        answer: newAnswer >= 0 ? newAnswer : 0,
      };
    });
  }

  function startTestRun({
    questions,
    mode,
    title,
    subjectKeys,
    unitId = "",
    classDoc = "",
    evalType = null,
    quizVersionId = "",
    attemptNumber = null,
    skipShuffle = false,
  }) {
    if (!questions || questions.length === 0) {
      hooks.showToast("Selecciona al menos 1 pregunta para empezar");
      return;
    }
    const prepared = skipShuffle
      ? [...questions]
      : buildRunQuestions(questions, {
          shuffleQ: qui.shuffleQuestions,
          shuffleOpts: qui.shuffleOptions,
        });
    const sKeys = subjectKeys || Array.from(new Set(prepared.map((q) => q.subject)));
    const resolvedType = evalType && EVAL_TYPES[evalType]
      ? evalType
      : (qui.evalTypeSetup !== "auto" && EVAL_TYPES[qui.evalTypeSetup]
          ? qui.evalTypeSetup
          : inferEvalType({ title, classDoc, total: prepared.length, details: prepared.map((q) => ({ q })) }));

    qui.activeRun = {
      id: `run_${Date.now()}`,
      title: title || "Test personalizado",
      mode: mode || qui.mode,
      subjectKeys: sKeys,
      unitId,
      classDoc,
      evalType: resolvedType,
      quizVersionId: quizVersionId || `ver_${Date.now().toString(36)}`,
      attemptNumber,
      questions: prepared,
      currentIndex: 0,
      answers: {}, // { [questionId]: selectedIdx }
      initialWrongIds: [...qState.wrongIds],
      manualStudyIds: [],
      elapsed: 0,
      startedAt: Date.now(),
    };
    qui.navigatorOpen = false;
    qui.navOnlyUnanswered = false;
    qui.view = "active";
    qui.builderActive = false;
    persistPending();
    startTimer();
    render();
  }

  function finishActiveRun() {
    const run = qui.activeRun;
    if (!run) return;
    stopTimer();

    let correct = 0;
    let wrong = 0;
    let unanswered = 0;
    let clearedCount = 0;
    const prevWrong = new Set(Array.isArray(run.initialWrongIds) ? run.initialWrongIds : qState.wrongIds);
    const manualStudy = new Set(Array.isArray(run.manualStudyIds) ? run.manualStudyIds : []);
    const wrongSet = new Set(qState.wrongIds);

    const details = run.questions.map((q) => {
      const sel = run.answers[q.id];
      const hasAns = typeof sel === "number";
      const isOk = hasAns && sel === q.answer;
      if (!hasAns) {
        unanswered++;
      } else if (isOk) {
        correct++;
        // Las preguntas del cuaderno de falladas/estudio permanecen hasta retirada manual ("✓ Ya me la sé")
        if (manualStudy.has(q.id)) {
          wrongSet.add(q.id);
          recordWrongEvent(q.id, true);
        }
      } else {
        wrong++;
        wrongSet.add(q.id);
        recordWrongEvent(q.id, true);
      }
      return {
        q,
        selected: hasAns ? sel : null,
        isCorrect: isOk,
      };
    });

    qState.wrongIds = Array.from(wrongSet);
    const total = run.questions.length;
    const penaltyRaw = wrong * 0.3;
    const netRaw = correct - penaltyRaw;
    const gradeRaw = total > 0 ? Math.max(0, (netRaw / total) * 10) : 0;
    const grade10 = Number(gradeRaw.toFixed(2));
    const pct = total > 0 ? Math.max(0, Math.round((netRaw / total) * 100)) : 0;

    const evalType = run.evalType && EVAL_TYPES[run.evalType] ? run.evalType : inferEvalType({ title: run.title, classDoc: run.classDoc, total, details });
    const tInfo = EVAL_TYPES[evalType] || EVAL_TYPES.ai_unit;
    const singleSubj = run.subjectKeys && run.subjectKeys.length === 1 ? run.subjectKeys[0] : "";
    const attemptNumber = singleSubj && run.unitId
      ? countCompletedForTarget({ subject: singleSubj, unitId: run.unitId, classDoc: run.classDoc || "", evalType }) + 1
      : (run.attemptNumber || 1);
    const repeatMult = getAttemptMultiplier(attemptNumber);
    const effectiveWeight = Number((tInfo.weight * repeatMult * 1.0).toFixed(3));

    const record = {
      id: run.id,
      date: new Date().toISOString(),
      title: run.title,
      mode: run.mode,
      subjectKeys: run.subjectKeys,
      unitId: run.unitId || "",
      classDoc: run.classDoc || "",
      evalType,
      quizVersionId: run.quizVersionId || run.id,
      attemptNumber,
      repeatMult,
      effectiveWeight,
      score: correct,
      wrong,
      unanswered,
      total,
      pointsCorrect: correct,
      penalty: Number(penaltyRaw.toFixed(2)),
      netScore: Number(netRaw.toFixed(2)),
      pct,
      grade10,
      duration: run.elapsed || 0,
      clearedCount,
      details,
    };

    qState.history.unshift(record);
    if (qState.history.length > 500) qState.history = qState.history.slice(0, 500);
    if (singleSubj && run.unitId) {
      const cons = computeUnitConsolidation(singleSubj, run.unitId);
      record.indexKAfter = cons.indexK;
      record.levelAfter = cons.level.label;
    }
    qState.pending = null;
    saveQuizState();

    if (clearedCount > 0) {
      hooks.showToast(`🧹 ${clearedCount} ${clearedCount === 1 ? "pregunta superada y borrada" : "preguntas superadas y borradas"} del cuaderno de falladas`);
    }

    qui.lastResult = { record, details, fromHistory: false };
    qui.activeRun = null;
    qui.reviewFilter = wrong > 0 ? "WRONG" : "ALL";
    qui.view = "results";
    render();
  }

  // Group available questions by subject -> modules
  function buildSubjectCatalog() {
    const qs = getSourceFilteredQuestions();
    const bySubj = new Map();
    for (const q of qs) {
      if (!bySubj.has(q.subject)) bySubj.set(q.subject, { total: 0, modules: new Map() });
      const sEntry = bySubj.get(q.subject);
      sEntry.total++;
      const mk = modKey(q);
      if (!sEntry.modules.has(mk)) {
        sEntry.modules.set(mk, {
          key: mk,
          subject: q.subject,
          source: q.source,
          unit: q.unit,
          module: q.module,
          isExam: Boolean(q.isExam),
          questions: [],
        });
      }
      sEntry.modules.get(mk).questions.push(q);
    }
    return bySubj;
  }

  function autoSelectSubjectModules(subjKey, catalog, cap = 30) {
    const sEntry = catalog.get(subjKey);
    if (!sEntry) return;
    const mods = Array.from(sEntry.modules.values());
    // Prefer DAW2 modules first if present
    const daw2Mods = mods.filter((m) => m.source === "daw2");
    const targetMods = daw2Mods.length > 0 ? daw2Mods : mods;
    let remaining = cap;
    for (const m of targetMods) {
      if (remaining <= 0) break;
      const take = Math.min(m.questions.length, remaining);
      qui.moduleCounts[m.key] = take;
      remaining -= take;
    }
  }

  function getSelectedQuestionsFromBuilder(catalog) {
    const picked = [];
    const unitsTouched = new Set();
    const subjsTouched = new Set();

    for (const subjKey of qui.selectedSubjects) {
      const sEntry = catalog.get(subjKey);
      if (!sEntry) continue;
      for (const m of sEntry.modules.values()) {
        const count = Math.min(m.questions.length, Math.max(0, qui.moduleCounts[m.key] || 0));
        if (count > 0) {
          const slice = qui.shuffleQuestions
            ? shuffleArr(m.questions).slice(0, count)
            : m.questions.slice(0, count);
          picked.push(...slice);
          subjsTouched.add(subjKey);
          if (/^U\d+$/i.test(m.unit)) unitsTouched.add(m.unit);
        }
      }
    }
    return {
      questions: picked,
      subjectKeys: Array.from(subjsTouched),
      singleUnit: subjsTouched.size === 1 && unitsTouched.size === 1 ? Array.from(unitsTouched)[0] : "",
    };
  }

  // ==================== RENDER: SETUP ====================
  function getQuestionsScopeSummary(questions = []) {
    const list = Array.isArray(questions) ? questions : [];
    const subjects = new Set(list.map((q) => q.subject).filter(Boolean));
    const unitKeys = new Set(
      list
        .filter((q) => q.subject && q.unit && q.unit !== "GEN")
        .map((q) => `${q.subject}::${q.unit}`)
    );
    const parts = [];
    if (subjects.size > 1) parts.push(`${subjects.size} asignaturas`);
    if (unitKeys.size > 1) parts.push(`${unitKeys.size} unidades`);
    return parts.join(" · ");
  }

  function renderSetup(root) {
    const subjects = hooks.getSubjects();
    const allQs = getAllQuestions();
    const catalog = buildSubjectCatalog();
    const sourceQs = getSourceFilteredQuestions();

    // Clean stale selections
    qui.selectedSubjects = qui.selectedSubjects.filter((k) => catalog.has(k));

    // 1. Pending test banner
    if (qState.pending && Array.isArray(qState.pending.questions) && qState.pending.questions.length > 0) {
      const p = qState.pending;
      const answeredCount = Object.keys(p.answers || {}).length;
      const ban = document.createElement("div");
      ban.className = "quiz-pending-banner";
      const left = document.createElement("div");
      const strong = document.createElement("strong");
      strong.textContent = `Test pendiente: ${p.title}`;
      const sub = document.createElement("div");
      sub.className = "quiz-pending-sub";
      sub.textContent = `${answeredCount}/${p.questions.length} respondidas · Modo ${p.mode === "exam" ? "Examen" : "Práctica"} · ${formatDuration(p.elapsed)}`;
      left.appendChild(strong);
      left.appendChild(sub);

      const acts = document.createElement("div");
      acts.className = "quiz-pending-actions";
      const resBtn = document.createElement("button");
      resBtn.type = "button";
      resBtn.className = "btn btn-emerald btn-sm";
      resBtn.textContent = "Reanudar";
      resBtn.addEventListener("click", () => {
        qui.activeRun = { ...qState.pending };
        qui.view = "active";
        startTimer();
        render();
      });
      const discBtn = document.createElement("button");
      discBtn.type = "button";
      discBtn.className = "btn btn-ghost btn-sm";
      discBtn.textContent = "Descartar";
      discBtn.addEventListener("click", () => {
        qState.pending = null;
        saveQuizState();
        render();
      });
      acts.appendChild(resBtn);
      acts.appendChild(discBtn);
      ban.appendChild(left);
      ban.appendChild(acts);
      root.appendChild(ban);
    }

    // 2. Barra de accesos secundarios (historial, falladas, favoritas, Índice K, importar)
    const quickBar = document.createElement("div");
    quickBar.className = "quiz-quick-bar";

    const wrongAvailable = allQs.filter((q) => qState.wrongIds.includes(q.id));
    const favAvailable = allQs.filter((q) => qState.favorites.includes(q.id));

    const leftQuick = document.createElement("div");
    leftQuick.className = "quiz-quick-group";

    const mkQuick = (label, className, onClick, title = "", disabled = false) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `btn btn-sm ${className}`;
      b.textContent = label;
      b.title = title || label;
      b.disabled = disabled;
      b.addEventListener("click", onClick);
      return b;
    };

    leftQuick.appendChild(mkQuick(
      `Falladas (${wrongAvailable.length})`,
      wrongAvailable.length > 0 ? "btn-rose" : "btn-ghost",
      () => {
        qui.mistakesSubject = "ALL";
        qui.mistakesLimit = 0;
        qui.view = "mistakes";
        render();
      },
      "Ver todas tus preguntas falladas acumuladas y hacer exámenes de repaso"
    ));

    leftQuick.appendChild(mkQuick(
      `Favoritas (${favAvailable.length})`,
      favAvailable.length > 0 ? "btn-amber" : "btn-ghost",
      () => {
        if (!favAvailable.length) return;
        qui.builderActive = false;
        startTestRun({
          questions: favAvailable,
          mode: "practice",
          title: `Preguntas favoritas (${favAvailable.length})`,
        });
      },
      "Lanza un test con tus preguntas favoritas",
      favAvailable.length === 0
    ));

    leftQuick.appendChild(mkQuick(
      "Rápido 20",
      "btn-cyan",
      () => {
        let pool = getSourceFilteredQuestions();
        if (qui.simpleSubject !== "ALL") {
          pool = pool.filter((q) => q.subject === qui.simpleSubject);
        } else if (qui.selectedSubjects.length > 0) {
          pool = pool.filter((q) => qui.selectedSubjects.includes(q.subject));
        }
        if (pool.length === 0) {
          hooks.showToast("No hay preguntas disponibles con las fuentes activas");
          return;
        }
        const picked = shuffleArr(pool).slice(0, Math.min(20, pool.length));
        const subjectLabel = qui.simpleSubject !== "ALL" && subjects[qui.simpleSubject]
          ? subjects[qui.simpleSubject].short
          : null;
        qui.builderActive = false;
        startTestRun({
          questions: picked,
          mode: qui.mode,
          title: subjectLabel ? `Simulacro rápido · ${subjectLabel}` : "Simulacro rápido (20)",
        });
      },
      "Lanza 20 preguntas aleatorias de las fuentes activas"
    ));

    const rightQuick = document.createElement("div");
    rightQuick.className = "quiz-quick-group";

    rightQuick.appendChild(mkQuick(
      `Historial (${qState.history.length})`,
      "btn-ghost",
      () => { qui.view = "history"; render(); },
      "Historial de tests"
    ));
    rightQuick.appendChild(mkQuick(
      "Índice K",
      "btn-primary",
      () => { qui.view = "consolidation"; render(); },
      "Consolidación de conocimientos por unidad"
    ));
    rightQuick.appendChild(mkQuick(
      "Importar JSON",
      "btn-violet",
      () => openImportModal(),
      "Importar preguntas desde JSON"
    ));

    quickBar.appendChild(leftQuick);
    quickBar.appendChild(rightQuick);
    root.appendChild(quickBar);

    // 3. Formulario simple de configuración (estilo prototipo)
    const simpleCard = document.createElement("section");
    simpleCard.className = "quiz-setup-card";

    const head = document.createElement("div");
    head.className = "quiz-setup-head";
    const h2 = document.createElement("h2");
    h2.textContent = "Configurar test";
    const bankBadge = document.createElement("span");
    bankBadge.className = "badge info";
    bankBadge.textContent = `${sourceQs.length} preguntas`;
    head.appendChild(h2);
    head.appendChild(bankBadge);
    simpleCard.appendChild(head);

    const simpleBody = document.createElement("div");
    simpleBody.className = "quiz-setup-body";

    const allSubjectCount = sourceQs.length;
    const validSimpleSubject = qui.simpleSubject === "ALL" || subjects[qui.simpleSubject] ? qui.simpleSubject : "ALL";
    const selectedSubjectDisplay = qui.builderActive && qui.selectedSubjects.length === 1
      ? qui.selectedSubjects[0]
      : validSimpleSubject;

    const fields = document.createElement("div");
    fields.className = "quiz-setup-fields";

    const subjField = document.createElement("label");
    subjField.className = "quiz-simple-field";
    const subjLbl = document.createElement("span");
    subjLbl.textContent = "Asignatura";
    const subjSel = document.createElement("select");
    subjSel.id = "quiz-simple-subject";
    subjSel.className = "filter-select";
    const optAll = document.createElement("option");
    optAll.value = "ALL";
    optAll.textContent = `Todas las asignaturas (${allSubjectCount})`;
    subjSel.appendChild(optAll);
    for (const [key, subj] of Object.entries(subjects)) {
      const count = sourceQs.filter((q) => q.subject === key).length;
      if (count === 0) continue;
      const o = document.createElement("option");
      o.value = key;
      o.textContent = `${subj.name} (${count})`;
      subjSel.appendChild(o);
    }
    subjSel.value = Object.hasOwn(subjects, selectedSubjectDisplay) || selectedSubjectDisplay === "ALL"
      ? selectedSubjectDisplay
      : "ALL";
    if (!subjSel.value) subjSel.value = "ALL";
    subjField.appendChild(subjLbl);
    subjField.appendChild(subjSel);

    const poolForSimple = subjSel.value === "ALL"
      ? sourceQs
      : sourceQs.filter((q) => q.subject === subjSel.value);
    const totalAvail = poolForSimple.length;

    let countOptions = [10, 20, 30, 50, 100].filter((n) => n < totalAvail);
    if (totalAvail > 0) countOptions.push(totalAvail);
    countOptions = Array.from(new Set(countOptions)).sort((a, b) => a - b);
    if (countOptions.length === 0) countOptions = [0];
    if (!countOptions.includes(Number(qui.simpleCount))) {
      const lower = countOptions.filter((n) => n <= (Number(qui.simpleCount) || 20));
      qui.simpleCount = lower.length ? lower[lower.length - 1] : countOptions[0];
    }

    const countField = document.createElement("label");
    countField.className = "quiz-simple-field";
    const countLbl = document.createElement("span");
    countLbl.textContent = "Número de preguntas";
    const countSel = document.createElement("select");
    countSel.id = "quiz-simple-count";
    countSel.className = "filter-select";
    for (const n of countOptions) {
      const o = document.createElement("option");
      o.value = String(n);
      o.textContent = n === 0 ? "Sin preguntas disponibles" : String(n);
      countSel.appendChild(o);
    }
    countSel.value = String(qui.simpleCount);
    countField.appendChild(countLbl);
    countField.appendChild(countSel);

    fields.appendChild(subjField);
    fields.appendChild(countField);
    simpleBody.appendChild(fields);

    const builtPreview = getSelectedQuestionsFromBuilder(catalog);
    const useBuilderSelection = Boolean(qui.builderActive && builtPreview.questions.length > 0);
    const simpleTotal = useBuilderSelection
      ? builtPreview.questions.length
      : Math.min(Number(qui.simpleCount) || 0, totalAvail);

    const hint = document.createElement("p");
    hint.className = "quiz-setup-hint";
    const activePoolForHint = useBuilderSelection ? builtPreview.questions : poolForSimple;
    const mixForHint = getQuestionsScopeSummary(activePoolForHint);
    hint.textContent = totalAvail > 0 || useBuilderSelection
      ? `${useBuilderSelection ? builtPreview.questions.length : totalAvail} preguntas disponibles${useBuilderSelection ? " en la selección avanzada" : " para esta selección"}${mixForHint ? ` · ${mixForHint}` : ""}.`
      : "No hay preguntas disponibles con las fuentes y asignatura seleccionadas.";
    simpleBody.appendChild(hint);

    const startBtn = document.createElement("button");
    startBtn.type = "button";
    startBtn.className = "btn btn-emerald quiz-simple-start";
    startBtn.disabled = simpleTotal === 0;
    startBtn.textContent = `Empezar test (${simpleTotal})`;
    startBtn.addEventListener("click", () => {
      if (qui.builderActive) {
        const fresh = getSelectedQuestionsFromBuilder(catalog);
        if (fresh.questions.length === 0) {
          hooks.showToast("Selecciona al menos 1 pregunta en las opciones avanzadas");
          return;
        }
        const title = fresh.subjectKeys.length === 1 && subjects[fresh.subjectKeys[0]]
          ? `${subjects[fresh.subjectKeys[0]].name}${fresh.singleUnit ? ` · ${fresh.singleUnit}` : ""}`
          : `Test multi-asignatura (${fresh.subjectKeys.length} asignaturas)`;
        startTestRun({
          questions: fresh.questions,
          mode: qui.mode,
          title,
          subjectKeys: fresh.subjectKeys,
          unitId: fresh.singleUnit,
        });
        return;
      }
      const subjKey = subjSel.value;
      const pool = subjKey === "ALL" ? sourceQs : sourceQs.filter((q) => q.subject === subjKey);
      if (pool.length === 0) {
        hooks.showToast("No hay preguntas disponibles para esta selección");
        return;
      }
      const count = Math.max(1, Math.min(Number(countSel.value) || 20, pool.length));
      const picked = shuffleArr(pool).slice(0, count);
      const title = subjKey === "ALL"
        ? `Test multi-asignatura (${picked.length})`
        : `${subjects[subjKey]?.name || subjKey} · Test (${picked.length})`;
      startTestRun({
        questions: picked,
        mode: qui.mode,
        title,
        subjectKeys: subjKey === "ALL" ? Array.from(new Set(picked.map((q) => q.subject))) : [subjKey],
      });
    });
    simpleBody.appendChild(startBtn);

    simpleCard.appendChild(simpleBody);
    root.appendChild(simpleCard);

    subjSel.addEventListener("change", () => {
      qui.simpleSubject = subjSel.value;
      qui.builderActive = false;
      qui.selectedSubjects = subjSel.value === "ALL" ? [] : [subjSel.value];
      qui.moduleCounts = {};
      render();
    });
    countSel.addEventListener("change", () => {
      qui.simpleCount = Number(countSel.value) || 0;
      qui.builderActive = false;
      render();
    });

    // 4. Opciones avanzadas plegadas (fuentes, modo, barajar, módulos por asignatura)
    const adv = document.createElement("details");
    adv.className = "quiz-advanced";
    adv.open = Boolean(qui.advancedOpen);
    adv.addEventListener("toggle", () => { qui.advancedOpen = adv.open; });
    const advSummary = document.createElement("summary");
    advSummary.textContent = "Opciones avanzadas: fuentes, modo, asignaturas y módulos";
    adv.appendChild(advSummary);

    const advBody = document.createElement("div");
    advBody.className = "quiz-advanced-body";
    adv.appendChild(advBody);

    const advTopRow = document.createElement("div");
    advTopRow.className = "quiz-advanced-row";

    const modeWrap = document.createElement("div");
    modeWrap.className = "quiz-mode-group";
    for (const [m, label, desc] of [
      ["practice", "Práctica", "Corrección y explicación inmediata tras cada pregunta"],
      ["exam", "Examen", "Simulacro real: corriges todo al finalizar"],
    ]) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn btn-sm " + (qui.mode === m ? "btn-primary" : "btn-ghost");
      b.textContent = label;
      b.title = desc;
      b.addEventListener("click", () => { qui.mode = m; render(); });
      modeWrap.appendChild(b);
    }
    advTopRow.appendChild(modeWrap);

    const optWrap = document.createElement("div");
    optWrap.className = "quiz-opts-group";
    for (const [prop, label] of [["shuffleQuestions", "Orden aleatorio"], ["shuffleOptions", "Barajar A–D"]]) {
      const l = document.createElement("label");
      l.className = "quiz-chk";
      const c = document.createElement("input");
      c.type = "checkbox";
      c.checked = Boolean(qui[prop]);
      c.addEventListener("change", () => { qui[prop] = c.checked; });
      l.appendChild(c);
      l.appendChild(document.createTextNode(label));
      optWrap.appendChild(l);
    }
    advTopRow.appendChild(optWrap);
    advBody.appendChild(advTopRow);

    // Fuentes
    const srcRow = document.createElement("div");
    srcRow.className = "quiz-sources-row";
    const mkSourceChk = (key, label, count, hint) => {
      const lbl = document.createElement("label");
      lbl.className = "quiz-chk";
      const inp = document.createElement("input");
      inp.type = "checkbox";
      inp.checked = Boolean(qui.sources[key]);
      inp.addEventListener("change", () => {
        qui.sources[key] = inp.checked;
        render();
      });
      lbl.appendChild(inp);
      const sp = document.createElement("span");
      sp.textContent = `${label} (${count})`;
      lbl.appendChild(sp);
      if (hint) {
        const hm = document.createElement("small");
        hm.textContent = hint;
        lbl.appendChild(hm);
      }
      return lbl;
    };
    srcRow.appendChild(mkSourceChk("daw2", "Mis cuestionarios DAW2", (window.TRACKER_QUIZ_DAW2 || []).length));
    srcRow.appendChild(mkSourceChk("exalumno", "Banco exalumno", (window.TRACKER_QUIZ_EXALUMNO || []).length, "· DWES exalumno es Node/Express"));
    if (qState.customQuestions.length > 0) {
      srcRow.appendChild(mkSourceChk("custom", "Importados JSON", qState.customQuestions.length));
    }
    advBody.appendChild(srcRow);

    // Chips multiasignatura para el selector avanzado
    const subjBar = document.createElement("div");
    subjBar.className = "subject-chips";
    for (const [key, subj] of Object.entries(subjects)) {
      const entry = catalog.get(key);
      if (!entry) continue;
      const active = qui.selectedSubjects.includes(key);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "subj-chip" + (active ? " active" : "");
      const dot = document.createElement("span");
      dot.className = "dot";
      dot.style.background = subj.bar;
      chip.appendChild(dot);
      chip.appendChild(document.createTextNode(`${subj.short} (${entry.total})`));
      chip.addEventListener("click", () => {
        qui.builderActive = true;
        if (active) {
          qui.selectedSubjects = qui.selectedSubjects.filter((x) => x !== key);
          for (const m of entry.modules.values()) delete qui.moduleCounts[m.key];
        } else {
          qui.selectedSubjects.push(key);
          autoSelectSubjectModules(key, catalog, 30);
        }
        render();
      });
      subjBar.appendChild(chip);
    }
    advBody.appendChild(subjBar);

    const builderGrid = document.createElement("div");
    builderGrid.className = "quiz-builder-grid";

    if (qui.selectedSubjects.length === 0) {
      const emptyHint = document.createElement("p");
      emptyHint.className = "quiz-advanced-hint";
      emptyHint.textContent = "Pulsa una o varias asignaturas para elegir unidades y número de preguntas por módulo.";
      advBody.appendChild(emptyHint);
    } else {
      for (const subjKey of qui.selectedSubjects) {
        const subj = subjects[subjKey];
        const sEntry = catalog.get(subjKey);
        if (!subj || !sEntry) continue;

        const card = document.createElement("div");
        card.className = "quiz-subj-card";
        card.style.borderTopColor = subj.bar;

        const sHead = document.createElement("div");
        sHead.className = "quiz-subj-head";
        const h3 = document.createElement("h3");
        h3.style.color = subj.fg;
        h3.textContent = subj.name;
        const headActs = document.createElement("div");
        headActs.className = "quiz-subj-actions";

        const allBtn = document.createElement("button");
        allBtn.type = "button";
        allBtn.className = "btn btn-sm btn-ghost";
        allBtn.textContent = "Todas";
        allBtn.addEventListener("click", () => {
          qui.builderActive = true;
          for (const m of sEntry.modules.values()) qui.moduleCounts[m.key] = m.questions.length;
          render();
        });

        const zeroBtn = document.createElement("button");
        zeroBtn.type = "button";
        zeroBtn.className = "btn btn-sm btn-ghost";
        zeroBtn.textContent = "0";
        zeroBtn.addEventListener("click", () => {
          qui.builderActive = true;
          for (const m of sEntry.modules.values()) qui.moduleCounts[m.key] = 0;
          render();
        });

        headActs.appendChild(allBtn);
        headActs.appendChild(zeroBtn);
        sHead.appendChild(h3);
        sHead.appendChild(headActs);
        card.appendChild(sHead);

        const srcOrder = { daw2: 0, custom: 1, exalumno: 2 };
        const mods = Array.from(sEntry.modules.values()).sort((a, b) => {
          const ds = (srcOrder[a.source] ?? 9) - (srcOrder[b.source] ?? 9);
          if (ds !== 0) return ds;
          return a.unit.localeCompare(b.unit, "es", { numeric: true }) || a.module.localeCompare(b.module, "es");
        });

        const list = document.createElement("div");
        list.className = "quiz-mod-list";

        for (const m of mods) {
          const max = m.questions.length;
          const cur = Math.min(max, Math.max(0, qui.moduleCounts[m.key] || 0));
          const row = document.createElement("div");
          row.className = "quiz-mod-row" + (cur > 0 ? " is-picked" : "");

          const topR = document.createElement("div");
          topR.className = "quiz-mod-top";
          const metaWrap = document.createElement("div");
          metaWrap.className = "quiz-mod-meta";
          const sb = sourceBadgeInfo(m.source);
          const sPill = document.createElement("span");
          sPill.className = `quiz-src-pill ${sb.cls}`;
          sPill.textContent = sb.label;
          metaWrap.appendChild(sPill);
          if (m.unit && m.unit !== "GEN") {
            const uPill = document.createElement("span");
            uPill.className = "term-pill";
            uPill.textContent = m.unit;
            metaWrap.appendChild(uPill);
          }
          if (m.isExam) {
            const exPill = document.createElement("span");
            exPill.className = "quiz-exam-pill";
            exPill.textContent = "Examen";
            metaWrap.appendChild(exPill);
          }
          const titleEl = document.createElement("span");
          titleEl.className = "quiz-mod-title";
          titleEl.textContent = m.module;
          metaWrap.appendChild(titleEl);

          const countEl = document.createElement("span");
          countEl.className = "quiz-mod-count";
          countEl.textContent = `${cur}/${max}`;
          topR.appendChild(metaWrap);
          topR.appendChild(countEl);
          row.appendChild(topR);

          const ctrl = document.createElement("div");
          ctrl.className = "quiz-mod-ctrl";
          const slider = document.createElement("input");
          slider.type = "range";
          slider.min = "0";
          slider.max = String(max);
          slider.value = String(cur);
          slider.className = "quiz-slider";
          slider.addEventListener("input", () => {
            qui.builderActive = true;
            qui.moduleCounts[m.key] = Number(slider.value);
            countEl.textContent = `${slider.value}/${max}`;
            row.classList.toggle("is-picked", Number(slider.value) > 0);
            const freshTotal = getSelectedQuestionsFromBuilder(catalog).questions.length;
            startBtn.disabled = freshTotal === 0;
            startBtn.textContent = `Empezar test (${freshTotal})`;
            advStartBtn.disabled = freshTotal === 0;
            advStartBtn.textContent = `Empezar con selección avanzada (${freshTotal})`;
          });
          ctrl.appendChild(slider);

          const mkQuickN = (val, lbl) => {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "quiz-mini-n";
            b.textContent = lbl;
            b.addEventListener("click", () => {
              qui.builderActive = true;
              qui.moduleCounts[m.key] = Math.min(max, val);
              render();
            });
            return b;
          };
          ctrl.appendChild(mkQuickN(0, "0"));
          if (max > 15) ctrl.appendChild(mkQuickN(15, "15"));
          ctrl.appendChild(mkQuickN(max, "Máx"));
          row.appendChild(ctrl);
          list.appendChild(row);
        }
        card.appendChild(list);
        builderGrid.appendChild(card);
      }
      advBody.appendChild(builderGrid);
    }

    // Lanzamiento desde la selección avanzada
    const advLaunch = document.createElement("div");
    advLaunch.className = "quiz-launch-bar quiz-advanced-launch";
    const advMix = getQuestionsScopeSummary(builtPreview.questions);
    if (advMix) {
      const mixEl = document.createElement("span");
      mixEl.className = "quiz-mix-note";
      mixEl.textContent = advMix;
      mixEl.title = "La selección avanzada incluye preguntas de varias asignaturas o unidades";
      advLaunch.appendChild(mixEl);
    }
    const advStartBtn = document.createElement("button");
    advStartBtn.type = "button";
    advStartBtn.className = "btn btn-emerald";
    advStartBtn.disabled = builtPreview.questions.length === 0;
    advStartBtn.textContent = `Empezar con selección avanzada (${builtPreview.questions.length})`;
    advStartBtn.addEventListener("click", () => {
      const fresh = getSelectedQuestionsFromBuilder(catalog);
      if (fresh.questions.length === 0) {
        hooks.showToast("Selecciona al menos 1 pregunta en los módulos");
        return;
      }
      const title = fresh.subjectKeys.length === 1 && subjects[fresh.subjectKeys[0]]
        ? `${subjects[fresh.subjectKeys[0]].name}${fresh.singleUnit ? ` · ${fresh.singleUnit}` : ""}`
        : `Test multi-asignatura (${fresh.subjectKeys.length} asignaturas)`;
      startTestRun({
        questions: fresh.questions,
        mode: qui.mode,
        title,
        subjectKeys: fresh.subjectKeys,
        unitId: fresh.singleUnit,
      });
    });
    advLaunch.appendChild(advStartBtn);
    advBody.appendChild(advLaunch);

    root.appendChild(adv);
  }

  // ==================== RENDER: ACTIVE TEST ====================
  function renderActive(root) {
    const run = qui.activeRun;
    if (!run) {
      qui.view = "setup";
      renderSetup(root);
      return;
    }

    const subjects = hooks.getSubjects();
    const q = run.questions[run.currentIndex];
    const subj = subjects[q.subject] || { name: q.subject, short: q.subject, bar: "#38bdf8", bg: "#0e2236", fg: "#e0f2fe" };
    const total = run.questions.length;
    const answeredCount = Object.keys(run.answers).length;
    const selectedIdx = run.answers[q.id];
    const hasAnswered = typeof selectedIdx === "number";
    const revealNow = run.mode === "practice" && hasAnswered;

    const wrap = document.createElement("div");
    wrap.className = "quiz-active-wrap";

    // Cabecera mínima: contexto + favorita + salir
    const head = document.createElement("div");
    head.className = "quiz-active-head";

    const badges = document.createElement("div");
    badges.className = "quiz-active-badges";

    const sTag = document.createElement("span");
    sTag.className = "subj-tag";
    sTag.style.background = subj.bg;
    sTag.style.color = subj.fg;
    sTag.style.border = `1px solid ${subj.bar}55`;
    sTag.textContent = subj.name;
    badges.appendChild(sTag);

    if (q.unit && q.unit !== "GEN") {
      const uTag = document.createElement("span");
      uTag.className = "term-pill";
      uTag.textContent = q.unit;
      badges.appendChild(uTag);
    }

    const sb = sourceBadgeInfo(q.source);
    const srcPill = document.createElement("span");
    srcPill.className = `quiz-src-pill ${sb.cls}`;
    srcPill.textContent = sb.label;
    badges.appendChild(srcPill);

    const modePill = document.createElement("span");
    modePill.className = "term-pill";
    modePill.textContent = run.mode === "exam" ? "Examen" : "Práctica";
    badges.appendChild(modePill);

    const activeMix = getQuestionsScopeSummary(run.questions);
    if (activeMix) {
      const mixEl = document.createElement("span");
      mixEl.className = "quiz-mix-note";
      mixEl.textContent = activeMix;
      mixEl.title = "El test incluye preguntas de varias asignaturas o unidades";
      badges.appendChild(mixEl);
    }

    const rightTools = document.createElement("div");
    rightTools.className = "quiz-active-tools";

    const exitBtn = document.createElement("button");
    exitBtn.type = "button";
    exitBtn.className = "btn btn-sm btn-ghost";
    exitBtn.textContent = "Salir";
    exitBtn.title = "Guardar progreso y volver al configurador";
    exitBtn.addEventListener("click", () => {
      stopTimer();
      persistPending();
      qui.view = "setup";
      hooks.showToast("Progreso guardado — puedes reanudarlo cuando quieras");
      render();
    });
    rightTools.appendChild(exitBtn);

    head.appendChild(badges);
    head.appendChild(rightTools);
    wrap.appendChild(head);

    // Progreso
    const progWrap = document.createElement("div");
    progWrap.className = "quiz-prog-wrap";
    const progMeta = document.createElement("div");
    progMeta.className = "quiz-prog-meta";
    const pm1 = document.createElement("span");
    pm1.textContent = `Pregunta ${run.currentIndex + 1} de ${total} · ${q.module}`;
    const pm2 = document.createElement("span");
    pm2.textContent = `${answeredCount}/${total} respondidas (${Math.round((answeredCount / total) * 100)}%)`;
    progMeta.appendChild(pm1);
    progMeta.appendChild(pm2);
    const barTrack = document.createElement("div");
    barTrack.className = "bar-track";
    const barFill = document.createElement("div");
    barFill.className = "bar-fill";
    barFill.style.width = `${Math.round(((run.currentIndex + 1) / total) * 100)}%`;
    barFill.style.background = subj.bar;
    barTrack.appendChild(barFill);
    progWrap.appendChild(progMeta);
    progWrap.appendChild(barTrack);
    wrap.appendChild(progWrap);

    // Tarjeta de pregunta
    const card = document.createElement("div");
    card.className = "quiz-q-card";

    const qText = document.createElement("h3");
    qText.className = "quiz-q-text";
    appendFormattedText(qText, q.q);
    card.appendChild(qText);

    if (q.code) {
      const pre = document.createElement("pre");
      pre.className = "quiz-code-block";
      const codeEl = document.createElement("code");
      codeEl.textContent = q.code;
      pre.appendChild(codeEl);
      card.appendChild(pre);
    }

    const optsList = document.createElement("div");
    optsList.className = "quiz-options";

    q.options.forEach((optTxt, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      let cls = "quiz-opt-btn";
      if (revealNow) {
        if (idx === q.answer) cls += " is-correct";
        else if (idx === selectedIdx) cls += " is-wrong";
      } else if (idx === selectedIdx) {
        cls += " is-selected";
      }
      btn.className = cls;
      btn.disabled = revealNow;

      const letter = document.createElement("span");
      letter.className = "quiz-opt-letter";
      letter.textContent = LETTERS[idx] || String(idx + 1);
      btn.appendChild(letter);

      const txtSpan = document.createElement("span");
      txtSpan.className = "quiz-opt-text";
      appendFormattedText(txtSpan, optTxt);
      btn.appendChild(txtSpan);

      const keyHint = document.createElement("kbd");
      keyHint.className = "quiz-opt-key";
      keyHint.textContent = String(idx + 1);
      btn.appendChild(keyHint);

      btn.addEventListener("click", () => selectActiveAnswer(idx));
      optsList.appendChild(btn);
    });
    card.appendChild(optsList);

    if (revealNow) {
      const isOk = selectedIdx === q.answer;
      const exp = document.createElement("div");
      exp.className = "quiz-explanation " + (isOk ? "is-ok" : "is-bad");
      const h = document.createElement("strong");
      h.textContent = isOk
        ? `Correcto (${LETTERS[q.answer]})`
        : `Incorrecto — la correcta es ${LETTERS[q.answer]}`;
      exp.appendChild(h);
      if (q.explanation) {
        const p = document.createElement("p");
        appendFormattedText(p, q.explanation);
        exp.appendChild(p);
      }
      card.appendChild(exp);
    }

    wrap.appendChild(card);

    // Navegación inferior: anterior / siguiente o finalizar
    const foot = document.createElement("div");
    foot.className = "quiz-active-foot";

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "btn btn-ghost";
    prevBtn.disabled = run.currentIndex === 0;
    prevBtn.textContent = "← Anterior";
    prevBtn.addEventListener("click", () => {
      if (run.currentIndex > 0) {
        run.currentIndex--;
        persistPending();
        render();
      }
    });
    foot.appendChild(prevBtn);

    const rightNav = document.createElement("div");
    rightNav.className = "quiz-active-nav";

    if (run.currentIndex < total - 1) {
      const nextBtn = document.createElement("button");
      nextBtn.type = "button";
      nextBtn.className = "btn btn-primary";
      nextBtn.textContent = "Siguiente →";
      nextBtn.addEventListener("click", () => {
        run.currentIndex++;
        persistPending();
        render();
      });
      rightNav.appendChild(nextBtn);
    } else {
      const finBtn = document.createElement("button");
      finBtn.type = "button";
      finBtn.className = "btn btn-emerald";
      finBtn.textContent = "Finalizar y corregir";
      finBtn.addEventListener("click", () => {
        const unans = total - Object.keys(run.answers).length;
        if (unans > 0 && !confirm(`Te quedan ${unans} preguntas sin responder. ¿Finalizar y corregir igualmente?`)) {
          return;
        }
        finishActiveRun();
      });
      rightNav.appendChild(finBtn);
    }
    foot.appendChild(rightNav);
    wrap.appendChild(foot);

    root.appendChild(wrap);
  }

  function selectActiveAnswer(idx) {
    const run = qui.activeRun;
    if (!run || qui.view !== "active") return;
    const q = run.questions[run.currentIndex];
    if (!q || idx < 0 || idx >= q.options.length) return;
    if (run.mode === "practice" && typeof run.answers[q.id] === "number") return;

    run.answers[q.id] = idx;
    if (run.mode === "practice") {
      if (idx !== q.answer) {
        const wrongSet = new Set(qState.wrongIds);
        wrongSet.add(q.id);
        recordWrongEvent(q.id, true);
        qState.wrongIds = Array.from(wrongSet);
      }
    }
    persistPending();
    render();
  }

  // ==================== RENDER: RESULTS ====================
  function renderResults(root) {
    if (!qui.lastResult) {
      qui.view = "setup";
      renderSetup(root);
      return;
    }
    const { record, details, fromHistory } = qui.lastResult;
    const ptsCorrect = typeof record.pointsCorrect === "number" ? record.pointsCorrect : record.score;
    const penaltyVal = typeof record.penalty === "number" ? record.penalty : Number((record.wrong * 0.3).toFixed(2));
    const netVal = typeof record.netScore === "number" ? record.netScore : Number((record.score - record.wrong * 0.3).toFixed(2));
    const gradeVal = typeof record.grade10 === "number" ? record.grade10 : 0;
    const passed = gradeVal >= 5;
    const wrongDetails = details.filter((d) => !d.isCorrect);

    const wrap = document.createElement("div");
    wrap.className = "quiz-results-wrap";

    if (fromHistory) {
      const backBar = document.createElement("div");
      backBar.style.marginBottom = "12px";
      const backHist = document.createElement("button");
      backHist.type = "button";
      backHist.className = "btn btn-sm btn-primary";
      backHist.textContent = "← Volver al historial";
      backHist.addEventListener("click", () => {
        qui.view = "history";
        render();
      });
      backBar.appendChild(backHist);
      wrap.appendChild(backBar);
    }

    // Hero summary card
    const hero = document.createElement("div");
    hero.className = "quiz-res-hero " + (passed ? "is-pass" : "is-fail");

    const top = document.createElement("div");
    top.className = "quiz-res-top";
    const left = document.createElement("div");
    const h2 = document.createElement("h2");
    h2.textContent = `${passed ? "🎉" : "📚"} ${record.title}`;
    const resultMix = getQuestionsScopeSummary(details.map((d) => d.q));
    const sub = document.createElement("div");
    sub.style.color = "#94a3b8";
    sub.style.fontSize = "0.86rem";
    sub.textContent = `Modo ${record.mode === "exam" ? "Examen" : "Práctica"} · Duración ${formatDuration(record.duration)}${resultMix ? ` · ${resultMix}` : ""}`;
    left.appendChild(h2);
    left.appendChild(sub);

    const gradeBox = document.createElement("div");
    gradeBox.className = "quiz-res-grade";
    const gNum = document.createElement("span");
    gNum.className = "quiz-res-num";
    gNum.style.color = passed ? "#34d399" : "#fb7185";
    gNum.textContent = `${gradeVal.toFixed(2)}/10`;
    const gPct = document.createElement("span");
    gPct.className = "quiz-res-pct";
    gPct.textContent = `Puntuación neta: ${netVal.toFixed(2)}/${record.total}`;
    gradeBox.appendChild(gNum);
    gradeBox.appendChild(gPct);

    top.appendChild(left);
    top.appendChild(gradeBox);
    hero.appendChild(top);

    // Full scoring breakdown (+1 acierto, -0,3 fallo, 0 blanco)
    const pills = document.createElement("div");
    pills.className = "quiz-res-pills";
    const mkP = (txt, col) => {
      const s = document.createElement("span");
      s.className = "quiz-res-pill";
      s.style.color = col;
      s.style.borderColor = `${col}55`;
      s.textContent = txt;
      return s;
    };
    pills.appendChild(mkP(`✓ Aciertos: ${record.score} (+${ptsCorrect.toFixed(2)} pts)`, "#34d399"));
    pills.appendChild(mkP(`✕ Fallos: ${record.wrong} (-${penaltyVal.toFixed(2)} pts)`, "#fb7185"));
    pills.appendChild(mkP(`○ En blanco: ${record.unanswered || 0} (0 pts)`, "#fbbf24"));
    pills.appendChild(mkP(`⚖ Neta: ${netVal.toFixed(2)}/${record.total}`, "#a78bfa"));
    pills.appendChild(mkP(`🎓 Nota: ${gradeVal.toFixed(2)}/10`, passed ? "#34d399" : "#fb7185"));
    const resType = EVAL_TYPES[inferEvalType(record)] || EVAL_TYPES.ai_unit;
    const resAtt = record.attemptNumber || 1;
    const resMult = typeof record.repeatMult === "number" ? record.repeatMult : getAttemptMultiplier(resAtt);
    const resEff = typeof record.effectiveWeight === "number" ? record.effectiveWeight : Number((resType.weight * resMult).toFixed(2));
    pills.appendChild(mkP(`🏷 ${resType.short} · #${resAtt} (×${resMult.toFixed(2)}) · Peso ${resEff.toFixed(2)}`, resType.color));
    if (record.subjectKeys?.length === 1 && record.unitId) {
      const consNow = computeUnitConsolidation(record.subjectKeys[0], record.unitId);
      if (consNow.indexK !== null) {
        pills.appendChild(mkP(`📊 Índice K ${record.unitId}: ${consNow.indexK} (${consNow.level.label} · Confianza ${consNow.confidence.label})`, consNow.level.color));
      }
    }
    if (record.clearedCount > 0) pills.appendChild(mkP(`🧹 ${record.clearedCount} borradas de falladas`, "#38bdf8"));
    const breakdown = document.createElement("details");
    breakdown.className = "quiz-res-breakdown";
    const breakdownSum = document.createElement("summary");
    breakdownSum.textContent = "Desglose de puntuación, pesos e Índice K";
    breakdown.appendChild(breakdownSum);
    breakdown.appendChild(pills);
    hero.appendChild(breakdown);

    // Action buttons
    const acts = document.createElement("div");
    acts.className = "quiz-res-actions";

    if (wrongDetails.length > 0) {
      const retryWrong = document.createElement("button");
      retryWrong.type = "button";
      retryWrong.className = "btn btn-rose";
      retryWrong.textContent = `🔁 Repetir solo las ${wrongDetails.length} falladas`;
      retryWrong.addEventListener("click", () => {
        startTestRun({
          questions: wrongDetails.map((d) => d.q),
          mode: "practice",
          title: `Repaso fallos · ${record.title}`,
          subjectKeys: record.subjectKeys,
          unitId: record.unitId,
        });
      });
      acts.appendChild(retryWrong);
    }

    // Integration with Units Mastery Passes!
    if (record.subjectKeys.length === 1 && /^U\d+$/i.test(record.unitId || "")) {
      const sKey = record.subjectKeys[0];
      const uMeta = hooks.getUnitMastery(sKey, record.unitId);
      const curLv = uMeta.reviewCount || 0;
      if (curLv < 10) {
        const bumpBtn = document.createElement("button");
        bumpBtn.type = "button";
        bumpBtn.className = "btn btn-emerald";
        bumpBtn.textContent = `⬆ Subir repaso ${record.unitId} (${curLv}/10 → ${curLv + 1}/10)`;
        bumpBtn.addEventListener("click", () => {
          hooks.bumpUnitMastery(sKey, record.unitId);
          render();
        });
        acts.appendChild(bumpBtn);
      }
    }

    const newBtn = document.createElement("button");
    newBtn.type = "button";
    newBtn.className = "btn btn-primary";
    newBtn.textContent = "🔄 Nuevo test";
    newBtn.addEventListener("click", () => {
      qui.view = "setup";
      render();
    });
    acts.appendChild(newBtn);

    const histBtn = document.createElement("button");
    histBtn.type = "button";
    histBtn.className = "btn btn-ghost";
    histBtn.textContent = "📜 Historial";
    histBtn.addEventListener("click", () => {
      qui.view = "history";
      render();
    });
    acts.appendChild(histBtn);

    const mistBtn = document.createElement("button");
    mistBtn.type = "button";
    mistBtn.className = "btn btn-ghost";
    mistBtn.textContent = `❌ Falladas (${qState.wrongIds.length})`;
    mistBtn.addEventListener("click", () => {
      qui.mistakesSubject = "ALL";
      qui.mistakesLimit = 0;
      qui.view = "mistakes";
      render();
    });
    acts.appendChild(mistBtn);

    hero.appendChild(acts);
    wrap.appendChild(hero);

    // Review filter bar
    const fBar = document.createElement("div");
    fBar.className = "milestones-tabs";
    fBar.style.marginBottom = "12px";
    const favCount = details.filter((d) => isFav(d.q.id)).length;
    const filters = [
      ["ALL", `Todas (${details.length})`],
      ["WRONG", `Falladas / Blancas (${wrongDetails.length})`],
      ["CORRECT", `Acertadas (${record.score})`],
      ["FAV", `Favoritas (${favCount})`],
    ];
    for (const [fk, fl] of filters) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "subj-chip" + (qui.reviewFilter === fk ? " active" : "");
      b.textContent = fl;
      b.addEventListener("click", () => {
        qui.reviewFilter = fk;
        render();
      });
      fBar.appendChild(b);
    }
    wrap.appendChild(fBar);

    const shown = details.filter((d) => {
      if (qui.reviewFilter === "WRONG") return !d.isCorrect;
      if (qui.reviewFilter === "CORRECT") return d.isCorrect;
      if (qui.reviewFilter === "FAV") return isFav(d.q.id);
      return true;
    });

    const revList = document.createElement("div");
    revList.className = "quiz-review-list";

    shown.forEach((d, idx) => {
      const rc = document.createElement("div");
      rc.className = "quiz-rev-card " + (d.isCorrect ? "is-ok" : "is-bad");

      const rHead = document.createElement("div");
      rHead.className = "quiz-rev-head";
      const status = document.createElement("strong");
      status.style.color = d.isCorrect ? "#34d399" : "#fb7185";
      status.textContent = d.isCorrect
        ? `✓ #${idx + 1} Correcta`
        : (d.selected === null ? `○ #${idx + 1} Sin responder` : `✕ #${idx + 1} Fallada`);

      const rActs = document.createElement("div");
      rActs.style.display = "flex";
      rActs.style.gap = "6px";
      rActs.style.alignItems = "center";

      const inStudy = isInStudyNotebook(d.q.id);
      const rStudy = document.createElement("button");
      rStudy.type = "button";
      rStudy.className = "quiz-study-btn" + (inStudy ? " is-active" : "");
      rStudy.title = inStudy
        ? "Quitar de En Estudio"
        : "Añadir a En Estudio";
      rStudy.setAttribute("aria-label", rStudy.title);
      rStudy.setAttribute("aria-pressed", String(inStudy));
      rStudy.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1zm0 0v14"/></svg>';
      rStudy.addEventListener("click", () => {
        toggleStudyNotebook(d.q.id);
        render();
      });

      const rFav = document.createElement("button");
      rFav.type = "button";
      rFav.className = "btn btn-sm " + (isFav(d.q.id) ? "btn-amber" : "btn-ghost");
      rFav.textContent = isFav(d.q.id) ? "★" : "☆";
      rFav.addEventListener("click", () => {
        toggleFav(d.q.id);
        render();
      });
      rActs.appendChild(rStudy);
      rActs.appendChild(rFav);
      rHead.appendChild(status);
      rHead.appendChild(rActs);
      rc.appendChild(rHead);

      const qP = document.createElement("div");
      qP.className = "quiz-rev-q";
      appendFormattedText(qP, d.q.q);
      rc.appendChild(qP);

      if (d.q.code) {
        const pre = document.createElement("pre");
        pre.className = "quiz-code-block";
        const cEl = document.createElement("code");
        cEl.textContent = d.q.code;
        pre.appendChild(cEl);
        rc.appendChild(pre);
      }

      const ansBox = document.createElement("div");
      ansBox.className = "quiz-rev-ans";
      if (!d.isCorrect && d.selected !== null) {
        const wLine = document.createElement("div");
        wLine.style.color = "#fda4af";
        wLine.appendChild(document.createTextNode(`Tu respuesta (${LETTERS[d.selected]}): `));
        appendFormattedText(wLine, d.q.options[d.selected]);
        ansBox.appendChild(wLine);
      }
      const cLine = document.createElement("div");
      cLine.style.color = "#86efac";
      cLine.appendChild(document.createTextNode(`Correcta (${LETTERS[d.q.answer]}): `));
      appendFormattedText(cLine, d.q.options[d.q.answer]);
      ansBox.appendChild(cLine);
      rc.appendChild(ansBox);

      if (d.q.explanation) {
        const ex = document.createElement("div");
        ex.className = "quiz-rev-exp";
        ex.appendChild(document.createTextNode("💡 "));
        appendFormattedText(ex, d.q.explanation);
        rc.appendChild(ex);
      }

      revList.appendChild(rc);
    });

    wrap.appendChild(revList);
    root.appendChild(wrap);
  }

  // ==================== RENDER: HISTORY ====================
  function renderHistory(root) {
    const wrap = document.createElement("div");
    wrap.className = "quiz-results-wrap";

    const head = document.createElement("div");
    head.className = "milestones-toolbar";
    const left = document.createElement("div");
    left.style.display = "flex";
    left.style.alignItems = "center";
    left.style.gap = "10px";
    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "btn btn-sm btn-primary";
    backBtn.textContent = "← Volver a Tests";
    backBtn.addEventListener("click", () => {
      qui.view = "setup";
      render();
    });
    const h2 = document.createElement("h2");
    h2.style.fontSize = "1.1rem";
    h2.textContent = "📜 Historial de Tests";
    left.appendChild(backBtn);
    left.appendChild(h2);
    head.appendChild(left);

    const histActions = document.createElement("div");
    histActions.style.display = "flex";
    histActions.style.gap = "8px";
    histActions.style.flexWrap = "wrap";

    const syncNowBtn = document.createElement("button");
    syncNowBtn.type = "button";
    syncNowBtn.className = "btn btn-sm btn-primary";
    syncNowBtn.textContent = "🔄 Sincronizar PC ↔ Móvil";
    syncNowBtn.title = "Sincronizar historial de tests, fallos y estudios profundos con el servidor del PC";
    syncNowBtn.addEventListener("click", async () => {
      syncNowBtn.disabled = true;
      syncNowBtn.textContent = "⏳ Sincronizando...";
      resolvedBridgeBase = null;
      await syncQuizWithBridge(false);
      await syncMistakeGuidesWithBridge();
      if (window.TRACKER_SYNC && typeof window.TRACKER_SYNC.syncNow === "function" && window.TRACKER_SYNC.isConfigured?.()) {
        try { await window.TRACKER_SYNC.syncNow(true); } catch {}
      }
      syncNowBtn.disabled = false;
      syncNowBtn.textContent = "🔄 Sincronizar PC ↔ Móvil";
      render();
    });
    histActions.appendChild(syncNowBtn);

    if (qState.history.length > 0) {
      const resetProgBtn = document.createElement("button");
      resetProgBtn.type = "button";
      resetProgBtn.className = "btn btn-sm btn-ghost";
      resetProgBtn.title = "Pone a 0 el progreso e Índice K de las asignaturas conservando todos los tests anteriores en el historial";
      resetProgBtn.textContent = "🔄 Reiniciar progreso (conservar historial)";
      resetProgBtn.addEventListener("click", () => {
        if (!confirm("¿Empezar de nuevo el progreso de valoración de las asignaturas? Todos los tests anteriores se conservarán visibles en el historial pero no contarán para el Índice K.")) return;
        qState.progressResetAt = new Date().toISOString();
        saveQuizState();
        hooks.showToast("✓ Progreso reiniciado · Historial conservado íntegro");
        render();
      });
      histActions.appendChild(resetProgBtn);
    }
    head.appendChild(histActions);
    wrap.appendChild(head);

    if (qState.history.length === 0) {
      const emp = document.createElement("div");
      emp.className = "empty-state";
      emp.textContent = "Todavía no has completado ningún test. ¡Lanza uno desde el configurador!";
      wrap.appendChild(emp);
      root.appendChild(wrap);
      return;
    }

    const totalRuns = qState.history.length;
    const activeRuns = qState.history.filter((r) => isCountedForProgress(r));
    const archivedCount = totalRuns - activeRuns.length;
    const activeAns = activeRuns.reduce((a, r) => a + r.total, 0);
    const activeOk = activeRuns.reduce((a, r) => a + r.score, 0);
    const avgPct = activeAns ? Math.round((activeOk / activeAns) * 100) : 0;
    const avgGrade = activeRuns.length
      ? (activeRuns.reduce((a, r) => a + r.grade10, 0) / activeRuns.length).toFixed(2)
      : "—";

    const kpi = document.createElement("div");
    kpi.className = "kpi-grid";
    const mkK = (title, val, col) => {
      const c = document.createElement("div");
      c.className = "kpi-card";
      c.style.cursor = "default";
      const t = document.createElement("div");
      t.className = "kpi-title";
      t.textContent = title;
      const v = document.createElement("div");
      v.className = "kpi-value";
      v.style.color = col;
      v.textContent = val;
      c.appendChild(t);
      c.appendChild(v);
      return c;
    };
    kpi.appendChild(mkK("Historial total", `${totalRuns} (${archivedCount} históricos)`, "#38bdf8"));
    kpi.appendChild(mkK("Activos (progreso)", String(activeRuns.length), "#34d399"));
    kpi.appendChild(mkK("Nota media activa", activeRuns.length ? `${avgGrade}/10` : "Sin tests nuevos", "#a78bfa"));
    kpi.appendChild(mkK("Acierto activo", activeAns ? `${avgPct}% (${activeOk}/${activeAns})` : "—", "#fbbf24"));
    wrap.appendChild(kpi);

    const list = document.createElement("div");
    list.className = "quiz-hist-list";
    for (const r of qState.history) {
      const hasDetail = Array.isArray(r.details) && r.details.length > 0;
      const isCounted = isCountedForProgress(r);
      const row = document.createElement("div");
      row.className = "quiz-hist-row" + (hasDetail ? " is-clickable" : "") + (!isCounted ? " is-archived" : "");
      row.style.borderLeftColor = !isCounted ? "#64748b" : (r.pct >= 50 ? "#34d399" : "#fb7185");

      const openDetail = () => {
        if (!hasDetail) {
          hooks.showToast("Este intento antiguo no guarda desglose pregunta a pregunta");
          return;
        }
        qui.lastResult = { record: r, details: r.details, fromHistory: true };
        qui.reviewFilter = r.wrong > 0 ? "WRONG" : "ALL";
        qui.view = "results";
        render();
      };
      if (hasDetail) row.addEventListener("click", openDetail);

      const l = document.createElement("div");
      l.className = "quiz-hist-left";
      const titleLine = document.createElement("div");
      titleLine.className = "quiz-hist-title-line";
      const ttl = document.createElement("strong");
      ttl.textContent = r.title;
      titleLine.appendChild(ttl);
      if (!isCounted) {
        const badge = document.createElement("span");
        badge.className = "quiz-hist-badge";
        badge.textContent = "📦 Histórico (no cuenta)";
        titleLine.appendChild(badge);
      }
      const dt = new Date(r.date);
      const rType = EVAL_TYPES[inferEvalType(r)] || EVAL_TYPES.ai_unit;
      const rAtt = r.attemptNumber || 1;
      const rMult = typeof r.repeatMult === "number" ? r.repeatMult : getAttemptMultiplier(rAtt);
      const rAge = getAgeFactor(r.date);
      const rEff = Number((rType.weight * rMult * rAge).toFixed(2));
      const sub = document.createElement("div");
      sub.style.fontSize = "0.78rem";
      sub.style.color = "#94a3b8";
      sub.textContent = `${dt.toLocaleDateString("es-ES")} ${dt.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })} · ${rType.short} · Intento #${rAtt} (×${rMult.toFixed(2)})${isCounted ? ` · Peso ${rEff.toFixed(2)}${typeof r.indexKAfter === "number" ? ` · K=${r.indexKAfter}` : ""}` : " · Conservado solo en historial"}`;
      l.appendChild(titleLine);
      l.appendChild(sub);

      const rtWrap = document.createElement("div");
      rtWrap.className = "quiz-hist-right";

      const rt = document.createElement("div");
      rt.style.textAlign = "right";
      const sc = document.createElement("div");
      sc.style.fontWeight = "800";
      sc.style.color = r.pct >= 50 ? "#34d399" : "#fb7185";
      sc.textContent = `${r.grade10.toFixed(2)}/10 (${r.score}✓ · ${r.wrong}✕ · ${r.unanswered || 0}○)`;
      const det = document.createElement("div");
      det.style.fontSize = "0.76rem";
      det.style.color = "#94a3b8";
      det.textContent = `${r.score}/${r.total} aciertos · ${r.wrong} fallos`;
      rt.appendChild(sc);
      rt.appendChild(det);
      rtWrap.appendChild(rt);

      const detBtn = document.createElement("button");
      detBtn.type = "button";
      detBtn.className = "btn btn-sm " + (hasDetail ? "btn-primary" : "btn-ghost");
      detBtn.disabled = !hasDetail;
      detBtn.textContent = hasDetail ? "👁 Ver detalle" : "Sin detalle";
      detBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openDetail();
      });
      rtWrap.appendChild(detBtn);

      row.appendChild(l);
      row.appendChild(rtWrap);
      list.appendChild(row);
    }
    wrap.appendChild(list);
    root.appendChild(wrap);
  }

  // ==================== RENDER: MISTAKES NOTEBOOK ====================
  function renderMistakes(root) {
    const subjects = hooks.getSubjects();
    const allQs = getAllQuestions();
    const wrongSet = new Set(qState.wrongIds);
    const allMistakes = allQs.filter((q) => wrongSet.has(q.id));

    const wrap = document.createElement("div");
    wrap.className = "quiz-results-wrap";

    // Header
    const head = document.createElement("div");
    head.className = "milestones-toolbar";
    const left = document.createElement("div");
    left.style.display = "flex";
    left.style.alignItems = "center";
    left.style.gap = "10px";

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "btn btn-sm btn-primary";
    backBtn.textContent = "← Volver a Tests";
    backBtn.addEventListener("click", () => {
      qui.view = "setup";
      render();
    });
    const h2 = document.createElement("h2");
    h2.style.fontSize = "1.1rem";
    h2.textContent = `❌ Cuaderno de Falladas (${allMistakes.length})`;
    left.appendChild(backBtn);
    left.appendChild(h2);
    head.appendChild(left);

    if (allMistakes.length > 0) {
      const clr = document.createElement("button");
      clr.type = "button";
      clr.className = "btn btn-sm btn-ghost";
      clr.textContent = "🗑 Vaciar cuaderno";
      clr.addEventListener("click", () => {
        if (!confirm(`¿Vaciar las ${allMistakes.length} preguntas del cuaderno de falladas?`)) return;
        for (const q of allMistakes) recordWrongEvent(q.id, false);
        qState.wrongIds = [];
        saveQuizState();
        hooks.showToast("Cuaderno de falladas vaciado");
        render();
      });
      head.appendChild(clr);
    }
    wrap.appendChild(head);

    if (allMistakes.length === 0) {
      const emp = document.createElement("div");
      emp.className = "empty-state";
      const p1 = document.createElement("p");
      p1.style.fontSize = "1.05rem";
      p1.style.fontWeight = "800";
      p1.style.color = "#34d399";
      p1.textContent = "🎉 ¡Cero fallos pendientes!";
      const p2 = document.createElement("p");
      p2.style.fontSize = "0.86rem";
      p2.style.marginTop = "6px";
      p2.textContent = "Cada pregunta que falles (o añadas al cuaderno de estudio) se acumulará aquí y permanecerá hasta que tú la retires con «✓ Ya me la sé».";
      emp.appendChild(p1);
      emp.appendChild(p2);
      wrap.appendChild(emp);
      root.appendChild(wrap);
      return;
    }

    // Subject filter chips (only subjects with mistakes)
    const countBySubj = new Map();
    for (const q of allMistakes) {
      countBySubj.set(q.subject, (countBySubj.get(q.subject) || 0) + 1);
    }
    if (qui.mistakesSubject !== "ALL" && !countBySubj.has(qui.mistakesSubject)) {
      qui.mistakesSubject = "ALL";
    }

    const chipBar = document.createElement("div");
    chipBar.className = "subject-chips";
    chipBar.style.marginBottom = "14px";

    const allChip = document.createElement("button");
    allChip.type = "button";
    allChip.className = "subj-chip" + (qui.mistakesSubject === "ALL" ? " active" : "");
    allChip.textContent = `Todas (${allMistakes.length})`;
    allChip.addEventListener("click", () => {
      qui.mistakesSubject = "ALL";
      render();
    });
    chipBar.appendChild(allChip);

    for (const [sKey, cnt] of countBySubj.entries()) {
      const subj = subjects[sKey] || { short: sKey, bar: "#fb7185" };
      const ch = document.createElement("button");
      ch.type = "button";
      ch.className = "subj-chip" + (qui.mistakesSubject === sKey ? " active" : "");
      const dot = document.createElement("span");
      dot.className = "dot";
      dot.style.background = subj.bar;
      ch.appendChild(dot);
      ch.appendChild(document.createTextNode(`${subj.short} (${cnt})`));
      ch.addEventListener("click", () => {
        qui.mistakesSubject = sKey;
        render();
      });
      chipBar.appendChild(ch);
    }
    wrap.appendChild(chipBar);

    const filtered = qui.mistakesSubject === "ALL"
      ? allMistakes
      : allMistakes.filter((q) => q.subject === qui.mistakesSubject);

    const effectiveCount = qui.mistakesLimit > 0 ? Math.min(qui.mistakesLimit, filtered.length) : filtered.length;

    // Exam launcher card for accumulated mistakes
    const launch = document.createElement("div");
    launch.className = "quiz-launch-bar";
    launch.style.borderColor = "rgba(244, 63, 94, 0.5)";

    const mGroup = document.createElement("div");
    mGroup.className = "quiz-mode-group";
    const mkMB = (m, lbl) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn btn-sm " + (qui.mistakesMode === m ? "btn-primary" : "btn-ghost");
      b.textContent = lbl;
      b.addEventListener("click", () => {
        qui.mistakesMode = m;
        render();
      });
      return b;
    };
    mGroup.appendChild(mkMB("exam", "🎓 Modo Examen"));
    mGroup.appendChild(mkMB("practice", "⚡ Modo Práctica"));

    const limSel = document.createElement("select");
    limSel.className = "filter-select filter-select-sm";
    limSel.setAttribute("aria-label", "Número de preguntas");
    for (const opt of [0, 10, 20, 30]) {
      if (opt > 0 && opt >= filtered.length) continue;
      const o = document.createElement("option");
      o.value = String(opt);
      o.textContent = opt === 0 ? `Todas (${filtered.length})` : `${opt} aleatorias`;
      limSel.appendChild(o);
    }
    limSel.value = String(qui.mistakesLimit > 0 && qui.mistakesLimit < filtered.length ? qui.mistakesLimit : 0);
    limSel.addEventListener("change", () => {
      qui.mistakesLimit = Number(limSel.value);
      render();
    });
    mGroup.appendChild(limSel);

    const note = document.createElement("span");
    note.style.fontSize = "0.78rem";
    note.style.color = "#94a3b8";
    note.textContent = "Permanecen en el cuaderno hasta que las retires manualmente con «✓ Ya me la sé»";

    const runBtn = document.createElement("button");
    runBtn.type = "button";
    runBtn.className = "btn btn-rose";
    runBtn.textContent = `▶ Hacer test de falladas (${effectiveCount})`;
    runBtn.addEventListener("click", () => {
      const pool = shuffleArr(filtered).slice(0, effectiveCount);
      const sLabel = qui.mistakesSubject !== "ALL" && subjects[qui.mistakesSubject]
        ? ` · ${subjects[qui.mistakesSubject].short}`
        : "";
      startTestRun({
        questions: pool,
        mode: qui.mistakesMode,
        title: `Examen de Falladas${sLabel} (${pool.length})`,
      });
    });

    launch.appendChild(mGroup);
    launch.appendChild(note);
    launch.appendChild(runBtn);
    wrap.appendChild(launch);

    // List of all accumulated mistakes
    const mList = document.createElement("div");
    mList.className = "quiz-review-list";

    filtered.forEach((q, idx) => {
      const subj = subjects[q.subject] || { name: q.subject, bar: "#fb7185", bg: "#2e1719", fg: "#ffe4e6" };
      const card = document.createElement("div");
      card.className = "quiz-rev-card is-bad";

      const rHead = document.createElement("div");
      rHead.className = "quiz-rev-head";
      const meta = document.createElement("div");
      meta.className = "quiz-mod-meta";

      const num = document.createElement("span");
      num.className = "sess-num";
      num.textContent = `#${idx + 1}`;
      meta.appendChild(num);

      const sTag = document.createElement("span");
      sTag.className = "subj-tag";
      sTag.style.background = subj.bg;
      sTag.style.color = subj.fg;
      sTag.style.border = `1px solid ${subj.bar}55`;
      sTag.textContent = subj.name;
      meta.appendChild(sTag);

      if (q.unit && q.unit !== "GEN") {
        const uTag = document.createElement("span");
        uTag.className = "term-pill";
        uTag.textContent = q.unit;
        meta.appendChild(uTag);
      }
      const sb = sourceBadgeInfo(q.source);
      const sp = document.createElement("span");
      sp.className = `quiz-src-pill ${sb.cls}`;
      sp.textContent = sb.label;
      meta.appendChild(sp);

      const rActs = document.createElement("div");
      rActs.style.display = "flex";
      rActs.style.gap = "6px";

      const favB = document.createElement("button");
      favB.type = "button";
      favB.className = "btn btn-sm " + (isFav(q.id) ? "btn-amber" : "btn-ghost");
      favB.textContent = isFav(q.id) ? "★" : "☆";
      favB.addEventListener("click", () => {
        toggleFav(q.id);
        render();
      });

      const okB = document.createElement("button");
      okB.type = "button";
      okB.className = "btn btn-sm btn-emerald";
      okB.title = "Quitar manualmente del cuaderno de falladas";
      okB.textContent = "✓ Ya me la sé";
      okB.addEventListener("click", () => {
        recordWrongEvent(q.id, false);
        qState.wrongIds = qState.wrongIds.filter((id) => id !== q.id);
        saveQuizState();
        hooks.showToast("Pregunta eliminada del cuaderno de falladas");
        render();
      });

      rActs.appendChild(favB);
      rActs.appendChild(okB);
      rHead.appendChild(meta);
      rHead.appendChild(rActs);
      card.appendChild(rHead);

      const qP = document.createElement("div");
      qP.className = "quiz-rev-q";
      appendFormattedText(qP, q.q);
      card.appendChild(qP);

      if (q.code) {
        const pre = document.createElement("pre");
        pre.className = "quiz-code-block";
        const cEl = document.createElement("code");
        cEl.textContent = q.code;
        pre.appendChild(cEl);
        card.appendChild(pre);
      }

      // Collapsible answer & explanation for quick study
      const det = document.createElement("details");
      det.className = "quiz-mistake-details";
      const sum = document.createElement("summary");
      sum.textContent = "👁 Ver respuesta correcta y explicación";
      det.appendChild(sum);

      const sol = document.createElement("div");
      sol.style.marginTop = "8px";
      sol.style.color = "#86efac";
      sol.style.fontWeight = "700";
      sol.style.fontSize = "0.86rem";
      sol.appendChild(document.createTextNode(`Correcta (${LETTERS[q.answer]}): `));
      appendFormattedText(sol, q.options[q.answer]);
      det.appendChild(sol);

      if (q.explanation) {
        const ex = document.createElement("div");
        ex.className = "quiz-rev-exp";
        ex.style.marginTop = "6px";
        ex.appendChild(document.createTextNode("💡 "));
        appendFormattedText(ex, q.explanation);
        det.appendChild(ex);
      }
      card.appendChild(det);
      card.appendChild(createDeepStudySection(q, null));

      mList.appendChild(card);
    });

    wrap.appendChild(mList);
    root.appendChild(wrap);
  }

  // ==================== IMPORT JSON (ATLAS + SIMPLE ARRAY) ====================
  function openImportModal() {
    const sel = document.getElementById("qi-subject");
    if (sel) {
      sel.replaceChildren();
      for (const [key, subj] of Object.entries(hooks.getSubjects())) {
        const o = document.createElement("option");
        o.value = key;
        o.textContent = subj.name;
        sel.appendChild(o);
      }
      if (qui.selectedSubjects.length === 1) sel.value = qui.selectedSubjects[0];
    }
    const ta = document.getElementById("qi-json");
    const fi = document.getElementById("qi-file");
    const modInp = document.getElementById("qi-module");
    if (ta) ta.value = "";
    if (fi) fi.value = "";
    if (modInp) modInp.value = "";
    document.getElementById("modal-quiz-import").classList.remove("hidden");
  }

  function parseImportedJson(rawText, subjectKey, defaultUnit, defaultModule) {
    const data = JSON.parse(rawText);
    const items = Array.isArray(data)
      ? data
      : (Array.isArray(data.questions) ? data.questions : (Array.isArray(data.preguntas) ? data.preguntas : null));
    if (!items) throw new Error("El JSON debe ser un array de preguntas o un objeto con 'questions' / 'preguntas'.");

    const parsed = [];
    const stamp = Date.now();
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

  function initQuizModalEvents() {
    const fileInput = document.getElementById("qi-file");
    if (fileInput) {
      fileInput.addEventListener("change", (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => {
          document.getElementById("qi-json").value = String(reader.result || "");
          const modInp = document.getElementById("qi-module");
          if (modInp && !modInp.value.trim()) {
            modInp.value = f.name.replace(/\.json$/i, "");
          }
        };
        reader.readAsText(f);
      });
    }

    const form = document.getElementById("form-quiz-import");
    if (form) {
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const raw = document.getElementById("qi-json").value.trim();
        const subj = document.getElementById("qi-subject").value;
        const unit = document.getElementById("qi-unit").value || "GEN";
        const modName = document.getElementById("qi-module").value.trim();
        if (!raw) {
          hooks.showToast("Sube un archivo .json o pega el contenido JSON");
          return;
        }
        try {
          const imported = parseImportedJson(raw, subj, unit, modName);
          qState.customQuestions.push(...imported);
          saveQuizState();
          qui.sources.custom = true;
          if (!qui.selectedSubjects.includes(subj)) qui.selectedSubjects.push(subj);
          document.getElementById("modal-quiz-import").classList.add("hidden");
          hooks.showToast(`✓ Importadas ${imported.length} preguntas JSON`);
          render();
        } catch (err) {
          hooks.showToast(`Error JSON: ${err.message}`);
        }
      });
    }

    const clearCustomBtn = document.getElementById("btn-qi-clear");
    if (clearCustomBtn) {
      clearCustomBtn.addEventListener("click", () => {
        if (qState.customQuestions.length === 0) {
          hooks.showToast("No hay preguntas importadas que borrar");
          return;
        }
        if (!confirm(`¿Eliminar todas las ${qState.customQuestions.length} preguntas importadas por JSON?`)) return;
        qState.customQuestions = [];
        saveQuizState();
        document.getElementById("modal-quiz-import").classList.add("hidden");
        hooks.showToast("Preguntas JSON eliminadas");
        render();
      });
    }

    // Keyboard shortcuts while taking an active test
    document.addEventListener("keydown", (e) => {
      if (qui.view !== "active" || !qui.activeRun) return;
      const viewEl = document.getElementById("view-quizzes");
      if (!viewEl || viewEl.style.display === "none") return;
      const tgt = e.target;
      if (tgt && (tgt.tagName === "INPUT" || tgt.tagName === "TEXTAREA" || tgt.tagName === "SELECT" || tgt.isContentEditable)) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const run = qui.activeRun;
      const q = run.questions[run.currentIndex];
      if (!q) return;

      if (e.key >= "1" && e.key <= "6") {
        const idx = parseInt(e.key, 10) - 1;
        if (idx < q.options.length) {
          e.preventDefault();
          selectActiveAnswer(idx);
        }
      } else if (e.key === "0") {
        e.preventDefault();
        toggleFav(q.id);
        render();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (run.currentIndex < run.questions.length - 1) {
          run.currentIndex++;
          persistPending();
          render();
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (run.currentIndex > 0) {
          run.currentIndex--;
          persistPending();
          render();
        }
      } else if (e.key === "Enter" && run.mode === "practice" && typeof run.answers[q.id] === "number") {
        e.preventDefault();
        if (run.currentIndex < run.questions.length - 1) {
          run.currentIndex++;
          persistPending();
          render();
        } else {
          finishActiveRun();
        }
      }
    });
  }

  // ==================== RENDER: CONSOLIDATION (INDICE K) ====================
  function renderConsolidation(root) {
    const subjects = hooks.getSubjects();
    const daw2Keys = Object.keys(subjects).filter((k) => k !== "master");
    const filesIdx = window.TRACKER_FILES_INDEX || { files: [] };
    const isBridge = Boolean(window.TRACKER_AUTO_UI && window.TRACKER_AUTO_UI.isLocalBridge());

    const wrap = document.createElement("div");
    wrap.className = "quiz-results-wrap";

    // Header
    const head = document.createElement("div");
    head.className = "quiz-subhead";
    const back = document.createElement("button");
    back.type = "button";
    back.className = "btn btn-sm btn-ghost";
    back.textContent = "← Volver a Tests";
    back.addEventListener("click", () => {
      qui.view = "setup";
      render();
    });
    const h2 = document.createElement("h2");
    h2.textContent = "📊 Consolidación de Conocimientos (Índice K)";
    const histBtn = document.createElement("button");
    histBtn.type = "button";
    histBtn.className = "btn btn-sm btn-ghost";
    histBtn.textContent = `📜 Historial (${qState.history.length})`;
    histBtn.addEventListener("click", () => {
      qui.view = "history";
      render();
    });
    head.appendChild(back);
    head.appendChild(h2);
    head.appendChild(histBtn);
    wrap.appendChild(head);

    // Discover all non-presentation units with notes or evaluations
    const unitEntries = [];
    for (const sKey of daw2Keys) {
      const subj = subjects[sKey];
      const presSet = new Set((subj.presentationUnits || []).map((x) => x.toUpperCase()));
      const unitSet = new Set();
      const prefix = `${subj.folder}/`;
      for (const f of (filesIdx.files || [])) {
        if (!f.startsWith(prefix)) continue;
        const parts = f.slice(prefix.length).split("/");
        if (parts.length === 2 && /^U\d+$/i.test(parts[0]) && parts[1].toLowerCase().endsWith(".md")) {
          const u = parts[0].toUpperCase();
          if (!presSet.has(u)) unitSet.add(u);
        }
      }
      for (const r of qState.history) {
        if (r.subjectKeys?.length === 1 && r.subjectKeys[0] === sKey && /^U\d+$/i.test(r.unitId || "")) {
          const u = r.unitId.toUpperCase();
          if (!presSet.has(u)) unitSet.add(u);
        }
      }
      const sortedUnits = Array.from(unitSet).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
      for (const uId of sortedUnits) {
        unitEntries.push({
          subject: sKey,
          subj,
          unitId: uId,
          cons: computeUnitConsolidation(sKey, uId),
        });
      }
    }

    const evaluated = unitEntries.filter((e) => e.cons.indexK !== null);
    const avgK = evaluated.length
      ? (evaluated.reduce((a, e) => a + e.cons.indexK, 0) / evaluated.length).toFixed(1)
      : "—";
    const consolidatedCount = evaluated.filter((e) => ["consolidado", "dominio"].includes(e.cons.level.key)).length;
    const alertCount = evaluated.filter((e) => e.cons.indexK < 60 || (e.cons.daysSinceLast || 0) > 21).length;

    // Top KPIs
    const kpi = document.createElement("div");
    kpi.className = "kpi-grid";
    const mkK = (title, val, col) => {
      const c = document.createElement("div");
      c.className = "kpi-card";
      c.style.cursor = "default";
      c.innerHTML = `<div class="kpi-title">${title}</div><div class="kpi-value" style="color:${col}">${val}</div>`;
      return c;
    };
    kpi.appendChild(mkK("Unidades con apuntes", `${evaluated.length}/${unitEntries.length} eval.`, "#38bdf8"));
    kpi.appendChild(mkK("Índice K medio", avgK === "—" ? "—" : `${avgK}/100`, "#a78bfa"));
    kpi.appendChild(mkK("Consolidadas / Dominio", String(consolidatedCount), "#34d399"));
    kpi.appendChild(mkK("Necesitan repaso", String(alertCount), alertCount > 0 ? "#fb7185" : "#34d399"));
    wrap.appendChild(kpi);

    // Quick collapsible form to register a Teacher Kahoot (weight 1.00)
    const kahootDet = document.createElement("details");
    kahootDet.className = "kons-kahoot-box";
    kahootDet.innerHTML = `<summary>🏆 Registrar Kahoot del profesor (peso 100% en Índice K)</summary>`;
    const kf = document.createElement("form");
    kf.className = "kons-kahoot-form";
    const subjOpts = daw2Keys.map((k) => `<option value="${k}">${subjects[k].name}</option>`).join("");
    const unitOpts = ["U1", "U2", "U3", "U4", "U5", "U6", "U7", "U8", "U9", "U10", "U11"].map((u) => `<option value="${u}">${u}</option>`).join("");
    kf.innerHTML = `
      <select name="subject" class="reason-select">${subjOpts}</select>
      <select name="unitId" class="reason-select">${unitOpts}</select>
      <input name="correct" type="number" min="0" max="100" placeholder="Aciertos" required class="search-input" style="max-width:110px" />
      <input name="wrong" type="number" min="0" max="100" value="0" placeholder="Fallos" required class="search-input" style="max-width:100px" />
      <input name="unanswered" type="number" min="0" max="100" value="0" placeholder="Blancos" class="search-input" style="max-width:100px" />
      <button type="submit" class="btn btn-sm btn-primary">Guardar Kahoot</button>
    `;
    kf.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const fd = new FormData(kf);
      const ok = recordTeacherKahoot({
        subject: fd.get("subject"),
        unitId: fd.get("unitId"),
        correct: fd.get("correct"),
        wrong: fd.get("wrong"),
        unanswered: fd.get("unanswered"),
      });
      if (ok) render();
    });
    kahootDet.appendChild(kf);
    wrap.appendChild(kahootDet);

    // Subject filter strip
    const chipRow = document.createElement("div");
    chipRow.className = "subject-chips";
    chipRow.style.margin = "12px 0";
    const mkChip = (key, label) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip" + (qui.consolidationSubject === key ? " active" : "");
      b.textContent = label;
      b.addEventListener("click", () => {
        qui.consolidationSubject = key;
        render();
      });
      return b;
    };
    chipRow.appendChild(mkChip("ALL", "Todas"));
    for (const k of daw2Keys) chipRow.appendChild(mkChip(k, subjects[k].short));
    wrap.appendChild(chipRow);

    // Per-unit cards
    const filtered = unitEntries.filter((e) => qui.consolidationSubject === "ALL" || e.subject === qui.consolidationSubject);
    const grid = document.createElement("div");
    grid.className = "kons-grid";

    for (const item of filtered) {
      const { subject, subj, unitId, cons } = item;
      const card = document.createElement("div");
      card.className = "kons-card";
      card.style.borderLeftColor = subj.bar;

      const top = document.createElement("div");
      top.className = "kons-card-top";
      top.innerHTML = `
        <div>
          <span class="subj-tag" style="background:${subj.bg};color:${subj.fg};border:1px solid ${subj.bar}55">${subj.short}</span>
          <strong style="margin-left:6px">${unitId}</strong>
        </div>
        <div class="kons-score-wrap">
          <strong class="kons-k-val" style="color:${cons.level.color}">${cons.indexK !== null ? `K ${cons.indexK}` : "Sin eval."}</strong>
          <span class="vault-pill" style="color:${cons.level.color};border-color:${cons.level.color}55">${cons.level.label}</span>
        </div>
      `;
      card.appendChild(top);

      // Progress bar
      const barTrack = document.createElement("div");
      barTrack.className = "bar-track";
      barTrack.style.margin = "8px 0";
      const barFill = document.createElement("div");
      barFill.className = "bar-fill";
      barFill.style.width = `${cons.indexK !== null ? Math.min(100, cons.indexK) : 0}%`;
      barFill.style.background = cons.level.color;
      barTrack.appendChild(barFill);
      card.appendChild(barTrack);

      // Meta pills: confidence, eval count, modalities
      const meta = document.createElement("div");
      meta.className = "kons-meta";
      const modLabels = cons.modalities.map((m) => EVAL_TYPES[m]?.short || m).join(", ");
      meta.innerHTML = `
        <span class="vault-pill" style="color:${cons.confidence.color};border-color:${cons.confidence.color}55">Confianza: ${cons.confidence.label}</span>
        <span class="vault-pill is-dim">${cons.count} eval.${modLabels ? ` · ${modLabels}` : ""}</span>
      `;
      if (cons.evaluations.length > 0) {
        const trail = cons.evaluations.slice(-4).map((e) => e.grade10.toFixed(1)).join(" → ");
        const trSpan = document.createElement("span");
        trSpan.className = "vault-pill is-dim";
        trSpan.textContent = `📈 ${trail}`;
        meta.appendChild(trSpan);
      }
      card.appendChild(meta);

      // Pending conditions (if K is high but capped by rules)
      if (cons.pendingConditions.length > 0) {
        const cond = document.createElement("div");
        cond.className = "kons-cond";
        cond.textContent = `⚠ Condición pendiente: ${cons.pendingConditions.join(" · ")}`;
        card.appendChild(cond);
      }

      // Top recommendation
      if (cons.recommendations.length > 0) {
        const recEl = document.createElement("div");
        recEl.className = "kons-rec";
        recEl.textContent = `💡 ${cons.recommendations[0]}`;
        card.appendChild(recEl);
      }

      // Dynamic action button (Section 10.1)
      const acts = document.createElement("div");
      acts.className = "kons-actions";
      const unitCompleted = countExistingAndCompletedQuizzes("unit", subject, unitId);
      const genBtn = document.createElement("button");
      genBtn.type = "button";
      genBtn.className = "btn btn-sm btn-primary";
      genBtn.disabled = qui.generatingQuiz;
      genBtn.textContent = qui.generatingQuiz ? "⏳ Generando con Gemini..." : `✨ ${formatQuizActionLabel(unitCompleted, "unit")}`;
      genBtn.title = "Genera un cuestionario NUEVO de 30 preguntas con Gemini a partir de tus apuntes/temario";
      genBtn.addEventListener("click", () => generateAndLaunchQuiz({ scope: "unit", subject, unit: unitId, mode: "exam" }));
      acts.appendChild(genBtn);
      card.appendChild(acts);

      grid.appendChild(card);
    }

    if (filtered.length === 0) {
      const emp = document.createElement("div");
      emp.className = "empty-state";
      emp.textContent = "No hay unidades con apuntes en esta selección todavía.";
      grid.appendChild(emp);
    }
    wrap.appendChild(grid);
    root.appendChild(wrap);
  }

  function render() {
    const root = document.getElementById("quiz-root");
    if (!root) return;
    root.replaceChildren();

    if (qui.view === "active") renderActive(root);
    else if (qui.view === "results") renderResults(root);
    else if (qui.view === "history") renderHistory(root);
    else if (qui.view === "mistakes") renderMistakes(root);
    else if (qui.view === "consolidation") renderConsolidation(root);
    else renderSetup(root);
  }

  window.TRACKER_QUIZ = {
    init(h) {
      hooks = { ...hooks, ...h };
      initQuizModalEvents();
      syncQuizWithBridge(true);
      syncMistakeGuidesWithBridge();
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden && qui.view !== "active") {
          syncQuizWithBridge(true);
          syncMistakeGuidesWithBridge();
        }
      });
    },
    reloadFromStorage() {
      qState = loadQuizState();
      if (qui.view !== "active") render();
    },
    syncWithBridge: syncQuizWithBridge,
    render,
    isQuizActive() {
      const viewEl = document.getElementById("view-quizzes");
      return Boolean(qui.view === "active" && qui.activeRun && viewEl && viewEl.style.display !== "none");
    },
    getUnitConsolidation(subject, unitId) {
      return computeUnitConsolidation(subject, unitId);
    },
    getQuizActionLabel(scope, subject, unitId, classDoc = "") {
      const completed = countExistingAndCompletedQuizzes(scope, subject, unitId, classDoc);
      return formatQuizActionLabel(completed, scope);
    },
    generateAndLaunchQuiz,
    openConsolidationView(subject = "ALL") {
      qui.consolidationSubject = subject;
      qui.view = "consolidation";
      hooks.switchToQuizTab();
      render();
    },
    countForUnit(subject, unitId) {
      const all = getAllQuestions().filter((q) => q.subject === subject && q.unit === unitId);
      const daw2 = all.filter((q) => q.source === "daw2").length;
      const exalumno = all.filter((q) => q.source === "exalumno").length;
      const custom = all.filter((q) => q.source === "custom").length;
      return { daw2, exalumno, custom, total: all.length };
    },
    launchUnitTest(subject, unitId) {
      // Pre-select this subject and unit in setup so user can pick Práctica/Examen or start right away
      const counts = this.countForUnit(subject, unitId);
      qui.sources.daw2 = true;
      qui.sources.exalumno = counts.daw2 === 0; // Prefer user's DAW2 bank when available (e.g. DWES PHP!)
      qui.sources.custom = true;
      qui.selectedSubjects = [subject];
      qui.moduleCounts = {};
      qui.simpleSubject = subject;
      qui.builderActive = true;
      qui.advancedOpen = false;

      const catalog = buildSubjectCatalog();
      const sEntry = catalog.get(subject);
      if (sEntry) {
        for (const m of sEntry.modules.values()) {
          if (m.unit === unitId) {
            qui.moduleCounts[m.key] = m.questions.length;
          }
        }
      }
      qui.view = "setup";
      hooks.switchToQuizTab();
      render();
    },
  };
})();
