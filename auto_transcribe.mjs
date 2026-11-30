#!/usr/bin/env node
/**
 * auto_transcribe.mjs — Vigilante, notificador y motor de auto-transcripción DAW2 (Prometeo · Caja Mágica)
 *
 * Requisitos: Node >= 22 (WebSocket y fetch nativos, cero npm install) + pdftotext + notify-send + Brave.
 *
 * Uso:
 *   node auto_transcribe.mjs --watch                 -> Solo detecta vídeos nuevos de Caja Mágica y envía notificación (PC + ntfy opcional)
 *   node auto_transcribe.mjs --file <fileId>         -> Transcribe y redacta UNA clase concreta (la que tú elijas)
 *   node auto_transcribe.mjs --subject nube          -> Escanea, extrae y redacta las clases nuevas de una asignatura
 *   node auto_transcribe.mjs                         -> Flujo completo sobre todas las asignaturas activas
 *   node auto_transcribe.mjs --scan / --redact / --sync / --discover / --publish / --test-notify
 *   node auto_transcribe.mjs --serve 4173            -> Puente local permanente en http://127.0.0.1:4173
 */

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, "auto_config.json");
const STATE_PATH = path.join(__dirname, "processed_classes.json");
const STATUS_JS_PATH = path.join(__dirname, "auto_status.js");
const CACHE_DIR = path.join(__dirname, ".auto_cache");
const TRANSCRIPTS_DIR = path.join(CACHE_DIR, "transcripts");
const PDF_TOC_DIR = path.join(CACHE_DIR, "pdf_toc");
const ENV_PATH = path.join(__dirname, ".env");
const LOCAL_URL = "http://127.0.0.1:4173";

// ---------- Helpers ----------

function loadDotEnv() {
  if (!fs.existsSync(ENV_PATH)) return;
  const lines = fs.readFileSync(ENV_PATH, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (k && !(k in process.env)) process.env[k] = v;
  }
}

function nowISO() {
  return new Date().toISOString();
}

function readJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function extractDriveFileId(text) {
  if (!text) return null;
  const m = String(text).match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/);
  return m ? m[1] : null;
}

function extractDateFromText(text) {
  if (!text) return null;
  const m = String(text).match(/(\d{2})[\/\-](\d{2})[\/\-](\d{4})/);
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function formatMs(ms) {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function shouldKeepRecording(title, config) {
  const lower = String(title || "").toLowerCase();
  for (const excl of config.excludeCampusKeywords || []) {
    if (excl && lower.includes(excl.toLowerCase())) return { keep: false, campus: excl };
  }
  const required = (config.campusFilter || "").toLowerCase();
  if (required && lower.includes(required)) {
    return { keep: true, campus: config.campusFilter };
  }
  return { keep: true, campus: config.campusFilter || "General" };
}

// ---------- Notifications (Desktop notify-send + Optional Mobile ntfy.sh) ----------

async function sendNotification(title, body, clickUrl = LOCAL_URL) {
  // 1) Native Linux Desktop Notification (CachyOS)
  try {
    execFileSync(
      "notify-send",
      [
        "--app-name=DAW2 Tracker",
        "--icon=applications-education",
        "--urgency=normal",
        title,
        body,
      ],
      { stdio: "ignore", timeout: 4000 }
    );
    console.log(`🔔 Notificación de escritorio enviada: ${title}`);
  } catch (err) {
    console.warn(`⚠ No se pudo enviar notify-send: ${err.message}`);
  }

  // 2) Optional Android/Mobile Push via ntfy.sh
  const topic = (process.env.NTFY_TOPIC || "").trim();
  if (topic) {
    try {
      const r = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
        method: "POST",
        headers: {
          Title: title,
          Tags: "mortar_board,robot",
          Click: clickUrl,
        },
        body,
      });
      if (r.ok) console.log(`📱 Notificación móvil ntfy.sh enviada (${topic})`);
      else console.warn(`⚠ ntfy.sh HTTP ${r.status}`);
    } catch (err) {
      console.warn(`⚠ Error enviando ntfy.sh: ${err.message}`);
    }
  }
}

// ---------- Native Node CDP Client (Zero dependencies) ----------

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
  }

  async connect(timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      const timer = setTimeout(() => {
        ws.close();
        reject(
          new Error(
            "Timeout conectando a Brave CDP. Si Brave muestra un aviso de depuración remota, pulsa 'Permitir'."
          )
        );
      }, timeoutMs);

      ws.addEventListener("open", () => {
        clearTimeout(timer);
        this.ws = ws;
        resolve();
      });

      ws.addEventListener("error", (err) => {
        clearTimeout(timer);
        reject(
          new Error(
            `No se pudo conectar a Brave CDP (${err?.message || "conexión rechazada"}). Comprueba brave://inspect/#remote-debugging y acepta el aviso en Brave.`
          )
        );
      });

      ws.addEventListener("message", (ev) => {
        let msg;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const { res, rej, t } = this.pending.get(msg.id);
          clearTimeout(t);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
          else res(msg.result);
        } else if (msg.method) {
          for (const fn of this.listeners) {
            try { fn(msg); } catch {}
          }
        }
      });

      ws.addEventListener("close", () => {
        for (const { rej, t } of this.pending.values()) {
          clearTimeout(t);
          rej(new Error("Conexión CDP cerrada"));
        }
        this.pending.clear();
      });
    });
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 30000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("CDP no conectado"));
    }
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((res, rej) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        rej(new Error(`Timeout CDP en ${method}`));
      }, timeoutMs);
      this.pending.set(id, { res, rej, t });
      this.ws.send(JSON.stringify(payload));
    });
  }

  onEvent(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  close() {
    try { this.ws?.close(); } catch {}
  }
}

