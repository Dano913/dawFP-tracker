"use strict";

(() => {
  const STORAGE_KEY = "daw2_sync_reader_v1";

  let state = loadState();
  let active = null; // { relPath, title, docHash, docWords, speakText, wordSpans, wordsTiming, audio, rafId, autoScroll, userScrolling, lastIdx, saveTick }
  let modalBound = false;

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          positions: p.positions && typeof p.positions === "object" ? p.positions : {},
          fontSize: Number(p.fontSize) || 17,
          speed: Number(p.speed) || 1,
          autoScroll: p.autoScroll !== false,
        };
      }
    } catch {}
    return { positions: {}, fontSize: 17, speed: 1, autoScroll: true };
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {}
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function slugifyHeading(txt) {
    return String(txt || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[`*_~[\]()]/g, "")
      .replace(/[^a-z0-9\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-");
  }

  function formatMathReadable(expr) {
    return String(expr || "")
      .replace(/\\text\{([^}]+)\}/g, "$1")
      .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, "($1) / ($2)")
      .replace(/\\times/g, "×")
      .replace(/\\cdot/g, "·")
      .replace(/\\le/g, "≤")
      .replace(/\\ge/g, "≥")
      .replace(/\\neq/g, "≠")
      .replace(/\\approx/g, "≈")
      .replace(/\\to|\\rightarrow/g, "→")
      .replace(/\\leftarrow/g, "←")
      .replace(/\\pm/g, "±")
      .replace(/\\infty/g, "∞")
      .replace(/[{}]/g, "")
      .trim();
  }

  function resolveVaultAssetUrl(rawTarget, docRelPath) {
    const clean = String(rawTarget || "").trim().replace(/^['"]|['"]$/g, "");
    if (!clean) return "";
    if (/^https?:\/\//i.test(clean)) return clean;
    const baseDir = docRelPath && docRelPath.includes("/") ? docRelPath.slice(0, docRelPath.lastIndexOf("/")) : "";
    const rel = clean.startsWith("/") ? clean.slice(1) : (baseDir ? `${baseDir}/${clean}` : clean);
    return `/vault/${rel.split("/").map(encodeURIComponent).join("/")}`;
  }

  function renderInlineMd(raw, docRelPath = "") {
    // Protect inline code spans first so markdown syntax inside code is preserved literally
    const codeTokens = [];
    let src = String(raw || "").replace(/`([^`]+)`/g, (_, code) => {
      const idx = codeTokens.length;
      codeTokens.push(`<code>${escapeHtml(code)}</code>`);
      return `\u0000CODE${idx}\u0000`;
    });

    // Inline math $...$
    src = src.replace(/\$([^$\n]+)\$/g, (_, expr) => {
      const idx = codeTokens.length;
      codeTokens.push(`<span class="sr-math-inline">${escapeHtml(formatMathReadable(expr))}</span>`);
      return `\u0000CODE${idx}\u0000`;
    });

    let s = escapeHtml(src);

    // Embedded images ![alt](url)
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, url) => {
      const srcUrl = resolveVaultAssetUrl(url, docRelPath);
      return `<img class="sr-img" data-nosync="1" src="${escapeHtml(srcUrl)}" alt="${alt}" loading="lazy" />`;
    });
    // Obsidian embedded images/SVGs ![[file.png|...]]
    s = s.replace(/!\[\[([^\]|]+\.(?:png|jpe?g|webp|gif|svg))(?:\|[^\]]*)?\]\]/gi, (_, file) => {
      const srcUrl = resolveVaultAssetUrl(file, docRelPath);
      return `<img class="sr-img" data-nosync="1" src="${escapeHtml(srcUrl)}" alt="${file}" loading="lazy" />`;
    });

    // Bold + italic, bold, italic, strikethrough, Obsidian highlight
    s = s.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/__([^_]+)__/g, "<strong>$1</strong>");
    s = s.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
    s = s.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>");
    s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    s = s.replace(/==([^=]+)==/g, "<mark class=\"sr-mark\">$1</mark>");

    // Markdown links [text](url)
    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, text, url) => {
      if (url.startsWith("#")) {
        return `<a class="sr-link" href="${url}" data-sr-anchor="${url.slice(1)}">${text}</a>`;
      }
      if (/^https?:\/\//i.test(url)) {
        return `<a class="sr-link" href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`;
      }
      return `<span class="sr-link">${text}</span>`;
    });
    // Obsidian wikilinks [[target|alias]] or [[target]]
    s = s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '<span class="sr-link">$2</span>');
    s = s.replace(/\[\[([^\]]+)\]\]/g, '<span class="sr-link">$1</span>');

    // Restore protected code/math tokens
    s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)] || "");
    return s;
  }

  function renderNestedList(rawItems, ordered, docRelPath) {
    const tag = ordered ? "ol" : "ul";
    let html = `<${tag} class="sr-list">`;
    let prevIndent = rawItems[0]?.indent || 0;
    const stack = [tag];

    for (let idx = 0; idx < rawItems.length; idx++) {
      const it = rawItems[idx];
      if (it.indent > prevIndent) {
        const subTag = it.ordered ? "ol" : "ul";
        html += `<${subTag} class="sr-list sr-sublist">`;
        stack.push(subTag);
      } else if (it.indent < prevIndent) {
        while (stack.length > 1 && it.indent < prevIndent) {
          html += `</li></${stack.pop()}>`;
          prevIndent -= 2;
        }
        html += "</li>";
      } else if (idx > 0) {
        html += "</li>";
      }
      prevIndent = it.indent;
      const taskM = it.text.match(/^\[([ xX])\]\s+(.*)$/);
      if (taskM) {
        const checked = taskM[1].toLowerCase() === "x";
        html += `<li class="sr-block sr-task-item"><span class="sr-checkbox${checked ? " is-checked" : ""}" data-nosync="1" aria-hidden="true">${checked ? "☑" : "☐"}</span>${renderInlineMd(taskM[2], docRelPath)}`;
      } else {
        html += `<li class="sr-block">${renderInlineMd(it.text, docRelPath)}`;
      }
    }
    while (stack.length > 0) {
      html += `</li></${stack.pop()}>`;
    }
    return html;
  }

  // Full structured Markdown -> HTML (faithful to Obsidian: H1-H6, nested & task lists, aligned tables, callouts, code blocks, math, images, soft breaks)
  function markdownToHtml(md, docRelPath = "") {
    const lines = String(md || "").replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      // Skip blank lines and audio embed lines
      if (!trimmed) { i++; continue; }
      if (/^!\[\[.*\.(?:mp3|wav|ogg|m4a)\]\]$/i.test(trimmed)) { i++; continue; }

      // Horizontal rule
      if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
        out.push("<hr>");
        i++;
        continue;
      }

      // Display math block $$ ... $$
      if (trimmed.startsWith("$$")) {
        let expr = "";
        if (trimmed.endsWith("$$") && trimmed.length > 4) {
          expr = trimmed.slice(2, -2).trim();
          i++;
        } else {
          const mLines = [trimmed.slice(2)];
          i++;
          while (i < lines.length && !lines[i].trim().endsWith("$$")) {
            mLines.push(lines[i]);
            i++;
          }
          if (i < lines.length) {
            mLines.push(lines[i].trim().slice(0, -2));
            i++;
          }
          expr = mLines.join(" ").trim();
        }
        out.push(`<div class="sr-math-block sr-block">${escapeHtml(formatMathReadable(expr))}</div>`);
        continue;
      }

      // Fenced code block (preserved visually with language badge, excluded from word narration)
      if (trimmed.startsWith("```")) {
        const lang = trimmed.slice(3).trim();
        const codeLines = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith("```")) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        out.push(`<pre class="sr-code" data-nosync="1"${lang ? ` data-lang="${escapeHtml(lang)}"` : ""}><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
        continue;
      }

      // Heading H1–H6
      const hm = trimmed.match(/^(#{1,6})\s+(.+)$/);
      if (hm) {
        const lvl = hm[1].length;
        const hText = hm[2].trim();
        const hid = slugifyHeading(hText);
        out.push(`<h${lvl} id="sr-h-${escapeHtml(hid)}" class="sr-block">${renderInlineMd(hText, docRelPath)}</h${lvl}>`);
        i++;
        continue;
      }

      // Table (header | alignment separator | rows)
      if (trimmed.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
        const parseRow = (rowStr) =>
          rowStr.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
        const headers = parseRow(line);
        const aligns = parseRow(lines[i + 1]).map((sep) => {
          if (/^:-+:$/.test(sep)) return "center";
          if (/^-+:$/.test(sep)) return "right";
          return "left";
        });
        i += 2;
        const bodyRows = [];
        while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim() !== "") {
          bodyRows.push(parseRow(lines[i]));
          i++;
        }
        let tbl = '<div class="sr-table-wrap"><table class="sr-table"><thead><tr>';
        headers.forEach((h, ci) => {
          const al = aligns[ci] || "left";
          tbl += `<th class="sr-block" style="text-align:${al}">${renderInlineMd(h, docRelPath)}</th>`;
        });
        tbl += "</tr></thead><tbody>";
        for (const r of bodyRows) {
          tbl += "<tr>";
          r.forEach((c, ci) => {
            const al = aligns[ci] || "left";
            tbl += `<td class="sr-block" style="text-align:${al}">${renderInlineMd(c, docRelPath)}</td>`;
          });
          tbl += "</tr>";
        }
        tbl += "</tbody></table></div>";
        out.push(tbl);
        continue;
      }

      // Blockquote / Obsidian Callout
      if (trimmed.startsWith(">")) {
        const qLines = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          qLines.push(lines[i].trim().replace(/^>\s?/, ""));
          i++;
        }
        // Skip pure audio-embed callouts (> [!tip] 🎧 Audio... / > ![[...mp3]])
        if (qLines.some((l) => /!\[\[.*\.mp3\]\]/i.test(l))) continue;
        const first = qLines[0] || "";
        const cm = first.match(/^\[!(\w+)\]\s*(.*)$/);
        if (cm) {
          const kind = cm[1].toLowerCase();
          const cTitle = cm[2] || cm[1];
          const bodyHtml = qLines.slice(1).filter(Boolean).map((l) => `<p class="sr-block">${renderInlineMd(l, docRelPath)}</p>`).join("");
          out.push(`<div class="sr-callout is-${escapeHtml(kind)}"><div class="sr-callout-title sr-block">${renderInlineMd(cTitle, docRelPath)}</div>${bodyHtml}</div>`);
        } else {
          out.push(`<blockquote class="sr-quote">${qLines.filter(Boolean).map((l) => `<p class="sr-block">${renderInlineMd(l, docRelPath)}</p>`).join("")}</blockquote>`);
        }
        continue;
      }

      // Unordered or ordered list (with nesting support)
      if (/^[-*+]\s+/.test(trimmed) || /^\d+[.)]\s+/.test(trimmed)) {
        const startOrdered = /^\d+[.)]\s+/.test(trimmed);
        const items = [];
        while (i < lines.length) {
          const rawL = lines[i];
          const um = rawL.match(/^(\s*)[-*+]\s+(.+)$/);
          const om = rawL.match(/^(\s*)\d+[.)]\s+(.+)$/);
          if (um) {
            items.push({ indent: um[1].replace(/\t/g, "  ").length, ordered: false, text: um[2].trim() });
            i++;
          } else if (om) {
            items.push({ indent: om[1].replace(/\t/g, "  ").length, ordered: true, text: om[2].trim() });
            i++;
          } else {
            break;
          }
        }
        out.push(renderNestedList(items, startOrdered, docRelPath));
        continue;
      }

      // Paragraph (preserve Markdown trailing double-space soft line breaks as <br>)
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() !== "" &&
        !lines[i].trim().startsWith("#") &&
        !lines[i].trim().startsWith("```") &&
        !lines[i].trim().startsWith("$$") &&
        !lines[i].trim().startsWith(">") &&
        !/^[-*+]\s+/.test(lines[i].trim()) &&
        !/^\d+[.)]\s+/.test(lines[i].trim()) &&
        !/^(?:---+|\*\*\*+|___+)$/.test(lines[i].trim())
      ) {
        pLines.push({ text: lines[i].trim(), hardBreak: /\s{2,}$/.test(lines[i]) });
        i++;
      }
      if (pLines.length) {
        const pHtml = pLines
          .map((pl, idx) => renderInlineMd(pl.text, docRelPath) + (pl.hardBreak && idx < pLines.length - 1 ? "<br>" : idx < pLines.length - 1 ? " " : ""))
          .join("");
        out.push(`<p class="sr-block">${pHtml}</p>`);
      }
    }

    return out.join("\n");
  }

  // Wrap every speakable word in <span class="sr-word" data-w="i"> and build natural speakText
  function tokenizeDocumentDom(container) {
    const docWords = [];
    const wordSpans = [];
    const blocks = container.querySelectorAll(".sr-block");
    const blockTexts = [];

    for (const blk of blocks) {
      if (blk.closest("[data-nosync='1']")) continue;
      const startWordIdx = docWords.length;
      const blkWords = [];

      const walker = document.createTreeWalker(blk, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          const pe = node.parentElement;
          if (pe && pe.closest("[data-nosync='1']")) return NodeFilter.FILTER_REJECT;
          if (pe && pe.closest(".sr-word")) return NodeFilter.FILTER_REJECT;
          if (pe && pe.closest(".sr-block") !== blk) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      const textNodes = [];
      let cur;
      while ((cur = walker.nextNode())) textNodes.push(cur);

      for (const tn of textNodes) {
        const parts = tn.nodeValue.split(/(\s+)/);
        const frag = document.createDocumentFragment();
        for (const part of parts) {
          if (!part) continue;
          if (/^\s+$/.test(part)) {
            frag.appendChild(document.createTextNode(part));
            continue;
          }
          // Only make tokens with at least one letter or digit clickable/speakable
          if (/[\p{L}\p{N}]/u.test(part)) {
            const idx = docWords.length;
            const span = document.createElement("span");
            span.className = "sr-word";
            span.dataset.w = String(idx);
            span.textContent = part;
            frag.appendChild(span);
            docWords.push(part);
            wordSpans.push(span);
            blkWords.push(part);
          } else {
            frag.appendChild(document.createTextNode(part));
          }
        }
        tn.parentNode.replaceChild(frag, tn);
      }

      if (blkWords.length > 0) {
        blk.dataset.blockStart = String(startWordIdx);
        let line = blkWords.join(" ").trim();
        if (!/[.!?:;…]$/.test(line)) line += ".";
        blockTexts.push(line);
      }
    }

    return {
      docWords,
      wordSpans,
      speakText: blockTexts.join("\n\n"),
    };
  }

  // Binary search for active word index given current audio time (seconds)
  function findWordIndexAtTime(wordsTiming, t) {
    const n = wordsTiming.length;
    if (n === 0) return -1;
    let lo = 0;
    let hi = n - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const [s, e] = wordsTiming[mid];
      if (t >= s && t <= e + 0.08) return mid;
      if (t < s) {
        hi = mid - 1;
      } else {
        ans = mid;
        lo = mid + 1;
      }
    }
    return ans;
  }

  function ensureModal() {
    let modal = document.getElementById("modal-sync-reader");
    if (modal) return modal;

    modal = document.createElement("div");
    modal.id = "modal-sync-reader";
    modal.className = "modal-backdrop hidden";
    modal.innerHTML = `
      <div class="modal-card sync-reader-modal" role="dialog" aria-modal="true" aria-labelledby="sr-title">
        <div class="sr-header">
          <div class="sr-head-left">
            <h2 id="sr-title">📖🎧 Lectura sincronizada</h2>
            <div id="sr-sub" class="sr-sub"></div>
          </div>
          <div class="sr-head-actions">
            <button type="button" class="btn btn-sm btn-ghost" id="sr-font-dec" title="Reducir letra">A-</button>
            <button type="button" class="btn btn-sm btn-ghost" id="sr-font-inc" title="Aumentar letra">A+</button>
            <button type="button" class="btn btn-sm btn-ghost" id="sr-autoscroll-btn" title="Activar/desactivar desplazamiento automático">⬇ Auto-scroll</button>
            <a id="sr-obsidian-link" class="btn btn-sm btn-ghost" href="#" title="Abrir en Obsidian">🟣 Obsidian</a>
            <button type="button" class="icon-btn" id="sr-close" title="Cerrar (Esc)">✕</button>
          </div>
        </div>

        <div id="sr-banner" class="sr-banner hidden"></div>

        <div id="sr-body" class="sr-body"></div>

        <div class="sr-player">
          <div class="sr-player-controls">
            <button type="button" class="btn btn-sm btn-ghost" id="sr-back10" title="Retroceder 10s">⏪ 10s</button>
            <button type="button" class="btn btn-sm btn-primary" id="sr-play" title="Reproducir / Pausar (Espacio)">▶ Reproducir</button>
            <button type="button" class="btn btn-sm btn-ghost" id="sr-fwd10" title="Avanzar 10s">10s ⏩</button>
            <span id="sr-time" class="sr-time">0:00 / 0:00</span>
            <input type="range" id="sr-seek" class="sr-seek" min="0" max="100" step="0.1" value="0" />
            <select id="sr-speed" class="reason-select sr-speed" title="Velocidad de reproducción">
              <option value="0.75">0.75×</option>
              <option value="1">1×</option>
              <option value="1.25">1.25×</option>
              <option value="1.5">1.5×</option>
              <option value="1.75">1.75×</option>
              <option value="2">2×</option>
            </select>
          </div>
          <audio id="sr-audio" preload="metadata" style="display:none"></audio>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    return modal;
  }

  function bindModalEvents() {
    if (modalBound) return;
    modalBound = true;
    const modal = ensureModal();
    const audio = document.getElementById("sr-audio");
    const playBtn = document.getElementById("sr-play");
    const seek = document.getElementById("sr-seek");
    const speedSel = document.getElementById("sr-speed");
    const bodyEl = document.getElementById("sr-body");

    document.getElementById("sr-close").addEventListener("click", closeReader);
    modal.addEventListener("click", (ev) => {
      if (ev.target === modal) closeReader();
    });

    document.getElementById("sr-font-dec").addEventListener("click", () => {
      state.fontSize = Math.max(13, state.fontSize - 1);
      bodyEl.style.fontSize = `${state.fontSize}px`;
      saveState();
    });
    document.getElementById("sr-font-inc").addEventListener("click", () => {
      state.fontSize = Math.min(26, state.fontSize + 1);
      bodyEl.style.fontSize = `${state.fontSize}px`;
      saveState();
    });

    document.getElementById("sr-autoscroll-btn").addEventListener("click", () => {
      state.autoScroll = !state.autoScroll;
      if (active) active.userScrolling = false;
      updateAutoScrollButton();
      saveState();
    });

    playBtn.addEventListener("click", togglePlay);
    document.getElementById("sr-back10").addEventListener("click", () => jumpRelative(-10));
    document.getElementById("sr-fwd10").addEventListener("click", () => jumpRelative(10));

    speedSel.addEventListener("change", () => {
      state.speed = Number(speedSel.value) || 1;
      audio.playbackRate = state.speed;
      saveState();
    });

    seek.addEventListener("input", () => {
      if (!active || !Number.isFinite(audio.duration)) return;
      audio.currentTime = Number(seek.value);
      syncHighlightNow(true);
    });

    // Click word or paragraph to jump audio to exact timestamp
    bodyEl.addEventListener("click", (ev) => {
      if (!active || !active.wordsTiming?.length) return;
      const wSpan = ev.target.closest(".sr-word");
      let targetIdx = -1;
      if (wSpan && wSpan.dataset.w != null) {
        targetIdx = Number(wSpan.dataset.w);
      } else {
        const blk = ev.target.closest(".sr-block");
        if (blk && blk.dataset.blockStart != null) {
          targetIdx = Number(blk.dataset.blockStart);
        }
      }
      if (targetIdx >= 0 && targetIdx < active.wordsTiming.length) {
        const t = active.wordsTiming[targetIdx][0];
        audio.currentTime = t;
        saveCurrentPosition();
        syncHighlightNow(true);
        if (audio.paused && audio.src) {
          audio.play().catch(() => {});
        }
      }
    });

    // Detect manual wheel/touch scroll so auto-scroll never fights the user
    let scrollTimeout = null;
    bodyEl.addEventListener("wheel", () => {
      if (!active) return;
      active.userScrolling = true;
      clearTimeout(scrollTimeout);
      scrollTimeout = setTimeout(() => { if (active) active.userScrolling = false; }, 3500);
    }, { passive: true });

    audio.addEventListener("loadedmetadata", () => {
      seek.max = String(audio.duration || 100);
      audio.playbackRate = state.speed;
      if (active) {
        const savedPos = state.positions[active.relPath];
        if (typeof savedPos === "number" && savedPos > 1 && savedPos < (audio.duration - 2)) {
          audio.currentTime = savedPos;
          seek.value = String(savedPos);
        }
      }
      updateTimeDisplay();
      syncHighlightNow(true);
    });

    audio.addEventListener("play", () => {
      playBtn.textContent = "⏸ Pausar";
      startSyncLoop();
    });

    audio.addEventListener("pause", () => {
      playBtn.textContent = "▶ Reproducir";
      stopSyncLoop();
      saveCurrentPosition();
    });

    audio.addEventListener("ended", () => {
      playBtn.textContent = "▶ Repetir";
      stopSyncLoop();
      if (active) {
        state.positions[active.relPath] = 0;
        saveState();
      }
    });

    audio.addEventListener("timeupdate", () => {
      updateTimeDisplay();
      if (active) {
        const now = Date.now();
        if (now - (active.saveTick || 0) > 2500) {
          active.saveTick = now;
          saveCurrentPosition();
        }
      }
    });

    document.addEventListener("keydown", (ev) => {
      if (!active) return;
      if (ev.key === "Escape") {
        closeReader();
      } else if (ev.key === " " && !/INPUT|TEXTAREA|SELECT|BUTTON/.test(document.activeElement?.tagName || "")) {
        ev.preventDefault();
        togglePlay();
      } else if (ev.key === "ArrowLeft" && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || "")) {
        jumpRelative(-5);
      } else if (ev.key === "ArrowRight" && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || "")) {
        jumpRelative(5);
      }
    });
  }

  function updateAutoScrollButton() {
    const btn = document.getElementById("sr-autoscroll-btn");
    if (!btn) return;
    btn.classList.toggle("is-active-toggle", state.autoScroll);
    btn.textContent = state.autoScroll ? "⬇ Auto-scroll: ON" : "⬇ Auto-scroll: OFF";
  }

  function updateTimeDisplay() {
    const audio = document.getElementById("sr-audio");
    const seek = document.getElementById("sr-seek");
    const timeEl = document.getElementById("sr-time");
    if (!audio || !timeEl) return;
    const cur = audio.currentTime || 0;
    const dur = Number.isFinite(audio.duration) ? audio.duration : (active?.syncDuration || 0);
    timeEl.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
    if (seek && Number.isFinite(audio.duration)) {
      seek.max = String(audio.duration);
      seek.value = String(cur);
    }
  }

  function syncHighlightNow(forceScroll = false) {
    if (!active || !active.wordsTiming?.length) return;
    const audio = document.getElementById("sr-audio");
    const idx = findWordIndexAtTime(active.wordsTiming, audio.currentTime || 0);
    if (idx === active.lastIdx && !forceScroll) return;

    if (active.lastIdx >= 0 && active.wordSpans[active.lastIdx]) {
      active.wordSpans[active.lastIdx].classList.remove("is-speaking");
      active.wordSpans[active.lastIdx].closest(".sr-block")?.classList.remove("is-active-block");
    }
    active.lastIdx = idx;

    if (idx >= 0 && active.wordSpans[idx]) {
      const span = active.wordSpans[idx];
      span.classList.add("is-speaking");
      const blk = span.closest(".sr-block");
      if (blk) blk.classList.add("is-active-block");

      if (state.autoScroll && (!active.userScrolling || forceScroll)) {
        const bodyEl = document.getElementById("sr-body");
        if (bodyEl) {
          const bRect = bodyEl.getBoundingClientRect();
          const sRect = span.getBoundingClientRect();
          const margin = bRect.height * 0.28;
          if (sRect.top < bRect.top + margin || sRect.bottom > bRect.bottom - margin) {
            span.scrollIntoView({ behavior: "smooth", block: "center" });
          }
        }
      }
    }
  }

  function startSyncLoop() {
    stopSyncLoop();
    const step = () => {
      if (!active) return;
      syncHighlightNow(false);
      active.rafId = requestAnimationFrame(step);
    };
    if (active) active.rafId = requestAnimationFrame(step);
  }

  function stopSyncLoop() {
    if (active?.rafId) {
      cancelAnimationFrame(active.rafId);
      active.rafId = null;
    }
  }

  function saveCurrentPosition() {
    if (!active) return;
    const audio = document.getElementById("sr-audio");
    if (audio && Number.isFinite(audio.currentTime) && audio.currentTime > 0) {
      state.positions[active.relPath] = Number(audio.currentTime.toFixed(2));
      saveState();
    }
  }

  function togglePlay() {
    const audio = document.getElementById("sr-audio");
    if (!audio || !audio.src) return;
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  }

  function jumpRelative(deltaSec) {
    const audio = document.getElementById("sr-audio");
    if (!audio || !audio.src) return;
    const dur = Number.isFinite(audio.duration) ? audio.duration : 99999;
    audio.currentTime = Math.max(0, Math.min(dur, (audio.currentTime || 0) + deltaSec));
    saveCurrentPosition();
    syncHighlightNow(true);
  }

  function setControlsEnabled(enabled) {
    for (const id of ["sr-play", "sr-back10", "sr-fwd10", "sr-seek", "sr-speed"]) {
      const el = document.getElementById(id);
      if (el) el.disabled = !enabled;
    }
  }

  function showBanner(html, type = "info") {
    const el = document.getElementById("sr-banner");
    if (!el) return;
    el.className = `sr-banner is-${type}`;
    el.innerHTML = html;
  }

  function hideBanner() {
    const el = document.getElementById("sr-banner");
    if (el) el.className = "sr-banner hidden";
  }

  async function generateSyncAudioForActive() {
    if (!active) return;
    const { relPath, title, docHash, docWords, speakText } = active;
    const termTitle = `📖🎧 Generando lectura sincronizada · ${title}`;
    const term = window.TRACKER_AUTO_UI?.openCustomConsole
      ? window.TRACKER_AUTO_UI.openCustomConsole(termTitle, `Sintetizando ${docWords.length} palabras con marcas temporales WordBoundary...`)
      : null;

    showBanner(`<span>⏳ Sintetizando audio sincronizado palabra por palabra (${docWords.length} palabras)... Puedes ver el progreso en la terminal.</span>`, "info");

    try {
      const resp = await fetch("/api/sync-reader/generate?stream=1", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ relPath, speakText, docWords, docHash }),
      });

      let result = null;
      const ctype = resp.headers.get("content-type") || "";
      if (ctype.includes("text/event-stream") && resp.body) {
        const reader = resp.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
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
            if (evName === "log" && payload?.line) term?.log(payload.line);
            else if (evName === "done") result = payload;
            else if (evName === "error_evt") throw new Error(payload?.error || "Error generando audio sincronizado");
          }
        }
      } else {
        result = await resp.json().catch(() => ({}));
      }

      if (!resp.ok || !result?.ok || !result.audioUrl || !result.sync?.words) {
        throw new Error(result?.error || "No se pudo generar la sincronización palabra por palabra");
      }

      term?.finish(true, `✓ Lectura sincronizada lista (${result.sync.wordCount} palabras · ${formatTime(result.sync.duration)}).`, 900);
      if (active && active.relPath === relPath) {
        attachSyncAudio(result.audioUrl, result.sync);
        hideBanner();
        document.getElementById("sr-audio")?.play().catch(() => {});
      }
    } catch (err) {
      term?.finish(false, `✗ Error: ${err.message}`);
      showBanner(`<span>✗ ${escapeHtml(err.message)}</span> <button type="button" class="btn btn-sm btn-primary" id="sr-retry-gen">Reintentar</button>`, "error");
      document.getElementById("sr-retry-gen")?.addEventListener("click", generateSyncAudioForActive);
    }
  }

  function attachSyncAudio(audioUrl, sync) {
    if (!active) return;
    active.wordsTiming = sync.words || [];
    active.syncDuration = sync.duration || 0;
    const audio = document.getElementById("sr-audio");
    audio.src = audioUrl;
    audio.playbackRate = state.speed;
    setControlsEnabled(true);
    updateTimeDisplay();
    const sub = document.getElementById("sr-sub");
    if (sub) {
      sub.textContent = `${active.relPath} · ${active.docWords.length} palabras sincronizadas · Pulsa cualquier palabra o párrafo para saltar`;
    }
  }

  async function openReader(relPath, title = "") {
    if (!relPath) return;
    ensureModal();
    bindModalEvents();

    const modal = document.getElementById("modal-sync-reader");
    const bodyEl = document.getElementById("sr-body");
    const titleEl = document.getElementById("sr-title");
    const subEl = document.getElementById("sr-sub");
    const obsLink = document.getElementById("sr-obsidian-link");
    const audio = document.getElementById("sr-audio");
    const speedSel = document.getElementById("sr-speed");

    // Stop any previous session cleanly
    if (active) {
      saveCurrentPosition();
      stopSyncLoop();
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }

    const displayTitle = title || relPath.split("/").pop().replace(/\.md$/i, "");
    titleEl.textContent = `📖🎧 ${displayTitle}`;
    subEl.textContent = `${relPath} · Cargando documento...`;
    obsLink.href = `obsidian://open?vault=${encodeURIComponent("DAW2")}&file=${encodeURIComponent(relPath)}`;
    obsLink.dataset.vaultRel = relPath;
    bodyEl.style.fontSize = `${state.fontSize}px`;
    speedSel.value = String(state.speed);
    updateAutoScrollButton();
    setControlsEnabled(false);
    document.getElementById("sr-play").textContent = "▶ Reproducir";
    document.getElementById("sr-time").textContent = "0:00 / 0:00";
    document.getElementById("sr-seek").value = "0";
    bodyEl.innerHTML = '<div class="sr-loading">Cargando documento del vault...</div>';
    hideBanner();
    modal.classList.remove("hidden");

    try {
      const resp = await fetch(`/api/sync-reader?doc=${encodeURIComponent(relPath)}`, { cache: "no-store" });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || "Conecta desde el servidor local (PC o Tailscale) para usar Lectura sincronizada.");
      }

      bodyEl.innerHTML = markdownToHtml(data.markdown, relPath);
      const { docWords, wordSpans, speakText } = tokenizeDocumentDom(bodyEl);

      // Enable in-document TOC anchor links (#section) inside the modal
      bodyEl.querySelectorAll("a[data-sr-anchor]").forEach((a) => {
        a.addEventListener("click", (ev) => {
          ev.preventDefault();
          const targetId = `sr-h-${slugifyHeading(a.dataset.srAnchor || "")}`;
          const el = bodyEl.querySelector(`[id="${CSS.escape(targetId)}"]`);
          if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      });

      active = {
        relPath,
        title: displayTitle,
        docHash: data.docHash,
        docWords,
        speakText,
        wordSpans,
        wordsTiming: [],
        syncDuration: 0,
        rafId: null,
        userScrolling: false,
        lastIdx: -1,
        saveTick: 0,
      };

      if (data.hasSync && data.audioUrl && Array.isArray(data.sync?.words) && data.sync.words.length > 0) {
        const rawWords = data.sync.words;
        let mappedSync = data.sync;
        if (rawWords.length !== docWords.length) {
          const diffRatio = Math.abs(rawWords.length - docWords.length) / Math.max(1, docWords.length);
          if (diffRatio <= 0.15) {
            const resampled = new Array(docWords.length);
            for (let i = 0; i < docWords.length; i++) {
              const srcIdx = Math.min(rawWords.length - 1, Math.floor((i * rawWords.length) / docWords.length));
              resampled[i] = rawWords[srcIdx];
            }
            mappedSync = { ...data.sync, words: resampled };
          }
        }
        if (mappedSync.words.length === docWords.length) {
          attachSyncAudio(data.audioUrl, mappedSync);
        } else {
          subEl.textContent = `${relPath} · ${docWords.length} palabras · Audio desactualizado`;
          showBanner(
            `<span>🔄 El documento cambió bastante desde el último audio (${rawWords.length} → ${docWords.length} palabras).</span>
             <button type="button" class="btn btn-sm btn-primary" id="sr-gen-now">✨ Regenerar audio sincronizado</button>`,
            "warn"
          );
          document.getElementById("sr-gen-now")?.addEventListener("click", generateSyncAudioForActive);
        }
      } else {
        subEl.textContent = `${relPath} · ${docWords.length} palabras · Audio sincronizado pendiente de generar`;
        showBanner(
          `<span>🎙️ Este documento aún no tiene audio sincronizado palabra por palabra (${docWords.length} palabras).</span>
           <button type="button" class="btn btn-sm btn-primary" id="sr-gen-now">✨ Generar audio sincronizado ahora</button>`,
          "warn"
        );
        document.getElementById("sr-gen-now")?.addEventListener("click", generateSyncAudioForActive);
      }
    } catch (err) {
      bodyEl.innerHTML = "";
      showBanner(`<span>✗ ${escapeHtml(err.message)}</span>`, "error");
    }
  }

  function closeReader() {
    const modal = document.getElementById("modal-sync-reader");
    const audio = document.getElementById("sr-audio");
    if (active) {
      saveCurrentPosition();
      stopSyncLoop();
      if (audio) audio.pause();
      active = null;
    }
    if (document.body.classList.contains("sr-standalone")) {
      window.close();
      return;
    }
    if (modal) modal.classList.add("hidden");
  }

  function openInExternalWindow(relPath, title = "") {
    if (document.body.classList.contains("sr-standalone")) {
      return openReader(relPath, title);
    }
    const displayTitle = title || relPath.split("/").pop().replace(/\.md$/i, "");
    const params = new URLSearchParams({ doc: relPath, title: displayTitle });
    const url = `sync_reader.html?${params.toString()}`;
    const winName = "daw2_sr_" + slugifyHeading(relPath).slice(0, 40);
    const w = Math.min(1100, Math.max(760, Math.round(window.screen.availWidth * 0.62)));
    const h = Math.min(920, Math.max(640, Math.round(window.screen.availHeight * 0.86)));
    const left = Math.max(20, Math.round((window.screen.availWidth - w) / 2));
    const top = Math.max(20, Math.round((window.screen.availHeight - h) / 2));
    const features = `popup=yes,width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`;
    const popup = window.open(url, winName, features);
    if (popup && !popup.closed) {
      try { popup.focus(); } catch {}
      return;
    }
    // Fallback to inline modal only if the browser blocked the external window
    openReader(relPath, displayTitle);
  }

  // Auto-boot when loaded inside standalone resizable window (sync_reader.html)
  if (typeof document !== "undefined") {
    const bootStandalone = () => {
      if (!document.body.classList.contains("sr-standalone")) return;
      const params = new URLSearchParams(location.search);
      const doc = params.get("doc") || "";
      const title = params.get("title") || "";
      if (title) document.title = `${title} · Lectura sincronizada`;
      if (doc) openReader(doc, title);
      window.addEventListener("beforeunload", () => {
        if (active) saveCurrentPosition();
      });
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", bootStandalone);
    } else {
      bootStandalone();
    }
  }

  window.TRACKER_SYNC_READER = {
    open: openInExternalWindow,
    openInline: openReader,
    close: closeReader,
    getSavedPosition(relPath) {
      return state.positions[relPath] || 0;
    },
  };
})();
