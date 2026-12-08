"use strict";

(() => {
  const CFG_KEY = "daw2_tracker_sync_cfg_v1";
  const TRACKER_KEY = "daw2_tracker_clases_v1";
  const QUIZ_KEY = "daw2_tracker_quiz_v1";
  const ACTIVITIES_KEY = "daw2_tracker_activities_v1";
  const GIST_FILENAME = "daw2_tracker_sync.json";
  const PAIR_PREFIX = "DAW2SYNC:";

  let hooks = {
    showToast: () => {},
    onRemoteApplied: () => {},
  };

  let cfg = loadCfg();
  let debounceTimer = null;
  let isBusy = false;
  let lastFocusSyncMs = 0;

  function loadCfg() {
    try {
      const raw = localStorage.getItem(CFG_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          token: typeof p.token === "string" ? p.token : "",
          gistId: typeof p.gistId === "string" ? p.gistId : "",
          autoSync: p.autoSync !== false,
          lastSyncAt: typeof p.lastSyncAt === "string" ? p.lastSyncAt : "",
          lastLocalChangeAt: typeof p.lastLocalChangeAt === "string" ? p.lastLocalChangeAt : "",
        };
      }
    } catch {
      // ignore corrupted config
    }
    return { token: "", gistId: "", autoSync: true, lastSyncAt: "", lastLocalChangeAt: "" };
  }

  function saveCfg() {
    localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
    updateSyncButton();
  }

  function isConfigured() {
    return Boolean(cfg.token && cfg.gistId);
  }

  function setStatus(mode, title) {
    const btn = document.getElementById("btn-sync");
    if (!btn) return;
    btn.classList.remove("sync-ok", "sync-busy", "sync-err");
    if (mode === "ok") {
      btn.classList.add("sync-ok");
      btn.textContent = "☁️ ✓";
    } else if (mode === "busy") {
      btn.classList.add("sync-busy");
      btn.textContent = "☁️ ↻";
    } else if (mode === "err") {
      btn.classList.add("sync-err");
      btn.textContent = "☁️ !";
    } else {
      btn.textContent = "☁️ Sync";
    }
    if (title) btn.title = title;
  }

  function updateSyncButton() {
    if (isBusy) return;
    if (isConfigured()) {
      const when = cfg.lastSyncAt
        ? new Date(cfg.lastSyncAt).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
        : "conectado";
      setStatus("ok", `Sincronizado con GitHub Gist (${when})`);
    } else {
      setStatus("idle", "Configurar sincronización en la nube (PC ↔ Android)");
    }
  }

  function readLocalPayload() {
    let tracker = null;
    let quiz = null;
    let activities = null;
    try { tracker = JSON.parse(localStorage.getItem(TRACKER_KEY) || "null"); } catch { tracker = null; }
    try { quiz = JSON.parse(localStorage.getItem(QUIZ_KEY) || "null"); } catch { quiz = null; }
    try { activities = JSON.parse(localStorage.getItem(ACTIVITIES_KEY) || "null"); } catch { activities = null; }
    return {
      version: 3,
      updatedAt: cfg.lastLocalChangeAt || new Date().toISOString(),
      tracker,
      quiz,
      activities,
    };
  }

  // ==================== SMART 2-WAY MERGE (PC + ANDROID) ====================
  function mergeById(localArr, remoteArr, preferLocal) {
    const map = new Map();
    const first = preferLocal ? (remoteArr || []) : (localArr || []);
    const second = preferLocal ? (localArr || []) : (remoteArr || []);
    for (const item of first) {
      if (item && item.id) map.set(item.id, item);
    }
    for (const item of second) {
      if (item && item.id) map.set(item.id, item);
    }
    return Array.from(map.values());
  }

  function mergeQuiz(lq, rq, preferLocal) {
    if (!lq && !rq) return null;
    if (!lq) return rq;
    if (!rq) return lq;

    // 1. Merge exam history from BOTH devices without losing any exam!
    const histMap = new Map();
    for (const item of [...(rq.history || []), ...(lq.history || [])]) {
      if (!item || !item.id) continue;
      const existing = histMap.get(item.id);
      if (!existing || (!existing.details && item.details)) {
        histMap.set(item.id, item);
      }
    }
    const history = Array.from(histMap.values())
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))
      .slice(0, 1000);
    const finishedIds = new Set(history.map((h) => h.id));

    // 2. Merge mistakes notebook using per-question timestamps (wrongLog)
    const wrongLog = {};
    const absorbWrong = (src) => {
      if (!src) return;
      for (const qid of src.wrongIds || []) {
        if (!wrongLog[qid]) wrongLog[qid] = { wrong: true, ts: 1 };
      }
      if (src.wrongLog && typeof src.wrongLog === "object") {
        for (const [qid, ev] of Object.entries(src.wrongLog)) {
          if (!ev || typeof ev !== "object") continue;
          const prev = wrongLog[qid];
          if (!prev || (ev.ts || 0) >= (prev.ts || 0)) {
            wrongLog[qid] = { wrong: Boolean(ev.wrong), ts: ev.ts || 1 };
          }
        }
      }
    };
    absorbWrong(rq);
    absorbWrong(lq);
    const wrongIds = Object.entries(wrongLog)
      .filter(([, ev]) => ev.wrong)
      .map(([qid]) => qid);

    // 3. Favorites & custom imported questions: union
    const favorites = Array.from(new Set([...(rq.favorites || []), ...(lq.favorites || [])]));
    const customQuestions = mergeById(lq.customQuestions, rq.customQuestions, preferLocal);

    // 4. Pending test: keep newest unless already completed in merged history
    let pending = null;
    const lp = lq.pending && !finishedIds.has(lq.pending.id) ? lq.pending : null;
    const rp = rq.pending && !finishedIds.has(rq.pending.id) ? rq.pending : null;
    if (lp && rp) {
      pending = String(lp.savedAt || "") >= String(rp.savedAt || "") ? lp : rp;
    } else {
      pending = lp || rp;
    }

    const rReset = typeof rq.progressResetAt === "string" ? rq.progressResetAt : "";
    const lReset = typeof lq.progressResetAt === "string" ? lq.progressResetAt : "";
    const progressResetAt = lReset >= rReset ? lReset : rReset;

    return { favorites, wrongIds, wrongLog, history, pending, customQuestions, progressResetAt };
  }

  function mergeTracker(lt, rt, preferLocal) {
    if (!lt && !rt) return null;
    if (!lt) return rt;
    if (!rt) return lt;

    // 1. Merge session records by per-record _ts
    const records = {};
    const allRecKeys = new Set([...Object.keys(rt.records || {}), ...Object.keys(lt.records || {})]);
    for (const k of allRecKeys) {
      const l = lt.records?.[k];
      const r = rt.records?.[k];
      if (l && !r) records[k] = l;
      else if (r && !l) records[k] = r;
      else if ((l._ts || 0) !== (r._ts || 0)) records[k] = (l._ts || 0) > (r._ts || 0) ? l : r;
      else records[k] = preferLocal ? l : r;
    }

    // 2. Merge unit cards & mastery passes by per-unit _ts
    const units = {};
    const allUnitKeys = new Set([...Object.keys(rt.units || {}), ...Object.keys(lt.units || {})]);
    for (const k of allUnitKeys) {
      const l = lt.units?.[k];
      const r = rt.units?.[k];
      if (l && !r) units[k] = l;
      else if (r && !l) units[k] = r;
      else if ((l._ts || 0) !== (r._ts || 0)) units[k] = (l._ts || 0) > (r._ts || 0) ? l : r;
      else units[k] = preferLocal ? l : r;
    }

    // 3. Merge extras & reminders by id
    const extras = mergeById(lt.extras, rt.extras, preferLocal);
    const reminders = mergeById(lt.reminders, rt.reminders, preferLocal);

    // 4. Keep device-local compact mode, merge plannedTotals
    const prefs = {
      ...(rt.prefs || {}),
      ...(lt.prefs || {}),
      plannedTotals: {
        ...(rt.prefs?.plannedTotals || {}),
        ...(lt.prefs?.plannedTotals || {}),
      },
    };

    return { records, extras, units, reminders, prefs };
  }

  function mergeActivities(la, ra) {
    if (!la && !ra) return null;
    if (!la) return ra;
    if (!ra) return la;
    const progress = {};
    const keys = new Set([...Object.keys(ra.progress || {}), ...Object.keys(la.progress || {})]);
    for (const k of keys) {
      const l = la.progress?.[k];
      const r = ra.progress?.[k];
      if (l && !r) progress[k] = l;
      else if (r && !l) progress[k] = r;
      else {
        const newest = (l._ts || 0) >= (r._ts || 0) ? l : r;
        progress[k] = {
          ...newest,
          bestPct: Math.max(l.bestPct || 0, r.bestPct || 0),
          runs: Math.max(l.runs || 0, r.runs || 0),
        };
      }
    }
    return { progress };
  }

  function mergePayloads(local, remote) {
    const lTs = local?.updatedAt || "";
    const rTs = remote?.updatedAt || "";
    const preferLocal = lTs >= rTs;
    return {
      version: 3,
      updatedAt: new Date().toISOString(),
      tracker: mergeTracker(local?.tracker, remote?.tracker, preferLocal),
      quiz: mergeQuiz(local?.quiz, remote?.quiz, preferLocal),
      activities: mergeActivities(local?.activities, remote?.activities),
    };
  }

  function applyLocalPayload(payload) {
    if (!payload || typeof payload !== "object") return;
    if (payload.tracker && typeof payload.tracker === "object") {
      localStorage.setItem(TRACKER_KEY, JSON.stringify(payload.tracker));
    }
    if (payload.quiz && typeof payload.quiz === "object") {
      localStorage.setItem(QUIZ_KEY, JSON.stringify(payload.quiz));
    }
    if (payload.activities && typeof payload.activities === "object") {
      localStorage.setItem(ACTIVITIES_KEY, JSON.stringify(payload.activities));
    }
    cfg.lastLocalChangeAt = payload.updatedAt || new Date().toISOString();
    cfg.lastSyncAt = new Date().toISOString();
    saveCfg();
    hooks.onRemoteApplied();
  }

  async function ghRequest(url, options = {}) {
    const res = await fetch(url, {
      ...options,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        if (j.message) detail = j.message;
      } catch {
        // ignore
      }
      throw new Error(detail);
    }
    return res.json();
  }

  async function createGistAndPush() {
    if (!cfg.token) throw new Error("Introduce primero tu token de GitHub con permiso 'gist'.");
    isBusy = true;
    setStatus("busy", "Creando Gist privado...");
    try {
      const payload = readLocalPayload();
      payload.updatedAt = new Date().toISOString();
      const created = await ghRequest("https://api.github.com/gists", {
        method: "POST",
        body: JSON.stringify({
          description: "DAW2 Tracker de Clases & Tests (Sync privado)",
          public: false,
          files: {
            [GIST_FILENAME]: { content: JSON.stringify(payload) },
          },
        }),
      });
      cfg.gistId = created.id;
      cfg.lastLocalChangeAt = payload.updatedAt;
      cfg.lastSyncAt = new Date().toISOString();
      isBusy = false;
      saveCfg();
      renderSyncModalState();
      hooks.showToast("✓ Gist privado creado y progreso subido");
      return created.id;
    } catch (err) {
      isBusy = false;
      setStatus("err", `Error Sync: ${err.message}`);
      throw err;
    }
  }

  async function fetchRemotePayload() {
    const gist = await ghRequest(`https://api.github.com/gists/${encodeURIComponent(cfg.gistId)}`, {
      method: "GET",
      cache: "no-store",
    });
    const file = gist.files?.[GIST_FILENAME];
    if (!file) throw new Error(`No se encontró ${GIST_FILENAME} en ese Gist.`);
    let content = file.content;
    if (file.truncated && file.raw_url) {
      const r = await fetch(file.raw_url, { cache: "no-store" });
      content = await r.text();
    }
    return JSON.parse(content);
  }

  async function patchRemotePayload(payload) {
    await ghRequest(`https://api.github.com/gists/${encodeURIComponent(cfg.gistId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        files: {
          [GIST_FILENAME]: { content: JSON.stringify(payload) },
        },
      }),
    });
  }

  // True 2-way merge sync: fetches remote, merges PC + Android (including ALL exams & mistakes), applies locally & pushes merged state!
  async function syncTwoWay(silent = false) {
    if (!isConfigured() || isBusy) return false;
    isBusy = true;
    setStatus("busy", "Sincronizando PC ↔ Android...");
    try {
      const localBefore = readLocalPayload();
      const remote = await fetchRemotePayload();

      const localHistBefore = localBefore.quiz?.history?.length || 0;
      const merged = mergePayloads(localBefore, remote);
      const mergedHistAfter = merged.quiz?.history?.length || 0;

      const remoteCore = JSON.stringify({ tracker: remote?.tracker, quiz: remote?.quiz, activities: remote?.activities });
      const mergedCore = JSON.stringify({ tracker: merged.tracker, quiz: merged.quiz, activities: merged.activities });
      const localCore = JSON.stringify({ tracker: localBefore.tracker, quiz: localBefore.quiz, activities: localBefore.activities });

      if (mergedCore !== localCore) {
        applyLocalPayload(merged);
      } else {
        cfg.lastSyncAt = new Date().toISOString();
        saveCfg();
      }

      if (mergedCore !== remoteCore) {
        await patchRemotePayload(merged);
      }

      isBusy = false;
      updateSyncButton();
      renderSyncModalState();

      if (!silent) {
        const addedExams = Math.max(0, mergedHistAfter - localHistBefore);
        hooks.showToast(
          addedExams > 0
            ? `☁️ Sincronizado (+${addedExams} ${addedExams === 1 ? "examen recibido" : "exámenes recibidos"})`
            : "☁️ Sincronizado (PC y móvil fusionados)"
        );
      } else if (mergedHistAfter > localHistBefore) {
        const added = mergedHistAfter - localHistBefore;
        hooks.showToast(`☁️ +${added} ${added === 1 ? "examen sincronizado" : "exámenes sincronizados"} desde tu otro dispositivo`);
      }
      return true;
    } catch (err) {
      isBusy = false;
      setStatus("err", `Error Sync: ${err.message}`);
      if (!silent) hooks.showToast(`Error Sync: ${err.message}`);
      return false;
    }
  }

  function notifyLocalChange() {
    cfg.lastLocalChangeAt = new Date().toISOString();
    saveCfg();
    if (!isConfigured() || !cfg.autoSync) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      syncTwoWay(true);
    }, 3000);
  }

  function renderSyncModalState() {
    const tokenEl = document.getElementById("sync-token");
    const gistEl = document.getElementById("sync-gist-id");
    const autoEl = document.getElementById("sync-auto");
    const infoEl = document.getElementById("sync-status-info");
    const copyPairBtn = document.getElementById("btn-sync-copy-pair");
    const pushBtn = document.getElementById("btn-sync-push");
    const pullBtn = document.getElementById("btn-sync-pull");
    const createBtn = document.getElementById("btn-sync-create");

    if (tokenEl) tokenEl.value = cfg.token;
    if (gistEl) gistEl.value = cfg.gistId;
    if (autoEl) autoEl.checked = cfg.autoSync;

    const configured = isConfigured();
    if (copyPairBtn) copyPairBtn.disabled = !configured;
    if (pushBtn) pushBtn.disabled = !configured;
    if (pullBtn) pullBtn.disabled = !configured;
    if (createBtn) createBtn.style.display = configured ? "none" : "";

    if (infoEl) {
      if (configured) {
        const when = cfg.lastSyncAt
          ? new Date(cfg.lastSyncAt).toLocaleString("es-ES")
          : "aún sin sincronizar";
        infoEl.textContent = `✓ Conectado al Gist privado ${cfg.gistId.slice(0, 10)}… · Fusión bidireccional activa · Última: ${when}`;
        infoEl.style.color = "#34d399";
      } else {
        infoEl.textContent = "Sin conectar. Crea un token de GitHub con permiso 'gist' (solo 1 vez) para sincronizar y fusionar PC y Android.";
        infoEl.style.color = "#94a3b8";
      }
    }
  }

  function openSyncModal() {
    renderSyncModalState();
    const pairInp = document.getElementById("sync-pair-input");
    if (pairInp) pairInp.value = "";
    document.getElementById("modal-sync").classList.remove("hidden");
  }

  async function copyToClipboard(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return;
      }
    } catch {
      // fallback
    }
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

  function initEvents() {
    const openBtn = document.getElementById("btn-sync");
    if (openBtn) openBtn.addEventListener("click", openSyncModal);

    // Save token + gistId manually
    const form = document.getElementById("form-sync");
    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        cfg.token = document.getElementById("sync-token").value.trim();
        cfg.gistId = document.getElementById("sync-gist-id").value.trim();
        cfg.autoSync = document.getElementById("sync-auto").checked;
        saveCfg();
        renderSyncModalState();
        if (isConfigured()) {
          await syncTwoWay(false);
        } else {
          hooks.showToast("Token guardado. Pulsa «Crear Gist privado» o pega un Gist ID.");
        }
      });
    }

    // One-click create private gist & push
    const createBtn = document.getElementById("btn-sync-create");
    if (createBtn) {
      createBtn.addEventListener("click", async () => {
        cfg.token = document.getElementById("sync-token").value.trim();
        cfg.autoSync = document.getElementById("sync-auto").checked;
        saveCfg();
        try {
          await createGistAndPush();
        } catch (err) {
          hooks.showToast(`Error creando Gist: ${err.message}`);
        }
      });
    }

    // Both manual buttons use lossless 2-way merge so exams on either device are NEVER lost!
    const pushBtn = document.getElementById("btn-sync-push");
    if (pushBtn) pushBtn.addEventListener("click", () => syncTwoWay(false));

    const pullBtn = document.getElementById("btn-sync-pull");
    if (pullBtn) pullBtn.addEventListener("click", () => syncTwoWay(false));

    // Copy 1-line pairing code for Android
    const copyPairBtn = document.getElementById("btn-sync-copy-pair");
    if (copyPairBtn) {
      copyPairBtn.addEventListener("click", async () => {
        if (!isConfigured()) return;
        const code = PAIR_PREFIX + btoa(JSON.stringify({ t: cfg.token, g: cfg.gistId }));
        await copyToClipboard(code);
        hooks.showToast("📋 Clave de enlace copiada — pégala en tu móvil Android");
      });
    }

    // Apply 1-line pairing code on Android
    const applyPairBtn = document.getElementById("btn-sync-apply-pair");
    if (applyPairBtn) {
      applyPairBtn.addEventListener("click", async () => {
        const raw = document.getElementById("sync-pair-input").value.trim();
        if (!raw.startsWith(PAIR_PREFIX)) {
          hooks.showToast("La clave debe empezar por DAW2SYNC:");
          return;
        }
        try {
          const decoded = JSON.parse(atob(raw.slice(PAIR_PREFIX.length)));
          if (!decoded.t || !decoded.g) throw new Error("inválida");
          cfg.token = decoded.t;
          cfg.gistId = decoded.g;
          cfg.autoSync = true;
          saveCfg();
          renderSyncModalState();
          document.getElementById("sync-pair-input").value = "";
          await syncTwoWay(false);
        } catch {
          hooks.showToast("Clave de enlace no válida");
        }
      });
    }

    const disconnectBtn = document.getElementById("btn-sync-disconnect");
    if (disconnectBtn) {
      disconnectBtn.addEventListener("click", () => {
        if (!confirm("¿Desconectar la sincronización en este dispositivo? (Tus datos locales NO se borran)")) return;
        cfg = { token: "", gistId: "", autoSync: true, lastSyncAt: "", lastLocalChangeAt: cfg.lastLocalChangeAt };
        saveCfg();
        renderSyncModalState();
        hooks.showToast("Sync desconectado en este dispositivo");
      });
    }

    // Auto-sync whenever you return to the app (PC or Android), throttled to 15s
    const onResume = () => {
      if (!isConfigured() || !cfg.autoSync) return;
      if (document.visibilityState && document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastFocusSyncMs < 15000) return;
      lastFocusSyncMs = now;
      syncTwoWay(true);
    };
    document.addEventListener("visibilitychange", onResume);
    window.addEventListener("focus", onResume);
  }

  // Register Service Worker only on HTTP(S) (never on file://) + auto-reload when a new version activates
  function registerPWA() {
    if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
      let reloaded = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (reloaded) return;
        reloaded = true;
        window.location.reload();
      });
      navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" })
        .then((reg) => {
          reg.update().catch(() => {});
        })
        .catch(() => {});
    }
  }

  window.TRACKER_SYNC = {
    init(h) {
      hooks = { ...hooks, ...h };
      initEvents();
      updateSyncButton();
      registerPWA();
      setTimeout(() => {
        if (isConfigured() && cfg.autoSync) syncTwoWay(true);
      }, 400);
    },
    notifyLocalChange,
    syncNow: () => syncTwoWay(false),
    openSyncModal,
    // Exposed for automated verification
    _mergePayloads: mergePayloads,
  };
})();