async function connectBraveCDP(config) {
  let portFile = null;
  for (const candidate of config.braveDevToolsPortFiles || []) {
    if (fs.existsSync(candidate)) {
      portFile = candidate;
      break;
    }
  }
  if (!portFile) {
    throw new Error(
      "No se encontró DevToolsActivePort. Abre Brave y activa brave://inspect/#remote-debugging."
    );
  }
  const [port, wsPath] = fs.readFileSync(portFile, "utf8").trim().split(/\r?\n/);
  const wsUrl = `ws://127.0.0.1:${port}${wsPath}`;
  const cdp = new CDPClient(wsUrl);
  await cdp.connect();
  return cdp;
}

async function evalInSession(cdp, sessionId, expression) {
  const res = await cdp.send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
    45000
  );
  if (res.exceptionDetails) {
    const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text;
    throw new Error(`JS error en página: ${desc}`);
  }
  return res.result?.value;
}

async function openPrometeoSession(cdp, origin) {
  const { targetInfos } = await cdp.send("Target.getTargets");
  const existing = targetInfos.find((t) => t.type === "page" && (t.url || "").startsWith(origin));
  let targetId;
  let created = false;
  if (existing) {
    targetId = existing.targetId;
  } else {
    const res = await cdp.send("Target.createTarget", { url: origin, background: true });
    targetId = res.targetId;
    created = true;
    await new Promise((r) => setTimeout(r, 3500));
  }
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  return { targetId, sessionId, created };
}

// ---------- Prometeo & Google Drive Operations ----------

async function discoverPrometeoPrograms(config) {
  const cdp = await connectBraveCDP(config);
  try {
    const { targetId, sessionId, created } = await openPrometeoSession(cdp, config.prometeoOrigin);
    try {
      const data = await evalInSession(
        cdp,
        sessionId,
        `(async () => {
          const urls = ['/api/promotions', '/api/programs', '/api/me/programs', '/api/users/me'];
          const out = {};
          for (const u of urls) {
            try {
              const r = await fetch(u, { credentials: 'include' });
              if (r.ok) out[u] = await r.json();
            } catch {}
          }
          const links = Array.from(document.querySelectorAll('a[href*="/programs/"]')).map(a => ({
            href: a.getAttribute('href'),
            text: (a.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 120)
          }));
          return { origin: location.href, domLinks: links, api: out };
        })()`
      );
      console.log(JSON.stringify(data, null, 2));
    } finally {
      if (created) await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    }
  } finally {
    cdp.close();
  }
}

async function fetchPrometeoRecordings(cdp, sessionId, promotionId, moduleMatch) {
  const script = `(async () => {
    const getJson = async (u) => {
      const r = await fetch(u, { credentials: 'include' });
      if (!r.ok) throw new Error('HTTP ' + r.status + ' en ' + u);
      return r.json();
    };
    const mods = await getJson('/api/promotions/${promotionId}/modules');
    const modList = Array.isArray(mods) ? mods : (mods.data || mods.modules || []);
    const targetMod = modList.find(m => (m.title || m.name || '').toLowerCase().includes(${JSON.stringify(
      (moduleMatch || "Clases Grabadas").toLowerCase()
    )}));
    if (!targetMod) return { error: 'Módulo no encontrado', modules: modList.map(m => m.title || m.name) };
    const modId = targetMod._id || targetMod.id;
    const lessonsRes = await getJson('/api/promotions/${promotionId}/modules/' + modId + '/lessons');
    const lessons = Array.isArray(lessonsRes) ? lessonsRes : (lessonsRes.data || lessonsRes.lessons || []);
    const items = [];
    for (const lesson of lessons) {
      const lid = lesson._id || lesson.id;
      const mRes = await getJson('/api/promotions/${promotionId}/modules/' + modId + '/lessons/' + lid + '/microlearnings');
      const micros = Array.isArray(mRes) ? mRes : (mRes.data || mRes.microlearnings || []);
      for (const m of micros) {
        const mid = m._id || m.id;
        const det = await getJson('/api/promotions/${promotionId}/modules/' + modId + '/lessons/' + lid + '/microlearnings/' + mid);
        items.push({
          lessonTitle: lesson.title || lesson.name || '',
          microTitle: m.title || m.name || det.title || '',
          detail: det
        });
      }
    }
    return { moduleId: modId, moduleTitle: targetMod.title || targetMod.name, items };
  })()`;
  return evalInSession(cdp, sessionId, script);
}

