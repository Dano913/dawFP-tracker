// Prometeo Auto UI — Avisos contextuales + Modal de configuración + Modal de Actividad en Directo con Vista Previa MD
(() => {
  let ctx = {
    showToast: () => {},
    vaultName: "DAW2",
    getActiveSubject: () => "ALL",
    jumpToAutoVideos: () => {},
    applyAutoToSessions: () => 0,
    countUnappliedAuto: () => 0,
    onBridgeReady: () => {},
  };

  let localBridgeAvailable = false;
  let bridgeBaseUrl = "";
  let bridgePromise = null;
  let runningNow = false;
  let remoteActiveJob = null;
  let pillDismissedJobId = "";
  let pillTimerId = null;

  // Live Activity Modal State
  let actState = {
    open: false,
    title: "",
    subtitle: "",
    isRedact: false,
    status: "idle", // running | ok | error
    step: "",       // drive | pdfs | gemini | saved
    completedSteps: new Set(),
    model: "",
    pdfUnits: [],
    unit: "",
    reason: "",
    topic: "",
    driveChars: 0,
    mdText: "",
    mdMode: "preview", // preview | raw
    logLines: [],
    savedDocPath: "",
    savedFileName: "",
    needsReloadOnClose: false,
    startedAt: 0,
    timerId: null,
    renderScheduled: false,
  };

  function getAutoData() {
    return window.TRACKER_AUTOTRANSCRIBE || {
      generatedAt: null,
      lastRunAt: null,
      lastScanAt: null,
      lastError: null,
      campusFilter: "Caja Mágica",
      geminiConfigured: false,
      ntfyConfigured: false,
      subjects: {},
      items: [],
      ignoredCount: 0,
      upcoming: [],
    };
  }

  function fmtDateTime(iso) {
    if (!iso) return "Nunca";
    try {
      return new Date(iso).toLocaleString("es-ES", {
        day: "2-digit", month: "2-digit",
        hour: "2-digit", minute: "2-digit",
      });
    } catch {
      return iso;
    }
  }

  function obsidianOpenUrl(relPath) {
    const vault = encodeURIComponent(ctx.vaultName || "DAW2");
    const clean = String(relPath || "").replace(/\.md$/i, "");
    return `obsidian://open?vault=${vault}&file=${encodeURIComponent(clean)}`;
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // Lightweight, safe real-time Markdown renderer for the live builder preview
  function renderMarkdownLive(md, isStreaming) {
    if (!md) {
      return `<div class="act-md-empty">Esperando los primeros párrafos de Gemini…</div>`;
    }
    const lines = md.replace(/\r/g, "").split("\n");
    const out = [];
    let inCode = false;
    let codeLang = "";
    let codeLines = [];
    let inList = false;
    let inTable = false;
    let tableRows = [];

    const fmtInline = (raw) => {
      let s = escapeHtml(raw);
      s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
      s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
      s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<span class="md-link">$1</span>');
      return s;
    };

    const flushList = () => {
      if (inList) { out.push("</ul>"); inList = false; }
    };
    const flushTable = () => {
      if (!inTable) return;
      inTable = false;
      if (tableRows.length >= 2) {
        const header = tableRows[0];
        const bodyRows = tableRows.slice(2);
        const ths = header.map((c) => `<th>${fmtInline(c)}</th>`).join("");
        const trs = bodyRows
          .map((row) => `<tr>${row.map((c) => `<td>${fmtInline(c)}</td>`).join("")}</tr>`)
          .join("");
        out.push(`<div class="md-table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`);
      }
      tableRows = [];
    };

    for (const line of lines) {
      const trimmed = line.trim();

      if (trimmed.startsWith("```")) {
        flushList();
        flushTable();
        if (!inCode) {
          inCode = true;
          codeLang = trimmed.slice(3).trim();
          codeLines = [];
        } else {
          out.push(`<pre class="md-code"><code data-lang="${escapeHtml(codeLang)}">${escapeHtml(codeLines.join("\n"))}</code></pre>`);
          inCode = false;
          codeLang = "";
          codeLines = [];
        }
        continue;
      }
      if (inCode) {
        codeLines.push(line);
        continue;
      }

      if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
        flushList();
        inTable = true;
        const cells = trimmed.slice(1, -1).split("|").map((c) => c.trim());
        tableRows.push(cells);
        continue;
      } else {
        flushTable();
      }

      if (!trimmed) {
        flushList();
        continue;
      }
      if (/^---+$/.test(trimmed)) {
        flushList();
        out.push("<hr />");
        continue;
      }
      const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        flushList();
        const lvl = hMatch[1].length;
        out.push(`<h${lvl}>${fmtInline(hMatch[2])}</h${lvl}>`);
        continue;
      }
      if (trimmed.startsWith(">")) {
        flushList();
        out.push(`<blockquote>${fmtInline(trimmed.replace(/^>\s?/, ""))}</blockquote>`);
        continue;
      }
      const liMatch = trimmed.match(/^[-*+]\s+(.+)$/) || trimmed.match(/^\d+\.\s+(.+)$/);
      if (liMatch) {
        if (!inList) { out.push("<ul>"); inList = true; }
        out.push(`<li>${fmtInline(liMatch[1])}</li>`);
        continue;
      }
      flushList();
      out.push(`<p>${fmtInline(trimmed)}</p>`);
    }

    flushList();
    flushTable();
    if (inCode) {
      out.push(`<pre class="md-code"><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
    }
    if (isStreaming) {
      out.push('<span class="act-typing-cursor" aria-hidden="true"></span>');
    }
    return `<div class="act-md-preview">${out.join("")}</div>`;
  }

  const REMOTE_BRIDGE_KEY = "daw2_remote_bridge_url";

  function getSavedRemoteBridge() {
    try {
      return (localStorage.getItem(REMOTE_BRIDGE_KEY) || "").trim().replace(/\/+$/, "");
    } catch {
      return "";
    }
  }

  function setSavedRemoteBridge(url) {
    const clean = String(url || "").trim().replace(/\/+$/, "");
    try {
      if (clean) localStorage.setItem(REMOTE_BRIDGE_KEY, clean);
      else localStorage.removeItem(REMOTE_BRIDGE_KEY);
    } catch {}
    bridgePromise = null;
    localBridgeAvailable = false;
    bridgeBaseUrl = "";
  }

  async function probeLocalBridge(force = false) {
    if (force) bridgePromise = null;
    if (bridgePromise) return bridgePromise;
    bridgePromise = (async () => {
      const host = window.location.hostname;
      const savedRemote = getSavedRemoteBridge();
      const candidates = [];
      if (host === "127.0.0.1" || host === "localhost" || /\.ts\.net$/i.test(host)) {
        candidates.push("");
      }
      if (savedRemote && !candidates.includes(savedRemote)) {
        candidates.push(savedRemote);
      }
      if (host !== "127.0.0.1" && host !== "localhost") {
        candidates.push("http://127.0.0.1:4173");
      }
      for (const base of candidates) {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 2200);
          const r = await fetch(`${base}/api/auto-status`, {
            cache: "no-store",
            signal: ctrl.signal,
          });
          clearTimeout(timer);
          if (!r.ok) continue;
          const d = await r.json();
          if (d && d.localBridge) {
            localBridgeAvailable = true;
            bridgeBaseUrl = base;
            syncConfigIntoMemory(d);
            if (d.activeJob) {
              remoteActiveJob = d.activeJob;
              if (d.activeJob.status === "running" && !runningNow) {
                updateFloatingConsolePill();
              }
            }
            return true;
          }
        } catch {
          // try next candidate
        }
      }
      localBridgeAvailable = false;
      bridgeBaseUrl = "";
      return false;
    })();
    return bridgePromise;
  }

  function syncConfigIntoMemory(st) {
    if (st?.liveStatus && typeof st.liveStatus === "object") {
      window.TRACKER_AUTOTRANSCRIBE = st.liveStatus;
    }
    if (st?.liveFiles && typeof st.liveFiles === "object") {
      window.TRACKER_FILES = st.liveFiles;
    }
    const data = getAutoData();
    if (st?.config?.subjects && data.subjects) {
      for (const [k, cfg] of Object.entries(st.config.subjects)) {
        if (data.subjects[k]) {
          data.subjects[k].promotionId = cfg.promotionId || "";
          data.subjects[k].rawEnabled = Boolean(cfg.enabled);
          data.subjects[k].enabled = Boolean(cfg.enabled && cfg.promotionId);
        }
      }
    }
    if (st?.config?.audio) {
      data.audio = st.config.audio;
    }
  }

  async function saveSubjectConfig(subjKey, enabled, promotionId) {
    await probeLocalBridge();
    if (!localBridgeAvailable) {
      ctx.showToast("ℹ Abre http://127.0.0.1:4173 para guardar configuración local");
      return;
    }
    try {
      const resp = await fetch(`${bridgeBaseUrl}/api/auto-config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: subjKey, enabled, promotionId }),
      });
      const res = await resp.json();
      if (!res.ok) throw new Error(res.error || "Error guardando configuración");
      const data = getAutoData();
      if (data.subjects && data.subjects[subjKey]) {
        data.subjects[subjKey].promotionId = res.config.promotionId || "";
        data.subjects[subjKey].rawEnabled = Boolean(res.config.enabled);
        data.subjects[subjKey].enabled = Boolean(res.config.enabled && res.config.promotionId);
      }
      ctx.showToast(`✓ Guardado: ${data.subjects?.[subjKey]?.name || subjKey}`);
      render();
    } catch (err) {
      ctx.showToast(`✗ ${err.message}`);
    }
  }

  // ---------- Live Activity Modal Controller ----------

  let actEventsBound = false;
  function bindActivityModalEvents() {
    if (actEventsBound) return;
    actEventsBound = true;

    const closeModal = () => {
      actState.open = false;
      const m = document.getElementById("modal-activity");
      if (m) m.classList.add("hidden");
      updateFloatingConsolePill();
      if (actState.needsReloadOnClose && !runningNow) {
        window.location.reload();
      }
    };

    document.getElementById("act-x-btn")?.addEventListener("click", closeModal);
    document.getElementById("act-close-btn")?.addEventListener("click", closeModal);

    document.getElementById("act-md-mode")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-mdmode]");
      if (!btn) return;
      actState.mdMode = btn.dataset.mdmode;
      renderActivityModal();
    });

    document.getElementById("act-copy-md")?.addEventListener("click", () => {
      if (!actState.mdText) return;
      navigator.clipboard?.writeText(actState.mdText).catch(() => {});
      ctx.showToast("✓ Markdown copiado al portapapeles");
    });

    document.getElementById("act-play-audio")?.addEventListener("click", () => {
      if (!actState.audioPath) return;
      openAudioPlayer(actState.audioPath, actState.audioPath.split("/").pop());
    });
  }

  function formatElapsed(startedAt) {
    if (!startedAt) return "00:00";
    const sec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
  }

  function updateActivityTimer() {
    const el = document.getElementById("act-timer");
    if (el && actState.startedAt) {
      el.textContent = formatElapsed(actState.startedAt);
    }
    const pillClock = document.getElementById("fcp-clock");
    if (pillClock) {
      const st = runningNow ? actState.startedAt : remoteActiveJob?.startedAt;
      if (st) pillClock.textContent = formatElapsed(st);
    }
  }

  function reopenOrAttachConsole() {
    bindActivityModalEvents();
    if (actState.status !== "idle" && (runningNow || actState.logLines.length > 0 || actState.mdText)) {
      actState.open = true;
      document.getElementById("modal-activity")?.classList.remove("hidden");
      renderActivityModal();
      updateFloatingConsolePill();
      return;
    }
    if (remoteActiveJob) {
      attachToActiveJob();
    }
  }

  function updateFloatingConsolePill() {
    const isRunningAny = runningNow || remoteActiveJob?.status === "running";
    const jobId = actState.jobId || remoteActiveJob?.id || (actState.startedAt ? String(actState.startedAt) : "");
    const hasFinishedLocal = !runningNow && (actState.status === "ok" || actState.status === "error");
    const hasFinishedRemote = !runningNow && remoteActiveJob && (remoteActiveJob.status === "ok" || remoteActiveJob.status === "error");
    const shouldShow =
      !actState.open &&
      (isRunningAny || ((hasFinishedLocal || hasFinishedRemote) && pillDismissedJobId !== jobId));

    let pill = document.getElementById("floating-console-pill");
    if (!shouldShow) {
      if (pill) pill.remove();
      if (pillTimerId) { clearInterval(pillTimerId); pillTimerId = null; }
      return;
    }

    if (!pill) {
      pill = document.createElement("div");
      pill.id = "floating-console-pill";
      pill.className = "floating-console-pill";
      document.body.appendChild(pill);
    }

    const titleTxt = (runningNow ? actState.title : remoteActiveJob?.title || actState.title || "Consola").replace(/^[^\wÁÉÍÓÚáéíóúÑñ]+/, "").slice(0, 34);
    const statusNow = isRunningAny ? "running" : (hasFinishedLocal ? actState.status : remoteActiveJob?.status || "ok");
    pill.className = `floating-console-pill is-${statusNow}`;

    const startedAt = runningNow ? actState.startedAt : (remoteActiveJob?.startedAt || actState.startedAt);
    pill.innerHTML = `
      <button type="button" class="fcp-main" id="fcp-open-btn" title="Abrir consola en directo">
        <span class="fcp-dot"></span>
        <span class="fcp-label">${
          isRunningAny
            ? `📟 ${escapeHtml(titleTxt || "Proceso en curso")}`
            : statusNow === "ok"
            ? `✅ Consola · ${escapeHtml(titleTxt || "Listo")}`
            : `❌ Consola · Error`
        }</span>
        ${isRunningAny && startedAt ? `<span class="fcp-clock" id="fcp-clock">${formatElapsed(startedAt)}</span>` : ""}
        <span class="fcp-cta">Abrir ↗</span>
      </button>
      ${isRunningAny ? "" : `<button type="button" class="fcp-dismiss" id="fcp-dismiss-btn" title="Ocultar botón">×</button>`}
    `;

    pill.querySelector("#fcp-open-btn")?.addEventListener("click", () => reopenOrAttachConsole());
    pill.querySelector("#fcp-dismiss-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      pillDismissedJobId = jobId;
      updateFloatingConsolePill();
    });

    if (isRunningAny && !pillTimerId) {
      pillTimerId = setInterval(updateActivityTimer, 1000);
    } else if (!isRunningAny && pillTimerId) {
      clearInterval(pillTimerId);
      pillTimerId = null;
    }
  }

  function scheduleActivityRender() {
    if (actState.renderScheduled) return;
    actState.renderScheduled = true;
    requestAnimationFrame(() => {
      actState.renderScheduled = false;
      renderActivityModal();
    });
  }

  function renderActivityModal() {
    const modal = document.getElementById("modal-activity");
    if (!modal || !actState.open) return;

    document.getElementById("act-title").textContent = actState.title || "Proceso en marcha";
    document.getElementById("act-subtitle").textContent = actState.subtitle || "";

    const stEl = document.getElementById("act-status");
    stEl.className =
      "act-status-pill " +
      (actState.status === "ok" ? "is-ok" : actState.status === "error" ? "is-err" : "is-running");
    stEl.textContent =
      actState.status === "ok" ? "✅ Completado" : actState.status === "error" ? "❌ Error" : "⏳ En curso";

    // Stepper
    const stepper = document.getElementById("act-stepper");
    stepper.classList.toggle("hidden", !actState.isRedact);
    if (actState.isRedact) {
      const order = ["drive", "pdfs", "gemini", "saved", "audio"];
      const activeIdx = order.indexOf(actState.step);
      stepper.querySelectorAll(".act-step").forEach((el) => {
        const k = el.dataset.step;
        const idx = order.indexOf(k);
        const isDone = actState.completedSteps.has(k) || (actState.status === "ok" && idx <= activeIdx);
        const isActive = !isDone && actState.step === k && actState.status === "running";
        el.classList.toggle("is-done", isDone);
        el.classList.toggle("is-active", isActive);
        const num = el.querySelector(".step-num");
        if (num) num.textContent = isDone ? "✓" : String(idx + 1);
      });
    }

    // Meta badges
    const metaEl = document.getElementById("act-meta");
    const chips = [];
    if (actState.driveChars > 0) chips.push(`<span class="act-chip">🎙 ${(actState.driveChars / 1000).toFixed(1)}k chars Drive</span>`);
    if (actState.pdfUnits.length) chips.push(`<span class="act-chip">📚 PDFs: ${escapeHtml(actState.pdfUnits.join(", "))}</span>`);
    if (actState.model) chips.push(`<span class="act-chip">🤖 ${escapeHtml(actState.model)}</span>`);
    if (actState.unit) chips.push(`<span class="act-chip is-accent">🎯 Unidad ${escapeHtml(actState.unit)}</span>`);
    if (actState.savedFileName) chips.push(`<span class="act-chip is-ok">📄 ${escapeHtml(actState.savedFileName)}</span>`);
    if (actState.audioPath) {
      const sec = Number(actState.audioDurationSec) || 0;
      const dur = sec > 0 ? ` (${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")})` : "";
      chips.push(`<span class="act-chip is-ok">🎧 ${escapeHtml(actState.audioPath.split("/").pop())}${dur}</span>`);
    } else if (actState.audioPct > 0 && actState.status === "running") {
      chips.push(`<span class="act-chip is-accent">🔊 Audio ${actState.audioPct}%</span>`);
    }
    metaEl.classList.toggle("hidden", chips.length === 0);
    metaEl.innerHTML = chips.join("");

    // Classification reason banner
    const reasonEl = document.getElementById("act-reason");
    if (actState.reason) {
      reasonEl.classList.remove("hidden");
      reasonEl.innerHTML = `<strong>Cotejo con PDFs:</strong> ${escapeHtml(actState.reason)}`;
    } else {
      reasonEl.classList.add("hidden");
    }

    // Markdown live canvas
    const mdSec = document.getElementById("act-md-section");
    const showMd = actState.isRedact || Boolean(actState.mdText);
    mdSec.classList.toggle("hidden", !showMd);
    if (showMd) {
      const words = actState.mdText.trim() ? actState.mdText.trim().split(/\s+/).length : 0;
      document.getElementById("act-md-counter").textContent = `${words} palabras · ${actState.mdText.length} chars`;
      document.getElementById("act-md-label").textContent = actState.savedFileName
        ? `Documento generado · ${actState.savedFileName}`
        : actState.topic
        ? `Construyendo · ${actState.topic}`
        : "Documento Markdown en construcción";

      document.querySelectorAll("#act-md-mode .mini-seg").forEach((b) => {
        b.classList.toggle("active", b.dataset.mdmode === actState.mdMode);
      });

      const canvas = document.getElementById("act-md-canvas");
      const nearBottom = canvas.scrollHeight - canvas.scrollTop - canvas.clientHeight < 90;
      const isStreaming = actState.status === "running" && actState.step === "gemini";

      if (actState.mdMode === "raw") {
        canvas.innerHTML = `<pre class="act-md-raw">${escapeHtml(actState.mdText || "Esperando respuesta de Gemini…")}${isStreaming ? '<span class="act-typing-cursor"></span>' : ""}</pre>`;
      } else {
        canvas.innerHTML = renderMarkdownLive(actState.mdText, isStreaming);
      }
      if (nearBottom) {
        canvas.scrollTop = canvas.scrollHeight;
      }
    }

    // Live console log
    const logPre = document.getElementById("act-log-pre");
    const logNearBottom = logPre.scrollHeight - logPre.scrollTop - logPre.clientHeight < 60;
    logPre.textContent = actState.logLines.join("\n") || "Iniciando proceso...";
    if (logNearBottom) logPre.scrollTop = logPre.scrollHeight;

    // Footer
    const savedPill = document.getElementById("act-saved-pill");
    const obsBtn = document.getElementById("act-open-obsidian");
    const playBtn = document.getElementById("act-play-audio");
    const closeBtn = document.getElementById("act-close-btn");

    if (playBtn) {
      playBtn.classList.toggle("hidden", !actState.audioPath);
    }

    if (actState.savedDocPath) {
      savedPill.textContent = actState.audioPath
        ? `✅ Apunte + 🎧 audio guardados`
        : `✅ Guardado en ${actState.savedDocPath}`;
      obsBtn.href = obsidianOpenUrl(actState.savedDocPath);
      obsBtn.classList.remove("hidden");
    } else if (actState.audioPath) {
      savedPill.textContent = `🎧 Audio listo en ${actState.audioPath}`;
      obsBtn.classList.add("hidden");
    } else {
      savedPill.textContent =
        actState.status === "running"
          ? "Trabajando en tu PC local..."
          : actState.status === "ok"
          ? "Proceso finalizado correctamente."
          : "Revisa el registro de ejecución.";
      obsBtn.classList.add("hidden");
    }

    closeBtn.textContent =
      actState.status === "running"
        ? "Minimizar"
        : actState.needsReloadOnClose
        ? "Cerrar y actualizar"
        : "Cerrar";
  }

  async function consumeSseResponse(resp, actionHint, logWrap) {
    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buf = "";
    let finalOk = false;
    let action = actionHint || "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop() || "";

      for (const chunk of parts) {
        const dataLine = chunk.split("\n").find((l) => l.startsWith("data:"));
        if (!dataLine) continue;
        let evt;
        try {
          evt = JSON.parse(dataLine.slice(5).trim());
        } catch {
          continue;
        }

        if (evt.type === "job_meta") {
          if (evt.id) actState.jobId = evt.id;
          if (evt.action) action = evt.action;
          if (evt.title && !actState.title) actState.title = evt.title;
          if (typeof evt.isRedact === "boolean") {
            actState.isRedact = evt.isRedact;
            if (logWrap && !evt.isRedact) logWrap.open = true;
          }
          if (evt.startedAt) actState.startedAt = evt.startedAt;
          remoteActiveJob = {
            id: evt.id,
            action: evt.action,
            title: actState.title || evt.title,
            isRedact: actState.isRedact,
            status: evt.status || "running",
            startedAt: actState.startedAt,
          };
          scheduleActivityRender();
        } else if (evt.type === "batch_item") {
          actState.step = "drive";
          actState.completedSteps = new Set();
          actState.mdText = "";
          actState.reason = "";
          actState.unit = "";
          actState.savedDocPath = "";
          actState.savedFileName = "";
          actState.audioPath = "";
          actState.audioDurationSec = 0;
          actState.audioPct = 0;
          actState.driveChars = 0;
          actState.title = `⛓ [${evt.index}/${evt.total}] ${evt.label || "Clase"}`;
          actState.subtitle = `Procesando clase ${evt.index} de ${evt.total} (transcripción + audio)...`;
          if (remoteActiveJob) remoteActiveJob.title = actState.title;
          scheduleActivityRender();
          updateFloatingConsolePill();
        } else if (evt.type === "stage") {
          if (actState.step && actState.step !== evt.step) {
            actState.completedSteps.add(actState.step);
          }
          actState.step = evt.step || actState.step;
          if (evt.model) actState.model = evt.model;
          if (evt.label) actState.subtitle = evt.label;
          if (evt.step === "audio" && logWrap) {
            logWrap.open = true;
          }
          scheduleActivityRender();
        } else if (evt.type === "audio_progress") {
          if (typeof evt.pct === "number") actState.audioPct = evt.pct;
          if (evt.label) actState.subtitle = evt.label;
          if (logWrap) logWrap.open = true;
          scheduleActivityRender();
        } else if (evt.type === "drive_done") {
          actState.driveChars = evt.chars || 0;
          actState.completedSteps.add("drive");
          scheduleActivityRender();
        } else if (evt.type === "pdfs_ready") {
          actState.pdfUnits = evt.units || [];
          actState.completedSteps.add("drive");
          actState.completedSteps.add("pdfs");
          scheduleActivityRender();
        } else if (evt.type === "meta") {
          if (evt.unit) actState.unit = evt.unit;
          if (evt.reason) actState.reason = evt.reason;
          if (evt.topic) actState.topic = evt.topic;
          scheduleActivityRender();
        } else if (evt.type === "md_chunk") {
          actState.mdText += evt.text || "";
          scheduleActivityRender();
        } else if (evt.type === "saved") {
          actState.completedSteps.add("drive");
          actState.completedSteps.add("pdfs");
          actState.completedSteps.add("gemini");
          actState.completedSteps.add("saved");
          actState.step = "saved";
          actState.savedDocPath = evt.docPath || "";
          actState.savedFileName = evt.fileName || "";
          if (evt.unit) actState.unit = evt.unit;
          if (evt.finalMd) actState.mdText = evt.finalMd;
          actState.subtitle = `Apunte guardado en ${evt.docPath}`;
          actState.needsReloadOnClose = true;
          scheduleActivityRender();
        } else if (evt.type === "audio_ready") {
          const sec = Number(evt.durationSec) || 0;
          const durTxt = sec > 0 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}` : "listo";
          actState.completedSteps.add("audio");
          actState.audioPath = evt.audioPath || "";
          actState.audioDurationSec = sec;
          actState.audioPct = 100;
          actState.subtitle = `🎧 Audio listo (${durTxt}) · ${evt.audioPath || ""}`;
          actState.needsReloadOnClose = true;
          scheduleActivityRender();
        } else if (evt.type === "log" || evt.type === "err") {
          actState.logLines.push(evt.line || "");
          if (!actState.isRedact && evt.line) {
            actState.subtitle = evt.line.trim().slice(0, 90);
          }
          scheduleActivityRender();
        } else if (evt.type === "done") {
          finalOk = Boolean(evt.ok);
          actState.status = finalOk ? "ok" : "error";
          if (remoteActiveJob) remoteActiveJob.status = actState.status;
          if (!finalOk && logWrap) logWrap.open = true;
          if (finalOk) {
            if (action === "watch") {
              const fullLog = actState.logLines.join("\n");
              const mNew = fullLog.match(/(\d+)\s+nueva\(s\)\s+detectada\(s\)/);
              const nNew = mNew ? Number(mNew[1]) : 0;
              actState.subtitle =
                nNew > 0
                  ? `¡${nNew} vídeo(s) nuevo(s) detectado(s) en Prometeo!`
                  : "Todo al día — no hay vídeos nuevos en Prometeo.";
              actState.needsReloadOnClose = nNew > 0 || fullLog.includes("Reconciliado");
            } else if (action === "discover") {
              actState.subtitle = "Asignaturas de Curso 2 detectadas y guardadas.";
              actState.needsReloadOnClose = true;
            } else if (action === "pdfs") {
              actState.subtitle = "Descarga de PDFs oficiales completada.";
              actState.needsReloadOnClose = true;
            } else if (!actState.savedDocPath && !actState.audioPath) {
              actState.subtitle = "Proceso completado.";
              actState.needsReloadOnClose = true;
            }
          } else {
            actState.subtitle = "El proceso terminó con un error — revisa el registro abajo.";
          }
          renderActivityModal();
          updateFloatingConsolePill();
        }
      }
    }

    if (actState.status === "running") {
      actState.status = finalOk ? "ok" : "error";
    }
    return finalOk;
  }

  async function attachToActiveJob() {
    await probeLocalBridge(true);
    if (!localBridgeAvailable) {
      ctx.showToast("No se pudo conectar al motor local.");
      return false;
    }
    if (runningNow) {
      actState.open = true;
      document.getElementById("modal-activity")?.classList.remove("hidden");
      renderActivityModal();
      updateFloatingConsolePill();
      return true;
    }

    bindActivityModalEvents();
    const isRunningRemote = remoteActiveJob?.status === "running";
    if (isRunningRemote) runningNow = true;

    document.getElementById("modal-prometeo")?.classList.add("hidden");
    clearInterval(actState.timerId);
    const isRedact = Boolean(remoteActiveJob?.isRedact);
    actState = {
      open: true,
      jobId: remoteActiveJob?.id || "",
      title: remoteActiveJob?.title || "Consola en directo",
      subtitle: isRunningRemote ? "Reconectando a la consola en curso..." : "Cargando registro del último proceso...",
      isRedact,
      status: isRunningRemote ? "running" : (remoteActiveJob?.status || "ok"),
      step: isRedact ? "drive" : "",
      completedSteps: new Set(),
      model: "",
      pdfUnits: [],
      unit: "",
      reason: "",
      topic: "",
      driveChars: 0,
      mdText: "",
      mdMode: "preview",
      logLines: [],
      savedDocPath: "",
      savedFileName: "",
      audioPath: "",
      audioDurationSec: 0,
      audioPct: 0,
      needsReloadOnClose: false,
      startedAt: remoteActiveJob?.startedAt || Date.now(),
      timerId: isRunningRemote ? setInterval(updateActivityTimer, 500) : null,
      renderScheduled: false,
    };

    const logWrap = document.getElementById("act-log-wrap");
    if (logWrap) logWrap.open = true;

    document.getElementById("modal-activity")?.classList.remove("hidden");
    updateActivityTimer();
    renderActivityModal();
    updateFloatingConsolePill();

    try {
      const resp = await fetch(`${bridgeBaseUrl}/api/auto-stream-attach`, { cache: "no-store" });
      if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
      return await consumeSseResponse(resp, remoteActiveJob?.action || "", logWrap);
    } catch (err) {
      actState.status = "error";
      actState.subtitle = `No se pudo reconectar: ${err.message}`;
      return false;
    } finally {
      clearInterval(actState.timerId);
      runningNow = false;
      renderActivityModal();
      updateFloatingConsolePill();
      render();
    }
  }

  async function runStreamingAction(action, bodyObj, title, isRedact = false) {
    await probeLocalBridge(true);
    if (!localBridgeAvailable) {
      ctx.showToast("ℹ Abre http://127.0.0.1:4173 para ejecutar con 1 clic");
      return false;
    }
    if (runningNow || remoteActiveJob?.status === "running") {
      ctx.showToast("⏳ Ya hay una tarea en ejecución — abriendo su consola...");
      reopenOrAttachConsole();
      return false;
    }

    bindActivityModalEvents();
    runningNow = true;
    pillDismissedJobId = "";

    // Close Prometeo config modal so the Live Activity Modal takes full focus cleanly
    document.getElementById("modal-prometeo")?.classList.add("hidden");

    // Reset state
    clearInterval(actState.timerId);
    actState = {
      open: true,
      jobId: "",
      title,
      subtitle: "Iniciando proceso en el motor local...",
      isRedact,
      status: "running",
      step: isRedact ? "drive" : "",
      completedSteps: new Set(),
      model: "",
      pdfUnits: [],
      unit: "",
      reason: "",
      topic: "",
      driveChars: 0,
      mdText: "",
      mdMode: "preview",
      logLines: [],
      savedDocPath: "",
      savedFileName: "",
      audioPath: "",
      audioDurationSec: 0,
      audioPct: 0,
      needsReloadOnClose: false,
      startedAt: Date.now(),
      timerId: setInterval(updateActivityTimer, 500),
      renderScheduled: false,
    };

    // Collapse console log during redaction so the live Markdown builder takes center stage
    const logWrap = document.getElementById("act-log-wrap");
    if (logWrap) logWrap.open = !isRedact;

    document.getElementById("modal-activity")?.classList.remove("hidden");
    updateActivityTimer();
    renderActivityModal();
    updateFloatingConsolePill();
    render();

    try {
      const resp = await fetch(`${bridgeBaseUrl}/api/auto-stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, title, ...(bodyObj || {}) }),
      });

      if (!resp.ok || !resp.body) {
        const errJson = await resp.json().catch(() => ({}));
        throw new Error(errJson.error || `HTTP ${resp.status}`);
      }

      return await consumeSseResponse(resp, action, logWrap);
    } catch (err) {
      actState.status = "error";
      actState.subtitle = `Error de conexión: ${err.message}`;
      actState.logLines.push(`✗ ${err.message}`);
      if (logWrap) logWrap.open = true;
      return false;
    } finally {
      clearInterval(actState.timerId);
      runningNow = false;
      renderActivityModal();
      updateFloatingConsolePill();
      render();
    }
  }

  async function triggerBatch(subjKey = "ALL", label = "") {
    const title =
      subjKey === "ALL"
        ? `⛓ Transcribir + Audio en cadena${label ? ` (${label})` : ""}`
        : `⛓ ${label || subjKey} · Transcribir + Audio en cadena`;
    return runStreamingAction("batch", { subject: subjKey }, title, true);
  }

  async function transcribeSingleClass(fileId, label = "") {
    return runStreamingAction(
      "transcribe-one",
      { fileId },
      `✍ Redactando ${label || "clase"}`,
      true
    );
  }

  async function triggerWatch(subjectKey = "ALL") {
    const data = getAutoData();
    const sLabel = subjectKey === "ALL" ? "todas las activas" : data.subjects?.[subjectKey]?.name || subjectKey;
    return runStreamingAction("watch", { subject: subjectKey }, `🔍 Buscando vídeos (${sLabel})`, false);
  }

  async function triggerPdfs(subjectKey = "ALL") {
    const data = getAutoData();
    const sLabel = subjectKey === "ALL" ? "todas las asignaturas" : data.subjects?.[subjectKey]?.name || subjectKey;
    return runStreamingAction("pdfs", { subject: subjectKey }, `📥 Descargando PDFs (${sLabel})`, false);
  }

  async function triggerRun(subjectKey = "ALL") {
    const data = getAutoData();
    const sLabel = subjectKey === "ALL" ? "todas las activas" : data.subjects?.[subjectKey]?.name || subjectKey;
    return runStreamingAction("run", { subject: subjectKey }, `▶ Transcribiendo y redactando (${sLabel})`, true);
  }

  async function triggerDiscover() {
    return runStreamingAction("discover", {}, "🧭 Detectando asignaturas en Prometeo", false);
  }

  async function triggerTestNotify() {
    await probeLocalBridge();
    if (!localBridgeAvailable) {
      ctx.showToast("ℹ Abre http://127.0.0.1:4173 para probar avisos");
      return;
    }
    try {
      const r = await fetch(`${bridgeBaseUrl}/api/auto-test-notify`, { method: "POST" });
      const d = await r.json();
      ctx.showToast(d.ok ? "🔔 Notificación de prueba enviada" : "✗ Error enviando aviso");
    } catch (err) {
      ctx.showToast(`✗ ${err.message}`);
    }
  }

  async function markAlreadyDone(payload, label) {
    await probeLocalBridge();
    if (!localBridgeAvailable) {
      ctx.showToast("ℹ Abre http://127.0.0.1:4173 para marcar clases");
      return false;
    }
    try {
      const resp = await fetch(`${bridgeBaseUrl}/api/auto-mark-done`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload || {}),
      });
      const res = await resp.json();
      if (!res.ok) throw new Error(res.error || "Error");
      ctx.showToast(`✓ ${label || `${res.marked} clase(s) marcada(s) como ya redactadas`}`);
      setTimeout(() => window.location.reload(), 600);
      return true;
    } catch (err) {
      ctx.showToast(`✗ ${err.message}`);
      return false;
    }
  }

  function updateGlobalBadges(actionableCount) {
    const setBadge = (id, text, show) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      el.classList.toggle("hidden", !show);
    };

    setBadge("nav-study-badge", `${actionableCount}`, actionableCount > 0);
    setBadge("mnav-study-badge", `${actionableCount}`, actionableCount > 0);
    setBadge("prometeo-nav-badge", `${actionableCount}`, actionableCount > 0);
    setBadge("status-auto-count", `${actionableCount}`, actionableCount > 0);

    const mobDot = document.getElementById("mobile-prometeo-badge");
    if (mobDot) mobDot.classList.toggle("hidden", actionableCount === 0);

    const sideDot = document.getElementById("sidebar-prometeo-dot");
    if (sideDot) {
      sideDot.classList.toggle("is-online", localBridgeAvailable);
      sideDot.title = localBridgeAvailable ? "Puente local activo (127.0.0.1:4173)" : "Modo estático (solo lectura)";
    }

    const qWatch = document.getElementById("btn-quick-watch");
    if (qWatch) {
      qWatch.disabled = runningNow;
      qWatch.textContent = runningNow ? "⏳ En curso..." : "🔍 Prometeo";
    }
  }

  function renderTodayAlert(actionableItems, data) {
    const el = document.getElementById("today-auto-alert");
    if (!el) return;
    if (!actionableItems.length) {
      el.innerHTML = "";
      return;
    }
    const bySubj = new Map();
    for (const it of actionableItems) {
      bySubj.set(it.subject, (bySubj.get(it.subject) || 0) + 1);
    }
    const summary = [...bySubj.entries()]
      .map(([k, n]) => `${data.subjects?.[k]?.name || k} (${n})`)
      .join(" · ");

    el.innerHTML = `
      <div class="today-auto-card">
        <div class="today-auto-left">
          <span class="auto-badge badge-new">🆕 ${actionableItems.length}</span>
          <div>
            <strong>Vídeos detectados en Prometeo</strong>
            <span class="today-auto-sub">${escapeHtml(summary)}</span>
          </div>
        </div>
        <button type="button" class="btn btn-sm btn-primary" id="btn-today-goto-videos">Revisar en Clases →</button>
      </div>
    `;
    const btn = document.getElementById("btn-today-goto-videos");
    if (btn) btn.addEventListener("click", () => ctx.jumpToAutoVideos());
  }

  function renderSessionsQueue(actionableItems, data) {
    const root = document.getElementById("sessions-auto-queue");
    if (!root) return;

    const activeChip = ctx.getActiveSubject ? ctx.getActiveSubject() : "ALL";
    const visibleActionable = actionableItems.filter(
      (i) => activeChip === "ALL" || i.subject === activeChip
    );

    if (!visibleActionable.length) {
      root.innerHTML = "";
      return;
    }

    const renderRow = (it) => {
      const sName = data.subjects?.[it.subject]?.name || it.subject;
      const badge =
        it.status === "detected"
          ? `<span class="auto-badge badge-new">Nuevo</span>`
          : it.status === "pending_redaction"
          ? `<span class="auto-badge badge-warn">Pendiente IA</span>`
          : `<span class="auto-badge badge-err">Error</span>`;
      const drv = it.driveUrl
        ? `<a class="btn btn-sm btn-ghost" href="${escapeHtml(it.driveUrl)}" target="_blank" rel="noopener">▶ Vídeo</a>`
        : "";
      const btn = localBridgeAvailable
        ? `<button type="button" class="btn btn-sm btn-emerald auto-transcribe-one" data-fileid="${escapeHtml(it.fileId)}" data-label="${escapeHtml(sName + " " + (it.date || ""))}" ${runningNow ? "disabled" : ""}>▶ Transcribir y redactar</button><button type="button" class="btn btn-sm btn-ghost auto-mark-done-one" data-fileid="${escapeHtml(it.fileId)}" ${runningNow ? "disabled" : ""}>✓ Ya la tengo</button>`
        : `<a class="btn btn-sm btn-emerald" href="http://127.0.0.1:4173" target="_blank" rel="noopener">🚀 Abrir en local</a>`;
      return `
        <div class="auto-item">
          <div class="auto-item-info">
            <div class="auto-item-top">
              <span class="auto-date">${escapeHtml(it.date || "—")}</span>
              <span class="auto-badge badge-dim">${escapeHtml(sName)}</span>
              ${badge}
            </div>
            <div class="auto-item-title">${escapeHtml(it.title)}</div>
          </div>
          <div class="auto-item-actions">${btn}${drv}</div>
        </div>
      `;
    };

    const bySubjMap = new Map();
    for (const it of visibleActionable) {
      if (!bySubjMap.has(it.subject)) bySubjMap.set(it.subject, []);
      bySubjMap.get(it.subject).push(it);
    }

    const globalChainBar =
      localBridgeAvailable && visibleActionable.length > 1 && bySubjMap.size > 1
        ? `
          <div class="auto-queue-group" style="border-bottom:1px solid var(--border);padding-bottom:10px;margin-bottom:4px;">
            <div class="auto-queue-head">
              <strong>⛓ Cola total pendiente · ${visibleActionable.length} vídeos</strong>
              <button type="button" class="btn btn-sm btn-emerald auto-batch-all" ${runningNow ? "disabled" : ""}>▶ Transcribir + 🎧 Audio todo en cadena (${visibleActionable.length})</button>
            </div>
          </div>
        `
        : "";

    const groupsHtml = [...bySubjMap.entries()]
      .map(([subjKey, list]) => {
        const sObj = data.subjects?.[subjKey] || {};
        const sName = sObj.name || subjKey;
        const localMd = sObj.localMdCount ?? 0;
        const compact = list.length > 3;
        const subjActions = localBridgeAvailable
          ? `
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm btn-emerald auto-batch-subj" data-subj="${escapeHtml(subjKey)}" data-name="${escapeHtml(sName)}" ${runningNow ? "disabled" : ""}>
                ${list.length > 1 ? `⛓ Transcribir + 🎧 Audio en cadena (${list.length})` : `▶ Transcribir + 🎧 Audio`}
              </button>
              <button type="button" class="btn btn-sm btn-ghost auto-mark-subj-done" data-subj="${escapeHtml(subjKey)}" data-name="${escapeHtml(sName)}" ${runningNow ? "disabled" : ""}>✓ Ya tengo estas ${list.length}</button>
            </div>
          `
          : "";
        if (compact) {
          return `
            <div class="auto-queue-group">
              <div class="auto-queue-head">
                <span><strong>🆕 ${escapeHtml(sName)}</strong> · ${list.length} vídeos ${localMd ? `<span class="auto-strip-stat">(📄 ${localMd} en Obsidian)</span>` : ""}</span>
                ${subjActions}
              </div>
              <details class="auto-details" style="margin-top:8px;">
                <summary>Ver las ${list.length} grabaciones de ${escapeHtml(sName)}</summary>
                <div class="auto-items-list" style="margin-top:8px;">${list.map(renderRow).join("")}</div>
              </details>
            </div>
          `;
        }
        return `
          <div class="auto-queue-group">
            <div class="auto-queue-head">
              <strong>🆕 ${escapeHtml(sName)} · ${list.length} vídeo${list.length === 1 ? "" : "s"} nuevo${list.length === 1 ? "" : "s"}</strong>
              ${subjActions}
            </div>
            <div class="auto-items-list" style="margin-top:8px;">${list.map(renderRow).join("")}</div>
          </div>
        `;
      })
      .join("");

    root.innerHTML = `<div class="auto-queue-banner">${globalChainBar}${groupsHtml}</div>`;

    root.querySelector(".auto-batch-all")?.addEventListener("click", () => {
      triggerBatch(activeChip, `${visibleActionable.length} vídeos`);
    });
    root.querySelectorAll(".auto-batch-subj").forEach((btn) => {
      btn.addEventListener("click", () => triggerBatch(btn.dataset.subj, btn.dataset.name));
    });
    root.querySelectorAll(".auto-mark-subj-done").forEach((btn) => {
      btn.addEventListener("click", () =>
        markAlreadyDone({ subject: btn.dataset.subj }, `${btn.dataset.name || btn.dataset.subj}: marcadas como ya hechas`)
      );
    });
    root.querySelectorAll(".auto-mark-done-one").forEach((btn) => {
      btn.addEventListener("click", () => markAlreadyDone({ fileId: btn.dataset.fileid }, "Marcada como ya redactada"));
    });
    root.querySelectorAll(".auto-transcribe-one").forEach((btn) => {
      btn.addEventListener("click", () => transcribeSingleClass(btn.dataset.fileid, btn.dataset.label));
    });
  }

  function renderPrometeoModal(data) {
    const body = document.getElementById("prometeo-modal-body");
    if (!body) return;
    const modal = document.getElementById("modal-prometeo");
    if (modal && modal.classList.contains("hidden")) return;

    const subjEntries = Object.entries(data.subjects || {});
    const activeCount = subjEntries.filter(([, s]) => s.enabled).length;
    const allItems = data.items || [];
    const doneItems = allItems.filter((i) => i.status === "done");
    const upcoming = data.upcoming || [];

    const subjCardsHtml = subjEntries
      .map(([k, s]) => {
        const isOn = Boolean(s.rawEnabled ?? s.enabled);
        const ready = Boolean(s.enabled);
        const badge = ready
          ? `<span class="auto-badge badge-ok">Vigilada</span>`
          : isOn && !s.promotionId
          ? `<span class="auto-badge badge-warn">Falta URL</span>`
          : `<span class="auto-badge badge-dim">Inactiva</span>`;
        return `
          <div class="auto-admin-card ${ready ? "is-enabled" : "is-disabled"}" data-subj="${escapeHtml(k)}">
            <div class="auto-admin-head">
              <label class="auto-switch">
                <input type="checkbox" class="auto-toggle-subj" data-subj="${escapeHtml(k)}" ${isOn ? "checked" : ""} ${localBridgeAvailable ? "" : "disabled"} />
                <strong>${escapeHtml(s.name)}</strong>
              </label>
              ${badge}
            </div>
            <div class="auto-admin-path">
              <code>${escapeHtml(s.folder)}/U*/U*C*${escapeHtml(s.code)}.md</code>
              <span>📄 ${s.localMdCount ?? 0} · 📕 ${s.localPdfCount ?? 0} PDF · ${s.done} ✅ · ${s.detected || 0} 🆕</span>
            </div>
            <div class="auto-admin-controls">
              <input
                type="text"
                class="filter-input auto-promo-input"
                data-subj="${escapeHtml(k)}"
                value="${escapeHtml(s.promotionId || "")}"
                placeholder="Pega URL de Prometeo y pulsa Enter"
                ${localBridgeAvailable ? "" : "readonly"}
              />
              ${
                localBridgeAvailable
                  ? `<button type="button" class="btn btn-sm btn-primary auto-save-subj" data-subj="${escapeHtml(k)}">Guardar</button>`
                  : ""
              }
              <button type="button" class="btn btn-sm ${ready ? "btn-cyan" : "btn-ghost"} auto-watch-subj" data-subj="${escapeHtml(k)}" ${ready && localBridgeAvailable ? "" : "disabled"} title="Buscar vídeos nuevos en ${escapeHtml(s.name)}">🔍</button>
              <button type="button" class="btn btn-sm btn-ghost auto-pdfs-subj" data-subj="${escapeHtml(k)}" ${s.promotionId && localBridgeAvailable ? "" : "disabled"} title="Descargar PDFs oficiales (U*/pdfPROM.pdf) de ${escapeHtml(s.name)}">📥</button>
            </div>
          </div>
        `;
      })
      .join("");

    const upcomingHtml = upcoming.length
      ? upcoming
          .map((u) => {
            const sName = data.subjects?.[u.subject]?.name || u.subject;
            return `
              <div class="auto-up-row">
                <span class="auto-date">${escapeHtml(u.date)}</span>
                <span class="auto-badge badge-dim">${escapeHtml(sName)}</span>
                <span>${escapeHtml(u.title)}</span>
              </div>
            `;
          })
          .join("")
      : `<div class="auto-empty">Sin próximas clases programadas todavía.</div>`;

    const doneHtml = doneItems.length
      ? doneItems
          .map((it) => {
            const sName = data.subjects?.[it.subject]?.name || it.subject;
            const obs = it.docPath
              ? `<a class="btn btn-sm btn-violet" href="${obsidianOpenUrl(it.docPath)}">🟣 ${escapeHtml(it.docPath.split("/").pop())}</a>`
              : "";
            const drv = it.driveUrl
              ? `<a class="btn btn-sm btn-ghost" href="${escapeHtml(it.driveUrl)}" target="_blank" rel="noopener">▶ Vídeo</a>`
              : "";
            return `
              <div class="auto-up-row" style="justify-content:space-between;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <span class="auto-date">${escapeHtml(it.date || "—")}</span>
                  <span class="auto-badge badge-dim">${escapeHtml(sName)}</span>
                  ${it.unit ? `<span class="auto-badge badge-unit">${escapeHtml(it.unit)}</span>` : ""}
                  <span>${escapeHtml(it.title)}</span>
                </div>
                <div style="display:flex;gap:6px;">${obs}${drv}</div>
              </div>
            `;
          })
          .join("")
      : `<div class="auto-empty">Aún no hay grabaciones redactadas por el motor.</div>`;

    const savedRemote = getSavedRemoteBridge();
    const audioCfg = data.audio || { enabled: true, voice: "es-ES-AlvaroNeural", embedInMd: true };
    body.innerHTML = `
      <div class="prometeo-modal-status">
        <div class="pm-pills">
          <span class="auto-strip-dot ${localBridgeAvailable ? "is-on" : ""}">${localBridgeAvailable ? (bridgeBaseUrl && /\.ts\.net/i.test(bridgeBaseUrl) ? "🟢 Remoto (Tailscale)" : "🟢 Local activo") : "⚪ Solo lectura"}</span>
          <span class="pm-stat">${activeCount}/${subjEntries.length} vigiladas</span>
          <span class="pm-stat">Últ. rev: ${escapeHtml(fmtDateTime(data.lastScanAt || data.generatedAt))}</span>
          <span class="pm-stat ${data.geminiConfigured ? "txt-emerald" : "txt-amber"}">${data.geminiConfigured ? "Gemini ✓" : "Falta .env"}</span>
          <span class="pm-stat">PC ✓ · ${data.ntfyConfigured ? "ntfy ✓" : "solo PC"}</span>
        </div>
        <div class="pm-actions">
          ${
            localBridgeAvailable
              ? `
                <button type="button" class="btn btn-sm btn-cyan" id="pm-watch-all" ${runningNow ? "disabled" : ""}>${runningNow ? "⏳ En curso..." : "🔍 Buscar vídeos"}</button>
                <button type="button" class="btn btn-sm btn-emerald" id="pm-run-all" ${runningNow ? "disabled" : ""}>▶ Transcribir nuevas</button>
                <button type="button" class="btn btn-sm btn-violet" id="pm-pdfs-all" ${runningNow ? "disabled" : ""}>📥 Descargar PDFs</button>
                <button type="button" class="btn btn-sm btn-ghost" id="pm-discover" ${runningNow ? "disabled" : ""}>🧭 Detectar asignaturas</button>
                <button type="button" class="btn btn-sm btn-ghost" id="pm-notify">🔔 Probar aviso</button>
              `
              : `<span class="pm-stat">Conecta tu URL de Tailscale abajo o abre <code>127.0.0.1:4173</code> en tu PC</span>`
          }
        </div>
      </div>

      <div class="auto-audio-box">
        <div class="auto-audio-row">
          <label class="auto-switch">
            <input type="checkbox" id="pm-audio-enabled" ${audioCfg.enabled !== false ? "checked" : ""} ${localBridgeAvailable ? "" : "disabled"} />
            <strong>🎧 Audio automático tras transcribir (6–8 min)</strong>
          </label>
          <div class="auto-audio-controls">
            <select id="pm-audio-voice" class="reason-select" style="width:auto;" ${localBridgeAvailable ? "" : "disabled"}>
              <option value="es-ES-AlvaroNeural" ${audioCfg.voice === "es-ES-AlvaroNeural" ? "selected" : ""}>Voz: Álvaro (ES)</option>
              <option value="es-ES-ElviraNeural" ${audioCfg.voice === "es-ES-ElviraNeural" ? "selected" : ""}>Voz: Elvira (ES)</option>
            </select>
            <label class="auto-switch" style="font-size:0.78rem;color:var(--text-muted);">
              <input type="checkbox" id="pm-audio-embed" ${audioCfg.embedInMd !== false ? "checked" : ""} ${localBridgeAvailable ? "" : "disabled"} />
              <span>Incrustar en .md</span>
            </label>
          </div>
        </div>
      </div>

      <div class="auto-remote-box">
        <label for="pm-remote-url" class="auto-remote-lbl">📱 Puente remoto para móvil (URL HTTPS de Tailscale Serve):</label>
        <div class="auto-admin-controls">
          <input type="url" id="pm-remote-url" class="filter-input" value="${escapeHtml(savedRemote)}" placeholder="https://cachyos-dano.tailXXXX.ts.net" />
          <button type="button" class="btn btn-sm btn-primary" id="pm-remote-save">Conectar</button>
        </div>
      </div>

      <div class="auto-admin-grid">${subjCardsHtml}</div>

      <div class="auto-drawer-collapsibles">
        <details class="auto-details">
          <summary>📅 Próximas clases en Prometeo sin vídeo aún (${upcoming.length})</summary>
          <div class="auto-upcoming-list" style="margin-top:8px;">${upcomingHtml}</div>
        </details>
        <details class="auto-details">
          <summary>✅ Historial de clases redactadas (${doneItems.length})</summary>
          <div class="auto-upcoming-list" style="margin-top:8px;">${doneHtml}</div>
        </details>
      </div>
    `;

    const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener("click", fn); };
    bind("pm-watch-all", () => triggerWatch("ALL"));
    bind("pm-run-all", () => triggerRun("ALL"));
    bind("pm-pdfs-all", () => triggerPdfs("ALL"));
    bind("pm-notify", () => triggerTestNotify());
    bind("pm-discover", () => triggerDiscover());

    const saveAudioCfg = async () => {
      if (!localBridgeAvailable) return;
      const enabled = Boolean(document.getElementById("pm-audio-enabled")?.checked);
      const voice = document.getElementById("pm-audio-voice")?.value || "es-ES-AlvaroNeural";
      const embedInMd = Boolean(document.getElementById("pm-audio-embed")?.checked);
      try {
        const resp = await fetch(`${bridgeBaseUrl}/api/auto-config`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ audio: { enabled, voice, embedInMd } }),
        });
        const j = await resp.json();
        if (!resp.ok || !j.ok) throw new Error(j.error || `HTTP ${resp.status}`);
        if (window.TRACKER_AUTOTRANSCRIBE) window.TRACKER_AUTOTRANSCRIBE.audio = j.audio;
        ctx.showToast(enabled ? `🎧 Audio automático activo (${voice.includes("Elvira") ? "Elvira" : "Álvaro"} · 6–8 min)` : "Audio automático pausado");
      } catch (err) {
        ctx.showToast(`Error guardando audio: ${err.message}`);
      }
    };
    document.getElementById("pm-audio-enabled")?.addEventListener("change", saveAudioCfg);
    document.getElementById("pm-audio-voice")?.addEventListener("change", saveAudioCfg);
    document.getElementById("pm-audio-embed")?.addEventListener("change", saveAudioCfg);

    bind("pm-remote-save", async () => {
      const inp = document.getElementById("pm-remote-url");
      const val = inp ? inp.value.trim() : "";
      setSavedRemoteBridge(val);
      const ok = await probeLocalBridge(true);
      if (ok) {
        ctx.showToast("✓ Conectado al puente remoto de tu PC");
        if (ctx.onBridgeReady) ctx.onBridgeReady();
      } else if (val) {
        ctx.showToast("⚠ Guardada, pero no responde ahora (comprueba Tailscale en PC y móvil)");
      } else {
        ctx.showToast("URL remota borrada");
      }
      render();
    });

    const handleSaveSubj = (subj) => {
      const chk = body.querySelector(`.auto-toggle-subj[data-subj="${subj}"]`);
      const inp = body.querySelector(`.auto-promo-input[data-subj="${subj}"]`);
      const val = inp ? inp.value.trim() : "";
      const prevId = data.subjects?.[subj]?.promotionId || "";
      const enableIt = Boolean(chk?.checked) || Boolean(val && !prevId);
      saveSubjectConfig(subj, enableIt, val);
    };

    body.querySelectorAll(".auto-save-subj").forEach((btn) => {
      btn.addEventListener("click", () => handleSaveSubj(btn.dataset.subj));
    });
    body.querySelectorAll(".auto-promo-input").forEach((inp) => {
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          handleSaveSubj(inp.dataset.subj);
        }
      });
    });
    body.querySelectorAll(".auto-toggle-subj").forEach((chk) => {
      chk.addEventListener("change", () => {
        const subj = chk.dataset.subj;
        const inp = body.querySelector(`.auto-promo-input[data-subj="${subj}"]`);
        saveSubjectConfig(subj, Boolean(chk.checked), inp ? inp.value : "");
      });
    });
    body.querySelectorAll(".auto-watch-subj").forEach((btn) => {
      btn.addEventListener("click", () => triggerWatch(btn.dataset.subj));
    });
    body.querySelectorAll(".auto-pdfs-subj").forEach((btn) => {
      btn.addEventListener("click", () => triggerPdfs(btn.dataset.subj));
    });
  }

  async function render() {
    await probeLocalBridge();
    const data = getAutoData();
    const allItems = data.items || [];
    const actionableItems = allItems.filter(
      (i) => i.status === "detected" || i.status === "pending_redaction" || i.status === "error"
    );
    updateGlobalBadges(actionableItems.length);
    renderTodayAlert(actionableItems, data);
    renderSessionsQueue(actionableItems, data);
    renderPrometeoModal(data);
    updateFloatingConsolePill();
  }

  async function generateAudioForDoc(docPath, label = "") {
    if (!localBridgeAvailable) {
      openModal();
      return;
    }
    const baseName = String(docPath || "").split("/").pop() || docPath;
    await runStreamingAction("audio", { docPath }, `🎧 Generando audio · ${label || baseName}`, false);
  }

  function openAudioPlayer(mp3RelPath, label = "") {
    if (!localBridgeAvailable) {
      ctx.showToast("Conecta tu PC local o Tailscale para reproducir audios aquí (o ábrelo en Obsidian).");
      return;
    }
    let bar = document.getElementById("audio-mini-player");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "audio-mini-player";
      bar.className = "audio-mini-player";
      document.body.appendChild(bar);
    }
    const srcUrl = `${bridgeBaseUrl}/vault/${encodeURI(mp3RelPath.replace(/^\/+/, ""))}?t=${Date.now()}`;
    bar.innerHTML = `
      <div class="amp-head">
        <span class="amp-title">🎧 ${escapeHtml(label || mp3RelPath.split("/").pop())}</span>
        <div class="amp-speeds">
          <button type="button" class="amp-spd active" data-rate="1">1×</button>
          <button type="button" class="amp-spd" data-rate="1.25">1.25×</button>
          <button type="button" class="amp-spd" data-rate="1.5">1.5×</button>
          <button type="button" class="amp-close" title="Cerrar reproductor">×</button>
        </div>
      </div>
      <audio id="amp-audio-el" controls autoplay preload="metadata" src="${srcUrl}"></audio>
    `;
    const audioEl = bar.querySelector("#amp-audio-el");
    bar.querySelectorAll(".amp-spd").forEach((b) => {
      b.addEventListener("click", () => {
        const rate = parseFloat(b.dataset.rate) || 1;
        if (audioEl) audioEl.playbackRate = rate;
        bar.querySelectorAll(".amp-spd").forEach((x) => x.classList.toggle("active", x === b));
      });
    });
    bar.querySelector(".amp-close")?.addEventListener("click", () => {
      try { audioEl?.pause(); } catch {}
      bar.remove();
    });
  }

  function openModal() {
    const modal = document.getElementById("modal-prometeo");
    if (!modal) return;
    modal.classList.remove("hidden");
    render();
  }

  function openCustomConsole(title, subtitle = "Ejecutando proceso...") {
    bindActivityModalEvents();
    runningNow = true;
    pillDismissedJobId = "";
    document.getElementById("modal-prometeo")?.classList.add("hidden");
    clearInterval(actState.timerId);
    actState = {
      open: true,
      jobId: `custom_${Date.now()}`,
      title: title || "Proceso en curso",
      subtitle,
      isRedact: false,
      status: "running",
      step: "",
      completedSteps: new Set(),
      model: "",
      pdfUnits: [],
      unit: "",
      reason: "",
      topic: "",
      driveChars: 0,
      mdText: "",
      mdMode: "preview",
      logLines: [`▶ ${title}`, `  ${subtitle}`],
      savedDocPath: "",
      savedFileName: "",
      audioPath: "",
      audioDurationSec: 0,
      audioPct: 0,
      needsReloadOnClose: false,
      startedAt: Date.now(),
      timerId: setInterval(updateActivityTimer, 500),
      renderScheduled: false,
    };
    const logWrap = document.getElementById("act-log-wrap");
    if (logWrap) logWrap.open = true;
    document.getElementById("modal-activity")?.classList.remove("hidden");
    updateActivityTimer();
    renderActivityModal();
    updateFloatingConsolePill();

    return {
      log(line) {
        if (!line) return;
        actState.logLines.push(String(line));
        actState.subtitle = String(line);
        scheduleActivityRender();
        updateFloatingConsolePill();
      },
      setSubtitle(msg) {
        actState.subtitle = String(msg || "");
        scheduleActivityRender();
        updateFloatingConsolePill();
      },
      finish(ok, summary, autoCloseMs = 0) {
        clearInterval(actState.timerId);
        runningNow = false;
        actState.status = ok ? "done" : "error";
        if (summary) {
          actState.subtitle = summary;
          actState.logLines.push(summary);
        }
        renderActivityModal();
        updateFloatingConsolePill();
        if (ok && autoCloseMs > 0) {
          setTimeout(() => {
            if (actState.status === "done") {
              actState.open = false;
              document.getElementById("modal-activity")?.classList.add("hidden");
              updateFloatingConsolePill();
            }
          }, autoCloseMs);
        }
      },
    };
  }

  window.TRACKER_AUTO_UI = {
    init(options = {}) {
      ctx = { ...ctx, ...options };
      probeLocalBridge().then((ready) => {
        render();
        if (ready && ctx.onBridgeReady) ctx.onBridgeReady();
      });
    },
    render,
    openModal,
    openPanel: openModal,
    togglePanel: openModal,
    triggerWatch,
    triggerPdfs,
    transcribeSingleClass,
    generateAudioForDoc,
    openAudioPlayer,
    openConsole: reopenOrAttachConsole,
    openCustomConsole,
    isLocalBridge: () => localBridgeAvailable,
  };
})();
