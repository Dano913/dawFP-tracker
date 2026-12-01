// Panel integrado de Vigilante y Auto-transcripción Prometeo · Caja Mágica (dentro de Clases y Pendientes)
(() => {
  let ctx = {
    showToast: () => {},
    vaultName: "DAW2",
    getActiveSubject: () => "ALL",
    applyAutoToSessions: () => 0,
    countUnappliedAuto: () => 0,
    onBridgeReady: () => {},
  };

  let localBridgeAvailable = false;
  let bridgeBaseUrl = "";
  let bridgePromise = null;
  let runningNow = false;
  let panelOpen = false;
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
            const data = getAutoData();
            if (d.config?.subjects && data.subjects) {
              for (const [k, cfg] of Object.entries(d.config.subjects)) {
                if (data.subjects[k]) {
                  data.subjects[k].promotionId = cfg.promotionId || "";
                  data.subjects[k].rawEnabled = Boolean(cfg.enabled);
                  data.subjects[k].enabled = Boolean(cfg.enabled && cfg.promotionId);
                }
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

  async function saveSubjectConfig(subjKey, enabled, promotionId) {
    await probeLocalBridge();
    if (!localBridgeAvailable) {
      ctx.showToast("ℹ Para guardar desde la web abre http://127.0.0.1:4173");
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
            setTimeout(() => window.location.reload(), 1400);
          } else {
            ctx.showToast("✓ Todo al día — no hay vídeos nuevos en Prometeo");
          }
        } else if (endpoint === "/api/auto-discover") {
          ctx.showToast(okMsg);
          // Refresh subject cards in-place so auto-assigned IDs appear immediately while keeping logs visible
          try {
            const stResp = await fetch(`${bridgeBaseUrl}/api/auto-status`, { cache: "no-store" });
            const st = await stResp.json();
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
      "✓ Clase transcrita y redactada — recargando índice..."
    );
  }

  async function triggerWatch(subjectKey = "ALL") {
    return callBridgeEndpoint(
      "/api/auto-watch",
      { subject: subjectKey },
      `Buscando vídeos nuevos en Prometeo (${subjectKey === "ALL" ? "todas las activas" : subjectKey})...`,
      "✓ Comprobación finalizada — recargando..."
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
      ctx.showToast(`✓ ${label || `${res.marked} clase(s) marcada(s) como ya redactadas`} — recargando...`);
      setTimeout(() => window.location.reload(), 600);
      return true;
    } catch (err) {
      ctx.showToast(`✗ ${err.message}`);
      return false;
    }
  }

  async function render() {
    const root = document.getElementById("sessions-auto-bar");
    if (!root) return;
    await probeLocalBridge();

    const data = getAutoData();
    const subjEntries = Object.entries(data.subjects || {});
    const activeSubjCount = subjEntries.filter(([, s]) => s.enabled).length;
    const allItems = data.items || [];
    const totalDone = allItems.filter((i) => i.status === "done").length;
    const actionableItems = allItems.filter(
      (i) => i.status === "detected" || i.status === "pending_redaction" || i.status === "error"
    );
    const totalDetected = allItems.filter((i) => i.status === "detected").length;
    const totalPending = allItems.filter((i) => i.status === "pending_redaction").length;
    const upcoming = data.upcoming || [];

    // Use currently filtered subject chip if it's enabled, otherwise ALL
    const activeChip = ctx.getActiveSubject ? ctx.getActiveSubject() : "ALL";
    const chipIsEnabled = activeChip !== "ALL" && Boolean(data.subjects?.[activeChip]?.enabled);
    const quickTarget = chipIsEnabled ? activeChip : "ALL";
    const quickTargetLabel = chipIsEnabled ? data.subjects[activeChip].name : "todas";

    // Filter actionable items by the currently selected subject chip
    const visibleActionable = actionableItems.filter(
      (i) => activeChip === "ALL" || i.subject === activeChip
    );

    // Group actionable items by subject so subjects with many historical videos don't flood the screen
    const renderActionItemRow = (it) => {
      const sName = data.subjects?.[it.subject]?.name || it.subject;
      const badge =
        it.status === "detected"
          ? `<span class="auto-badge badge-new">🆕 Vídeo nuevo</span>`
          : it.status === "pending_redaction"
          ? `<span class="auto-badge badge-warn">Pendiente IA</span>`
          : `<span class="auto-badge badge-err">Error</span>`;
      const drv = it.driveUrl
        ? `<a class="btn btn-sm btn-ghost" href="${escapeHtml(it.driveUrl)}" target="_blank" rel="noopener">▶ Vídeo</a>`
        : "";
      const btn = localBridgeAvailable
        ? `<button type="button" class="btn btn-sm btn-emerald auto-transcribe-one" data-fileid="${escapeHtml(it.fileId)}" data-label="${escapeHtml(sName + " " + (it.date || ""))}" ${runningNow ? "disabled" : ""}>▶ Transcribir y redactar</button><button type="button" class="btn btn-sm btn-ghost auto-mark-done-one" data-fileid="${escapeHtml(it.fileId)}" ${runningNow ? "disabled" : ""} title="Ya la tengo redactada en Obsidian (no transcribir)">✓ Ya la tengo</button>`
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

    const queueHtml = bySubjMap.size
      ? `
        <div class="auto-queue-banner">
          ${[...bySubjMap.entries()]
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
                    <button type="button" class="btn btn-sm btn-ghost auto-mark-subj-done" data-subj="${escapeHtml(subjKey)}" data-name="${escapeHtml(sName)}" ${runningNow ? "disabled" : ""} title="Marca estas ${list.length} grabaciones de ${escapeHtml(sName)} como ya hechas para que solo te avise de las próximas">✓ Ya tengo estas ${list.length} redactadas</button>
                  </div>
                `
                : "";
              if (compact) {
                return `
                  <div class="auto-queue-group">
                    <div class="auto-queue-head">
                      <span><strong>🆕 ${escapeHtml(sName)}</strong>: ${list.length} grabaciones detectadas ${localMd ? `<span class="auto-strip-stat">(tienes 📄 ${localMd} .md en Obsidian)</span>` : ""}</span>
                      ${subjActions}
                    </div>
                    <details class="auto-details" style="margin-top:6px;">
                      <summary>Ver las ${list.length} grabaciones de ${escapeHtml(sName)} para elegir una concreta</summary>
                      <div class="auto-items-list" style="margin-top:8px;">${list.map(renderActionItemRow).join("")}</div>
                    </details>
                  </div>
                `;
              }
              return `
                <div class="auto-queue-group">
                  <div class="auto-queue-head">
                    <strong>🆕 ${escapeHtml(sName)} · ${list.length} vídeo${list.length === 1 ? "" : "s"} nuevo${list.length === 1 ? "" : "s"} listo${list.length === 1 ? "" : "s"}</strong>
                    ${subjActions}
                  </div>
                  <div class="auto-items-list" style="margin-top:6px;">${list.map(renderActionItemRow).join("")}</div>
                </div>
              `;
            })
            .join("")}
        </div>
      `
      : "";

    // Collapsible configuration drawer (subjects + utilities + upcoming)
    let drawerHtml = "";
    if (panelOpen) {
      const subjCardsHtml = subjEntries
        .map(([k, s]) => {
          const isOn = Boolean(s.rawEnabled ?? s.enabled);
          const ready = Boolean(s.enabled);
          const badge = ready
            ? `<span class="auto-badge badge-ok">Vigilada</span>`
            : isOn && !s.promotionId
            ? `<span class="auto-badge badge-warn">Pega URL Prometeo</span>`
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
                <span>📄 ${s.localMdCount ?? 0} en Obsidian · ${s.done} ✅ · ${s.detected || 0} 🆕 · ${s.upcoming} 📅</span>
              </div>
              <div class="auto-admin-controls">
                <input
                  type="text"
                  class="filter-input auto-promo-input"
                  data-subj="${escapeHtml(k)}"
                  value="${escapeHtml(s.promotionId || "")}"
                  placeholder="Pega la URL de Prometeo y pulsa Enter"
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

      const doneItems = allItems.filter((i) => i.status === "done");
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
        : "";

      drawerHtml = `
        <div class="auto-drawer">
          <div class="auto-drawer-meta">
            <span>Vigilancia automática: <strong>L–V 16h, 18h, 20h y 22h</strong> (solo ${escapeHtml(data.campusFilter || "Caja Mágica")})</span>
            <span class="${data.geminiConfigured ? "txt-emerald" : "txt-amber"}">${data.geminiConfigured ? "Gemini API ✓" : "⚠ Falta GEMINI_API_KEY en .env"}</span>
            <span>Avisos: <strong>PC ✓</strong> · ${data.ntfyConfigured ? '<strong class="txt-emerald">Móvil ntfy ✓</strong>' : "Móvil opcional (.env)"}</span>
            <div class="auto-drawer-tools">
              ${
                localBridgeAvailable
                  ? `
                    <button type="button" class="btn btn-sm btn-emerald" id="auto-drawer-run-all" ${runningNow ? "disabled" : ""}>▶ Transcribir nuevas</button>
                    <button type="button" class="btn btn-sm btn-ghost" id="auto-drawer-notify">🔔 Probar aviso</button>
                    <button type="button" class="btn btn-sm btn-ghost" id="auto-drawer-discover" ${runningNow ? "disabled" : ""}>🧭 Detectar asignaturas</button>
                  `
                  : `<a class="btn btn-sm btn-emerald" href="http://127.0.0.1:4173" target="_blank" rel="noopener">🚀 Abrir en modo local</a>`
              }
            </div>
          </div>

          <div class="auto-admin-grid">${subjCardsHtml}</div>

          <div class="auto-drawer-collapsibles">
            <details class="auto-details">
              <summary>📅 Próximas clases en Prometeo sin vídeo aún (${upcoming.length})</summary>
              <div class="auto-upcoming-list" style="margin-top:8px;">${upcomingHtml}</div>
            </details>
            ${
              doneItems.length
                ? `
                  <details class="auto-details">
                    <summary>✅ Historial de grabaciones ya transcritas (${doneItems.length})</summary>
                    <div class="auto-upcoming-list" style="margin-top:8px;">${doneHtml}</div>
                  </details>
                `
                : ""
            }
          </div>
        </div>
      `;
    }

    root.innerHTML = `
      <div class="auto-strip-wrap">
        <div class="auto-strip">
          <div class="auto-strip-info">
            <span class="auto-strip-title">🤖 Prometeo · ${escapeHtml(data.campusFilter || "Caja Mágica")}</span>
            <span class="auto-strip-stat">${activeSubjCount}/${subjEntries.length} vigiladas</span>
            <span class="auto-strip-stat">${totalDone} ✅${totalDetected ? ` · <strong class="txt-cyan">${totalDetected} 🆕</strong>` : ""}${totalPending ? ` · <strong class="txt-amber">${totalPending} ⏳</strong>` : ""}</span>
            <span class="auto-strip-stat auto-strip-hide-sm">Rev: ${escapeHtml(fmtDateTime(data.lastScanAt || data.generatedAt))}</span>
            <span class="auto-strip-dot ${localBridgeAvailable ? "is-on" : ""}" title="${localBridgeAvailable ? "Puente local activo (127.0.0.1:4173)" : "Solo lectura (abre http://127.0.0.1:4173 en tu PC)"}">${localBridgeAvailable ? "🟢 Local" : "⚪ Solo lectura"}</span>
          </div>
          <div class="auto-strip-actions">
            ${
              localBridgeAvailable
                ? `<button type="button" class="btn btn-sm btn-cyan" id="auto-strip-watch" ${runningNow ? "disabled" : ""} title="Comprobar si se ha subido algún vídeo nuevo (${escapeHtml(quickTargetLabel)})">${runningNow ? "⏳ Comprobando..." : `🔍 Buscar vídeos${chipIsEnabled ? ` (${escapeHtml(data.subjects[activeChip].code)})` : ""}`}</button>`
                : `<a class="btn btn-sm btn-emerald" href="http://127.0.0.1:4173" target="_blank" rel="noopener">🚀 Modo local</a>`
            }
            <button type="button" class="btn btn-sm ${panelOpen ? "btn-primary" : "btn-ghost"}" id="auto-strip-toggle" title="Configurar asignaturas vigiladas, URLs de Prometeo y avisos (atajo: A)">
              ${panelOpen ? "▲ Ocultar config" : "⚙️ Configurar"}
            </button>
          </div>
        </div>

        ${queueHtml}
        ${liveLogs ? `<pre class="auto-live-log">${escapeHtml(liveLogs)}</pre>` : ""}
        ${drawerHtml}
      </div>
    `;

    // Bind bar actions
    const watchBtn = document.getElementById("auto-strip-watch");
    if (watchBtn) watchBtn.addEventListener("click", () => triggerWatch(quickTarget));

    const toggleBtn = document.getElementById("auto-strip-toggle");
    if (toggleBtn) {
      toggleBtn.addEventListener("click", () => {
        panelOpen = !panelOpen;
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

    const drawerRunAll = document.getElementById("auto-drawer-run-all");
    if (drawerRunAll) drawerRunAll.addEventListener("click", () => triggerRun("ALL"));

    const notifyBtn = document.getElementById("auto-drawer-notify");
    if (notifyBtn) {
      notifyBtn.addEventListener("click", () =>
        callBridgeEndpoint("/api/auto-test-notify", {}, "Enviando notificación de prueba...", "🔔 Notificación enviada")
      );
    }

    const discBtn = document.getElementById("auto-drawer-discover");
    if (discBtn) {
      discBtn.addEventListener("click", () =>
        callBridgeEndpoint(
          "/api/auto-discover",
          {},
          "Consultando tus programas en app.thepowermba.com...",
          "✓ Programas consultados — revisa el log"
        )
      );
    }

    const handleSaveSubj = (subj) => {
      const chk = root.querySelector(`.auto-toggle-subj[data-subj="${subj}"]`);
      const inp = root.querySelector(`.auto-promo-input[data-subj="${subj}"]`);
      const val = inp ? inp.value.trim() : "";
      const prevId = data.subjects?.[subj]?.promotionId || "";
      const enableIt = Boolean(chk?.checked) || Boolean(val && !prevId);
      saveSubjectConfig(subj, enableIt, val);
    };

    root.querySelectorAll(".auto-save-subj").forEach((btn) => {
      btn.addEventListener("click", () => handleSaveSubj(btn.dataset.subj));
    });

    root.querySelectorAll(".auto-promo-input").forEach((inp) => {
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          handleSaveSubj(inp.dataset.subj);
        }
      });
    });

    root.querySelectorAll(".auto-toggle-subj").forEach((chk) => {
      chk.addEventListener("change", () => {
        const subj = chk.dataset.subj;
        const inp = root.querySelector(`.auto-promo-input[data-subj="${subj}"]`);
        saveSubjectConfig(subj, Boolean(chk.checked), inp ? inp.value : "");
      });
    });

    root.querySelectorAll(".auto-watch-subj").forEach((btn) => {
      btn.addEventListener("click", () => triggerWatch(btn.dataset.subj));
    });

    root.querySelectorAll(".auto-transcribe-one").forEach((btn) => {
      btn.addEventListener("click", () => transcribeSingleClass(btn.dataset.fileid, btn.dataset.label));
    });
  }

  window.TRACKER_AUTO_UI = {
    init(options = {}) {
      ctx = { ...ctx, ...options };
      probeLocalBridge().then((ready) => {
        if (ready && ctx.onBridgeReady) ctx.onBridgeReady();
      });
    },
    render,
    transcribeSingleClass,
    isLocalBridge: () => localBridgeAvailable,
    openPanel() {
      panelOpen = true;
      render();
      const el = document.getElementById("sessions-auto-bar");
      if (el) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    },
    togglePanel() {
      panelOpen = !panelOpen;
      render();
      if (panelOpen) {
        const el = document.getElementById("sessions-auto-bar");
        if (el) el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    },
  };
})();