async function extractDriveTranscriptViaCDP(cdp, fileId) {
  const driveUrl = `https://drive.google.com/file/d/${fileId}/view`;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", background: true });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  let playbackRequestId = null;
  let timedTextBaseUrl = null;

  const off = cdp.onEvent((msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === "Network.responseReceived") {
      const url = msg.params?.response?.url || "";
      if (url.includes("workspacevideo-pa.clients6.google.com") && url.includes("playback")) {
        playbackRequestId = msg.params.requestId;
      }
    }
  });

  try {
    await cdp.send("Network.enable", {}, sessionId);
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Page.navigate", { url: driveUrl }, sessionId);

    const deadline = Date.now() + 18000;
    while (!playbackRequestId && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 400));
    }

    if (playbackRequestId) {
      await new Promise((r) => setTimeout(r, 600));
      const bodyObj = await cdp.send("Network.getResponseBody", { requestId: playbackRequestId }, sessionId);
      const rawBody = bodyObj.base64Encoded
        ? Buffer.from(bodyObj.body, "base64").toString("utf8")
        : bodyObj.body;
      const m = rawBody.match(/"timedTextBaseUrl"\s*:\s*"([^"]+)"/) ||
                rawBody.match(/(https:\/\/[^"\\]+timedtext[^"\\]*)/);
      if (m) {
        timedTextBaseUrl = m[1].replace(/\\u0026/g, "&").replace(/\\\//g, "/");
      }
      if (timedTextBaseUrl && !timedTextBaseUrl.includes("lang=")) {
        const langM = rawBody.match(/"languageCode"\s*:\s*"(es[^"]*)"/);
        const lang = langM ? langM[1] : "es";
        const sep = timedTextBaseUrl.includes("?") ? "&" : "?";
        timedTextBaseUrl += `${sep}lang=${encodeURIComponent(lang)}&kind=asr&fmt=json3`;
      } else if (timedTextBaseUrl && !timedTextBaseUrl.includes("fmt=")) {
        timedTextBaseUrl += "&fmt=json3";
      }
    }

    if (!timedTextBaseUrl) {
      throw new Error(`No se encontró pista de subtítulos (timedtext) en Google Drive para ${fileId}`);
    }

    const json3 = await evalInSession(
      cdp,
      sessionId,
      `(async () => {
        const r = await fetch(${JSON.stringify(timedTextBaseUrl)}, { credentials: 'include' });
        if (!r.ok) throw new Error('HTTP ' + r.status + ' obteniendo timedtext');
        return r.json();
      })()`
    );

    const lines = [];
    for (const ev of json3.events || []) {
      if (!ev.segs) continue;
      const text = ev.segs.map((s) => s.utf8 || "").join("").replace(/\s+/g, " ").trim();
      if (!text) continue;
      lines.push(`[${formatMs(ev.tStartMs)}] ${text}`);
    }
    if (!lines.length) throw new Error("Transcripción vacía en json3");
    return lines.join("\n");
  } finally {
    off();
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
  }
}

/**
 * Scan Prometeo.
 * - detectOnly = true (--watch): marks new Caja Mágica videos as "detected" and sends notifications (does NOT extract/redact yet).
 * - detectOnly = false (--scan / full): also extracts Google Drive transcripts immediately.
 */
