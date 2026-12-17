"use strict";

(() => {
  const STORAGE_KEY = "daw2_tracker_activities_v1";

  const TYPE_META = {
    match:   { icon: "🔗", label: "Emparejar",     color: "#38bdf8" },
    sort:    { icon: "🗂️", label: "Clasificar",    color: "#a78bfa" },
    cloze:   { icon: "🧩", label: "Huecos",        color: "#fbbf24" },
    builder: { icon: "💻", label: "Comandos",      color: "#34d399" },
    order:   { icon: "🔢", label: "Ordenar",       color: "#f472b6" },
    bug:     { icon: "🐛", label: "Caza errores",  color: "#fb7185" },
    tf:      { icon: "⚡", label: "V / F",         color: "#2dd4bf" },
  };

  let hooks = {
    getSubjects: () => ({}),
    showToast: () => {},
    switchToActivitiesTab: () => {},
  };

  let aState = loadState();

  const aui = {
    view: "hub", // hub | play
    packId: "",
    typeFilter: "ALL",
    activePack: null,
    activeIndex: 0,
    run: null,
  };

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          progress: p.progress && typeof p.progress === "object" ? p.progress : {},
        };
      }
    } catch {
      // ignore corrupted storage
    }
    return { progress: {} };
  }

  function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(aState));
    if (window.TRACKER_SYNC) window.TRACKER_SYNC.notifyLocalChange();
  }

  function getPacks() {
    return Array.isArray(window.TRACKER_ACTIVITIES) ? window.TRACKER_ACTIVITIES : [];
  }

  function shuffle(arr) {
    const c = [...arr];
    for (let i = c.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [c[i], c[j]] = [c[j], c[i]];
    }
    return c;
  }

  function appendRichText(container, text) {
    const str = String(text || "");
    const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
    let last = 0;
    let m;
    while ((m = re.exec(str)) !== null) {
      if (m.index > last) container.appendChild(document.createTextNode(str.slice(last, m.index)));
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
      last = re.lastIndex;
    }
    if (last < str.length) container.appendChild(document.createTextNode(str.slice(last)));
  }

  function recordCompletion(activityId, pct) {
    const prev = aState.progress[activityId] || { bestPct: 0, lastPct: 0, runs: 0, doneAt: "" };
    aState.progress[activityId] = {
      bestPct: Math.max(prev.bestPct || 0, pct),
      lastPct: pct,
      runs: (prev.runs || 0) + 1,
      doneAt: new Date().toISOString(),
      _ts: Date.now(),
    };
    saveState();
  }

  // ==================== START AN ACTIVITY ====================
  function startActivity(pack, index) {
    const act = pack.activities[index];
    if (!act) return;
    aui.activePack = pack;
    aui.activeIndex = index;
    aui.view = "play";

    if (act.type === "match") {
      const pairs = act.pairs.map((p, i) => ({ id: i, left: p.left, right: p.right }));
      aui.run = {
        type: "match",
        leftOrder: shuffle(pairs),
        rightOrder: shuffle(pairs),
        selectedLeft: null,
        matchedIds: new Set(),
        wrongFlash: null,
        mistakes: 0,
        done: false,
        pct: 0,
      };
    } else if (act.type === "sort") {
      aui.run = {
        type: "sort",
        items: shuffle(act.items),
        idx: 0,
        picked: null,
        correct: 0,
        done: false,
        pct: 0,
      };
    } else if (act.type === "cloze") {
      const items = act.items.map((it) => ({
        ...it,
        bank: shuffle([...it.blanks, ...(it.distractors || [])]).map((txt, i) => ({ id: i, txt })),
      }));
      aui.run = {
        type: "cloze",
        items,
        idx: 0,
        filled: Array(items[0].blanks.length).fill(null),
        checked: false,
        correct: 0,
        done: false,
        pct: 0,
      };
    } else if (act.type === "builder") {
      const items = act.items.map((it) => ({
        ...it,
        bank: shuffle([...it.answer, ...(it.distractors || [])]).map((txt, i) => ({ id: i, txt })),
      }));
      aui.run = {
        type: "builder",
        items,
        idx: 0,
        chosen: [], // bank item ids
        checked: false,
        correct: 0,
        done: false,
        pct: 0,
      };
    } else if (act.type === "order") {
      const steps = act.steps.map((txt, i) => ({ id: i, txt }));
      aui.run = {
        type: "order",
        total: steps.length,
        pool: shuffle(steps),
        placed: [], // step objects
        checked: false,
        done: false,
        pct: 0,
      };
    } else if (act.type === "bug") {
      aui.run = {
        type: "bug",
        items: act.items,
        idx: 0,
        pickedLine: null,
        correct: 0,
        done: false,
        pct: 0,
      };
    } else if (act.type === "tf") {
      aui.run = {
        type: "tf",
        items: shuffle(act.items),
        idx: 0,
        picked: null,
        correct: 0,
        done: false,
        pct: 0,
      };
    }
    render();
  }

  function finishActivity(pct) {
    const act = aui.activePack.activities[aui.activeIndex];
    aui.run.done = true;
    aui.run.pct = pct;
    recordCompletion(act.id, pct);
    render();
  }

  // ==================== HUB VIEW ====================
  function renderHub(root) {
    const packs = getPacks();
    const subjects = hooks.getSubjects();

    if (packs.length === 0) {
      const emp = document.createElement("div");
      emp.className = "empty-state";
      emp.textContent = "Todavía no hay cuadernos de práctica interactiva cargados.";
      root.appendChild(emp);
      return;
    }

    if (!aui.packId || !packs.some((p) => p.id === aui.packId)) {
      aui.packId = packs[0].id;
    }
    const pack = packs.find((p) => p.id === aui.packId) || packs[0];
    const subj = subjects[pack.subject] || { name: pack.subject, short: pack.subject, bar: "#2dd4bf", bg: "#0e2a2a", fg: "#ccfbf1" };

    // Top Pack Selector (if multiple packs exist in the future) + Progress Banner
    const topCard = document.createElement("div");
    topCard.className = "toolbar";

    if (packs.length > 1) {
      const pRow = document.createElement("div");
      pRow.className = "subject-chips";
      for (const p of packs) {
        const s = subjects[p.subject] || { short: p.subject, bar: "#38bdf8" };
        const b = document.createElement("button");
        b.type = "button";
        b.className = "subj-chip" + (p.id === pack.id ? " active" : "");
        const dot = document.createElement("span");
        dot.className = "dot";
        dot.style.background = s.bar;
        b.appendChild(dot);
        b.appendChild(document.createTextNode(`${s.short} ${p.unit} (${p.activities.length})`));
        b.addEventListener("click", () => {
          aui.packId = p.id;
          aui.typeFilter = "ALL";
          render();
        });
        pRow.appendChild(b);
      }
      topCard.appendChild(pRow);
    }

    const doneCount = pack.activities.filter((a) => (aState.progress[a.id]?.bestPct || 0) >= 80).length;
    const triedCount = pack.activities.filter((a) => (aState.progress[a.id]?.runs || 0) > 0).length;
    const packPct = pack.activities.length ? Math.round((doneCount / pack.activities.length) * 100) : 0;

    const heroRow = document.createElement("div");
    heroRow.className = "act-pack-head";

    const hLeft = document.createElement("div");
    const hTop = document.createElement("div");
    hTop.style.display = "flex";
    hTop.style.alignItems = "center";
    hTop.style.gap = "8px";
    hTop.style.flexWrap = "wrap";

    const sTag = document.createElement("span");
    sTag.className = "subj-tag";
    sTag.style.background = subj.bg;
    sTag.style.color = subj.fg;
    sTag.style.border = `1px solid ${subj.bar}55`;
    sTag.textContent = subj.name;
    hTop.appendChild(sTag);

    const h2 = document.createElement("h2");
    h2.style.fontSize = "1.08rem";
    h2.textContent = pack.title;
    hTop.appendChild(h2);

    const desc = document.createElement("p");
    desc.style.fontSize = "0.82rem";
    desc.style.color = "#94a3b8";
    desc.style.marginTop = "4px";
    desc.textContent = pack.description;
    hLeft.appendChild(hTop);
    hLeft.appendChild(desc);

    const hRight = document.createElement("div");
    hRight.className = "act-pack-stats";
    const statTxt = document.createElement("div");
    statTxt.style.fontFamily = "'DejaVu Sans Mono', monospace";
    statTxt.style.fontSize = "0.82rem";
    statTxt.style.fontWeight = "800";
    statTxt.style.color = "#34d399";
    statTxt.textContent = `${doneCount}/${pack.activities.length} superadas (${packPct}%) · ${triedCount} probadas`;

    // Find next unmastered activity
    const nextIdx = pack.activities.findIndex((a) => (aState.progress[a.id]?.bestPct || 0) < 80);
    const goBtn = document.createElement("button");
    goBtn.type = "button";
    goBtn.className = "btn btn-sm btn-emerald";
    goBtn.textContent = nextIdx >= 0 ? `▶ Continuar (#${nextIdx + 1})` : "🔁 Repasar desde #1";
    goBtn.addEventListener("click", () => startActivity(pack, nextIdx >= 0 ? nextIdx : 0));

    hRight.appendChild(statTxt);
    hRight.appendChild(goBtn);
    heroRow.appendChild(hLeft);
    heroRow.appendChild(hRight);
    topCard.appendChild(heroRow);

    const pTrack = document.createElement("div");
    pTrack.className = "bar-track";
    const pFill = document.createElement("div");
    pFill.className = "bar-fill";
    pFill.style.width = `${packPct}%`;
    pFill.style.background = "#34d399";
    pTrack.appendChild(pFill);
    topCard.appendChild(pTrack);

    // Filter chips by activity type
    const filterRow = document.createElement("div");
    filterRow.className = "milestones-tabs";
    const mkChip = (key, lbl) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "subj-chip" + (aui.typeFilter === key ? " active" : "");
      b.textContent = lbl;
      b.addEventListener("click", () => {
        aui.typeFilter = key;
        render();
      });
      return b;
    };
    filterRow.appendChild(mkChip("ALL", `Todas (${pack.activities.length})`));
    const typesPresent = Array.from(new Set(pack.activities.map((a) => a.type)));
    for (const t of typesPresent) {
      const tm = TYPE_META[t] || { icon: "🎯", label: t };
      const cnt = pack.activities.filter((a) => a.type === t).length;
      filterRow.appendChild(mkChip(t, `${tm.icon} ${tm.label} (${cnt})`));
    }
    topCard.appendChild(filterRow);
    root.appendChild(topCard);

    // Activity cards grid
    const grid = document.createElement("div");
    grid.className = "act-grid";

    pack.activities.forEach((act, idx) => {
      if (aui.typeFilter !== "ALL" && act.type !== aui.typeFilter) return;
      const tm = TYPE_META[act.type] || { icon: "🎯", label: act.type, color: "#38bdf8" };
      const prog = aState.progress[act.id];
      const mastered = prog && prog.bestPct >= 80;

      const card = document.createElement("div");
      card.className = "act-card" + (mastered ? " is-done" : "");
      card.style.borderTopColor = tm.color;
      card.addEventListener("click", () => startActivity(pack, idx));

      const top = document.createElement("div");
      top.className = "act-card-top";
      const leftB = document.createElement("div");
      leftB.style.display = "flex";
      leftB.style.gap = "6px";
      leftB.style.alignItems = "center";
      leftB.style.flexWrap = "wrap";

      const num = document.createElement("span");
      num.className = "sess-num";
      num.textContent = `#${idx + 1}`;
      leftB.appendChild(num);

      const sec = document.createElement("span");
      sec.className = "term-pill";
      sec.textContent = `§ ${act.section}`;
      leftB.appendChild(sec);

      const tPill = document.createElement("span");
      tPill.className = "act-type-pill";
      tPill.style.color = tm.color;
      tPill.style.borderColor = `${tm.color}55`;
      tPill.textContent = `${tm.icon} ${tm.label}`;
      leftB.appendChild(tPill);

      const st = document.createElement("span");
      st.className = "act-score-pill" + (mastered ? " is-ok" : "");
      st.textContent = prog ? `${mastered ? "✓ " : ""}${prog.bestPct}%` : "Nuevo";

      top.appendChild(leftB);
      top.appendChild(st);
      card.appendChild(top);

      const h3 = document.createElement("h3");
      h3.className = "act-card-title";
      h3.textContent = act.title;
      card.appendChild(h3);

      const pr = document.createElement("p");
      pr.className = "act-card-prompt";
      appendRichText(pr, act.prompt);
      card.appendChild(pr);

      grid.appendChild(card);
    });

    root.appendChild(grid);
  }

  // ==================== COMPLETION BANNER ====================
  function buildDoneBanner(pack, index, pct) {
    const good = pct >= 80;
    const box = document.createElement("div");
    box.className = "act-done-box " + (good ? "is-good" : "is-retry");

    const h = document.createElement("h3");
    h.style.color = good ? "#34d399" : "#fbbf24";
    h.textContent = good ? `🎉 ¡Actividad superada! (${pct}%)` : `💪 Completada con ${pct}% — ¡prueba otra ronda para clavarla!`;
    box.appendChild(h);

    const acts = document.createElement("div");
    acts.style.display = "flex";
    acts.style.flexWrap = "wrap";
    acts.style.gap = "8px";
    acts.style.marginTop = "10px";

    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn btn-sm btn-ghost";
    retry.textContent = "🔁 Repetir";
    retry.addEventListener("click", () => startActivity(pack, index));
    acts.appendChild(retry);

    if (index + 1 < pack.activities.length) {
      const next = document.createElement("button");
      next.type = "button";
      next.className = "btn btn-sm btn-emerald";
      next.textContent = `▶ Siguiente (#${index + 2}: ${pack.activities[index + 1].title})`;
      next.addEventListener("click", () => startActivity(pack, index + 1));
      acts.appendChild(next);
    }

    const back = document.createElement("button");
    back.type = "button";
    back.className = "btn btn-sm btn-primary";
    back.textContent = "← Índice de actividades";
    back.addEventListener("click", () => {
      aui.view = "hub";
      render();
    });
    acts.appendChild(back);

    box.appendChild(acts);
    return box;
  }

  // ==================== PLAY VIEW (ALL 7 MECHANICS) ====================
  function renderPlay(root) {
    const pack = aui.activePack;
    const act = pack?.activities?.[aui.activeIndex];
    const run = aui.run;
    if (!pack || !act || !run) {
      aui.view = "hub";
      renderHub(root);
      return;
    }

    const tm = TYPE_META[act.type] || { icon: "🎯", label: act.type, color: "#38bdf8" };
    const wrap = document.createElement("div");
    wrap.className = "quiz-active-wrap";

    // Top bar
    const head = document.createElement("div");
    head.className = "quiz-active-head";
    const left = document.createElement("div");
    left.className = "quiz-active-badges";

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "btn btn-sm btn-ghost";
    backBtn.textContent = "← Índice";
    backBtn.addEventListener("click", () => {
      aui.view = "hub";
      render();
    });
    left.appendChild(backBtn);

    const secPill = document.createElement("span");
    secPill.className = "term-pill";
    secPill.textContent = `§ ${act.section}`;
    left.appendChild(secPill);

    const tPill = document.createElement("span");
    tPill.className = "act-type-pill";
    tPill.style.color = tm.color;
    tPill.style.borderColor = `${tm.color}55`;
    tPill.textContent = `${tm.icon} ${tm.label}`;
    left.appendChild(tPill);

    const right = document.createElement("div");
    right.className = "quiz-active-tools";
    const idxSpan = document.createElement("span");
    idxSpan.className = "sess-num";
    idxSpan.textContent = `Actividad ${aui.activeIndex + 1}/${pack.activities.length}`;
    right.appendChild(idxSpan);

    head.appendChild(left);
    head.appendChild(right);
    wrap.appendChild(head);

    // Main activity card
    const card = document.createElement("div");
    card.className = "quiz-q-card";

    const title = document.createElement("h2");
    title.style.fontSize = "1.15rem";
    title.style.marginBottom = "4px";
    title.textContent = act.title;
    card.appendChild(title);

    const prompt = document.createElement("p");
    prompt.style.fontSize = "0.86rem";
    prompt.style.color = "#94a3b8";
    prompt.style.marginBottom = "16px";
    appendRichText(prompt, act.prompt);
    card.appendChild(prompt);

    if (run.done) {
      card.appendChild(buildDoneBanner(pack, aui.activeIndex, run.pct));
    }

    // Dispatch mechanic renderer
    if (act.type === "match") renderMatch(card, act, run);
    else if (act.type === "sort") renderSort(card, act, run);
    else if (act.type === "cloze") renderCloze(card, act, run);
    else if (act.type === "builder") renderBuilder(card, act, run);
    else if (act.type === "order") renderOrder(card, act, run);
    else if (act.type === "bug") renderBug(card, act, run);
    else if (act.type === "tf") renderTF(card, act, run);

    wrap.appendChild(card);
    root.appendChild(wrap);
  }

  // 1. MATCH
  function renderMatch(card, act, run) {
    const info = document.createElement("div");
    info.className = "act-submeta";
    info.textContent = `Emparejadas: ${run.matchedIds.size}/${act.pairs.length} · Fallos: ${run.mistakes}`;
    card.appendChild(info);

    const cols = document.createElement("div");
    cols.className = "act-match-cols";

    const colL = document.createElement("div");
    colL.className = "act-match-col";
    for (const item of run.leftOrder) {
      const matched = run.matchedIds.has(item.id);
      const selected = run.selectedLeft === item.id;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "act-match-item" + (matched ? " is-matched" : "") + (selected ? " is-sel" : "") + (run.wrongFlash?.l === item.id ? " is-err" : "");
      b.disabled = matched;
      appendRichText(b, (matched ? "✓ " : "") + item.left);
      b.addEventListener("click", () => {
        run.wrongFlash = null;
        run.selectedLeft = selected ? null : item.id;
        render();
      });
      colL.appendChild(b);
    }

    const colR = document.createElement("div");
    colR.className = "act-match-col";
    for (const item of run.rightOrder) {
      const matched = run.matchedIds.has(item.id);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "act-match-item" + (matched ? " is-matched" : "") + (run.wrongFlash?.r === item.id ? " is-err" : "");
      b.disabled = matched;
      appendRichText(b, (matched ? "✓ " : "") + item.right);
      b.addEventListener("click", () => {
        if (run.selectedLeft === null) {
          hooks.showToast("Toca primero un concepto de la columna izquierda");
          return;
        }
        if (run.selectedLeft === item.id) {
          run.matchedIds.add(item.id);
          run.selectedLeft = null;
          run.wrongFlash = null;
          if (run.matchedIds.size === act.pairs.length) {
            const pct = Math.max(0, Math.round(((act.pairs.length - run.mistakes) / act.pairs.length) * 100));
            finishActivity(pct);
            return;
          }
          render();
        } else {
          run.mistakes++;
          run.wrongFlash = { l: run.selectedLeft, r: item.id };
          render();
          setTimeout(() => {
            if (aui.run === run) {
              run.wrongFlash = null;
              render();
            }
          }, 550);
        }
      });
      colR.appendChild(b);
    }

    cols.appendChild(colL);
    cols.appendChild(colR);
    card.appendChild(cols);
  }

  // 2. SORT (Categorization)
  function renderSort(card, act, run) {
    if (run.done) return;
    const item = run.items[run.idx];
    const total = run.items.length;

    const meta = document.createElement("div");
    meta.className = "act-submeta";
    meta.textContent = `Tarjeta ${run.idx + 1} de ${total} · Aciertos: ${run.correct}`;
    card.appendChild(meta);

    const flash = document.createElement("div");
    flash.className = "act-sort-card";
    appendRichText(flash, item.text);
    card.appendChild(flash);

    const buckets = document.createElement("div");
    buckets.className = "act-buckets";
    for (const g of act.groups) {
      const b = document.createElement("button");
      b.type = "button";
      let cls = "act-bucket-btn";
      if (run.picked !== null) {
        if (g.id === item.group) cls += " is-correct";
        else if (g.id === run.picked) cls += " is-wrong";
      }
      b.className = cls;
      b.style.borderTopColor = g.color || "#38bdf8";
      b.disabled = run.picked !== null;
      b.textContent = g.label;
      b.addEventListener("click", () => {
        run.picked = g.id;
        if (g.id === item.group) run.correct++;
        render();
      });
      buckets.appendChild(b);
    }
    card.appendChild(buckets);

    if (run.picked !== null) {
      const ok = run.picked === item.group;
      const gRight = act.groups.find((g) => g.id === item.group);
      const exp = document.createElement("div");
      exp.className = "quiz-explanation " + (ok ? "is-ok" : "is-bad");
      const st = document.createElement("strong");
      st.textContent = ok ? "✅ ¡Correcto!" : `❌ Pertenece a: ${gRight?.label || item.group}`;
      exp.appendChild(st);
      if (item.explanation) {
        const p = document.createElement("p");
        appendRichText(p, item.explanation);
        exp.appendChild(p);
      }
      card.appendChild(exp);

      const nextRow = document.createElement("div");
      nextRow.style.marginTop = "12px";
      nextRow.style.display = "flex";
      nextRow.style.justifyContent = "flex-end";
      const nb = document.createElement("button");
      nb.type = "button";
      nb.className = "btn btn-primary";
      nb.textContent = run.idx + 1 < total ? "Siguiente tarjeta →" : "Ver puntuación ✓";
      nb.addEventListener("click", () => {
        if (run.idx + 1 < total) {
          run.idx++;
          run.picked = null;
          render();
        } else {
          finishActivity(Math.round((run.correct / total) * 100));
        }
      });
      nextRow.appendChild(nb);
      card.appendChild(nextRow);
    }
  }

  // 3. CLOZE (Fill in the blanks with clickable word bank)
  function renderCloze(card, act, run) {
    if (run.done) return;
    const item = run.items[run.idx];
    const total = run.items.length;

    const meta = document.createElement("div");
    meta.className = "act-submeta";
    meta.textContent = `Frase ${run.idx + 1} de ${total} · Aciertos: ${run.correct}`;
    card.appendChild(meta);

    // Sentence with interactive [0], [1]... blanks
    const sentBox = document.createElement("div");
    sentBox.className = "act-cloze-sentence";
    const parts = item.sentence.split(/(\[\d+\])/g);
    for (const part of parts) {
      const m = part.match(/^\[(\d+)\]$/);
      if (!m) {
        appendRichText(sentBox, part);
      } else {
        const bIdx = parseInt(m[1], 10);
        const bankItem = run.filled[bIdx];
        const slot = document.createElement("button");
        slot.type = "button";
        let cls = "act-blank-slot" + (bankItem ? " is-filled" : "");
        if (run.checked) {
          const isOk = bankItem && bankItem.txt === item.blanks[bIdx];
          cls += isOk ? " is-correct" : " is-wrong";
        }
        slot.className = cls;
        slot.disabled = run.checked || !bankItem;
        slot.textContent = bankItem ? bankItem.txt : `hueco ${bIdx + 1}`;
        slot.title = bankItem && !run.checked ? "Toca para quitar" : "";
        slot.addEventListener("click", () => {
          run.filled[bIdx] = null;
          render();
        });
        sentBox.appendChild(slot);
      }
    }
    card.appendChild(sentBox);

    // Word bank
    const usedIds = new Set(run.filled.filter(Boolean).map((x) => x.id));
    const bankWrap = document.createElement("div");
    bankWrap.className = "act-word-bank";
    for (const bi of item.bank) {
      const used = usedIds.has(bi.id);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "act-bank-chip" + (used ? " is-used" : "");
      b.disabled = used || run.checked;
      b.textContent = bi.txt;
      b.addEventListener("click", () => {
        const emptyIdx = run.filled.findIndex((x) => x === null);
        if (emptyIdx === -1) return;
        run.filled[emptyIdx] = bi;
        render();
      });
      bankWrap.appendChild(b);
    }
    card.appendChild(bankWrap);

    if (!run.checked) {
      const acts = document.createElement("div");
      acts.style.display = "flex";
      acts.style.justifyContent = "space-between";
      acts.style.marginTop = "14px";

      const clr = document.createElement("button");
      clr.type = "button";
      clr.className = "btn btn-sm btn-ghost";
      clr.textContent = "↺ Limpiar";
      clr.addEventListener("click", () => {
        run.filled = Array(item.blanks.length).fill(null);
        render();
      });

      const chk = document.createElement("button");
      chk.type = "button";
      chk.className = "btn btn-emerald";
      chk.disabled = run.filled.some((x) => x === null);
      chk.textContent = "✓ Comprobar";
      chk.addEventListener("click", () => {
        run.checked = true;
        const allOk = item.blanks.every((ans, i) => run.filled[i]?.txt === ans);
        if (allOk) run.correct++;
        render();
      });

      acts.appendChild(clr);
      acts.appendChild(chk);
      card.appendChild(acts);
    } else {
      const allOk = item.blanks.every((ans, i) => run.filled[i]?.txt === ans);
      const exp = document.createElement("div");
      exp.className = "quiz-explanation " + (allOk ? "is-ok" : "is-bad");
      const st = document.createElement("strong");
      st.textContent = allOk ? "✅ ¡Clavada!" : `❌ Orden correcto: ${item.blanks.join("  →  ")}`;
      exp.appendChild(st);
      if (item.explanation) {
        const p = document.createElement("p");
        appendRichText(p, item.explanation);
        exp.appendChild(p);
      }
      card.appendChild(exp);

      const nextRow = document.createElement("div");
      nextRow.style.marginTop = "12px";
      nextRow.style.display = "flex";
      nextRow.style.justifyContent = "flex-end";
      const nb = document.createElement("button");
      nb.type = "button";
      nb.className = "btn btn-primary";
      nb.textContent = run.idx + 1 < total ? "Siguiente frase →" : "Ver puntuación ✓";
      nb.addEventListener("click", () => {
        if (run.idx + 1 < total) {
          run.idx++;
          run.filled = Array(run.items[run.idx].blanks.length).fill(null);
          run.checked = false;
          render();
        } else {
          finishActivity(Math.round((run.correct / total) * 100));
        }
      });
      nextRow.appendChild(nb);
      card.appendChild(nextRow);
    }
  }

  // 4. COMMAND BUILDER (Duolingo style)
  function renderBuilder(card, act, run) {
    if (run.done) return;
    const item = run.items[run.idx];
    const total = run.items.length;

    const meta = document.createElement("div");
    meta.className = "act-submeta";
    meta.textContent = `Comando ${run.idx + 1} de ${total} · Aciertos: ${run.correct}`;
    card.appendChild(meta);

    const goal = document.createElement("div");
    goal.className = "act-sort-card";
    goal.style.fontSize = "0.96rem";
    appendRichText(goal, item.goal);
    card.appendChild(goal);

    // Terminal assembly bar
    const term = document.createElement("div");
    term.className = "act-terminal";
    const dollar = document.createElement("span");
    dollar.className = "act-term-prompt";
    dollar.textContent = "$";
    term.appendChild(dollar);

    if (run.chosen.length === 0) {
      const ph = document.createElement("span");
      ph.style.color = "#64748b";
      ph.style.fontSize = "0.84rem";
      ph.textContent = "Toca los bloques de abajo para construir el comando...";
      term.appendChild(ph);
    } else {
      run.chosen.forEach((bid, pos) => {
        const bi = item.bank.find((x) => x.id === bid);
        if (!bi) return;
        const tok = document.createElement("button");
        tok.type = "button";
        let cls = "act-term-chip";
        if (run.checked) {
          cls += bi.txt === item.answer[pos] ? " is-correct" : " is-wrong";
        }
        tok.className = cls;
        tok.disabled = run.checked;
        tok.textContent = bi.txt;
        tok.title = "Toca para quitar";
        tok.addEventListener("click", () => {
          run.chosen.splice(pos, 1);
          render();
        });
        term.appendChild(tok);
      });
    }
    card.appendChild(term);

    // Token bank
    const usedSet = new Set(run.chosen);
    const bank = document.createElement("div");
    bank.className = "act-word-bank";
    for (const bi of item.bank) {
      const used = usedSet.has(bi.id);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "act-bank-chip is-mono" + (used ? " is-used" : "");
      b.disabled = used || run.checked;
      b.textContent = bi.txt;
      b.addEventListener("click", () => {
        run.chosen.push(bi.id);
        render();
      });
      bank.appendChild(b);
    }
    card.appendChild(bank);

    const builtCmd = run.chosen.map((id) => item.bank.find((x) => x.id === id)?.txt || "").join(" ");
    const targetCmd = item.answer.join(" ");

    if (!run.checked) {
      const acts = document.createElement("div");
      acts.style.display = "flex";
      acts.style.justifyContent = "space-between";
      acts.style.marginTop = "14px";

      const clr = document.createElement("button");
      clr.type = "button";
      clr.className = "btn btn-sm btn-ghost";
      clr.textContent = "↺ Limpiar";
      clr.addEventListener("click", () => {
        run.chosen = [];
        render();
      });

      const chk = document.createElement("button");
      chk.type = "button";
      chk.className = "btn btn-emerald";
      chk.disabled = run.chosen.length === 0;
      chk.textContent = "✓ Ejecutar / Comprobar";
      chk.addEventListener("click", () => {
        run.checked = true;
        if (builtCmd === targetCmd) run.correct++;
        render();
      });

      acts.appendChild(clr);
      acts.appendChild(chk);
      card.appendChild(acts);
    } else {
      const ok = builtCmd === targetCmd;
      const exp = document.createElement("div");
      exp.className = "quiz-explanation " + (ok ? "is-ok" : "is-bad");
      const st = document.createElement("strong");
      st.textContent = ok ? "✅ ¡Comando perfecto!" : "❌ Comando esperado:";
      exp.appendChild(st);
      if (!ok) {
        const pre = document.createElement("pre");
        pre.className = "quiz-code-block";
        pre.style.margin = "6px 0";
        const c = document.createElement("code");
        c.textContent = targetCmd;
        pre.appendChild(c);
        exp.appendChild(pre);
      }
      if (item.explanation) {
        const p = document.createElement("p");
        appendRichText(p, item.explanation);
        exp.appendChild(p);
      }
      card.appendChild(exp);

      const nextRow = document.createElement("div");
      nextRow.style.marginTop = "12px";
      nextRow.style.display = "flex";
      nextRow.style.justifyContent = "flex-end";
      const nb = document.createElement("button");
      nb.type = "button";
      nb.className = "btn btn-primary";
      nb.textContent = run.idx + 1 < total ? "Siguiente comando →" : "Ver puntuación ✓";
      nb.addEventListener("click", () => {
        if (run.idx + 1 < total) {
          run.idx++;
          run.chosen = [];
          run.checked = false;
          render();
        } else {
          finishActivity(Math.round((run.correct / total) * 100));
        }
      });
      nextRow.appendChild(nb);
      card.appendChild(nextRow);
    }
  }

  // 5. ORDER (Sequencing / Dockerfile ordering)
  function renderOrder(card, act, run) {
    const info = document.createElement("div");
    info.className = "act-submeta";
    info.textContent = `Colocados: ${run.placed.length}/${run.total} · Toca las tarjetas en orden (1 → ${run.total})`;
    card.appendChild(info);

    // Placed sequence
    const seq = document.createElement("div");
    seq.className = "act-order-list";
    for (let i = 0; i < run.total; i++) {
      const placed = run.placed[i];
      const row = document.createElement("button");
      row.type = "button";
      let cls = "act-order-slot" + (placed ? " is-filled" : "");
      if (run.checked && placed) {
        cls += placed.id === i ? " is-correct" : " is-wrong";
      }
      row.className = cls;
      row.disabled = run.checked || !placed;

      const num = document.createElement("span");
      num.className = "quiz-opt-letter";
      num.textContent = String(i + 1);
      row.appendChild(num);

      const txt = document.createElement("span");
      txt.style.flex = "1";
      txt.style.textAlign = "left";
      if (placed) appendRichText(txt, placed.txt);
      else {
        txt.style.color = "#64748b";
        txt.textContent = `Paso ${i + 1}...`;
      }
      row.appendChild(txt);

      if (placed && !run.checked) {
        row.addEventListener("click", () => {
          run.placed.splice(i, 1);
          render();
        });
      }
      seq.appendChild(row);
    }
    card.appendChild(seq);

    // Remaining pool
    const placedIds = new Set(run.placed.map((x) => x.id));
    const remaining = run.pool.filter((x) => !placedIds.has(x.id));
    if (remaining.length > 0 && !run.checked) {
      const poolLbl = document.createElement("div");
      poolLbl.className = "act-submeta";
      poolLbl.style.marginTop = "14px";
      poolLbl.textContent = "Pasos disponibles:";
      card.appendChild(poolLbl);

      const pool = document.createElement("div");
      pool.className = "act-order-pool";
      for (const st of remaining) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "act-match-item";
        appendRichText(b, st.txt);
        b.addEventListener("click", () => {
          run.placed.push(st);
          render();
        });
        pool.appendChild(b);
      }
      card.appendChild(pool);
    }

    if (!run.checked) {
      const acts = document.createElement("div");
      acts.style.display = "flex";
      acts.style.justifyContent = "space-between";
      acts.style.marginTop = "14px";

      const rst = document.createElement("button");
      rst.type = "button";
      rst.className = "btn btn-sm btn-ghost";
      rst.textContent = "↺ Reiniciar";
      rst.addEventListener("click", () => {
        run.placed = [];
        render();
      });

      const chk = document.createElement("button");
      chk.type = "button";
      chk.className = "btn btn-emerald";
      chk.disabled = run.placed.length !== run.total;
      chk.textContent = "✓ Comprobar orden";
      chk.addEventListener("click", () => {
        run.checked = true;
        const okCount = run.placed.filter((st, idx) => st.id === idx).length;
        const pct = Math.round((okCount / run.total) * 100);
        finishActivity(pct);
      });

      acts.appendChild(rst);
      acts.appendChild(chk);
      card.appendChild(acts);
    } else if (act.explanation) {
      const exp = document.createElement("div");
      exp.className = "quiz-explanation " + (run.pct === 100 ? "is-ok" : "is-bad");
      const h = document.createElement("strong");
      h.textContent = run.pct === 100 ? "✅ ¡Orden exacto!" : "Orden correcto de referencia:";
      exp.appendChild(h);
      if (run.pct < 100) {
        const ol = document.createElement("ol");
        ol.style.paddingLeft = "20px";
        ol.style.margin = "4px 0";
        for (const s of act.steps) {
          const li = document.createElement("li");
          appendRichText(li, s);
          ol.appendChild(li);
        }
        exp.appendChild(ol);
      }
      const p = document.createElement("p");
      appendRichText(p, act.explanation);
      exp.appendChild(p);
      card.appendChild(exp);
    }
  }

  // 6. BUG HUNT (Spot the buggy line)
  function renderBug(card, act, run) {
    if (run.done) return;
    const item = run.items[run.idx];
    const total = run.items.length;

    const meta = document.createElement("div");
    meta.className = "act-submeta";
    meta.textContent = `Caso ${run.idx + 1} de ${total} · Aciertos: ${run.correct}`;
    card.appendChild(meta);

    const sc = document.createElement("p");
    sc.style.fontWeight = "700";
    sc.style.marginBottom = "12px";
    appendRichText(sc, item.scenario);
    card.appendChild(sc);

    const codeWrap = document.createElement("div");
    codeWrap.className = "act-bug-code";
    item.lines.forEach((line, lIdx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      let cls = "act-bug-line";
      if (run.pickedLine !== null) {
        if (lIdx === item.bugLine) cls += " is-bug";
        else if (lIdx === run.pickedLine) cls += " is-wrong-pick";
      }
      btn.className = cls;
      btn.disabled = run.pickedLine !== null;

      const ln = document.createElement("span");
      ln.className = "act-bug-ln";
      ln.textContent = String(lIdx + 1);
      const code = document.createElement("code");
      code.textContent = line;
      btn.appendChild(ln);
      btn.appendChild(code);

      btn.addEventListener("click", () => {
        run.pickedLine = lIdx;
        if (lIdx === item.bugLine) run.correct++;
        render();
      });
      codeWrap.appendChild(btn);
    });
    card.appendChild(codeWrap);

    if (run.pickedLine !== null) {
      const ok = run.pickedLine === item.bugLine;
      const exp = document.createElement("div");
      exp.className = "quiz-explanation " + (ok ? "is-ok" : "is-bad");
      const st = document.createElement("strong");
      st.textContent = ok
        ? `✅ ¡Bug cazado en la línea ${item.bugLine + 1}!`
        : `❌ El fallo estaba en la línea ${item.bugLine + 1}`;
      exp.appendChild(st);

      const fixPre = document.createElement("pre");
      fixPre.className = "quiz-code-block";
      fixPre.style.margin = "6px 0";
      const fixC = document.createElement("code");
      fixC.textContent = `✓ Corrección: ${item.fix}`;
      fixPre.appendChild(fixC);
      exp.appendChild(fixPre);

      if (item.explanation) {
        const p = document.createElement("p");
        appendRichText(p, item.explanation);
        exp.appendChild(p);
      }
      card.appendChild(exp);

      const nextRow = document.createElement("div");
      nextRow.style.marginTop = "12px";
      nextRow.style.display = "flex";
      nextRow.style.justifyContent = "flex-end";
      const nb = document.createElement("button");
      nb.type = "button";
      nb.className = "btn btn-primary";
      nb.textContent = run.idx + 1 < total ? "Siguiente caso →" : "Ver puntuación ✓";
      nb.addEventListener("click", () => {
        if (run.idx + 1 < total) {
          run.idx++;
          run.pickedLine = null;
          render();
        } else {
          finishActivity(Math.round((run.correct / total) * 100));
        }
      });
      nextRow.appendChild(nb);
      card.appendChild(nextRow);
    }
  }

  // 7. TRUE / FALSE (Exam traps)
  function renderTF(card, act, run) {
    if (run.done) return;
    const item = run.items[run.idx];
    const total = run.items.length;

    const meta = document.createElement("div");
    meta.className = "act-submeta";
    meta.textContent = `Afirmación ${run.idx + 1} de ${total} · Aciertos: ${run.correct}`;
    card.appendChild(meta);

    const flash = document.createElement("div");
    flash.className = "act-sort-card";
    appendRichText(flash, item.statement);
    card.appendChild(flash);

    const row = document.createElement("div");
    row.className = "act-tf-row";
    for (const [val, lbl] of [[true, "✓ Verdadero"], [false, "✕ Falso"]]) {
      const b = document.createElement("button");
      b.type = "button";
      let cls = "act-bucket-btn";
      if (run.picked !== null) {
        if (val === item.answer) cls += " is-correct";
        else if (val === run.picked) cls += " is-wrong";
      }
      b.className = cls;
      b.style.borderTopColor = val ? "#34d399" : "#fb7185";
      b.disabled = run.picked !== null;
      b.textContent = lbl;
      b.addEventListener("click", () => {
        run.picked = val;
        if (val === item.answer) run.correct++;
        render();
      });
      row.appendChild(b);
    }
    card.appendChild(row);

    if (run.picked !== null) {
      const ok = run.picked === item.answer;
      const exp = document.createElement("div");
      exp.className = "quiz-explanation " + (ok ? "is-ok" : "is-bad");
      const st = document.createElement("strong");
      st.textContent = ok ? "✅ ¡Bien cazada!" : `❌ Era ${item.answer ? "Verdadero" : "Falso"}`;
      exp.appendChild(st);
      if (item.explanation) {
        const p = document.createElement("p");
        appendRichText(p, item.explanation);
        exp.appendChild(p);
      }
      card.appendChild(exp);

      const nextRow = document.createElement("div");
      nextRow.style.marginTop = "12px";
      nextRow.style.display = "flex";
      nextRow.style.justifyContent = "flex-end";
      const nb = document.createElement("button");
      nb.type = "button";
      nb.className = "btn btn-primary";
      nb.textContent = run.idx + 1 < total ? "Siguiente →" : "Ver puntuación ✓";
      nb.addEventListener("click", () => {
        if (run.idx + 1 < total) {
          run.idx++;
          run.picked = null;
          render();
        } else {
          finishActivity(Math.round((run.correct / total) * 100));
        }
      });
      nextRow.appendChild(nb);
      card.appendChild(nextRow);
    }
  }

  function render() {
    const root = document.getElementById("activities-root");
    if (!root) return;
    root.replaceChildren();
    if (aui.view === "play") renderPlay(root);
    else renderHub(root);
  }

  window.TRACKER_ACTIVITIES_APP = {
    init(h) {
      hooks = { ...hooks, ...h };
    },
    reloadFromStorage() {
      aState = loadState();
      if (aui.view === "hub") render();
    },
    render,
    countForUnit(subject, unitId) {
      const pack = getPacks().find((p) => p.subject === subject && p.unit === unitId);
      return pack ? pack.activities.length : 0;
    },
    launchUnitPack(subject, unitId) {
      const pack = getPacks().find((p) => p.subject === subject && p.unit === unitId);
      if (!pack) return;
      aui.packId = pack.id;
      aui.typeFilter = "ALL";
      aui.view = "hub";
      hooks.switchToActivitiesTab();
      render();
    },
  };
})();
