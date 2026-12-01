// Prometeo Auto UI — Avisos contextuales en Hoy/Clases + Modal limpio de configuración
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
  let liveLogs = "";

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

  async function probeLocalBridge() {
    if (bridgePromise) return bridgePromise;
    bridgePromise = (async () => {
      const host = window.location.hostname;
      const candidates =
        host === "127.0.0.1" || host === "localhost"
          ? [""]
          : ["http://127.0.0.1:4173"];
      for (const base of candidates) {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 1500);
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

  async function callBridgeEndpoint(endpoint, bodyObj, startMsg, okMsg) {
    await probeLocalBridge();
    if (!localBridgeAvailable) {
      ctx.showToast("ℹ Abre http://127.0.0.1:4173 para ejecutar con 1 clic");
      return false;
    }
    if (runningNow) {
      ctx.showToast("⏳ Ya hay una tarea en ejecución...");
      return false;
    }
    runningNow = true;
    liveLogs = startMsg + "\n";
    render();
    try {
      const resp = await fetch(`${bridgeBaseUrl}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyObj || {}),
      });
      const res = await resp.json();
      liveLogs = res.logs || (res.ok ? "Completado." : res.error || "Error.");
      if (res.ok) {
        if (endpoint === "/api/auto-watch") {
          const mNew = String(res.logs || "").match(/(\d+)\s+nueva\(s\)\s+detectada\(s\)/);
          const nNew = mNew ? Number(mNew[1]) : 0;
          const data = getAutoData();
          data.lastScanAt = new Date().toISOString();
          if (nNew > 0) {
            ctx.showToast(`🆕 ¡${nNew} vídeo(s) nuevo(s) encontrado(s)! Recargando...`);
            setTimeout(() => window.location.reload(), 1300);
          } else {
            ctx.showToast("✓ Todo al día — no hay vídeos nuevos en Prometeo");
          }
        } else if (endpoint === "/api/auto-discover") {
          ctx.showToast(okMsg);
          try {
            const stResp = await fetch(`${bridgeBaseUrl}/api/auto-status`, { cache: "no-store" });
            const st = await stResp.json();
            syncConfigIntoMemory(st);
          } catch {}
        } else {
          ctx.showToast(okMsg);
          if (endpoint !== "/api/auto-test-notify") {
            setTimeout(() => window.location.reload(), 1200);
          }
        }
        return true;
      } else {
        ctx.showToast("⚠ Revisa el registro de ejecución");
        return false;
      }
    } catch (err) {
      liveLogs = `Error conectando con el puente local: ${err.message}`;
      ctx.showToast("✗ Error de conexión local");
      return false;
    } finally {
      runningNow = false;
      render();
    }
  }

  async function transcribeSingleClass(fileId, label = "") {
    await probeLocalBridge();
    if (!localBridgeAvailable) {
      ctx.showToast("ℹ Abre http://127.0.0.1:4173 para transcribir con 1 clic");
      return false;
    }
    return callBridgeEndpoint(
      "/api/auto-transcribe-one",
      { fileId },
      `Transcribiendo y redactando ${label || fileId}...`,
      "✓ Clase transcrita y redactada — actualizando..."
    );
  }

  async function triggerWatch(subjectKey = "ALL") {
    return callBridgeEndpoint(
      "/api/auto-watch",
      { subject: subjectKey },
      `Buscando vídeos nuevos en Prometeo (${subjectKey === "ALL" ? "todas las activas" : subjectKey})...`,
      "✓ Comprobación finalizada"
    );
  }

  async function triggerRun(subjectKey = "ALL") {
    return callBridgeEndpoint(
      "/api/auto-run",
      { subject: subjectKey },
      `Transcribiendo y redactando (${subjectKey === "ALL" ? "todas las activas" : subjectKey})...`,
      "✓ Transcripción completada — recargando..."
    );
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
      qWatch.textContent = runningNow ? "⏳ Comprobando..." : "🔍 Prometeo";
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

    const modalOpen = !document.getElementById("modal-prometeo")?.classList.contains("hidden");
    const showInlineLog = Boolean(liveLogs && !modalOpen);

    if (!visibleActionable.length && !showInlineLog) {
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

    const groupsHtml = [...bySubjMap.entries()]
      .map(([subjKey, list]) => {
        const sObj = data.subjects?.[subjKey] || {};
        const sName = sObj.name || subjKey;
        const localMd = sObj.localMdCount ?? 0;
        const compact = list.length > 3;
        const subjActions = localBridgeAvailable
          ? `
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${
                list.length <= 3 && list.length > 1
                  ? `<button type="button" class="btn btn-sm btn-emerald auto-run-subj" data-subj="${escapeHtml(subjKey)}" ${runningNow ? "disabled" : ""}>▶ Transcribir (${list.length})</button>`
                  : ""
              }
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

    const logHtml = showInlineLog
      ? `
        <div class="inline-log-wrap">
          <div class="inline-log-head">
            <span>Registro de Prometeo</span>
            <button type="button" class="btn btn-sm btn-ghost" id="btn-clear-inline-log">Ocultar</button>
          </div>
          <pre class="auto-live-log">${escapeHtml(liveLogs)}</pre>
        </div>
      `
      : "";

    root.innerHTML = `
      ${groupsHtml ? `<div class="auto-queue-banner">${groupsHtml}</div>` : ""}
      ${logHtml}
    `;

    const clearBtn = document.getElementById("btn-clear-inline-log");
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        liveLogs = "";
        render();
      });
    }

    root.querySelectorAll(".auto-run-subj").forEach((btn) => {
      btn.addEventListener("click", () => triggerRun(btn.dataset.subj));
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
              <span>📄 ${s.localMdCount ?? 0} · ${s.done} ✅ · ${s.detected || 0} 🆕</span>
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

    body.innerHTML = `
      <div class="prometeo-modal-status">
        <div class="pm-pills">
          <span class="auto-strip-dot ${localBridgeAvailable ? "is-on" : ""}">${localBridgeAvailable ? "🟢 Local activo" : "⚪ Solo lectura"}</span>
          <span class="pm-stat">${activeCount}/${subjEntries.length} vigiladas</span>
          <span class="pm-stat">Últ. rev: ${escapeHtml(fmtDateTime(data.lastScanAt || data.generatedAt))}</span>
          <span class="pm-stat ${data.geminiConfigured ? "txt-emerald" : "txt-amber"}">${data.geminiConfigured ? "Gemini ✓" : "Falta .env"}</span>
          <span class="pm-stat">PC ✓ · ${data.ntfyConfigured ? "ntfy ✓" : "solo PC"}</span>
        </div>
        <div class="pm-actions">
          ${
            localBridgeAvailable
              ? `
                <button type="button" class="btn btn-sm btn-cyan" id="pm-watch-all" ${runningNow ? "disabled" : ""}>${runningNow ? "⏳ Trabajando..." : "🔍 Buscar vídeos"}</button>
                <button type="button" class="btn btn-sm btn-emerald" id="pm-run-all" ${runningNow ? "disabled" : ""}>▶ Transcribir nuevas</button>
                <button type="button" class="btn btn-sm btn-ghost" id="pm-discover" ${runningNow ? "disabled" : ""}>🧭 Detectar asignaturas</button>
                <button type="button" class="btn btn-sm btn-ghost" id="pm-notify">🔔 Probar aviso</button>
              `
              : `<a class="btn btn-sm btn-emerald" href="http://127.0.0.1:4173" target="_blank" rel="noopener">🚀 Abrir en modo local</a>`
          }
        </div>
      </div>

      ${liveLogs ? `<pre class="auto-live-log">${escapeHtml(liveLogs)}</pre>` : ""}

      <div class="auto-admin-grid">${subjCardsHtml}</div>

      <div class="auto-drawer-collapsibles">
        <details class="auto-details">
          <summary>📅 Próximas clases en Prometeo sin vídeo aún (${upcoming.length})</summary>
          <div class="auto-upcoming-list" style="margin-top:8px;">${upcomingHtml}</div>
        </details>
        <details class="auto-details">
          <summary>✅ Historial de clases auto-redactadas (${doneItems.length})</summary>
          <div class="auto-upcoming-list" style="margin-top:8px;">${doneHtml}</div>
        </details>
      </div>
    `;

    const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener("click", fn); };
    bind("pm-watch-all", () => triggerWatch("ALL"));
    bind("pm-run-all", () => triggerRun("ALL"));
    bind("pm-notify", () =>
      callBridgeEndpoint("/api/auto-test-notify", {}, "Enviando notificación de prueba...", "🔔 Notificación enviada")
    );
    bind("pm-discover", () =>
      callBridgeEndpoint("/api/auto-discover", {}, "Consultando tus asignaturas de Curso 2 en Prometeo...", "✓ Asignaturas detectadas y guardadas")
    );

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
  }

  function openModal() {
    const modal = document.getElementById("modal-prometeo");
    if (!modal) return;
    modal.classList.remove("hidden");
    render();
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
    transcribeSingleClass,
    isLocalBridge: () => localBridgeAvailable,
  };
})();