async function runScan(config, state, subjectFilter = null, detectOnly = false) {
  const filterLabel = subjectFilter ? ` [${[...subjectFilter].join(", ")}]` : "";
  const modeLabel = detectOnly ? "Vigilando vídeos nuevos" : "Escaneando y extrayendo transcripciones";
  console.log(`🔎 ${modeLabel} en Prometeo (solo ${config.campusFilter})${filterLabel}...`);

  const cdp = await connectBraveCDP(config);
  const scannedSubjects = new Set();
  const newUpcoming = [];
  const newlyDetected = [];
  let newExtracted = 0;

  try {
    const { targetId, sessionId, created } = await openPrometeoSession(cdp, config.prometeoOrigin);
    try {
      for (const [subjKey, subj] of Object.entries(config.subjects)) {
        if (subjectFilter && !subjectFilter.has(subjKey)) continue;
        if (!subj.enabled && !subjectFilter) continue;
        if (!subj.promotionId) {
          if (subjectFilter) console.warn(`  ⚠ ${subj.name} no tiene código de Prometeo en auto_config.json`);
          continue;
        }
        scannedSubjects.add(subjKey);
        console.log(`  → Consultando ${subj.name} (${subj.promotionId})...`);
        const res = await fetchPrometeoRecordings(cdp, sessionId, subj.promotionId, subj.recordingsModuleMatch);
        if (res.error) {
          console.warn(`  ⚠ ${subj.name}: ${res.error}`);
          continue;
        }

        for (const item of res.items || []) {
          const title = (item.microTitle || item.lessonTitle || "").trim();
          const detailJson = JSON.stringify(item.detail || {});
          const fileId = extractDriveFileId(detailJson);
          const date = extractDateFromText(title) || extractDateFromText(item.lessonTitle);

          if (!fileId) {
            const filterRes = shouldKeepRecording(title, config);
            if (filterRes.keep && date) {
              newUpcoming.push({ subject: subjKey, date, title });
            }
            continue;
          }

          const existing = state.records[fileId];
          if (existing) {
            // If detectOnly=false and existing was "detected", extract its transcript now
            if (!detectOnly && existing.status === "detected") {
              await extractOneIntoState(cdp, config, state, fileId);
              newExtracted++;
            }
            continue;
          }

          const filterRes = shouldKeepRecording(title, config);
          const driveUrl = `https://drive.google.com/file/d/${fileId}/view`;

          if (!filterRes.keep) {
            state.records[fileId] = {
              subject: subjKey,
              date: date || "",
              campus: filterRes.campus,
              title,
              driveUrl,
              status: "ignored_campus",
              updatedAt: nowISO(),
            };
            console.log(`  ⊘ Ignorada (${filterRes.campus}): ${title}`);
            continue;
          }

          state.records[fileId] = {
            subject: subjKey,
            date: date || "",
            campus: filterRes.campus,
            title,
            driveUrl,
            status: "detected",
            detectedAt: nowISO(),
            updatedAt: nowISO(),
          };
          newlyDetected.push({ fileId, subjectName: subj.name, code: subj.code, date: date || "sin fecha", title });
          console.log(`  🆕 Vídeo nuevo detectado (${subj.code} · ${date || "?"}): ${title}`);

          if (!detectOnly) {
            await extractOneIntoState(cdp, config, state, fileId);
            newExtracted++;
          }
        }
      }
    } finally {
      if (created) await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    }
  } finally {
    cdp.close();
  }

  const keptUpcoming = (state.upcoming || []).filter((u) => !scannedSubjects.has(u.subject));
  state.upcoming = [...keptUpcoming, ...newUpcoming];
  state.lastScanAt = nowISO();
  state.lastError = null;
  writeJson(STATE_PATH, state);

  if (newlyDetected.length > 0 && detectOnly) {
    const lines = newlyDetected.map((d) => `• ${d.subjectName} (${d.date})`).join("\n");
    await sendNotification(
      newlyDetected.length === 1
        ? `🎓 Nueva clase subida: ${newlyDetected[0].subjectName}`
        : `🎓 ${newlyDetected.length} nuevas clases subidas en Prometeo`,
      `${lines}\nAbre ${LOCAL_URL} y pulsa "Transcribir y redactar".`
    );
  }

  console.log(
    `✓ Escaneo completado: ${newlyDetected.length} nueva(s) detectada(s), ${newExtracted} extraída(s), ${newUpcoming.length} próxima(s).`
  );
  return { newlyDetected: newlyDetected.length, newExtracted };
}

async function extractOneIntoState(cdp, config, state, fileId) {
  const rec = state.records[fileId];
  if (!rec) throw new Error(`Grabación no encontrada en estado: ${fileId}`);
  console.log(`  ⬇ Extrayendo transcripción de Drive (${rec.subject} · ${rec.date || fileId})...`);
  try {
    const transcript = await extractDriveTranscriptViaCDP(cdp, fileId);
    fs.mkdirSync(TRANSCRIPTS_DIR, { recursive: true });
    const rawPath = path.join(TRANSCRIPTS_DIR, `${rec.subject}_${rec.date || "sin-fecha"}_${fileId}.txt`);
    fs.writeFileSync(rawPath, transcript + "\n", "utf8");
    state.records[fileId] = {
      ...rec,
      status: "pending_redaction",
      rawTranscriptFile: path.relative(__dirname, rawPath),
      transcriptChars: transcript.length,
      error: undefined,
      updatedAt: nowISO(),
    };
    writeJson(STATE_PATH, state);
    console.log(`    ✓ Transcripción extraída (${transcript.length} caracteres)`);
    return rawPath;
  } catch (err) {
    state.records[fileId] = { ...rec, status: "error", error: err.message, updatedAt: nowISO() };
    writeJson(STATE_PATH, state);
    throw err;
  }
}

// ---------- Stage 2: Classify Unit via PDFs & Redact Markdown via Gemini API ----------

