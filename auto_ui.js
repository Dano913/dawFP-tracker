// Pestaña 8: Administración de Auto-transcripción Prometeo · Caja Mágica
(() => {
  let ctx = {
    showToast: () => {},
    vaultName: "DAW2",
    applyAutoToSessions: () => 0,
    countUnappliedAuto: () => 0,
    switchToAutoTab: () => {},
  };

  let localBridgeAvailable = false;
  let bridgeProbed = false;
  let runningNow = false;
  let filterSubject = "ALL";
  let selectedRunSubject = "ALL";
  let liveLogs = "";

  function getAutoData() {
    return window.TRACKER_AUTOTRANSCRIBE || {
      generatedAt: null,
      lastRunAt: null,
      lastScanAt: null,
      lastError: null,
      campusFilter: "Caja Mágica",
      geminiConfigured: false,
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
        day: "2-digit", month: "2-digit", year: "numeric",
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
    if (bridgeProbed) return localBridgeAvailable;
    bridgeProbed = true;
    const host = window.location.hostname;
    if (host !== "127.0.0.1" && host !== "localhost") {
      localBridgeAvailable = false;
      return false;
    }
    try {
      const r = await fetch("/api/auto-status", { cache: "no-store" });
      if (!r.ok) return false;
      const d = await r.json();
      localBridgeAvailable = Boolean(d && d.localBridge);
      return localBridgeAvailable;
    } catch {
      localBridgeAvailable = false;
      return false;
    }
  }

  function updateTabBadge() {
    const tabBtn = document.getElementById("tab-btn-auto");
    if (!tabBtn) return;
    const data = getAutoData();
    const pending = (data.items || []).filter((i) => i.status === "pending_redaction").length;
    const unapplied = ctx.countUnappliedAuto ? ctx.countUnappliedAuto() : 0;
    if (pending > 0) {
      tabBtn.textContent = `🤖 Auto (${pending} ⏳)`;
    } else if (unapplied > 0) {
      tabBtn.textContent = `🤖 Auto (${unapplied} ✨)`;
    } else {
      tabBtn.textContent = "🤖 Auto";
    }
  }

  function copyText(text, msg) {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    ctx.showToast(msg || "✓ Copiado al portapapeles");
  }

  async function saveSubjectConfig(subjKey, enabled, promotionId) {
    if (!localBridgeAvailable) {
      ctx.showToast("ℹ Para guardar desde la web abre el tracker con ./auto_transcribe.sh --serve");
      return;
    }
    try {
      const resp = await fetch("/api/auto-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: subjKey, enabled, promotionId }),
      });
      const res = await resp.json();
      if (!res.ok) throw new Error(res.error || "Error guardando configuración");
      // Update in-memory data immediately
      const data = getAutoData();
      if (data.subjects && data.subjects[subjKey]) {
        data.subjects[subjKey].promotionId = res.config.promotionId || "";
        data.subjects[subjKey].rawEnabled = Boolean(res.config.enabled);
        data.subjects[subjKey].enabled = Boolean(res.config.enabled && res.config.promotionId);
      }
      ctx.showToast(`✓ Guardada configuración de ${data.subjects?.[subjKey]?.name || subjKey}`);
      render();
    } catch (err) {
      ctx.showToast(`✗ ${err.message}`);
    }
  }

  async function triggerRun(subjectKey = "ALL") {
    if (!localBridgeAvailable) {
      const flag = subjectKey && subjectKey !== "ALL" ? ` --subject ${subjectKey}` : "";
      copyText(
        `cd /home/dano/Escritorio/DAW2/tracker_clases && ./auto_transcribe.sh${flag}`,
        "✓ Comando copiado — pégalo en tu terminal"
      );
      return;
    }
    if (runningNow) return;
    runningNow = true;
    liveLogs = `Conectando con Brave y escaneando Prometeo (${subjectKey === "ALL" ? "todas las activas" : subjectKey})...\n`;
    render();
    try {
      const resp = await fetch("/api/auto-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: subjectKey }),
      });
      const res = await resp.json();
      liveLogs = res.logs || (res.ok ? "Completado." : res.error || "Error.");
      if (res.ok) {
        ctx.showToast("✓ Auto-transcripción completada — recargando índice...");
        setTimeout(() => window.location.reload(), 1200);
      } else {
        ctx.showToast("⚠ Revisa el registro de ejecución");
      }
    } catch (err) {
      liveLogs = `Error de conexión con puente local: ${err.message}`;
      ctx.showToast("✗ Error conectando con puente local");
    } finally {
      runningNow = false;
      render();
    }
  }

  async function triggerDiscover() {
    if (!localBridgeAvailable) {
      copyText(
        "cd /home/dano/Escritorio/DAW2/tracker_clases && node ./auto_transcribe.mjs --discover",
        "✓ Comando --discover copiado al portapapeles"
      );
      return;
    }
    if (runningNow) return;
    runningNow = true;
    liveLogs = "Consultando tus programas matriculados en app.thepowermba.com...\n";
    render();
    try {
      const resp = await fetch("/api/auto-discover", { method: "POST" });
      const res = await resp.json();
      liveLogs = res.logs || "Sin salida.";
      ctx.showToast(res.ok ? "✓ Programas detectados — revisa los IDs en el log" : "⚠ No se pudieron consultar programas");
    } catch (err) {
      liveLogs = `Error: ${err.message}`;
    } finally {
      runningNow = false;
      render();
    }
  }

  async function render() {
    const root = document.getElementById("auto-root");
    if (!root) return;
    await probeLocalBridge();

    const data = getAutoData();
    const subjEntries = Object.entries(data.subjects || {});
    const activeSubjCount = subjEntries.filter(([, s]) => s.enabled).length;
    const totalDone = (data.items || []).filter((i) => i.status === "done").length;
    const totalPending = (data.items || []).filter((i) => i.status === "pending_redaction").length;
    const totalUpcoming = (data.upcoming || []).length;
    const unappliedCount = ctx.countUnappliedAuto ? ctx.countUnappliedAuto() : 0;

    const filteredItems = (data.items || []).filter(
      (i) => filterSubject === "ALL" || i.subject === filterSubject
    );
    const filteredUpcoming = (data.upcoming || []).filter(
      (u) => filterSubject === "ALL" || u.subject === filterSubject
    );

    const runOptions = [
      `<option value="ALL" ${selectedRunSubject === "ALL" ? "selected" : ""}>Todas las asignaturas activas (${activeSubjCount})</option>`,
      ...subjEntries
        .filter(([, s]) => s.enabled)
        .map(
          ([k, s]) =>
            `<option value="${escapeHtml(k)}" ${selectedRunSubject === k ? "selected" : ""}>${escapeHtml(s.name)} (${escapeHtml(s.code)})</option>`
        ),
    ].join("");

    const subjCardsHtml = subjEntries
      .map(([k, s]) => {
        const isOn = Boolean(s.rawEnabled ?? s.enabled);
        const ready = Boolean(s.enabled);
        const badge = ready
          ? `<span class="auto-badge badge-ok">Automatizada</span>`
          : isOn && !s.promotionId
          ? `<span class="auto-badge badge-warn">Falta ID Prometeo</span>`
          : `<span class="auto-badge badge-dim">Desactivada</span>`;

        const runBtnLabel = localBridgeAvailable ? "▶ Ejecutar" : "📋 Comando";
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
              <span>${s.done} ✅ · ${s.pending} ⏳ · ${s.upcoming} 📅</span>
            </div>
            <div class="auto-admin-controls">
              <input
                type="text"
                class="filter-input auto-promo-input"
                data-subj="${escapeHtml(k)}"
                value="${escapeHtml(s.promotionId || "")}"
                placeholder="ID o URL de Prometeo (/programs/...)"
                ${localBridgeAvailable ? "" : "readonly"}
              />
              ${
                localBridgeAvailable
                  ? `<button type="button" class="btn btn-sm btn-primary auto-save-subj" data-subj="${escapeHtml(k)}">Guardar</button>`
                  : ""
              }
              <button type="button" class="btn btn-sm ${ready ? "btn-cyan" : "btn-ghost"} auto-run-subj" data-subj="${escapeHtml(k)}" ${ready ? "" : "disabled"}>${runBtnLabel}</button>
            </div>
          </div>
        `;
      })
      .join("");

    const chipsHtml = [
      `<button type="button" class="subj-chip ${filterSubject === "ALL" ? "active" : ""}" data-autochip="ALL">Todas</button>`,
      ...subjEntries.map(
        ([k, s]) =>
          `<button type="button" class="subj-chip ${filterSubject === k ? "active" : ""}" data-autochip="${escapeHtml(k)}">${escapeHtml(s.name)} (${s.done})</button>`
      ),
    ].join("");

    const itemsHtml = filteredItems.length
      ? filteredItems
          .map((it) => {
            const stMap = {
              done: `<span class="auto-badge badge-ok">Redactada</span>`,
              pending_redaction: `<span class="auto-badge badge-warn">Pendiente IA</span>`,
              error: `<span class="auto-badge badge-err">Error</span>`,
            };
            const sName = data.subjects?.[it.subject]?.name || it.subject;
            const obsLink = it.docPath
              ? `<a class="btn btn-sm btn-violet" href="${obsidianOpenUrl(it.docPath)}" title="Abrir ${escapeHtml(it.docPath)} en Obsidian">🟣 ${escapeHtml(it.docPath.split("/").pop())}</a>`
              : "";
            const drvLink = it.driveUrl
              ? `<a class="btn btn-sm btn-ghost" href="${escapeHtml(it.driveUrl)}" target="_blank" rel="noopener">▶ Vídeo</a>`
              : "";
            return `
              <div class="auto-item">
                <div class="auto-item-info">
                  <div class="auto-item-top">
                    <span class="auto-date">${escapeHtml(it.date || "—")}</span>
                    <span class="auto-badge badge-dim">${escapeHtml(sName)}</span>
                    ${it.unit ? `<span class="auto-badge badge-unit">${escapeHtml(it.unit)}</span>` : ""}
                    ${stMap[it.status] || `<span class="auto-badge badge-dim">${escapeHtml(it.status)}</span>`}
                  </div>
                  <div class="auto-item-title">${escapeHtml(it.title)}</div>
                </div>
                <div class="auto-item-actions">${obsLink}${drvLink}</div>
              </div>
            `;
          })
          .join("")
      : `<div class="auto-empty">No hay grabaciones registradas para este filtro.</div>`;

    const upcomingHtml = filteredUpcoming.length
      ? filteredUpcoming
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
      : `<div class="auto-empty">Sin próximas clases pendientes de vídeo.</div>`;

    root.innerHTML = `
      <div class="auto-page">
        <div class="auto-hero">
          <div>
            <h2>🤖 Auto-transcripción Prometeo · ${escapeHtml(data.campusFilter || "Caja Mágica")}</h2>
            <p class="auto-hero-sub">
              Administra qué asignaturas se transcriben automáticamente desde <code>app.thepowermba.com</code>, consulta grabaciones y sincroniza los checks de <strong>Redactada</strong> en la pestaña de Clases.
            </p>
          </div>
          <div class="auto-hero-actions">
            ${
              unappliedCount > 0
                ? `<button type="button" class="btn btn-violet" id="auto-tab-apply-checks">✨ Sincronizar ${unappliedCount} check(s) en Clases</button>`
                : `<button type="button" class="btn btn-ghost" id="auto-tab-apply-checks">✓ Checks sincronizados</button>`
            }
          </div>
        </div>

        <div class="auto-meta-banner">
          <div class="auto-stat"><span>Asignaturas activas</span><strong>${activeSubjCount} / ${subjEntries.length}</strong></div>
          <div class="auto-stat"><span>Último escaneo</span><strong>${escapeHtml(fmtDateTime(data.lastScanAt || data.generatedAt))}</strong></div>
          <div class="auto-stat"><span>Transcritas / Pend. / Próx.</span><strong>${totalDone} ✅ · ${totalPending} ⏳ · ${totalUpcoming} 📅</strong></div>
          <div class="auto-stat"><span>Motor Gemini API</span><strong class="${data.geminiConfigured ? "txt-emerald" : "txt-amber"}">${data.geminiConfigured ? "Configurado ✓" : "Falta .env"}</strong></div>
          <div class="auto-stat"><span>Modo ejecución</span><strong class="${localBridgeAvailable ? "txt-emerald" : ""}">${localBridgeAvailable ? "Puente local activo" : "Estático (GitHub Pages)"}</strong></div>
        </div>

        <div class="auto-toolbar-bar">
          <div class="auto-toolbar-left">
            <select id="auto-tab-run-select" class="filter-select filter-select-sm">${runOptions}</select>
            ${
              localBridgeAvailable
                ? `<button type="button" class="btn btn-sm btn-emerald" id="auto-tab-run-btn" ${runningNow ? "disabled" : ""}>${runningNow ? "⏳ Ejecutando..." : "▶ Buscar y transcribir ahora"}</button>`
                : ""
            }
            <button type="button" class="btn btn-sm btn-cyan" id="auto-tab-copy-btn">📋 Copiar comando</button>
            <button type="button" class="btn btn-sm btn-ghost" id="auto-tab-discover-btn" ${runningNow ? "disabled" : ""}>🔍 Descubrir IDs en Prometeo</button>
          </div>
          <div class="auto-toolbar-hint">
            ${
              localBridgeAvailable
                ? "🟢 Puedes activar/desactivar asignaturas y lanzar transcripciones en directo."
                : "ℹ️ Para editar asignaturas o ejecutar desde el navegador, abre con <code>./auto_transcribe.sh --serve</code>."
            }
          </div>
        </div>

        ${liveLogs ? `<pre class="auto-live-log">${escapeHtml(liveLogs)}</pre>` : ""}

        <div class="auto-panel">
          <h3 class="auto-section-title">1. Administración de asignaturas automatizadas</h3>
          <div class="auto-admin-grid">${subjCardsHtml}</div>
        </div>

        <div class="auto-panel">
          <div class="auto-panel-head">
            <h3 class="auto-section-title" style="margin:0;">2. Grabaciones detectadas (${escapeHtml(data.campusFilter || "Caja Mágica")})</h3>
            <div class="subject-chips" style="margin:0;">${chipsHtml}</div>
          </div>
          <div class="auto-items-list auto-items-tall">${itemsHtml}</div>
        </div>

        <div class="auto-panel">
          <h3 class="auto-section-title">3. Próximas clases programadas en Prometeo (sin vídeo aún)</h3>
          <div class="auto-upcoming-list">${upcomingHtml}</div>
        </div>
      </div>
    `;

    // Bind events
    const runSel = document.getElementById("auto-tab-run-select");
    if (runSel) {
      runSel.addEventListener("change", () => {
        selectedRunSubject = runSel.value;
      });
    }
    const runBtn = document.getElementById("auto-tab-run-btn");
    if (runBtn) runBtn.addEventListener("click", () => triggerRun(selectedRunSubject));

    const copyBtn = document.getElementById("auto-tab-copy-btn");
    if (copyBtn) {
      copyBtn.addEventListener("click", () => {
        const flag = selectedRunSubject && selectedRunSubject !== "ALL" ? ` --subject ${selectedRunSubject}` : "";
        copyText(`cd /home/dano/Escritorio/DAW2/tracker_clases && ./auto_transcribe.sh${flag}`, "✓ Comando copiado al portapapeles");
      });
    }

    const discBtn = document.getElementById("auto-tab-discover-btn");
    if (discBtn) discBtn.addEventListener("click", triggerDiscover);

    const applyBtn = document.getElementById("auto-tab-apply-checks");
    if (applyBtn) {
      applyBtn.addEventListener("click", () => {
        const applied = ctx.applyAutoToSessions ? ctx.applyAutoToSessions() : 0;
        ctx.showToast(applied > 0 ? `✓ ${applied} clase(s) marcadas como Redactadas con su unidad y enlace Obsidian` : "Todas las clases auto-redactadas ya estaban aplicadas");
        updateTabBadge();
        render();
      });
    }

    root.querySelectorAll(".auto-save-subj").forEach((btn) => {
      btn.addEventListener("click", () => {
        const subj = btn.dataset.subj;
        const chk = root.querySelector(`.auto-toggle-subj[data-subj="${subj}"]`);
        const inp = root.querySelector(`.auto-promo-input[data-subj="${subj}"]`);
        saveSubjectConfig(subj, Boolean(chk?.checked), inp ? inp.value : "");
      });
    });

    root.querySelectorAll(".auto-toggle-subj").forEach((chk) => {
      chk.addEventListener("change", () => {
        const subj = chk.dataset.subj;
        const inp = root.querySelector(`.auto-promo-input[data-subj="${subj}"]`);
        saveSubjectConfig(subj, Boolean(chk.checked), inp ? inp.value : "");
      });
    });

    root.querySelectorAll(".auto-run-subj").forEach((btn) => {
      btn.addEventListener("click", () => triggerRun(btn.dataset.subj));
    });

    root.querySelectorAll("[data-autochip]").forEach((chip) => {
      chip.addEventListener("click", () => {
        filterSubject = chip.dataset.autochip;
        render();
      });
    });

    updateTabBadge();
  }

  window.TRACKER_AUTO_UI = {
    init(options = {}) {
      ctx = { ...ctx, ...options };
      updateTabBadge();
    },
    render,
    updateTabBadge,
    openTab() {
      if (ctx.switchToAutoTab) ctx.switchToAutoTab();
    },
  };
})();
