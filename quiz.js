"use strict";

(() => {
  const STORAGE_KEY = "daw2_tracker_quiz_v1";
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
    view: "setup", // setup | active | results | history | mistakes
    sources: { daw2: true, exalumno: true, custom: true },
    selectedSubjects: [], // subject keys
    // moduleCounts[moduleKey] = number of selected questions
    moduleCounts: {},
    mode: "practice", // practice | exam
    mistakesMode: "exam", // practice | exam
    mistakesSubject: "ALL",
    mistakesLimit: 0, // 0 = all
    shuffleQuestions: true,
    shuffleOptions: true,
    navigatorOpen: false,
    navOnlyUnanswered: false,
    reviewFilter: "ALL", // ALL | WRONG | CORRECT | FAV
    activeRun: null, // { id, title, mode, subjectKeys, unitId, questions, currentIndex, answers, elapsed, startedAt }
    lastResult: null,
  };

  function loadQuizState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          favorites: Array.isArray(p.favorites) ? p.favorites : [],
          wrongIds: Array.isArray(p.wrongIds) ? p.wrongIds : [],
          wrongLog: p.wrongLog && typeof p.wrongLog === "object" ? p.wrongLog : {},
          history: Array.isArray(p.history) ? p.history : [],
          pending: p.pending && typeof p.pending === "object" ? p.pending : null,
          customQuestions: Array.isArray(p.customQuestions) ? p.customQuestions : [],
        };
      }
    } catch {
      // ignore corrupted storage
    }
    return { favorites: [], wrongIds: [], wrongLog: {}, history: [], pending: null, customQuestions: [] };
  }

  function recordWrongEvent(qid, isWrong) {
    if (!qState.wrongLog || typeof qState.wrongLog !== "object") qState.wrongLog = {};
    qState.wrongLog[qid] = { wrong: Boolean(isWrong), ts: Date.now() };
  }

  function saveQuizState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(qState));
    if (window.TRACKER_SYNC) window.TRACKER_SYNC.notifyLocalChange();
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

  function startTestRun({ questions, mode, title, subjectKeys, unitId = "" }) {
    if (!questions || questions.length === 0) {
      hooks.showToast("Selecciona al menos 1 pregunta para empezar");
      return;
    }
    const prepared = buildRunQuestions(questions, {
      shuffleQ: qui.shuffleQuestions,
      shuffleOpts: qui.shuffleOptions,
    });
    qui.activeRun = {
      id: `run_${Date.now()}`,
      title: title || "Test personalizado",
      mode: mode || qui.mode,
      subjectKeys: subjectKeys || Array.from(new Set(prepared.map((q) => q.subject))),
      unitId,
      questions: prepared,
      currentIndex: 0,
      answers: {}, // { [questionId]: selectedIdx }
      initialWrongIds: [...qState.wrongIds],
      elapsed: 0,
      startedAt: Date.now(),
    };
    qui.navigatorOpen = false;
    qui.navOnlyUnanswered = false;
    qui.view = "active";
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
    const wrongSet = new Set(qState.wrongIds);

    const details = run.questions.map((q) => {
      const sel = run.answers[q.id];
      const hasAns = typeof sel === "number";
      const isOk = hasAns && sel === q.answer;
      if (!hasAns) {
        unanswered++;
      } else if (isOk) {
        correct++;
        if (prevWrong.has(q.id)) clearedCount++;
        wrongSet.delete(q.id);
        recordWrongEvent(q.id, false);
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

    const record = {
      id: run.id,
      date: new Date().toISOString(),
      title: run.title,
      mode: run.mode,
      subjectKeys: run.subjectKeys,
      unitId: run.unitId || "",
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
    if (qState.history.length > 50) qState.history = qState.history.slice(0, 50);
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
  function renderSetup(root) {
    const subjects = hooks.getSubjects();
    const allQs = getAllQuestions();
    const daw2Count = (window.TRACKER_QUIZ_DAW2 || []).length;
    const exCount = (window.TRACKER_QUIZ_EXALUMNO || []).length;
    const customCount = qState.customQuestions.length;
    const catalog = buildSubjectCatalog();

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
      strong.textContent = `⏸ Test pendiente: ${p.title}`;
      const sub = document.createElement("div");
      sub.style.fontSize = "0.8rem";
      sub.style.color = "#cbd5e1";
      sub.textContent = `${answeredCount}/${p.questions.length} respondidas · Modo ${p.mode === "exam" ? "Examen" : "Práctica"} · ${formatDuration(p.elapsed)}`;
      left.appendChild(strong);
      left.appendChild(sub);

      const acts = document.createElement("div");
      acts.style.display = "flex";
      acts.style.gap = "8px";
      const resBtn = document.createElement("button");
      resBtn.type = "button";
      resBtn.className = "btn btn-emerald btn-sm";
      resBtn.textContent = "▶ Reanudar";
      resBtn.addEventListener("click", () => {
        qui.activeRun = { ...qState.pending };
        qui.view = "active";
        startTimer();
        render();
      });
      const discBtn = document.createElement("button");
      discBtn.type = "button";
      discBtn.className = "btn btn-ghost btn-sm";
      discBtn.textContent = "✕ Descartar";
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

    // 2. Top actions & quick modes card
    const topCard = document.createElement("div");
    topCard.className = "toolbar";

    const quickRow = document.createElement("div");
    quickRow.className = "quiz-quick-bar";

    const wrongAvailable = allQs.filter((q) => qState.wrongIds.includes(q.id));
    const favAvailable = allQs.filter((q) => qState.favorites.includes(q.id));

    const leftQuick = document.createElement("div");
    leftQuick.className = "quiz-quick-group";

    const btnWrong = document.createElement("button");
    btnWrong.type = "button";
    btnWrong.className = "btn btn-sm " + (wrongAvailable.length > 0 ? "btn-rose" : "btn-ghost");
    btnWrong.textContent = `❌ Cuaderno de falladas (${wrongAvailable.length})`;
    btnWrong.title = "Ver todas tus preguntas falladas acumuladas y hacer exámenes de repaso";
    btnWrong.addEventListener("click", () => {
      qui.mistakesSubject = "ALL";
      qui.mistakesLimit = 0;
      qui.view = "mistakes";
      render();
    });
    leftQuick.appendChild(btnWrong);

    const btnFav = document.createElement("button");
    btnFav.type = "button";
    btnFav.className = "btn btn-sm " + (favAvailable.length > 0 ? "btn-amber" : "btn-ghost");
    btnFav.disabled = favAvailable.length === 0;
    btnFav.textContent = `⭐ Favoritas (${favAvailable.length})`;
    btnFav.addEventListener("click", () => {
      startTestRun({
        questions: favAvailable,
        mode: "practice",
        title: `Preguntas favoritas (${favAvailable.length})`,
      });
    });
    leftQuick.appendChild(btnFav);

    const btnQuick20 = document.createElement("button");
    btnQuick20.type = "button";
    btnQuick20.className = "btn btn-sm btn-cyan";
    btnQuick20.textContent = "🎲 Rápido 20";
    btnQuick20.title = "Lanza 20 preguntas aleatorias de las asignaturas y fuentes activas";
    btnQuick20.addEventListener("click", () => {
      let pool = getSourceFilteredQuestions();
      if (qui.selectedSubjects.length > 0) {
        pool = pool.filter((q) => qui.selectedSubjects.includes(q.subject));
      }
      if (pool.length === 0) {
        hooks.showToast("No hay preguntas disponibles con las fuentes activas");
        return;
      }
      const picked = shuffleArr(pool).slice(0, Math.min(20, pool.length));
      const label = qui.selectedSubjects.length === 1 && subjects[qui.selectedSubjects[0]]
        ? `Simulacro rápido · ${subjects[qui.selectedSubjects[0]].short}`
        : "Simulacro rápido (20)";
      startTestRun({ questions: picked, mode: qui.mode, title: label });
    });
    leftQuick.appendChild(btnQuick20);

    const rightQuick = document.createElement("div");
    rightQuick.className = "quiz-quick-group";

    const btnImport = document.createElement("button");
    btnImport.type = "button";
    btnImport.className = "btn btn-sm btn-violet";
    btnImport.textContent = "📥 Importar JSON";
    btnImport.addEventListener("click", openImportModal);
    rightQuick.appendChild(btnImport);

    const btnHist = document.createElement("button");
    btnHist.type = "button";
    btnHist.className = "btn btn-sm btn-ghost";
    btnHist.textContent = `📜 Historial (${qState.history.length})`;
    btnHist.addEventListener("click", () => {
      qui.view = "history";
      render();
    });
    rightQuick.appendChild(btnHist);

    quickRow.appendChild(leftQuick);
    quickRow.appendChild(rightQuick);
    topCard.appendChild(quickRow);

    // Sources row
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
        hm.style.color = "#94a3b8";
        hm.textContent = hint;
        lbl.appendChild(hm);
      }
      return lbl;
    };

    srcRow.appendChild(mkSourceChk("daw2", "📚 Mis cuestionarios DAW2", daw2Count));
    srcRow.appendChild(mkSourceChk("exalumno", "🎓 Banco exalumno", exCount, "· DWES exalumno es Node/Express"));
    if (customCount > 0) {
      srcRow.appendChild(mkSourceChk("custom", "📥 Importados JSON", customCount));
    }
    topCard.appendChild(srcRow);

    // Subject multi-select chips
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
    topCard.appendChild(subjBar);
    root.appendChild(topCard);

    // 3. Configurator body: Module sliders per selected subject
    const built = getSelectedQuestionsFromBuilder(catalog);
    const totalSelected = built.questions.length;

    // Mode & Start Sticky Bar
    const launchCard = document.createElement("div");
    launchCard.className = "quiz-launch-bar";

    const modeWrap = document.createElement("div");
    modeWrap.className = "quiz-mode-group";

    const mkModeBtn = (m, label, desc) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn btn-sm " + (qui.mode === m ? "btn-primary" : "btn-ghost");
      b.textContent = label;
      b.title = desc;
      b.addEventListener("click", () => {
        qui.mode = m;
        render();
      });
      return b;
    };
    modeWrap.appendChild(mkModeBtn("practice", "⚡ Práctica", "Corrección y explicación inmediata tras cada pregunta"));
    modeWrap.appendChild(mkModeBtn("exam", "🎓 Examen", "Simulacro real: corriges todo al finalizar"));

    const optWrap = document.createElement("div");
    optWrap.className = "quiz-opts-group";
    const mkOpt = (prop, lblText) => {
      const l = document.createElement("label");
      l.className = "quiz-chk";
      const c = document.createElement("input");
      c.type = "checkbox";
      c.checked = qui[prop];
      c.addEventListener("change", () => { qui[prop] = c.checked; });
      l.appendChild(c);
      l.appendChild(document.createTextNode(lblText));
      return l;
    };
    optWrap.appendChild(mkOpt("shuffleQuestions", "Orden aleatorio"));
    optWrap.appendChild(mkOpt("shuffleOptions", "Barajar A–D"));

    const startBtn = document.createElement("button");
    startBtn.type = "button";
    startBtn.className = "btn btn-emerald";
    startBtn.disabled = totalSelected === 0;
    startBtn.textContent = `▶ Empezar Test (${totalSelected})`;
    startBtn.addEventListener("click", () => {
      const fresh = getSelectedQuestionsFromBuilder(catalog);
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

    launchCard.appendChild(modeWrap);
    launchCard.appendChild(optWrap);
    launchCard.appendChild(startBtn);
    root.appendChild(launchCard);

    if (qui.selectedSubjects.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.innerHTML = "";
      const p1 = document.createElement("p");
      p1.style.fontSize = "1rem";
      p1.style.fontWeight = "700";
      p1.style.color = "#e2e8f0";
      p1.textContent = "Pulsa una o varias asignaturas arriba para elegir unidades y número de preguntas";
      const p2 = document.createElement("p");
      p2.style.fontSize = "0.86rem";
      p2.style.marginTop = "6px";
      p2.textContent = `Tienes ${allQs.length} preguntas disponibles offline (${daw2Count} tuyas de DAW2 + ${exCount} del banco exalumno${customCount ? ` + ${customCount} importadas` : ""}).`;
      empty.appendChild(p1);
      empty.appendChild(p2);
      root.appendChild(empty);
      return;
    }

    // Subject cards with per-module sliders
    const builderGrid = document.createElement("div");
    builderGrid.className = "quiz-builder-grid";

    for (const subjKey of qui.selectedSubjects) {
      const subj = subjects[subjKey];
      const sEntry = catalog.get(subjKey);
      if (!subj || !sEntry) continue;

      const card = document.createElement("div");
      card.className = "quiz-subj-card";
      card.style.borderTopColor = subj.bar;

      const head = document.createElement("div");
      head.className = "quiz-subj-head";
      const h3 = document.createElement("h3");
      h3.style.color = subj.fg;
      h3.textContent = subj.name;

      const headActs = document.createElement("div");
      headActs.style.display = "flex";
      headActs.style.gap = "6px";

      const allBtn = document.createElement("button");
      allBtn.type = "button";
      allBtn.className = "btn btn-sm btn-ghost";
      allBtn.textContent = "Todas";
      allBtn.addEventListener("click", () => {
        for (const m of sEntry.modules.values()) qui.moduleCounts[m.key] = m.questions.length;
        render();
      });

      const zeroBtn = document.createElement("button");
      zeroBtn.type = "button";
      zeroBtn.className = "btn btn-sm btn-ghost";
      zeroBtn.textContent = "0";
      zeroBtn.addEventListener("click", () => {
        for (const m of sEntry.modules.values()) qui.moduleCounts[m.key] = 0;
        render();
      });

      headActs.appendChild(allBtn);
      headActs.appendChild(zeroBtn);
      head.appendChild(h3);
      head.appendChild(headActs);
      card.appendChild(head);

      // Sort modules: daw2 first, then custom, then exalumno; within source by unit then name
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
          qui.moduleCounts[m.key] = Number(slider.value);
          countEl.textContent = `${slider.value}/${max}`;
          row.classList.toggle("is-picked", Number(slider.value) > 0);
          const freshTotal = getSelectedQuestionsFromBuilder(catalog).questions.length;
          startBtn.disabled = freshTotal === 0;
          startBtn.textContent = `▶ Empezar Test (${freshTotal})`;
        });
        ctrl.appendChild(slider);

        const mkQuickN = (val, lbl) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "quiz-mini-n";
          b.textContent = lbl;
          b.addEventListener("click", () => {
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
    root.appendChild(builderGrid);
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

    // Header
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
    modePill.textContent = run.mode === "exam" ? "🎓 Examen" : "⚡ Práctica";
    badges.appendChild(modePill);

    const rightTools = document.createElement("div");
    rightTools.className = "quiz-active-tools";

    const timer = document.createElement("span");
    timer.id = "quiz-timer";
    timer.className = "quiz-timer";
    timer.textContent = `⏱ ${formatDuration(run.elapsed)}`;
    rightTools.appendChild(timer);

    const favBtn = document.createElement("button");
    favBtn.type = "button";
    favBtn.className = "btn btn-sm " + (isFav(q.id) ? "btn-amber" : "btn-ghost");
    favBtn.title = "Marcar / quitar favorita (tecla 0)";
    favBtn.textContent = isFav(q.id) ? "★ Favorita" : "☆ Favorita";
    favBtn.addEventListener("click", () => {
      toggleFav(q.id);
      render();
    });
    rightTools.appendChild(favBtn);

    const navBtn = document.createElement("button");
    navBtn.type = "button";
    navBtn.className = "btn btn-sm " + (qui.navigatorOpen ? "btn-primary" : "btn-ghost");
    navBtn.textContent = `▦ ${run.currentIndex + 1}/${total}`;
    navBtn.title = "Abrir navegador de preguntas";
    navBtn.addEventListener("click", () => {
      qui.navigatorOpen = !qui.navigatorOpen;
      render();
    });
    rightTools.appendChild(navBtn);

    const exitBtn = document.createElement("button");
    exitBtn.type = "button";
    exitBtn.className = "btn btn-sm btn-ghost";
    exitBtn.textContent = "💾 Salir";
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

    // Progress bar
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

    // Collapsible Question Navigator (quiz_app style!)
    if (qui.navigatorOpen) {
      const navBox = document.createElement("div");
      navBox.className = "quiz-nav-panel";

      const navHead = document.createElement("div");
      navHead.className = "quiz-nav-head";
      const nTitle = document.createElement("strong");
      nTitle.textContent = "Navegador de preguntas";
      const filterLbl = document.createElement("label");
      filterLbl.className = "quiz-chk";
      const filterChk = document.createElement("input");
      filterChk.type = "checkbox";
      filterChk.checked = qui.navOnlyUnanswered;
      filterChk.addEventListener("change", () => {
        qui.navOnlyUnanswered = filterChk.checked;
        render();
      });
      filterLbl.appendChild(filterChk);
      filterLbl.appendChild(document.createTextNode("Solo sin responder"));
      navHead.appendChild(nTitle);
      navHead.appendChild(filterLbl);
      navBox.appendChild(navHead);

      const navGrid = document.createElement("div");
      navGrid.className = "quiz-nav-grid";
      run.questions.forEach((item, idx) => {
        const ans = run.answers[item.id];
        const answered = typeof ans === "number";
        if (qui.navOnlyUnanswered && answered) return;
        const tile = document.createElement("button");
        tile.type = "button";
        let cls = "quiz-nav-tile";
        if (idx === run.currentIndex) cls += " is-cur";
        if (answered) {
          if (run.mode === "practice") {
            cls += ans === item.answer ? " is-ok" : " is-bad";
          } else {
            cls += " is-ans";
          }
        }
        tile.className = cls;
        tile.textContent = `${idx + 1}${isFav(item.id) ? "★" : ""}`;
        tile.addEventListener("click", () => {
          run.currentIndex = idx;
          persistPending();
          render();
        });
        navGrid.appendChild(tile);
      });
      navBox.appendChild(navGrid);
      wrap.appendChild(navBox);
    }

    // Question Card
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

    // Practice mode instant feedback + explanation
    if (revealNow) {
      const isOk = selectedIdx === q.answer;
      const exp = document.createElement("div");
      exp.className = "quiz-explanation " + (isOk ? "is-ok" : "is-bad");
      const h = document.createElement("strong");
      h.textContent = isOk
        ? `✅ ¡Correcto! (${LETTERS[q.answer]})`
        : `❌ Incorrecto — la correcta es ${LETTERS[q.answer]}`;
      exp.appendChild(h);
      if (q.explanation) {
        const p = document.createElement("p");
        appendFormattedText(p, q.explanation);
        exp.appendChild(p);
      }
      card.appendChild(exp);
    }

    wrap.appendChild(card);

    // Bottom Navigation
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

    const hintSpan = document.createElement("span");
    hintSpan.className = "quiz-shortcut-hint";
    hintSpan.textContent = "Atajos: 1–4 responder · ←/→ moverse · 0 favorita";

    const rightNav = document.createElement("div");
    rightNav.style.display = "flex";
    rightNav.style.gap = "8px";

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
    }

    const finBtn = document.createElement("button");
    finBtn.type = "button";
    finBtn.className = "btn btn-emerald";
    finBtn.textContent = run.currentIndex === total - 1 ? "✓ Finalizar y corregir" : "✓ Entregar ya";
    finBtn.addEventListener("click", () => {
      const unans = total - Object.keys(run.answers).length;
      if (unans > 0 && !confirm(`Te quedan ${unans} preguntas sin responder. ¿Finalizar y corregir igualmente?`)) {
        return;
      }
      finishActiveRun();
    });
    rightNav.appendChild(finBtn);

    foot.appendChild(prevBtn);
    foot.appendChild(hintSpan);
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
      const wrongSet = new Set(qState.wrongIds);
      if (idx === q.answer) {
        if (wrongSet.delete(q.id)) {
          hooks.showToast("✓ ¡Superada! Eliminada del cuaderno de falladas");
        }
        recordWrongEvent(q.id, false);
      } else {
        wrongSet.add(q.id);
        recordWrongEvent(q.id, true);
      }
      qState.wrongIds = Array.from(wrongSet);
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
    const sub = document.createElement("div");
    sub.style.color = "#94a3b8";
    sub.style.fontSize = "0.86rem";
    sub.textContent = `Modo ${record.mode === "exam" ? "Examen" : "Práctica"} · Duración ${formatDuration(record.duration)}`;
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
    if (record.clearedCount > 0) pills.appendChild(mkP(`🧹 ${record.clearedCount} borradas de falladas`, "#38bdf8"));
    hero.appendChild(pills);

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
      if (curLv < 3) {
        const bumpBtn = document.createElement("button");
        bumpBtn.type = "button";
        bumpBtn.className = "btn btn-emerald";
        bumpBtn.textContent = `⬆ Subir repaso ${record.unitId} (${curLv}ª → ${curLv + 1}ª vuelta)`;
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

      const rFav = document.createElement("button");
      rFav.type = "button";
      rFav.className = "btn btn-sm " + (isFav(d.q.id) ? "btn-amber" : "btn-ghost");
      rFav.textContent = isFav(d.q.id) ? "★" : "☆";
      rFav.addEventListener("click", () => {
        toggleFav(d.q.id);
        render();
      });
      rHead.appendChild(status);
      rHead.appendChild(rFav);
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

    if (qState.history.length > 0) {
      const clr = document.createElement("button");
      clr.type = "button";
      clr.className = "btn btn-sm btn-ghost";
      clr.textContent = "🗑 Limpiar historial";
      clr.addEventListener("click", () => {
        if (!confirm("¿Borrar el historial de intentos?")) return;
        qState.history = [];
        saveQuizState();
        render();
      });
      head.appendChild(clr);
    }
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
    const totalAns = qState.history.reduce((a, r) => a + r.total, 0);
    const totalOk = qState.history.reduce((a, r) => a + r.score, 0);
    const avgPct = totalAns ? Math.round((totalOk / totalAns) * 100) : 0;
    const avgGrade = (qState.history.reduce((a, r) => a + r.grade10, 0) / totalRuns).toFixed(2);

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
    kpi.appendChild(mkK("Tests completados", String(totalRuns), "#38bdf8"));
    kpi.appendChild(mkK("Nota media", `${avgGrade}/10`, "#a78bfa"));
    kpi.appendChild(mkK("Acierto global", `${avgPct}% (${totalOk}/${totalAns})`, "#34d399"));
    wrap.appendChild(kpi);

    const list = document.createElement("div");
    list.className = "quiz-hist-list";
    for (const r of qState.history) {
      const hasDetail = Array.isArray(r.details) && r.details.length > 0;
      const row = document.createElement("div");
      row.className = "quiz-hist-row" + (hasDetail ? " is-clickable" : "");
      row.style.borderLeftColor = r.pct >= 50 ? "#34d399" : "#fb7185";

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
      const ttl = document.createElement("strong");
      ttl.textContent = r.title;
      const dt = new Date(r.date);
      const sub = document.createElement("div");
      sub.style.fontSize = "0.78rem";
      sub.style.color = "#94a3b8";
      sub.textContent = `${dt.toLocaleDateString("es-ES")} ${dt.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })} · ${r.mode === "exam" ? "Examen" : "Práctica"} · ${formatDuration(r.duration)}`;
      l.appendChild(ttl);
      l.appendChild(sub);

      const rtWrap = document.createElement("div");
      rtWrap.style.display = "flex";
      rtWrap.style.alignItems = "center";
      rtWrap.style.gap = "12px";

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
      p2.textContent = "Cada pregunta que falles en cualquier test se acumulará aquí automáticamente, y desaparecerá en cuanto la aciertes.";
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
    note.textContent = "Las preguntas que aciertes se borran solas de este cuaderno";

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

  function render() {
    const root = document.getElementById("quiz-root");
    if (!root) return;
    root.replaceChildren();

    if (qui.view === "active") renderActive(root);
    else if (qui.view === "results") renderResults(root);
    else if (qui.view === "history") renderHistory(root);
    else if (qui.view === "mistakes") renderMistakes(root);
    else renderSetup(root);
  }

  window.TRACKER_QUIZ = {
    init(h) {
      hooks = { ...hooks, ...h };
      initQuizModalEvents();
    },
    reloadFromStorage() {
      qState = loadQuizState();
      if (qui.view !== "active") render();
    },
    render,
    isQuizActive() {
      const viewEl = document.getElementById("view-quizzes");
      return Boolean(qui.view === "active" && qui.activeRun && viewEl && viewEl.style.display !== "none");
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