function getSubjectUnitPdfSummaries(config, subj) {
  const subjDir = path.join(config.vaultRoot, subj.folder);
  if (!fs.existsSync(subjDir)) return "";
  fs.mkdirSync(PDF_TOC_DIR, { recursive: true });

  const units = fs
    .readdirSync(subjDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^U\d+$/i.test(d.name))
    .map((d) => d.name.toUpperCase())
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));

  const parts = [];
  for (const u of units) {
    const pdfPath = path.join(subjDir, u, "pdfPROM.pdf");
    if (!fs.existsSync(pdfPath)) continue;
    const cacheFile = path.join(PDF_TOC_DIR, `${subj.folder}_${u}.txt`);
    let summary = "";
    if (fs.existsSync(cacheFile) && fs.statSync(cacheFile).mtimeMs >= fs.statSync(pdfPath).mtimeMs) {
      summary = fs.readFileSync(cacheFile, "utf8");
    } else {
      try {
        const raw = execFileSync("pdftotext", ["-f", "1", "-l", "4", pdfPath, "-"], {
          encoding: "utf8",
          maxBuffer: 4 * 1024 * 1024,
        });
        summary = raw.replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n").slice(0, 2200);
        fs.writeFileSync(cacheFile, summary, "utf8");
      } catch {
        summary = "(No se pudo leer el PDF)";
      }
    }
    parts.push(`=== ${u} (${subj.folder}/${u}/pdfPROM.pdf) ===\n${summary}`);
  }
  return parts.join("\n\n");
}

function getNextClassSeq(vaultRoot, folder, unit, code) {
  const unitDir = path.join(vaultRoot, folder, unit);
  fs.mkdirSync(unitDir, { recursive: true });
  const rx = new RegExp(`^${unit}C(\\d+)${code}\\.md$`, "i");
  let maxN = 0;
  for (const fn of fs.readdirSync(unitDir)) {
    const m = fn.match(rx);
    if (m) maxN = Math.max(maxN, Number(m[1]));
  }
  return maxN + 1;
}

