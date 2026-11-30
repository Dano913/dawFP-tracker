// Módulo UI para Auto-transcripción Prometeo · Caja Mágica (integrado con auto_transcribe.mjs)
(() => {
  let ctx = { showToast: () => {}, vaultName: "DAW2" };
  let localBridgeAvailable = false;
  let runningNow = false;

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
      const d = new Date(iso);
      return d.toLocaleString("es-ES", {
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

  function updateTopbarBadge() {
    const btn = document.getElementById("btn-auto");
    if (!btn) return;
    const data = getAutoData();
    const pending = (data.items || []).filter((i) => i.status === "pending_redaction").length;
    const errors = (data.items || []).filter((i) => i.status === "error").length;
    if (pending > 0) {
      btn.textContent = `🤖 Auto (${pending})`;
      btn.classList.add("btn-amber-outline");
    } else if (errors > 0) {
      btn.textContent = `🤖 Auto (!)`;
      btn.classList.add("btn-amber-outline");
    } else {
      btn.textContent = "🤖 Auto";
      btn.classList.remove("btn-amber-outline");
    }
  }

  function renderModal() {
    const data = getAutoData();
    const metaEl = document.getElementById("auto-meta-banner");
    const subjEl = document.getElementById("auto-subjects-grid");
    const listEl = document.getElementById("auto-items-list");
    const upEl = document.getElementById("auto-upcoming-list");
    const runBtn = document.getElementById("btn-auto-run-now");
    const bridgeHint = document.getElementById("auto-bridge-hint");

    if (!metaEl || !subjEl || !listEl || !upEl) return;

    const totalDone = (data.items || []).filter((i) => i.status === "done").length;
    const totalPending = (data.items || []).filter((i) => i.status === "pending_redaction").length;
    const totalUpcoming = (data.upcoming || []).length;

    metaEl.innerHTML = `
      <div class="auto-stat"><span>Último escaneo</span><strong>${escapeHtml(fmtDateTime(data.lastScanAt || data.generatedAt))}</strong></div>
      <div class="auto-stat"><span>Filtro campus</span><strong>${escapeHtml(data.campusFilter || "Caja Mágica")}</strong></div>
      <div class="auto-stat"><span>Transcritas / Pend. / Próx.</span><strong>${totalDone} ✅ · ${totalPending} ⏳ · ${totalUpcoming} 📅</strong></div>
      <div class="auto-stat"><span>Motor Gemini API</span><strong class="${data.geminiConfigured ? "txt-emerald" : "txt-amber"}">${data.geminiConfigured ? "Configurado ✓" : "Falta .env"}</strong></div>
    `;

    const subjEntries = Object.entries(data.subjects || {});
    const selEl = document.getElementById("auto-subject-select");
    if (selEl) {
      const prev = selEl.value || "ALL";
      const opts = [`<option value="ALL">Todas las activas</option>`];
      for (const [k, s] of subjEntries) {
        if (!s.enabled) continue;
        opts.push(`<option value="${escapeHtml(k)}">${escapeHtml(s.name)} (${escapeHtml(s.code)})</option>`);
      }
      selEl.innerHTML = opts.join("");
      if ([...selEl.options].some((o) => o.value === prev)) selEl.value = prev;
    }
    subjEl.innerHTML = subjEntries
      .map(([, s]) => {
        const cls = s.enabled ? "auto-subj-card is-enabled" : "auto-subj-card is-disabled";
        const badge = s.enabled
          ? `<span class="auto-badge badge-ok">Activa</span>`
          : `<span class="auto-badge badge-dim">Sin ID Prometeo</span>`;
        return `
          <div class="${cls}">
            <div class="auto-subj-top">
              <strong>${escapeHtml(s.name)}</strong>
              ${badge}
            </div>
            <div class="auto-subj-meta">
              <code>${escapeHtml(s.folder)}/U*/*${escapeHtml(s.code)}.md</code>
              <span>${s.done} ✅ · ${s.pending} ⏳ · ${s.upcoming} 📅</span>
            </div>
          </div>
        `;
      })
      .join("");

    if (!data.items || !data.items.length) {
      listEl.innerHTML = `<div class="auto-empty">Aún no hay grabaciones registradas. Ejecuta <code>./auto_transcribe.sh</code> en tu PC.</div>`;
    } else {
      listEl.innerHTML = data.items
        .map((it) => {
          const stMap = {
            done: `<span class="auto-badge badge-ok">Redactada</span>`,
            pending_redaction: `<span class="auto-badge badge-warn">Pendiente IA</span>`,
            error: `<span class="auto-badge badge-err">Error</span>`,
          };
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
                  ${it.unit ? `<span class="auto-badge badge-unit">${escapeHtml(it.unit)}</span>` : ""}
                  ${stMap[it.status] || `<span class="auto-badge badge-dim">${escapeHtml(it.status)}</span>`}
                </div>
                <div class="auto-item-title">${escapeHtml(it.title)}</div>
              </div>
              <div class="auto-item-actions">${obsLink}${drvLink}</div>
            </div>
          `;
        })
        .join("");
    }

    if (!data.upcoming || !data.upcoming.length) {
      upEl.innerHTML = `<div class="auto-empty">Sin fechas próximas detectadas en Prometeo.</div>`;
    } else {
      upEl.innerHTML = data.upcoming
        .slice(0, 6)
        .map(
          (u) => `
          <div class="auto-up-row">
            <span class="auto-date">${escapeHtml(u.date)}</span>
            <span>${escapeHtml(u.title)}</span>
          </div>`
        )
        .join("");
    }

    if (runBtn && bridgeHint) {
      if (localBridgeAvailable) {
        runBtn.style.display = "";
        runBtn.disabled = runningNow;
        runBtn.textContent = runningNow ? "⏳ Escaneando y transcribiendo..." : "▶ Buscar y transcribir ahora";
        bridgeHint.innerHTML = `🟢 Puente local activo en <code>localhost</code> — puedes lanzar la sincronización en directo o dejar el timer automático de Linux.`;
      } else {
        runBtn.style.display = "none";
        bridgeHint.innerHTML = `ℹ️ Estás viendo la versión estática. En tu PC ejecuta <code>./auto_transcribe.sh</code> (o <code>./auto_transcribe.sh --serve</code> para activar el botón en vivo).`;
      }
    }
  }

  async function openModal() {
    await probeLocalBridge();
    renderModal();
    const el = document.getElementById("modal-auto");
    if (el) el.classList.remove("hidden");
  }

  async function triggerLiveRun() {
    if (!localBridgeAvailable || runningNow) return;
    runningNow = true;
    const logEl = document.getElementById("auto-live-log");
    if (logEl) {
      logEl.classList.remove("hidden");
      logEl.textContent = "Conectando con Brave y escaneando Prometeo...\n";
    }
    renderModal();

    try {
      const selEl = document.getElementById("auto-subject-select");
      const subject = selEl ? selEl.value : "ALL";
      const resp = await fetch("/api/auto-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject }),
      });
      const data = await resp.json();
      if (logEl) logEl.textContent = data.logs || (data.ok ? "Completado." : data.error || "Error.");
      if (data.ok) {
        ctx.showToast("✓ Auto-transcripción completada — recargando índice...");
        setTimeout(() => window.location.reload(), 1200);
      } else {
        ctx.showToast("⚠ Revisa el registro de auto-transcripción");
      }
    } catch (err) {
      if (logEl) logEl.textContent = `Error de conexión: ${err.message}`;
      ctx.showToast("✗ Error conectando con el puente local");
    } finally {
      runningNow = false;
      renderModal();
    }
  }

  function copyCommand() {
    const selEl = document.getElementById("auto-subject-select");
    const subject = selEl && selEl.value && selEl.value !== "ALL" ? ` --subject ${selEl.value}` : "";
    const cmd = `cd /home/dano/Escritorio/DAW2/tracker_clases && ./auto_transcribe.sh${subject}`;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(cmd).catch(() => {});
    }
    ctx.showToast("✓ Comando copiado al portapapeles");
  }

  window.TRACKER_AUTO_UI = {
    init(options = {}) {
      ctx = { ...ctx, ...options };
      updateTopbarBadge();
      const btn = document.getElementById("btn-auto");
      if (btn) btn.addEventListener("click", openModal);
      const runBtn = document.getElementById("btn-auto-run-now");
      if (runBtn) runBtn.addEventListener("click", triggerLiveRun);
      const copyBtn = document.getElementById("btn-auto-copy-cmd");
      if (copyBtn) copyBtn.addEventListener("click", copyCommand);
    },
    openModal,
  };
})();