async function redactWithGemini(config, subj, rec, transcriptText, pdfSummaries) {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY no configurada en tracker_clases/.env");
  }
  const model = process.env.GEMINI_MODEL || config.geminiModel || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const prompt = `Eres un redactor técnico experto en apuntes de FP DAW 2.º para Obsidian.
Tu tarea tiene dos partes a partir de la transcripción real de una clase grabada de "${subj.name}" (grupo Caja Mágica, fecha ${rec.date || "desconocida"}):

1. CLASIFICAR la unidad exacta (U0, U1, U2, ... según los PDFs oficiales de abajo) que mejor corresponde al contenido principal impartido en la clase.
2. REDACTAR los apuntes completos, rigurosos y didácticos en español (Markdown para Obsidian), filtrando muletillas y charlas fuera de temario pero conservando TODOS los conceptos técnicos, definiciones, ejemplos, pasos de laboratorio, errores típicos, consejos de examen y preguntas/respuestas de clase.

Estructura obligatoria del Markdown:
- # ${subj.name}
- ## Unidad <N> · Clase <K_PLACEHOLDER>
- # <Título claro y descriptivo de la sesión>
- Bloque de metadatos (**Fecha:**, **Grupo:** DAW 2.º · Caja Mágica, **Correspondencia con el temario PDF:** [<unit>/pdfPROM.pdf](pdfPROM.pdf))
- > **Idea central:** ...
- Secciones numeradas separadas con --- (Objetivos de aprendizaje, desarrollo técnico detallado con tablas/bloques de código/paso a paso si aplica, Glosario de la sesión, Actividades de repaso, Referencias).
- NO inventes contenido técnico que no aparezca en la transcripción. Usa "<K_PLACEHOLDER>" literalmente en el subtítulo "## Unidad <N> · Clase <K_PLACEHOLDER>" para que el script sustituya el número secuencial exacto.

RESUMEN DE LOS PDFs DE LAS UNIDADES:
${pdfSummaries || "(Sin PDFs disponibles; elige la unidad más lógica entre U0 y U11)"}

TÍTULO DE LA CLASE EN PROMETEO:
${rec.title}

TRANSCRIPCIÓN REAL DE LA CLASE:
${transcriptText}

Devuelve EXCLUSIVAMENTE un JSON válido con esta forma exacta:
{
  "unit": "U1",
  "topicTitle": "Título corto de la sesión",
  "markdown": "# ..."
}`;

  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.25,
        responseMimeType: "application/json",
      },
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Gemini API HTTP ${resp.status}: ${errText.slice(0, 300)}`);
  }

  const data = await resp.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) throw new Error("Respuesta vacía de Gemini API");
  const parsed = JSON.parse(rawText);
  if (!parsed.unit || !/^U\d+$/i.test(parsed.unit) || !parsed.markdown) {
    throw new Error("JSON devuelto por Gemini incompleto o unidad inválida");
  }
  return {
    unit: parsed.unit.toUpperCase(),
    topicTitle: parsed.topicTitle || rec.title,
    markdown: parsed.markdown,
  };
}

async function redactOneRecord(config, state, fileId) {
  const rec = state.records[fileId];
  if (!rec) throw new Error(`No existe el registro ${fileId}`);
  const subj = config.subjects[rec.subject];
  if (!subj) throw new Error(`Asignatura desconocida: ${rec.subject}`);

  const rawPath = path.join(__dirname, rec.rawTranscriptFile || "");
  if (!rec.rawTranscriptFile || !fs.existsSync(rawPath)) {
    throw new Error("Falta la transcripción extraída; ejecuta primero la extracción de Drive.");
  }

  console.log(`✍ Redactando ${subj.name} (${rec.date || fileId})...`);
  const transcriptText = fs.readFileSync(rawPath, "utf8");
  const pdfSummaries = getSubjectUnitPdfSummaries(config, subj);
  const result = await redactWithGemini(config, subj, rec, transcriptText, pdfSummaries);
  const seq = getNextClassSeq(config.vaultRoot, subj.folder, result.unit, subj.code);
  const fileName = `${result.unit}C${seq}${subj.code}.md`;
  const relDocPath = `${subj.folder}/${result.unit}/${fileName}`;
  const absDocPath = path.join(config.vaultRoot, relDocPath);

  const finalMd = result.markdown.replace(/<K_PLACEHOLDER>/g, String(seq));
  fs.writeFileSync(absDocPath, finalMd.trimEnd() + "\n", "utf8");

  state.records[fileId] = {
    ...rec,
    status: "done",
    unit: result.unit,
    docPath: relDocPath,
    topicTitle: result.topicTitle,
    error: undefined,
    updatedAt: nowISO(),
  };
  writeJson(STATE_PATH, state);
  console.log(`  ✓ Guardado en ${relDocPath}`);
  return state.records[fileId];
}

async function processSingleFile(config, state, fileId) {
  const rec = state.records[fileId];
  if (!rec) throw new Error(`No se encontró la grabación ${fileId} en processed_classes.json`);

  // Step 1: Extract transcript from Drive if missing
  const rawExists = rec.rawTranscriptFile && fs.existsSync(path.join(__dirname, rec.rawTranscriptFile));
  if (!rawExists) {
    const cdp = await connectBraveCDP(config);
    try {
      await extractOneIntoState(cdp, config, state, fileId);
    } finally {
      cdp.close();
    }
  }

  // Step 2: Redact with Gemini if API key present
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    console.log("⚠ Transcripción extraída, pero falta GEMINI_API_KEY en .env para redactar el .md.");
    return state.records[fileId];
  }

  const doneRec = await redactOneRecord(config, state, fileId);
  await sendNotification(
    `✅ Clase redactada: ${path.basename(doneRec.docPath)}`,
    `${config.subjects[doneRec.subject]?.name || doneRec.subject} (${doneRec.date}) guardada en ${doneRec.docPath}`
  );
  return doneRec;
}

async function runRedact(config, state, subjectFilter = null) {
  const pending = Object.entries(state.records).filter(
    ([, r]) => r.status === "pending_redaction" && (!subjectFilter || subjectFilter.has(r.subject))
  );
  if (!pending.length) {
    console.log("✓ No hay transcripciones pendientes de redactar.");
    return 0;
  }

  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    console.log(
      `⚠ Hay ${pending.length} transcripción(es) extraída(s) en .auto_cache/transcripts/, pero falta GEMINI_API_KEY en .env.`
    );
    return 0;
  }

  let redacted = 0;
  for (const [fileId] of pending) {
    try {
      await redactOneRecord(config, state, fileId);
      redacted++;
    } catch (err) {
      console.error(`  ✗ Error redactando ${fileId}: ${err.message}`);
      state.records[fileId] = { ...state.records[fileId], error: err.message, updatedAt: nowISO() };
      writeJson(STATE_PATH, state);
    }
  }
  return redacted;
}

// ---------- Stage 3: Generate auto_status.js & Sync tracker_clases ----------

function runSync(config, state, doPublish = false) {
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
  const ntfyConfigured = Boolean((process.env.NTFY_TOPIC || "").trim());
  const items = Object.entries(state.records || {})
    .map(([fileId, r]) => ({
      fileId,
      subject: r.subject,
      date: r.date || "",
      campus: r.campus || "",
      title: r.title || "",
      driveUrl: r.driveUrl || "",
      status: r.status || "unknown",
      unit: r.unit || "",
      docPath: r.docPath || "",
      error: r.error || "",
      updatedAt: r.updatedAt || "",
    }))
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  const subjectsSummary = {};
  for (const [k, s] of Object.entries(config.subjects || {})) {
    const subjItems = items.filter((i) => i.subject === k);
    subjectsSummary[k] = {
      name: s.name,
      folder: s.folder,
      code: s.code,
      promotionId: s.promotionId || "",
      enabled: Boolean(s.enabled && s.promotionId),
      rawEnabled: Boolean(s.enabled),
      done: subjItems.filter((i) => i.status === "done").length,
      detected: subjItems.filter((i) => i.status === "detected").length,
      pending: subjItems.filter((i) => i.status === "pending_redaction").length,
      ignored: subjItems.filter((i) => i.status === "ignored_campus").length,
      errors: subjItems.filter((i) => i.status === "error").length,
      upcoming: (state.upcoming || []).filter((u) => u.subject === k).length,
    };
  }

  const payload = {
    generatedAt: nowISO(),
    lastRunAt: state.lastRunAt || nowISO(),
    lastScanAt: state.lastScanAt || null,
    lastError: state.lastError || null,
    campusFilter: config.campusFilter || "Caja Mágica",
    geminiConfigured,
    ntfyConfigured,
    subjects: subjectsSummary,
    items: items.filter((i) => i.status !== "ignored_campus"),
    ignoredCount: items.filter((i) => i.status === "ignored_campus").length,
    upcoming: state.upcoming || [],
  };

  fs.writeFileSync(
    STATUS_JS_PATH,
    "// Generado automáticamente por auto_transcribe.mjs\n" +
      `window.TRACKER_AUTOTRANSCRIBE = ${JSON.stringify(payload, null, 2)};\n`,
    "utf8"
  );
  console.log(`✓ Actualizado ${path.basename(STATUS_JS_PATH)}`);

  const out = execFileSync("python3", [path.join(__dirname, "sync_obsidian_index.py")], {
    encoding: "utf8",
  });
  console.log("✓ sync_obsidian_index.py:", out.trim());

  if (doPublish) {
    console.log("🚀 Ejecutando publicar.sh...");
    const pubOut = execFileSync("bash", [path.join(__dirname, "publicar.sh")], {
      encoding: "utf8",
    });
    console.log(pubOut.trim());
  }
}

// ---------- Always-on Local Bridge Server (--serve) ----------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
};

function spawnSelf(args, res, setRunning) {
  setRunning(true);
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], { cwd: __dirname });
  let logs = "";
  child.stdout.on("data", (d) => (logs += d.toString()));
  child.stderr.on("data", (d) => (logs += d.toString()));
  child.on("close", (code) => {
    setRunning(false);
    res.writeHead(code === 0 ? 200 : 500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: code === 0, exitCode: code, logs }));
  });
}

function startLocalServer(port = 4173) {
  let running = false;
  const setRunning = (v) => { running = v; };
  const ALLOWED_ORIGINS = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    "https://dano913.github.io",
  ]);

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://127.0.0.1:${port}`);
    const origin = req.headers.origin;
    if (origin && ALLOWED_ORIGINS.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Access-Control-Allow-Private-Network", "true");
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (reqUrl.pathname === "/api/auto-status" && req.method === "GET") {
      const state = readJson(STATE_PATH, { records: {}, upcoming: [] });
      const config = readJson(CONFIG_PATH, { subjects: {} });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, localBridge: true, running, state, config }));
      return;
    }

    if (reqUrl.pathname === "/api/auto-config" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      try {
        const patch = JSON.parse(body || "{}");
        const config = readJson(CONFIG_PATH, null);
        if (!config) throw new Error("auto_config.json no encontrado");
        const key = String(patch.subject || "");
        if (!config.subjects[key]) throw new Error(`Asignatura desconocida: ${key}`);
        if (typeof patch.enabled === "boolean") config.subjects[key].enabled = patch.enabled;
        if (typeof patch.promotionId === "string") {
          const raw = patch.promotionId.trim();
          const mUrl = raw.match(/\/programs\/([a-zA-Z0-9_-]+)/);
          const cleanId = mUrl ? mUrl[1] : raw.split(/[/?#]/)[0].replace(/[^a-zA-Z0-9_-]/g, "");
          config.subjects[key].promotionId = cleanId;
        }
        writeJson(CONFIG_PATH, config);
        const state = readJson(STATE_PATH, { version: 1, records: {}, upcoming: [] });
        runSync(config, state, false);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, subject: key, config: config.subjects[key] }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (reqUrl.pathname === "/api/auto-watch" && req.method === "POST") {
      if (running) {
        res.writeHead(409, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Ya hay una tarea en curso." }));
        return;
      }
      let body = "";
      for await (const chunk of req) body += chunk;
      const args = ["--watch"];
      try {
        const parsed = body ? JSON.parse(body) : {};
        if (parsed.subject && parsed.subject !== "ALL" && /^[a-z0-9_,]+$/i.test(String(parsed.subject))) {
          args.push("--subject", String(parsed.subject));
        }
      } catch {}
      spawnSelf(args, res, setRunning);
      return;
    }

    if (reqUrl.pathname === "/api/auto-transcribe-one" && req.method === "POST") {
      if (running) {
        res.writeHead(409, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Ya hay una transcripción en curso." }));
        return;
      }
      let body = "";
      for await (const chunk of req) body += chunk;
      try {
        const parsed = JSON.parse(body || "{}");
        const fileId = String(parsed.fileId || "").trim();
        if (!/^[a-zA-Z0-9_-]{10,}$/.test(fileId)) throw new Error("fileId inválido");
        spawnSelf(["--file", fileId], res, setRunning);
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (reqUrl.pathname === "/api/auto-run" && req.method === "POST") {
      if (running) {
        res.writeHead(409, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Ya hay una sincronización en curso." }));
        return;
      }
      let body = "";
      for await (const chunk of req) body += chunk;
      const args = [];
      try {
        const parsed = body ? JSON.parse(body) : {};
        if (parsed.subject && parsed.subject !== "ALL" && /^[a-z0-9_,]+$/i.test(String(parsed.subject))) {
          args.push("--subject", String(parsed.subject));
        }
      } catch {}
      spawnSelf(args, res, setRunning);
      return;
    }

    if (reqUrl.pathname === "/api/auto-discover" && req.method === "POST") {
      if (running) {
        res.writeHead(409, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Ya hay una tarea en curso." }));
        return;
      }
      spawnSelf(["--discover"], res, setRunning);
      return;
    }

    if (reqUrl.pathname === "/api/auto-test-notify" && req.method === "POST") {
      await sendNotification(
        "🔔 Prueba de DAW2 Tracker",
        `Las notificaciones funcionan correctamente. Abre ${LOCAL_URL} cuando suban una clase nueva.`
      );
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    let relPath = reqUrl.pathname === "/" ? "/index.html" : reqUrl.pathname;
    const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, "");
    const absPath = path.join(__dirname, safePath);
    if (!absPath.startsWith(__dirname) || !fs.existsSync(absPath) || fs.statSync(absPath).isDirectory()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(absPath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(absPath).pipe(res);
  });

  server.listen(port, "127.0.0.1", () => {
    console.log(`🌐 Tracker local con puente Auto-Transcripción activo en http://127.0.0.1:${port}`);
  });
}

// ---------- Main CLI ----------

async function main() {
  loadDotEnv();
  const args = process.argv.slice(2);
  const config = readJson(CONFIG_PATH, null);
  if (!config) throw new Error(`No se encontró ${CONFIG_PATH}`);
  const state = readJson(STATE_PATH, { version: 1, records: {}, upcoming: [] });

  if (args.includes("--test-notify")) {
    await sendNotification(
      "🔔 Prueba de DAW2 Tracker",
      `Notificaciones activas. Cuando suban una clase nueva te avisaré aquí (${LOCAL_URL}).`
    );
    return;
  }

  if (args.includes("--discover")) {
    await discoverPrometeoPrograms(config);
    return;
  }

  const serveIdx = args.indexOf("--serve");
  if (serveIdx !== -1) {
    const port = Number(args[serveIdx + 1]) || 4173;
    runSync(config, state, false);
    startLocalServer(port);
    return;
  }

  // Single file transcribe + redact mode (--file <fileId>)
  const fileIdx = args.indexOf("--file");
  if (fileIdx !== -1 && args[fileIdx + 1]) {
    const fileId = args[fileIdx + 1].trim();
    state.lastRunAt = nowISO();
    try {
      await processSingleFile(config, state, fileId);
      state.lastError = null;
    } catch (err) {
      state.lastError = err.message;
      writeJson(STATE_PATH, state);
      console.error(`✗ Error procesando ${fileId}: ${err.message}`);
      runSync(config, state, false);
      process.exitCode = 1;
      return;
    }
    runSync(config, state, args.includes("--publish"));
    return;
  }

  // Optional --subject filter
  let subjectFilter = null;
  const subjArgEq = args.find((a) => a.startsWith("--subject="));
  const subjArgIdx = args.indexOf("--subject");
  const rawSubj = subjArgEq
    ? subjArgEq.slice("--subject=".length)
    : subjArgIdx !== -1 && args[subjArgIdx + 1]
    ? args[subjArgIdx + 1]
    : "";
  if (rawSubj) {
    const keys = rawSubj.split(",").map((s) => s.trim()).filter(Boolean);
    for (const k of keys) {
      if (!config.subjects[k]) {
        throw new Error(`Asignatura desconocida "${k}". Válidas: ${Object.keys(config.subjects).join(", ")}`);
      }
    }
    subjectFilter = new Set(keys);
  }

  const onlyWatch = args.includes("--watch");
  const onlyScan = args.includes("--scan");
  const onlyRedact = args.includes("--redact");
  const onlySync = args.includes("--sync");
  const doPublish = args.includes("--publish");
  const runAll = !onlyWatch && !onlyScan && !onlyRedact && !onlySync;

  state.lastRunAt = nowISO();
  try {
    if (onlyWatch) {
      await runScan(config, state, subjectFilter, true);
    } else {
      if (runAll || onlyScan) await runScan(config, state, subjectFilter, false);
      if (runAll || onlyRedact) await runRedact(config, state, subjectFilter);
    }
  } catch (err) {
    state.lastError = err.message;
    writeJson(STATE_PATH, state);
    console.error(`✗ Error: ${err.message}`);
    runSync(config, state, false);
    process.exitCode = 1;
    return;
  }

  runSync(config, state, doPublish);
}

main().catch((err) => {
  console.error("✗ Error fatal:", err.message);
  process.exit(1);
});
