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
import dns from "node:dns";
import crypto from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

dns.setDefaultResultOrder("ipv4first");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.join(__dirname, ".."); // scripts/ -> raíz del repo
const CONFIG_PATH = path.join(ROOT_DIR, "assets", "data", "auto_config.json");
const STATE_PATH = path.join(ROOT_DIR, "assets", "data", "processed_classes.json");
const STATUS_JS_PATH = path.join(ROOT_DIR, "src", "js", "auto_status.js");
const CACHE_DIR = path.join(ROOT_DIR, ".auto_cache");
const TRANSCRIPTS_DIR = path.join(CACHE_DIR, "transcripts");
const PDF_TOC_DIR = path.join(CACHE_DIR, "pdf_toc");
const ENV_PATH = path.join(ROOT_DIR, ".env");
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

function emitEvt(obj) {
  if (process.env.AUTO_STREAM_EVENTS === "1") {
    process.stdout.write(`@@EVT@@${JSON.stringify(obj)}\n`);
  }
}

function readJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return fallback;
  }
}

// Ruta del vault de Obsidian. Sobrescribible con la variable de entorno DAW2_VAULT_ROOT.
const DEFAULT_VAULT_ROOT = process.env.DAW2_VAULT_ROOT || "/home/dano/Documentos/Estudios/DAW2";

function loadConfig(fallback) {
  const config = readJson(CONFIG_PATH, fallback);
  if (config && process.env.DAW2_VAULT_ROOT) {
    config.vaultRoot = process.env.DAW2_VAULT_ROOT;
  }
  return config;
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

function extractVimeoVideoId(text) {
  if (!text) return null;
  const m = String(text).match(/(?:player\.)?vimeo\.com\/(?:video\/)?(\d{6,14})/);
  return m ? m[1] : null;
}

function parseWebVttToTranscript(vttText) {
  const blocks = String(vttText || "").replace(/\r\n/g, "\n").split(/\n{2,}/);
  const lines = [];
  const timeRe = /(?:(\d{2}):)?(\d{2}):(\d{2})\.\d+\s*-->/;
  for (const b of blocks) {
    const rawLines = b.split("\n").map((l) => l.trim()).filter(Boolean);
    if (rawLines.length < 2) continue;
    const tIdx = rawLines.findIndex((l) => timeRe.test(l));
    if (tIdx === -1) continue;
    const m = rawLines[tIdx].match(timeRe);
    const hrs = m[1] ? Number(m[1]) : 0;
    const mins = hrs * 60 + Number(m[2]);
    const secs = Number(m[3]);
    const ts = `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    const txt = rawLines
      .slice(tIdx + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (txt) lines.push(`[${ts}] ${txt}`);
  }
  return lines.join("\n");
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

function formatLocalYMD(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function scanLocalClassNotes(config, subj) {
  const subjDir = path.join(config.vaultRoot, subj.folder);
  const files = [];
  const byDate = new Map();
  if (!fs.existsSync(subjDir)) return { count: 0, files, byDate };
  const noteRe = new RegExp(`^(U\\d+)C(\\d+)${subj.code}\\.md$`, "i");
  for (const entry of fs.readdirSync(subjDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^U\d+$/i.test(entry.name)) continue;
    const unitDir = path.join(subjDir, entry.name);
    for (const f of fs.readdirSync(unitDir)) {
      const m = f.match(noteRe);
      if (!m) continue;
      const fullPath = path.join(unitDir, f);
      const rel = `${subj.folder}/${entry.name}/${f}`;
      const unit = m[1].toUpperCase();
      let mtimeYMD = null;
      try {
        mtimeYMD = formatLocalYMD(fs.statSync(fullPath).mtime);
      } catch {}
      const info = { unit, unitNum: Number(unit.slice(1)), seq: Number(m[2]), rel, mtimeYMD };
      files.push(info);
      try {
        const head = fs.readFileSync(fullPath, "utf8").slice(0, 1500);
        const d1 = head.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](20\d{2})\b/);
        const d2 = head.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
        const ymd = d1
          ? `${d1[3]}-${d1[2].padStart(2, "0")}-${d1[1].padStart(2, "0")}`
          : d2
          ? `${d2[1]}-${d2[2]}-${d2[3]}`
          : null;
        if (ymd && !byDate.has(ymd)) byDate.set(ymd, info);
      } catch {}
    }
  }
  files.sort((a, b) => a.unitNum - b.unitNum || a.seq - b.seq);
  return { count: files.length, files, byDate };
}

/**
 * Reconcile "detected" Prometeo videos with already-written Obsidian .md notes in DAW2/<subjectFolder>/.
 * 0) Downgrade stale/impossible "done" records (missing on disk or mtime strictly earlier than video date).
 * 1) Exact date match if the .md contains a literal date.
 * 2) Chronological 1-to-1 pairing of remaining local U*C*<CODE>.md notes whose mtime >= video date
 *    against the oldest unmatched videos, leaving truly missing/newer recordings as "detected".
 */
function reconcileWithLocalNotes(config, state, targetSubjects = null) {
  let totalChanged = 0;
  for (const [subjKey, subj] of Object.entries(config.subjects || {})) {
    if (targetSubjects && !targetSubjects.has(subjKey)) continue;
    const localNotes = scanLocalClassNotes(config, subj);
    const noteByRel = new Map(localNotes.files.map((n) => [n.rel, n]));

    // Pass 0: verify existing "done" records actually point to an existing, chronologically valid .md on disk
    for (const rec of Object.values(state.records || {})) {
      if (rec.subject !== subjKey || rec.status !== "done") continue;
      const diskExists = Boolean(rec.docPath && fs.existsSync(path.join(config.vaultRoot, rec.docPath)));
      const noteInfo = rec.docPath ? noteByRel.get(rec.docPath) : null;
      const impossibleMtime = Boolean(
        rec.reconciledFromDisk && rec.date && noteInfo?.mtimeYMD && noteInfo.mtimeYMD < rec.date
      );
      if (!diskExists || impossibleMtime) {
        rec.status = "detected";
        delete rec.docPath;
        delete rec.unit;
        delete rec.reconciledFromDisk;
        rec.updatedAt = nowISO();
        totalChanged++;
      }
    }

    if (localNotes.count === 0) continue;

    const claimedPaths = new Set();
    for (const rec of Object.values(state.records || {})) {
      if (rec.subject === subjKey && rec.status === "done" && rec.docPath) {
        claimedPaths.add(rec.docPath);
      }
    }

    const detectedEntries = Object.entries(state.records || {})
      .filter(([, rec]) => rec.subject === subjKey && rec.status === "detected")
      .sort((a, b) => (a[1].date || "9999").localeCompare(b[1].date || "9999"));
    if (detectedEntries.length === 0) continue;

    let subjReconciled = 0;

    // Pass 1: exact date match
    const remainingDetected = [];
    for (const [fileId, rec] of detectedEntries) {
      const hit = rec.date ? localNotes.byDate.get(rec.date) : null;
      if (hit && !claimedPaths.has(hit.rel)) {
        rec.status = "done";
        rec.unit = hit.unit;
        rec.docPath = hit.rel;
        rec.reconciledFromDisk = true;
        rec.updatedAt = nowISO();
        claimedPaths.add(hit.rel);
        subjReconciled++;
      } else {
        remainingDetected.push([fileId, rec]);
      }
    }

    // Pass 2: chronological pairing of unclaimed local notes (only when mtime >= video date)
    const unclaimedNotes = localNotes.files.filter((n) => !claimedPaths.has(n.rel));
    let matchedInPass2 = 0;
    for (const [, rec] of remainingDetected) {
      const idx = unclaimedNotes.findIndex(
        (n) => !claimedPaths.has(n.rel) && (!rec.date || !n.mtimeYMD || n.mtimeYMD >= rec.date)
      );
      if (idx === -1) continue;
      const note = unclaimedNotes[idx];
      rec.status = "done";
      rec.unit = note.unit;
      rec.docPath = note.rel;
      rec.reconciledFromDisk = true;
      rec.updatedAt = nowISO();
      claimedPaths.add(note.rel);
      subjReconciled++;
      matchedInPass2++;
    }

    if (subjReconciled > 0) {
      totalChanged += subjReconciled;
      const left = remainingDetected.length - matchedInPass2;
      console.log(
        `📂 Reconciliado con Obsidian (${subj.folder}): ${subjReconciled} clase(s) ya redactada(s) en disco → quedan ${left} pendiente(s)`
      );
    }
  }
  if (totalChanged > 0) writeJson(STATE_PATH, state);
  return totalChanged;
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
  let lastErr = null;

  for (const endpoint of config.braveCdpEndpoints || []) {
    try {
      const base = String(endpoint).replace(/\/+$/, "");
      const res = await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(2500) });
      if (!res.ok) continue;
      const meta = await res.json();
      if (!meta?.webSocketDebuggerUrl) continue;
      const cdp = new CDPClient(meta.webSocketDebuggerUrl);
      await cdp.connect(5000);
      return cdp;
    } catch (err) {
      lastErr = err;
    }
  }

  const candidates = (config.braveDevToolsPortFiles || []).filter((p) => fs.existsSync(p));
  if (!candidates.length) {
    throw (
      lastErr ||
      new Error(
        "No se encontró Brave CDP activo. Ejecuta Login_Brave_Prometeo (recomendado) o activa brave://inspect/#remote-debugging."
      )
    );
  }
  for (const portFile of candidates) {
    try {
      const lines = fs.readFileSync(portFile, "utf8").trim().split(/\r?\n/);
      const port = lines[0]?.trim();
      const wsPath = lines[1]?.trim();
      if (!port || !wsPath) continue;
      const wsUrl = `ws://127.0.0.1:${port}${wsPath}`;
      const cdp = new CDPClient(wsUrl);
      await cdp.connect();
      return cdp;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("No se pudo conectar a ningún perfil de Brave CDP.");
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

const PROMETEO_API_BASE = "https://api.thepowermba.com";

async function getPrometeoFirebaseToken(cdp, sessionId, allowReload = true) {
  const readToken = () =>
    evalInSession(
      cdp,
      sessionId,
      `(async () => {
        return new Promise((resolve, reject) => {
          const req = indexedDB.open('firebaseLocalStorageDb');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('firebaseLocalStorage')) return resolve(null);
            const tx = db.transaction('firebaseLocalStorage', 'readonly');
            const store = tx.objectStore('firebaseLocalStorage');
            const getAll = store.getAll();
            getAll.onsuccess = () => {
              const entry = (getAll.result || []).find(x => x && x.value && x.value.stsTokenManager);
              if (!entry) return resolve(null);
              resolve({
                accessToken: entry.value.stsTokenManager.accessToken || null,
                expirationTime: entry.value.stsTokenManager.expirationTime || 0,
              });
            };
            getAll.onerror = () => reject(getAll.error);
          };
        });
      })()`
    );

  let tok = await readToken();
  const isExpired = !tok || !tok.accessToken || (tok.expirationTime && Date.now() > tok.expirationTime - 60_000);
  if (isExpired && allowReload) {
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Page.reload", {}, sessionId);
    await new Promise((r) => setTimeout(r, 3000));
    tok = await readToken();
  }
  if (!tok || !tok.accessToken) {
    throw new Error("No se encontró sesión activa de Prometeo (Firebase token). Inicia sesión en app.thepowermba.com en Brave.");
  }
  return tok.accessToken;
}

const SUBJECT_MATCHERS = [
  { key: "nube", re: /optativo|computaci[oó]n.*nube|arquitectura.*nube|estrategias\s+de\s+nube|\bcloud\b|\bmpo\b/i },
  { key: "despliegue", re: /despliegue|implantaci[oó]n\s+de\s+arquitecturas\s+web|servidores\s+de\s+aplicaciones|administraci[oó]n\s+de\s+servidores\s+web|servicios\s+de\s+red.*despliegue/i },
  { key: "servidor", re: /entorno\s+servidor|\bdwes\b|desarrollo\s+web.*servidor|programaci[oó]n\s+en\s+el\s+servidor/i },
  { key: "cliente", re: /entorno\s+cliente|\bdwec\b|arquitecturas.*cliente\s+web|desarrollo\s+web.*cliente/i },
  { key: "interfaces", re: /dise[ñn]o.*interfaces|interfaces\s+web|\bdiw\b|planificaci[oó]n\s+de\s+interfaces/i },
  { key: "sostenib", re: /sostenibilidad|econom[ií]a\s+circular|\bods\b/i },
  { key: "ingles", re: /ingl[eé]s|\benglish\b/i },
  { key: "digitaliz", re: /digitalizaci[oó]n|transformaci[oó]n\s+digital|tecnolog[ií]as\s+habilitadoras/i },
  { key: "ipe", re: /itinerario\s+personal.*(ii|2)|empleabilidad.*(ii|2)|\bipe\s*(ii|2)\b|orientaci[oó]n\s+laboral.*ii/i },
  { key: "master", re: /m[aá]ster.*data|data\s+analytics|anal[ií]tica\s+de\s+datos|\bmda\b/i },
];

function matchSubjectKey(name) {
  const s = String(name || "");
  for (const m of SUBJECT_MATCHERS) {
    if (m.re.test(s)) return m.key;
  }
  return null;
}

async function discoverPrometeoPrograms(config) {
  const cdp = await connectBraveCDP(config);
  try {
    const { targetId, sessionId, created } = await openPrometeoSession(cdp, config.prometeoOrigin);
    try {
      const token = await getPrometeoFirebaseToken(cdp, sessionId);
      const data = await evalInSession(
        cdp,
        sessionId,
        `(async () => {
          const headers = { Authorization: 'Bearer ' + ${JSON.stringify(token)}, Accept: 'application/json' };
          const getJson = async (u) => {
            try {
              const r = await fetch(u, { headers });
              return r.ok ? await r.json() : null;
            } catch { return null; }
          };

          const me = await getJson('${PROMETEO_API_BASE}/api/users/me?active=true');
          if (!me) throw new Error('No se pudo leer /api/users/me');

          const rawPromos = me.promotions || me.user?.promotions || me.data?.promotions || [];
          const results = [];

          const collectMeta = (obj, depth = 0, ids = new Set(), texts = []) => {
            if (!obj || depth > 3) return { ids: [...ids], texts };
            if (typeof obj === 'string') {
              if (/^[a-f0-9]{24}$/i.test(obj)) ids.add(obj);
              else if (obj.length >= 3 && obj.length <= 140) texts.push(obj);
              return { ids: [...ids], texts };
            }
            if (Array.isArray(obj)) {
              for (const x of obj.slice(0, 10)) collectMeta(x, depth + 1, ids, texts);
              return { ids: [...ids], texts };
            }
            if (typeof obj === 'object') {
              for (const [k, v] of Object.entries(obj)) {
                if (/token|image|logo|avatar|url|color|icon|css|html|date|at$/i.test(k)) continue;
                collectMeta(v, depth + 1, ids, texts);
              }
            }
            return { ids: [...ids], texts };
          };

          for (const p of rawPromos) {
            const pr = (p.promotion && typeof p.promotion === 'object') ? p.promotion : p;
            const meta = collectMeta(p);
            const allText = meta.texts.join(' | ');
            const cohort = pr.name || pr.title || p.name || p.title || '';
            const isCurso2 = /2026|curso\s*2/i.test(allText);
            if (!isCurso2) continue;

            // Find the ID that actually works on /api/promotions/<id>/modules
            let workingId = '';
            let modTitles = [];
            let detName = '';
            for (const cand of meta.ids) {
              const mods = await getJson('${PROMETEO_API_BASE}/api/promotions/' + cand + '/modules');
              const mArr = Array.isArray(mods) ? mods : (mods && (mods.data || mods.modules));
              if (Array.isArray(mArr) && mArr.length > 0) {
                workingId = cand;
                modTitles = mArr.slice(0, 8).map(m => m.name || m.title || '').filter(Boolean);
                const det = await getJson('${PROMETEO_API_BASE}/api/promotions/' + cand);
                if (det) {
                  const dm = collectMeta(det);
                  detName = (det.program && det.program.name) || det.title || det.name || dm.texts.join(' | ');
                }
                break;
              }
            }

            results.push({
              cohort,
              subjectName: detName || allText || cohort,
              modTitles,
              candidateIds: meta.ids,
              workingId: workingId || meta.ids[0] || '',
              isCurso2: true,
            });
          }
          return { total: rawPromos.length, results };
        })()`
      );

      const curso2 = (data.results || []).filter((r) => r.isCurso2);
      console.log(`🎓 Promociones Curso 2 (2026) encontradas: ${curso2.length} (de ${data.total} totales)\n`);

      let assigned = 0;
      const unmatched = [];
      for (const r of curso2) {
        const key = matchSubjectKey(r.subjectName) || matchSubjectKey((r.modTitles || []).join(" | "));
        const idToUse = r.workingId || r.programId || r.promoId;
        if (key && config.subjects[key] && idToUse) {
          config.subjects[key].promotionId = idToUse;
          assigned++;
          const hint = r.modTitles?.[0] ? ` · ${r.modTitles[0]}` : "";
          console.log(`  ✓ ${config.subjects[key].name} ← "${r.subjectName}"${hint}`);
          console.log(`    ID guardado: ${idToUse}`);
        } else {
          unmatched.push(r);
        }
      }

      if (assigned > 0) {
        writeJson(CONFIG_PATH, config);
        const state = readJson(STATE_PATH, { version: 1, records: {}, upcoming: [] });
        runSync(config, state, false);
        console.log(`\n✅ ${assigned} asignatura(s) colocadas automáticamente en sus casillas.`);
      } else {
        console.log("\n⚠ No se pudo emparejar automáticamente ningún nombre.");
      }

      if (unmatched.length) {
        console.log("\nOtras promociones 2026 detectadas (sin asignar):");
        for (const u of unmatched) {
          console.log(`  • ${u.subjectName} [${(u.modTitles || []).slice(0, 2).join(" / ") || u.cohort}] → id=${u.workingId}`);
        }
      }
    } finally {
      if (created) await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    }
  } finally {
    cdp.close();
  }
}

async function fetchPrometeoRecordings(cdp, sessionId, promotionId, moduleMatch) {
  const token = await getPrometeoFirebaseToken(cdp, sessionId);
  const script = `(async () => {
    const headers = { Authorization: 'Bearer ' + ${JSON.stringify(token)}, Accept: 'application/json' };
    const getJson = async (path) => {
      const url = '${PROMETEO_API_BASE}' + path;
      const r = await fetch(url, { headers });
      if (!r.ok) throw new Error('HTTP ' + r.status + ' en ' + url);
      return r.json();
    };
    const mods = await getJson('/api/promotions/${promotionId}/modules');
    const modList = Array.isArray(mods) ? mods : (mods.data || mods.modules || []);
    const matchLower = ${JSON.stringify((moduleMatch || "Clases Grabadas").toLowerCase())};
    let targetMod = modList.find(m => (m.title || m.name || '').toLowerCase().includes(matchLower));
    if (!targetMod) {
      targetMod = modList.find(m => /clases?\\s+grabadas?|grabaciones/i.test(m.title || m.name || ''));
    }
    if (!targetMod) return { error: 'Módulo de Clases Grabadas no encontrado', modules: modList.map(m => m.title || m.name) };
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

async function extractVimeoTranscriptViaCDP(cdp, vimeoId) {
  const playerUrl = `https://player.vimeo.com/video/${vimeoId}`;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", background: true });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  try {
    await cdp.send("Network.enable", {}, sessionId);
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send(
      "Network.setExtraHTTPHeaders",
      { headers: { Referer: "https://app.thepowermba.com/" } },
      sessionId
    );
    await cdp.send("Page.navigate", { url: playerUrl }, sessionId);

    let tracks = [];
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 450));
      const found = await evalInSession(
        cdp,
        sessionId,
        `(() => {
          const t = window.playerConfig?.request?.text_tracks;
          return Array.isArray(t) && t.length > 0 ? t : null;
        })()`
      ).catch(() => null);
      if (Array.isArray(found) && found.length > 0) {
        tracks = found;
        break;
      }
    }

    if (!tracks.length) {
      throw new Error(`No se encontraron subtítulos (text_tracks) en Vimeo ${vimeoId}`);
    }

    const chosen =
      tracks.find((t) => /^es\b/i.test(String(t.lang || "")) && t.url) ||
      tracks.find((t) => t.url);
    if (!chosen?.url) {
      throw new Error(`Pista de subtítulos sin URL válida en Vimeo ${vimeoId}`);
    }

    const vttUrl = chosen.url.startsWith("http")
      ? chosen.url
      : `https://player.vimeo.com${chosen.url}`;
    const resp = await fetch(vttUrl, { headers: { Referer: "https://player.vimeo.com/" } });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} descargando VTT de Vimeo ${vimeoId}`);
    const vtt = await resp.text();
    const transcript = parseWebVttToTranscript(vtt);
    if (!transcript || transcript.length < 50) {
      throw new Error(`Transcripción VTT vacía o demasiado corta en Vimeo ${vimeoId}`);
    }
    return transcript;
  } finally {
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
  }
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
    }

    if (!timedTextBaseUrl) {
      throw new Error(`No se encontró pista de subtítulos (timedtext) en Google Drive para ${fileId}`);
    }

    const json3 = await evalInSession(
      cdp,
      sessionId,
      `(async () => {
        const base = ${JSON.stringify(timedTextBaseUrl)};
        const sep = base.includes('?') ? '&' : '?';
        let lang = 'es';
        let isAsr = true;
        try {
          const listResp = await fetch(base + sep + 'type=list&tlangs=1&asrs=1&v=${fileId}', { credentials: 'include' });
          if (listResp.ok) {
            const listXml = await listResp.text();
            const esMatch = listXml.match(/<track[^>]+lang_code="(es[^"]*)"[^>]*>/) ||
                            listXml.match(/<track[^>]+lang_code="([^"]+)"[^>]*>/);
            if (esMatch) {
              lang = esMatch[1];
              isAsr = /kind="asr"/.test(esMatch[0]);
            }
          }
        } catch {}
        const trackUrl = base + sep + 'type=track&lang=' + encodeURIComponent(lang) + (isAsr ? '&kind=asr' : '') + '&fmt=json3';
        const r = await fetch(trackUrl, { credentials: 'include' });
        if (!r.ok) throw new Error('HTTP ' + r.status + ' obteniendo timedtext (' + lang + ')');
        const raw = await r.text();
        if (!raw || !raw.trim()) {
          throw new Error('Google Drive todavía no ha generado los subtítulos automáticos de este vídeo; inténtalo de nuevo en unos minutos.');
        }
        return JSON.parse(raw);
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
          const driveFileId = extractDriveFileId(detailJson);
          const vimeoId = driveFileId ? null : extractVimeoVideoId(detailJson);
          const fileId = driveFileId || (vimeoId ? `vimeo_${vimeoId}` : null);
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
          const driveUrl = vimeoId
            ? `https://vimeo.com/${vimeoId}`
            : `https://drive.google.com/file/d/${fileId}/view`;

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

          // Check if a local .md note for this exact date already exists in Obsidian
          const localNotes = scanLocalClassNotes(config, subj);
          const matchedLocal = date ? localNotes.byDate.get(date) : null;
          if (matchedLocal) {
            state.records[fileId] = {
              subject: subjKey,
              date: date || "",
              campus: filterRes.campus,
              title,
              driveUrl,
              status: "done",
              unit: matchedLocal.unit,
              docPath: matchedLocal.rel,
              updatedAt: nowISO(),
            };
            console.log(`  ✓ Ya redactada en disco (${matchedLocal.rel}): ${title}`);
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
        }
      }
    } finally {
      if (created) await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    }

    // Reconcile against existing Obsidian .md notes BEFORE extracting or notifying!
    reconcileWithLocalNotes(config, state, scannedSubjects);

    const genuinelyNew = newlyDetected.filter((d) => state.records[d.fileId]?.status === "detected");
    for (const d of genuinelyNew) {
      console.log(`  🆕 Vídeo nuevo detectado (${d.code} · ${d.date}): ${d.title}`);
    }

    if (!detectOnly) {
      for (const [fileId, rec] of Object.entries(state.records || {})) {
        if (!scannedSubjects.has(rec.subject)) continue;
        if (rec.status === "detected") {
          await extractOneIntoState(cdp, config, state, fileId);
          newExtracted++;
        }
      }
    }

    const keptUpcoming = (state.upcoming || []).filter((u) => !scannedSubjects.has(u.subject));
    state.upcoming = [...keptUpcoming, ...newUpcoming];
    state.lastScanAt = nowISO();
    state.lastError = null;
    writeJson(STATE_PATH, state);

    if (genuinelyNew.length > 0 && detectOnly) {
      const lines = genuinelyNew.map((d) => `• ${d.subjectName} (${d.date})`).join("\n");
      await sendNotification(
        genuinelyNew.length === 1
          ? `🎓 Nueva clase subida: ${genuinelyNew[0].subjectName}`
          : `🎓 ${genuinelyNew.length} nuevas clases subidas en Prometeo`,
        `${lines}\nAbre ${LOCAL_URL} y pulsa "Transcribir y redactar".`
      );
    }

    console.log(
      `✓ Escaneo completado: ${genuinelyNew.length} nueva(s) detectada(s), ${newExtracted} extraída(s), ${newUpcoming.length} próxima(s).`
    );
    return { newlyDetected: genuinelyNew.length, newExtracted };
  } finally {
    cdp.close();
  }
}

async function extractOneIntoState(cdp, config, state, fileId) {
  const rec = state.records[fileId];
  if (!rec) throw new Error(`Grabación no encontrada en estado: ${fileId}`);
  const isVimeo = fileId.startsWith("vimeo_");
  const sourceLabel = isVimeo ? "Vimeo" : "Google Drive";
  emitEvt({ type: "stage", step: "drive", label: `Extrayendo transcripción de ${sourceLabel} (${rec.date || fileId})...` });
  console.log(`  ⬇ Extrayendo transcripción de ${sourceLabel} (${rec.subject} · ${rec.date || fileId})...`);
  try {
    const transcript = isVimeo
      ? await extractVimeoTranscriptViaCDP(cdp, fileId.slice(6))
      : await extractDriveTranscriptViaCDP(cdp, fileId);
    fs.mkdirSync(TRANSCRIPTS_DIR, { recursive: true });
    const rawPath = path.join(TRANSCRIPTS_DIR, `${rec.subject}_${rec.date || "sin-fecha"}_${fileId}.txt`);
    fs.writeFileSync(rawPath, transcript + "\n", "utf8");
    state.records[fileId] = {
      ...rec,
      status: "pending_redaction",
      rawTranscriptFile: path.relative(ROOT_DIR, rawPath),
      transcriptChars: transcript.length,
      error: undefined,
      updatedAt: nowISO(),
    };
    writeJson(STATE_PATH, state);
    emitEvt({ type: "drive_done", chars: transcript.length });
    console.log(`    ✓ Transcripción extraída (${transcript.length} caracteres)`);
    return rawPath;
  } catch (err) {
    state.records[fileId] = { ...rec, status: "error", error: err.message, updatedAt: nowISO() };
    writeJson(STATE_PATH, state);
    throw err;
  }
}

// ---------- Stage 2: Classify Unit via PDFs & Redact Markdown via Gemini API ----------

function extractRichPdfOutline(pdfPath) {
  const full = execFileSync("pdftotext", [pdfPath, "-"], {
    encoding: "utf8",
    maxBuffer: 12 * 1024 * 1024,
  });
  const cleaned = full.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const intro = cleaned.slice(0, 1600);

  // Extract headings / numbered sections across the ENTIRE PDF (pages 1..end)
  const rest = cleaned.slice(1600);
  const headings = [];
  const seen = new Set();
  for (const rawLine of rest.split("\n")) {
    const line = rawLine.trim();
    if (line.length < 4 || line.length > 110) continue;
    const isNumbered = /^(?:(?:unidad|ut|ud|tema|m[oó]dulo)\s*\d+|\d+(?:\.\d+){0,3}[.)]?\s+[A-ZÁÉÍÓÚÑ¿])/i.test(line);
    const isTitleCase = /^[A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ0-9 /:()_-]{4,80}$/.test(line) && !/[.;,]$/.test(line) && line.split(/\s+/).length <= 10;
    if ((isNumbered || isTitleCase) && !seen.has(line.toLowerCase())) {
      seen.add(line.toLowerCase());
      headings.push(line);
      if (headings.length >= 65) break;
    }
  }
  const outline = headings.length ? `\n[Epígrafes del PDF completo]\n- ${headings.join("\n- ")}` : "";
  return (intro + outline).slice(0, 3600);
}

function getSubjectUnitPdfSummaries(config, subj) {
  const subjDir = path.join(config.vaultRoot, subj.folder);
  if (!fs.existsSync(subjDir)) return { text: "", units: [] };
  fs.mkdirSync(PDF_TOC_DIR, { recursive: true });

  const units = fs
    .readdirSync(subjDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^U\d+$/i.test(d.name))
    .map((d) => d.name.toUpperCase())
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));

  const parts = [];
  const indexedUnits = [];
  for (const u of units) {
    const unitDir = path.join(subjDir, u);
    let pdfPath = path.join(unitDir, "pdfPROM.pdf");
    if (!fs.existsSync(pdfPath)) {
      const altPdf = fs.readdirSync(unitDir).find((f) => /\.pdf$/i.test(f));
      pdfPath = altPdf ? path.join(unitDir, altPdf) : "";
    }
    const temarioMd = fs.readdirSync(unitDir).find((f) => /^(?:u\d+tema[a-z0-9]+|temario.*)\.md$/i.test(f));
    if (!pdfPath && !temarioMd) continue;

    let summary = "";
    if (pdfPath && fs.existsSync(pdfPath)) {
      const cacheFile = path.join(PDF_TOC_DIR, `${subj.folder}_${u}_v2.txt`);
      if (fs.existsSync(cacheFile) && fs.statSync(cacheFile).mtimeMs >= fs.statSync(pdfPath).mtimeMs) {
        summary = fs.readFileSync(cacheFile, "utf8");
      } else {
        try {
          summary = extractRichPdfOutline(pdfPath);
          fs.writeFileSync(cacheFile, summary, "utf8");
        } catch {
          summary = "(No se pudo leer el PDF)";
        }
      }
    }
    if (temarioMd) {
      try {
        const mdLines = fs
          .readFileSync(path.join(unitDir, temarioMd), "utf8")
          .split("\n")
          .filter((l) => /^#{1,3}\s+/.test(l))
          .slice(0, 25)
          .join("\n");
        if (mdLines) summary += `\n[Temario local ${temarioMd}]\n${mdLines}`;
      } catch {}
    }

    indexedUnits.push(u);
    const labelFile = pdfPath ? `${subj.folder}/${u}/${path.basename(pdfPath)}` : `${subj.folder}/${u}/${temarioMd}`;
    parts.push(`=== ${u} (${labelFile}) ===\n${summary.trim()}`);
  }
  return { text: parts.join("\n\n"), units: indexedUnits };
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
  const primaryModel = process.env.GEMINI_MODEL || config.geminiModel || "gemini-3.8-flash";
  const candidateModels = [...new Set([
    primaryModel,
    "gemini-3.8-flash",
    "gemini-3.7-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-flash-latest",
    "gemini-flash-lite-latest",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3-flash-preview",
  ])];

  const prompt = `Eres un redactor técnico experto en apuntes de FP DAW 2.º para Obsidian.
Tu tarea tiene dos partes a partir de la transcripción real de una clase grabada de "${subj.name}" (grupo Caja Mágica, fecha ${rec.date || "desconocida"}):

1. CLASIFICAR la unidad exacta (U0, U1, U2, ...) revisando OBLIGATORIAMENTE los índices y epígrafes de TODOS los PDFs oficiales de abajo. Coteja los temas, tecnologías, comandos y conceptos realmente explicados en la transcripción con el temario de cada PDF (no te fíes solo de la fecha ni del orden, porque el profesor a veces salta de unidad).
2. REDACTAR los apuntes completos, rigurosos y didácticos en español (Markdown para Obsidian), filtrando muletillas y charlas fuera de temario pero conservando TODOS los conceptos técnicos, definiciones, ejemplos, pasos de laboratorio, errores típicos, consejos de examen y preguntas/respuestas de clase.

Estructura obligatoria del Markdown:
- # ${subj.name}
- ## Unidad <N> · Clase <K_PLACEHOLDER>
- # <Título claro y descriptivo de la sesión>
- Bloque de metadatos (**Fecha:**, **Grupo:** DAW 2.º · Caja Mágica, **Correspondencia con el temario PDF:** [<unit>/pdfPROM.pdf](pdfPROM.pdf))
- > **Idea central:** ...
- Secciones numeradas separadas con --- (Objetivos de aprendizaje, desarrollo técnico detallado con tablas/bloques de código/paso a paso si aplica, Glosario de la sesión, Actividades de repaso, Referencias).
- NO inventes contenido técnico que no aparezca en la transcripción. Usa "<K_PLACEHOLDER>" literalmente en el subtítulo "## Unidad <N> · Clase <K_PLACEHOLDER>" para que el script sustituya el número secuencial exacto.

ÍNDICES Y EPÍGRAFES DE LOS PDFs OFICIALES DE LAS UNIDADES:
${pdfSummaries || "(Sin PDFs disponibles; elige la unidad más lógica entre U0 y U11)"}

TÍTULO DE LA CLASE EN PROMETEO:
${rec.title}

TRANSCRIPCIÓN REAL DE LA CLASE:
${transcriptText}

FORMATO DE SALIDA OBLIGATORIO (texto plano Markdown, SIN envolver en bloque de código \`\`\` ni JSON):
Empieza EXACTAMENTE con estas 4 líneas de cabecera y luego el documento Markdown completo:
REASON: <1 frase explicando qué temas de la transcripción coinciden con el PDF de la unidad elegida>
UNIT: U<N>
TOPIC: <Título corto de la sesión>
===MARKDOWN===
# ${subj.name}
...`;

  const bodyStr = JSON.stringify({
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.25,
    },
  });

  let rawText = "";
  let lastErr = null;
  let usedModel = "";
  let lastFinishReason = "";
  const MARKDOWN_SEP_RE = /^===MARKDOWN[^\n]*$/m;

  for (const model of candidateModels) {
    const streamUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
    const ctrl = new AbortController();
    const connectTimer = setTimeout(() => ctrl.abort(), 12000);
    let resp;
    try {
      resp = await fetch(streamUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: bodyStr,
        signal: ctrl.signal,
      });
    } catch (netErr) {
      clearTimeout(connectTimer);
      const cause = netErr?.cause?.code || netErr?.name || netErr.message;
      lastErr = `Red/timeout en ${model} (${cause})`;
      console.log(`  ↻ ${model} sin respuesta (${cause}), probando siguiente modelo...`);
      continue;
    }
    clearTimeout(connectTimer);

    if (!resp.ok) {
      const errText = await resp.text();
      lastErr = `Gemini API HTTP ${resp.status} (${model}): ${errText.slice(0, 220)}`;
      if ([404, 429, 500, 502, 503, 504].includes(resp.status)) {
        console.log(`  ↻ ${model} devolvió HTTP ${resp.status}, probando siguiente modelo...`);
        continue;
      }
      throw new Error(lastErr);
    }

    usedModel = model;
    rawText = "";
    lastFinishReason = "";
    emitEvt({ type: "stage", step: "gemini", model, label: `Redactando apuntes en directo con ${model}...` });
    console.log(`  🤖 Modelo usado: ${model}`);

    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let sseBuf = "";
    let metaEmitted = false;
    let mdSentLen = 0;

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
        const lines = sseBuf.split(/\r?\n/);
        sseBuf = lines.pop() || "";

        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr || jsonStr === "[DONE]") continue;
          try {
            const chunk = JSON.parse(jsonStr);
            const cand = chunk?.candidates?.[0];
            if (cand?.finishReason) lastFinishReason = String(cand.finishReason);
            const piece = (cand?.content?.parts || []).map((p) => p.text || "").join("");
            if (!piece) continue;
            rawText += piece;

            const sepMatch = rawText.match(MARKDOWN_SEP_RE);
            if (sepMatch) {
              const sepIdx = sepMatch.index;
              if (!metaEmitted) {
                metaEmitted = true;
                const headerPart = rawText.slice(0, sepIdx);
                const rm = headerPart.match(/^REASON:\s*(.+)$/im);
                const um = headerPart.match(/^UNIT:\s*(U\d+)\b/im);
                const tm = headerPart.match(/^TOPIC:\s*(.+)$/im);
                emitEvt({
                  type: "meta",
                  unit: um ? um[1].toUpperCase() : "",
                  reason: rm ? rm[1].trim() : "",
                  topic: tm ? tm[1].trim() : "",
                });
              }
              const mdSoFar = rawText.slice(sepIdx + sepMatch[0].length).replace(/^\s+/, "");
              if (mdSoFar.length > mdSentLen) {
                emitEvt({ type: "md_chunk", text: mdSoFar.slice(mdSentLen) });
                mdSentLen = mdSoFar.length;
              }
            }
          } catch {
            // ignore partial JSON line
          }
        }
      }
    } catch (streamErr) {
      if (rawText.length < 1200) {
        rawText = "";
        lastErr = `Stream interrumpido en ${model}: ${streamErr.message}`;
        console.log(`  ↻ Stream cortado en ${model}, probando siguiente modelo...`);
        continue;
      }
      throw streamErr;
    }

    const minExpectedLen = transcriptText.length > 4000 ? 1200 : 300;
    const truncatedByFinish = lastFinishReason && lastFinishReason !== "STOP";
    if (truncatedByFinish || rawText.trim().length < minExpectedLen) {
      lastErr = `Respuesta incompleta en ${model} (${rawText.trim().length} chars, finishReason=${lastFinishReason || "desconocido"})`;
      console.log(`  ↻ ${lastErr}, probando siguiente modelo...`);
      rawText = "";
      continue;
    }
    break;
  }

  rawText = rawText.trim();
  if (!rawText) throw new Error(lastErr || "Respuesta vacía de Gemini API");

  const reasonMatch = rawText.match(/^REASON:\s*(.+)$/im);
  const unitMatch = rawText.match(/^UNIT:\s*(U\d+)\b/im);
  const topicMatch = rawText.match(/^TOPIC:\s*(.+)$/im);
  const sepMatch = rawText.match(MARKDOWN_SEP_RE);
  let markdown = sepMatch
    ? rawText.slice(sepMatch.index + sepMatch[0].length).trim()
    : rawText.replace(/^(?:(?:REASON|UNIT|TOPIC):[^\n]*\n)+/i, "").trim();
  markdown = markdown.replace(/^```(?:markdown|md)?\s*\n/i, "").replace(/\n```\s*$/, "").trim();

  const unit = unitMatch ? unitMatch[1].toUpperCase() : null;
  const fallbackUnit = markdown.match(/##\s+Unidad\s+(\d+)/i);
  const finalUnit = unit || (fallbackUnit ? `U${fallbackUnit[1]}` : null);
  const minMdLen = transcriptText.length > 4000 ? 1000 : 200;
  if (!finalUnit || !markdown || markdown.length < minMdLen) {
    throw new Error("Respuesta de Gemini incompleta o sin unidad identificable");
  }
  return {
    unit: finalUnit,
    reason: reasonMatch ? reasonMatch[1].trim() : "",
    topicTitle: (topicMatch ? topicMatch[1].trim() : "") || rec.title,
    markdown,
  };
}

async function redactOneRecord(config, state, fileId) {
  const rec = state.records[fileId];
  if (!rec) throw new Error(`No existe el registro ${fileId}`);
  const subj = config.subjects[rec.subject];
  if (!subj) throw new Error(`Asignatura desconocida: ${rec.subject}`);

  const rawPath = path.join(ROOT_DIR, rec.rawTranscriptFile || "");
  if (!rec.rawTranscriptFile || !fs.existsSync(rawPath)) {
    throw new Error("Falta la transcripción extraída; ejecuta primero la extracción de Drive.");
  }

  console.log(`✍ Redactando ${subj.name} (${rec.date || fileId})...`);
  emitEvt({ type: "stage", step: "pdfs", label: `Analizando PDFs oficiales en ${subj.folder}/U*/...` });
  const transcriptText = fs.readFileSync(rawPath, "utf8");
  const pdfInfo = getSubjectUnitPdfSummaries(config, subj);
  emitEvt({ type: "pdfs_ready", units: pdfInfo.units });
  if (pdfInfo.units.length) {
    console.log(`  📚 PDFs oficiales revisados (${pdfInfo.units.length}): ${pdfInfo.units.join(", ")}`);
  } else {
    console.log(`  ⚠ Sin PDFs locales en ${subj.folder}/U*/ — descarga primero los PDFs con 📥 para mayor precisión.`);
  }
  const result = await redactWithGemini(config, subj, rec, transcriptText, pdfInfo.text);
  if (result.reason) {
    console.log(`  🎯 Unidad elegida: ${result.unit} — ${result.reason}`);
  }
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
  emitEvt({
    type: "saved",
    docPath: relDocPath,
    fileName,
    unit: result.unit,
    seq,
    subjectName: subj.name,
    finalMd,
  });
  console.log(`  ✓ Guardado en ${relDocPath}`);

  // Optional Step 3: Auto-generate spoken 6-8 min class audio (.mp3) with Alvaro voice
  if (config.audio?.enabled !== false) {
    try {
      const audioRes = await generateClassAudio(config, relDocPath, {
        subjectName: subj.name,
        unit: result.unit,
        date: rec.date || "",
      });
      state.records[fileId].audioPath = audioRes.audioPath;
      state.records[fileId].audioDurationSec = audioRes.durationSec || undefined;
      state.records[fileId].updatedAt = nowISO();
      writeJson(STATE_PATH, state);
      emitEvt({
        type: "audio_ready",
        audioPath: audioRes.audioPath,
        durationSec: audioRes.durationSec,
        words: audioRes.words,
      });
    } catch (audioErr) {
      console.warn(`  ⚠ Apunte guardado, pero falló la generación de audio: ${audioErr.message}`);
    }
  }

  return state.records[fileId];
}

// ---------- Stage 2.5: Spoken Class Audio Generation (6-8 min · Gemini Script + edge-tts) ----------

const VENV_TTS_PYTHON = path.join(ROOT_DIR, ".venv-tts", "bin", "python");
const EDGE_TTS_BIN = path.join(ROOT_DIR, ".venv-tts", "bin", "edge-tts");

function sanitizeSpokenText(raw) {
  return String(raw || "")
    .replace(/^```[\s\S]*?\n/, "")
    .replace(/\n```\s*$/, "")
    .replace(/[#*_`~>|]/g, " ")
    .replace(/\[[^\]]+\]\([^\)]+\)/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function generateSpokenScriptWithGemini(config, mdContent, meta = {}) {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) throw new Error("Falta GEMINI_API_KEY en .env para redactar el guion de audio.");

  const candidateModels = [...new Set([
    config.geminiModel || "gemini-3.8-flash",
    "gemini-3.8-flash",
    "gemini-3.7-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-flash-latest",
    "gemini-flash-lite-latest",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
  ])];

  const subjLabel = meta.subjectName || "2.º de DAW";
  const unitLabel = meta.unit ? ` (${meta.unit})` : "";
  const prompt = `Eres un profesor excelente de Desarrollo de Aplicaciones Web (2.º DAW) grabando una clase explicativa en audio tipo podcast en español de España (de tú a tú, natural, clara, amena y rigurosa).

OBJETIVO DE DURACIÓN:
- Escribe un guion hablado de entre 950 y 1.150 palabras (equivale a 6–8 minutos de audio a ritmo natural). Respeta ese rango: ni un resumen telegráfico de 3 minutos ni un ladrillo de 15 minutos.

REGLAS ESTRICTAS PARA AUDIO:
1. TEXTO HABLADO PURO: prohibido usar Markdown (#, *, **, listas con guiones, tablas, URLs, emojis, acotaciones entre corchetes como [pausa] o etiquetas como "Locutor:"). Solo párrafos naturales separados por saltos de línea y puntuación que marque bien las pausas al leer en voz alta.
2. ADAPTA EL CÓDIGO AL OÍDO: NO recites código literal, llaves, etiquetas HTML, comandos largos ni sintaxis carácter por carácter. Explica en lenguaje natural qué hace cada mecanismo, cómo funciona por dentro, cuándo se usa y en qué se diferencia de las alternativas.
3. CONTENIDO IMPRESCINDIBLE:
   - Breve presentación de 1–2 frases ("Hoy repasamos ${subjLabel}${unitLabel}...").
   - Explicación fluida y conectada de todos los conceptos importantes, sus porqués, comparativas y ejemplos concretos entendibles sin pantalla.
   - Errores típicos, matices y trampas frecuentes de examen tipo test.
   - Cierre breve (~30 segundos) resumiendo las 3–5 ideas clave que hay que llevar clavadas al examen.
4. Escribe siglas o términos técnicos de forma que un sintetizador de voz en español los pronuncie bien (por ejemplo "A P I" o "API", "SQL", "JSON", "JavaScript").

APUNTES DE LA CLASE (${meta.relDocPath || ""}):
${mdContent.slice(0, 48000)}`;

  const bodyStr = JSON.stringify({
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.35 },
  });

  let lastErr = null;
  for (const model of candidateModels) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    let resp;
    try {
      resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: bodyStr,
        signal: ctrl.signal,
      });
    } catch (netErr) {
      clearTimeout(timer);
      lastErr = `Red/timeout en ${model} (${netErr?.cause?.code || netErr.message})`;
      continue;
    }
    clearTimeout(timer);

    if (!resp.ok) {
      const errText = await resp.text();
      lastErr = `Gemini HTTP ${resp.status} (${model}): ${errText.slice(0, 180)}`;
      if ([404, 429, 500, 502, 503, 504].includes(resp.status)) continue;
      throw new Error(lastErr);
    }

    const data = await resp.json();
    const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
    const cleaned = sanitizeSpokenText(text);
    if (cleaned.length >= 400) return { script: cleaned, model };
    lastErr = `Guion demasiado corto en ${model}`;
  }
  throw new Error(lastErr || "No se pudo generar el guion de audio con Gemini.");
}

// Deterministic balanced answer distribution (A/B/C/D):
// - 10 questions: each letter 2–3 times
// - 30 questions: each letter 7–8 times
// - Never 3+ identical letters in a row
function balanceAnswerDistribution(questions) {
  const n = questions.length;
  const base = Math.floor(n / 4);
  const rem = n % 4;
  const counts = [base, base, base, base];
  const letters = [0, 1, 2, 3].sort(() => Math.random() - 0.5);
  for (let i = 0; i < rem; i++) counts[letters[i]]++;

  const pool = [];
  for (let l = 0; l < 4; l++) {
    for (let k = 0; k < counts[l]; k++) pool.push(l);
  }

  let targetSeq = null;
  for (let attempt = 0; attempt < 250; attempt++) {
    const cand = [...pool];
    for (let i = cand.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [cand[i], cand[j]] = [cand[j], cand[i]];
    }
    let ok = true;
    for (let i = 2; i < cand.length; i++) {
      if (cand[i] === cand[i - 1] && cand[i] === cand[i - 2]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      targetSeq = cand;
      break;
    }
  }
  if (!targetSeq) {
    // Fallback deterministic non-streaking interleave
    targetSeq = [];
    const remCounts = [...counts];
    while (targetSeq.length < n) {
      const opts = [0, 1, 2, 3]
        .filter((l) => remCounts[l] > 0)
        .filter((l) => !(targetSeq.length >= 2 && targetSeq[targetSeq.length - 1] === l && targetSeq[targetSeq.length - 2] === l))
        .sort((a, b) => remCounts[b] - remCounts[a]);
      const pick = opts[0] ?? [0, 1, 2, 3].find((l) => remCounts[l] > 0);
      targetSeq.push(pick);
      remCounts[pick]--;
    }
  }

  return questions.map((q, idx) => {
    const wantIdx = targetSeq[idx];
    const correctText = q.options[q.answer];
    const distractors = q.options.filter((_, i) => i !== q.answer);
    for (let i = distractors.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [distractors[i], distractors[j]] = [distractors[j], distractors[i]];
    }
    const reordered = [];
    let dPtr = 0;
    for (let slot = 0; slot < 4; slot++) {
      reordered.push(slot === wantIdx ? correctText : distractors[dPtr++]);
    }
    return {
      ...q,
      options: reordered,
      answer: wantIdx,
    };
  });
}

function collectQuizSourceMaterial(config, { scope, subject, unit, classDoc }) {
  const vaultRoot = path.resolve(config.vaultRoot || DEFAULT_VAULT_ROOT);
  const subjCfg = (config.subjects || {})[subject];
  if (!subjCfg) throw new Error(`Asignatura desconocida: ${subject}`);
  const folder = subjCfg.folder;

  if (scope === "class") {
    const cleanRel = String(classDoc || "").replace(/^\/+/, "");
    const absPath = path.resolve(vaultRoot, cleanRel);
    if (!cleanRel || !absPath.startsWith(vaultRoot + path.sep) || !fs.existsSync(absPath)) {
      throw new Error(`No existe el apunte de clase: ${cleanRel || "(vacío)"}`);
    }
    const content = fs.readFileSync(absPath, "utf8");
    if (content.trim().length < 150) {
      throw new Error(`El apunte ${cleanRel} tiene demasiado poco contenido para generar 10 preguntas.`);
    }
    return {
      subjectName: subjCfg.name,
      folder,
      sourceFiles: [cleanRel],
      material: `=== APUNTE DE CLASE: ${cleanRel} ===\n${content.slice(0, 55000)}`,
    };
  }

  // Unit scope (30 questions): gather temario + all class .md files (excluding existing Cuestionarios)
  const unitId = String(unit || "").toUpperCase();
  const unitDir = path.resolve(vaultRoot, folder, unitId);
  if (!unitDir.startsWith(vaultRoot + path.sep) || !fs.existsSync(unitDir)) {
    throw new Error(`No existe la carpeta de unidad ${folder}/${unitId}`);
  }
  const entries = fs.readdirSync(unitDir).filter((f) => f.toLowerCase().endsWith(".md"));
  const quizRe = /^(?:u\d+cuest[a-z0-9]+|.*cuestionario.*)\.md$/i;
  const temarioRe = /^(?:u\d+tema[a-z0-9]+|.*temario.*)\.md$/i;
  const usable = entries.filter((f) => !quizRe.test(f));
  usable.sort((a, b) => {
    const ta = temarioRe.test(a) ? 0 : 1;
    const tb = temarioRe.test(b) ? 0 : 1;
    if (ta !== tb) return ta - tb;
    return a.localeCompare(b, "es", { numeric: true });
  });

  const chunks = [];
  const sourceFiles = [];
  let totalChars = 0;
  const MAX_CHARS = 95000;
  for (const f of usable) {
    if (totalChars >= MAX_CHARS) break;
    const rel = `${folder}/${unitId}/${f}`;
    const txt = fs.readFileSync(path.join(unitDir, f), "utf8").trim();
    if (!txt) continue;
    const slice = txt.slice(0, MAX_CHARS - totalChars);
    chunks.push(`=== ${rel} ===\n${slice}`);
    sourceFiles.push(rel);
    totalChars += slice.length;
  }

  if (chunks.length === 0) {
    throw new Error(`No hay apuntes ni temario .md en ${folder}/${unitId} para generar el cuestionario de unidad.`);
  }

  return {
    subjectName: subjCfg.name,
    folder,
    sourceFiles,
    material: chunks.join("\n\n"),
  };
}

const STOPWORDS_ES = new Set([
  "para", "como", "cual", "esta", "este", "esto", "esos", "esas", "entre", "sobre",
  "tiene", "tienen", "puede", "pueden", "donde", "todos", "todas", "cuando", "porque",
  "siguiente", "siguientes", "correcta", "incorrecta", "opcion", "pregunta", "respuesta",
  "permite", "sirve", "utiliza", "mediante", "desde", "hasta", "pero", "sino", "mas",
  "menos", "solo", "cada", "otro", "otra", "otros", "otras", "seria", "debe", "deben",
]);

function extractRelevantNotesForQuestion(config, q, maxChars = 3500) {
  let notesDoc = "";
  let subjectName = q?.subject || "DAW2";
  const sectionsOut = [];
  let snippet = "";
  try {
    if (q?.subject && q?.unit && /^U\d+$/i.test(q.unit)) {
      const mat = collectQuizSourceMaterial(config, { scope: "unit", subject: q.subject, unit: q.unit });
      subjectName = mat.subjectName || subjectName;
      notesDoc = (mat.sourceFiles || []).find((f) => /tema|temario/i.test(f)) || (mat.sourceFiles || [])[0] || "";
      const rawNotes = String(mat.material || "").trim();
      if (rawNotes) {
        const keywords = `${q.q || ""} ${(q.options || []).join(" ")} ${q.explanation || ""}`
          .toLowerCase()
          .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
          .split(/[^a-z0-9_]+/)
          .filter((w) => w.length >= 4 && !STOPWORDS_ES.has(w));
        const kwSet = new Set(keywords);
        const rawSections = rawNotes.split(/\n(?=#{1,3}\s)/).map((s) => s.trim()).filter((s) => s.length > 40);
        const scored = rawSections.map((sec, idx) => {
          const firstLine = sec.split("\n")[0] || "";
          const heading = firstLine.replace(/^#+\s*/, "").trim() || `Apartado ${idx + 1}`;
          const norm = sec.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
          const normHead = heading.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
          let hits = 0;
          for (const kw of kwSet) {
            if (normHead.includes(kw)) hits += 3;
            else if (norm.includes(kw)) hits += 1;
          }
          return { idx, heading, sec, hits };
        });
        scored.sort((a, b) => b.hits - a.hits || a.idx - b.idx);
        const top = scored.slice(0, 3);
        let acc = 0;
        for (const item of top) {
          const budget = Math.max(600, maxChars - acc);
          const trimmed = item.sec.length > budget ? item.sec.slice(0, budget).trim() + "…" : item.sec;
          sectionsOut.push({ heading: item.heading, excerpt: trimmed, hits: item.hits });
          acc += trimmed.length;
          if (acc >= maxChars) break;
        }
        snippet = sectionsOut.map((s) => s.excerpt).join("\n\n").slice(0, maxChars);
      }
    }
  } catch {
    // Fallback if unit has no notes yet
  }
  return { subjectName, notesDoc, snippet, sections: sectionsOut };
}

async function callGeminiJson(config, prompt, maxOutputTokens = 1100) {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) throw new Error("Falta GEMINI_API_KEY en tracker_clases/.env.");

  const primaryModel = process.env.GEMINI_MODEL || config.geminiModel || "";
  const retired = new Set(["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.0-flash"]);
  const candidateModels = [...new Set([
    ...(primaryModel && !retired.has(primaryModel) ? [primaryModel] : []),
    "gemini-3.1-flash-lite-preview",
    "gemini-3-flash-preview",
    "gemini-flash-lite-latest",
    "gemini-flash-latest",
  ])];

  let lastErr = null;
  for (const model of candidateModels) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 22000);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ctrl.signal,
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens,
            responseMimeType: "application/json",
          },
        }),
      });
      clearTimeout(timer);
      if (!resp.ok) {
        const errTxt = (await resp.text()).slice(0, 220);
        lastErr = new Error(`${model} HTTP ${resp.status}: ${errTxt}`);
        continue;
      }
      const data = await resp.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const parsed = JSON.parse(cleaned);
      return { parsed, model };
    } catch (e) {
      clearTimeout(timer);
      lastErr = e;
    }
  }
  throw lastErr || new Error("No se pudo conectar con Gemini.");
}

async function generateMistakeGuideWithGemini(config, body) {
  const q = body?.q;
  if (!q || !q.id || !q.q || !Array.isArray(q.options)) {
    throw new Error("Datos de pregunta incompletos para generar el estudio profundo.");
  }

  const { subjectName, notesDoc, snippet: notesSnippet } = extractRelevantNotesForQuestion(config, q, 3500);
  const letters = ["A", "B", "C", "D"];
  const correctLetter = letters[q.answer] || "A";
  const selectedIdx = typeof body.selectedIndex === "number" ? body.selectedIndex : null;
  const selectedLetter = selectedIdx !== null && selectedIdx >= 0 && selectedIdx < 4 ? letters[selectedIdx] : null;
  const optsBlock = q.options.map((o, i) => `${letters[i]}) ${o}`).join("\n");

  const prompt = `Profesor 2.º DAW. Ficha concisa, rigurosa y práctica en JSON puro (sin markdown fuera del JSON).
MATERIA: ${subjectName} (${q.unit || "General"})
PREGUNTA: ${q.q}
${q.code ? `CÓDIGO:\n${q.code}\n` : ""}OPCIONES:
${optsBlock}
CORRECTA: ${correctLetter}${selectedLetter && selectedLetter !== correctLetter ? ` | MARCADA ERRÓNEA: ${selectedLetter}` : ""}
${q.explanation ? `NOTA: ${q.explanation}` : ""}
${notesSnippet ? `APUNTES (${notesDoc}):\n${notesSnippet}` : ""}

Devuelve JSON exacto:
{
  "conceptTitle": "Concepto clave (máx 8 palabras)",
  "whyCorrect": "Explicación clara y directa (máx 2 párrafos cortos) de por qué ${correctLetter} es correcta, enlazada con los apuntes.",
  "userTrapNote": "Trampa habitual en 1-2 frases${selectedLetter && selectedLetter !== correctLetter ? ` (por qué engaña la ${selectedLetter})` : ""}.",
  "optionsBreakdown": [
    { "letter": "A", "isCorrect": ${q.answer === 0}, "analysis": "1-2 frases concretas." },
    { "letter": "B", "isCorrect": ${q.answer === 1}, "analysis": "1-2 frases concretas." },
    { "letter": "C", "isCorrect": ${q.answer === 2}, "analysis": "1-2 frases concretas." },
    { "letter": "D", "isCorrect": ${q.answer === 3}, "analysis": "1-2 frases concretas." }
  ],
  "notesReference": "Apartado concreto de los apuntes.",
  "exampleTitle": "Título breve del ejemplo",
  "exampleBody": "Caso práctico real en 2-3 frases.",
  "exampleCode": "Código corto ilustrativo o cadena vacía si es teoría pura."
}`;

  const { parsed, model } = await callGeminiJson(config, prompt, 1100);
  return {
    questionId: q.id,
    subject: q.subject || "",
    unit: q.unit || "",
    notesDoc,
    model,
    generatedAt: new Date().toISOString(),
    conceptTitle: String(parsed.conceptTitle || "Estudio profundo"),
    whyCorrect: String(parsed.whyCorrect || ""),
    userTrapNote: String(parsed.userTrapNote || ""),
    optionsBreakdown: Array.isArray(parsed.optionsBreakdown) ? parsed.optionsBreakdown : [],
    notesReference: String(parsed.notesReference || ""),
    exampleTitle: String(parsed.exampleTitle || "Ejemplo práctico"),
    exampleBody: String(parsed.exampleBody || ""),
    exampleCode: String(parsed.exampleCode || ""),
    practiceExercises: [],
  };
}

async function generateMistakeExercisesWithGemini(config, body) {
  const q = body?.q;
  if (!q || !q.id || !q.q || !Array.isArray(q.options)) {
    throw new Error("Datos de pregunta incompletos para generar ejercicios.");
  }
  const letters = ["A", "B", "C", "D"];
  const correctLetter = letters[q.answer] || "A";
  const prompt = `Profesor 2.º DAW (${q.subject || "DAW2"} ${q.unit || ""}). Genera 2 mini-ejercicios cortos y prácticos en JSON puro para dominar el concepto de esta pregunta:
PREGUNTA: ${q.q}
CORRECTA (${correctLetter}): ${q.options[q.answer] || ""}
${q.code ? `CÓDIGO:\n${q.code}\n` : ""}
Devuelve JSON exacto:
{
  "practiceExercises": [
    { "prompt": "Mini-ejercicio 1 práctico/código breve para resolver sin mirar.", "hint": "Pista socrática en 1 frase sin dar la solución.", "solution": "Solución clara y breve." },
    { "prompt": "Mini-ejercicio 2 desde otro ángulo o trampa de examen.", "hint": "Pista socrática en 1 frase.", "solution": "Solución clara y breve." }
  ]
}`;
  const { parsed, model } = await callGeminiJson(config, prompt, 900);
  const exercises = Array.isArray(parsed.practiceExercises) ? parsed.practiceExercises : [];
  return { exercises, model };
}

async function generateQuizWithGemini(config, params, onLog = null) {
  const emit = (msg) => {
    console.log(`[quiz-gen] ${msg}`);
    if (typeof onLog === "function") onLog(msg);
  };
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) throw new Error("Falta GEMINI_API_KEY en tracker_clases/.env para generar cuestionarios.");

  const scope = params.scope === "class" ? "class" : "unit";
  const expectedCount = scope === "class" ? 10 : 30;
  const attemptNumber = Math.max(1, Number(params.attemptNumber || 1));
  const prevQs = Array.isArray(params.previousQuestions)
    ? params.previousQuestions.map((s) => String(s || "").trim()).filter(Boolean).slice(-120)
    : [];

  emit(`📂 Recopilando material del vault (${scope === "class" ? "clase · 10 preg." : "unidad · 30 preg."})...`);
  const { subjectName, sourceFiles, material } = collectQuizSourceMaterial(config, params);
  emit(`📄 Fuentes cargadas (${sourceFiles.length}): ${sourceFiles.map((f) => f.split("/").pop()).join(", ")} (${(material.length / 1000).toFixed(1)}k chars)`);
  if (prevQs.length > 0) {
    emit(`🚫 Anti-duplicados activo: excluyendo ${prevQs.length} preguntas de intentos previos.`);
  }
  const unitLabel = String(params.unit || "").toUpperCase();
  const classFileName = params.classDoc ? String(params.classDoc).split("/").pop().replace(/\.md$/i, "") : "";
  const title = scope === "class"
    ? `${subjectName} · ${classFileName} · Cuestionario #${attemptNumber}`
    : `${subjectName} · ${unitLabel} · Cuestionario #${attemptNumber}`;

  const distKnowledge = Math.round(expectedCount * 0.4);
  const distComp = Math.round(expectedCount * 0.3);
  const distApp = Math.round(expectedCount * 0.2);
  const distDiff = expectedCount - distKnowledge - distComp - distApp;

  const prevBlock = prevQs.length > 0
    ? `\nPREGUNTAS YA UTILIZADAS EN CUESTIONARIOS ANTERIORES (PROHIBIDO repetirlas o reformularlas superficialmente; genera preguntas NUEVAS sobre aspectos distintos o enfoques diferentes):\n${prevQs.map((q, i) => `${i + 1}. ${q}`).join("\n")}\n`
    : "";

  const prompt = `Actúa como un generador de cuestionarios académicos especializado siguiendo el PROTOCOLO MAESTRO DE GENERACIÓN DE CUESTIONARIOS.

PARÁMETROS EXACTOS:
- Modalidad: ${scope === "class" ? "Cuestionario de clase (10 preguntas)" : "Cuestionario global de unidad (30 preguntas)"}
- Número EXACTO de preguntas: ${expectedCount} (NI UNA MÁS NI UNA MENOS).
- Asignatura: ${subjectName} · Unidad: ${unitLabel}${classFileName ? ` · Clase: ${classFileName}` : ""} · Intento/versión #${attemptNumber}.

REGLAS OBLIGATORIAS:
1. Cada pregunta tiene exactamente 4 opciones (array "options" de 4 strings) y 1 única respuesta correcta ("answer": índice entero 0, 1, 2 o 3).
2. Preguntas claras, concisas, directas, centradas en una única idea, sin dobles negaciones ni ambigüedades, comprensibles sin contexto adicional.
3. Las 4 opciones de cada pregunta deben tener longitud y estructura gramatical similares, pertenecer a la misma categoría conceptual y ser distractores plausibles. La correcta NO debe ser sistemáticamente la más larga ni destacar por formato.
4. Distribución cognitiva aproximada:
   - Conocimiento y memorización: ~${distKnowledge} preguntas (40%)
   - Comprensión: ~${distComp} preguntas (30%)
   - Aplicación práctica: ~${distApp} preguntas (20%)
   - Diferenciación y relación de conceptos: ~${distDiff} preguntas (10%)
5. FIDELIDAD ESTRICTA AL MATERIAL: usa EXCLUSIVAMENTE la información de los apuntes/temarios adjuntos. No inventes datos ni metas conocimientos externos. Respeta la terminología original y prioriza conceptos importantes.
6. ${scope === "unit" ? "Cubre TODOS los bloques importantes de la unidad, relacionando conceptos de distintas clases/apartados." : "Evalúa los conceptos clave y aplicaciones prácticas de esta clase."}
7. Incluye una breve "explanation" (1-2 frases) justificando la respuesta correcta según el material, y "cognitiveType" ("conocimiento" | "comprension" | "aplicacion" | "diferenciacion").
${prevBlock}
FORMATO DE SALIDA: devuelve ÚNICAMENTE un JSON válido (sin markdown ni texto fuera del JSON) con esta estructura exacta:
{
  "questions": [
    {
      "q": "Enunciado claro y conciso",
      "options": ["Opción A", "Opción B", "Opción C", "Opción D"],
      "answer": 0,
      "explanation": "Explicación breve basada en el temario",
      "cognitiveType": "comprension"
    }
  ]
}

MATERIAL ORIGINAL DEL VAULT (${sourceFiles.join(", ")}):
${material}`;

  const candidateModels = [...new Set([
    config.geminiModel || "gemini-3.8-flash",
    "gemini-3.8-flash",
    "gemini-3.7-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-flash-latest",
    "gemini-2.5-flash",
  ])];

  const bodyStr = JSON.stringify({
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.45,
      responseMimeType: "application/json",
    },
  });

  let lastErr = null;
  for (const model of candidateModels) {
    emit(`🧠 Solicitando ${expectedCount} preguntas a ${model} (reparto 40/30/20/10)...`);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 90000);
    let resp;
    try {
      resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: bodyStr,
        signal: ctrl.signal,
      });
    } catch (netErr) {
      clearTimeout(timer);
      lastErr = `Red/timeout en ${model} (${netErr?.cause?.code || netErr.message})`;
      continue;
    }
    clearTimeout(timer);

    if (!resp.ok) {
      const errText = await resp.text();
      lastErr = `Gemini HTTP ${resp.status} (${model}): ${errText.slice(0, 180)}`;
      if ([404, 429, 500, 502, 503, 504].includes(resp.status)) continue;
      throw new Error(lastErr);
    }

    const data = await resp.json();
    const rawText = (data?.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || "")
      .join("")
      .trim();

    if (!rawText) {
      lastErr = `Respuesta vacía de ${model}`;
      continue;
    }

    let parsed;
    try {
      const cleaned = rawText.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
      parsed = JSON.parse(cleaned);
    } catch (e) {
      lastErr = `JSON inválido devuelto por ${model}: ${e.message}`;
      continue;
    }

    const rawList = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.questions) ? parsed.questions : []);
    const valid = [];
    const seenStems = new Set(prevQs.map((x) => x.toLowerCase().replace(/\s+/g, " ")));
    for (const item of rawList) {
      const qText = String(item?.q || item?.question || "").trim();
      const opts = Array.isArray(item?.options) ? item.options.map((o) => String(o || "").trim()).filter(Boolean) : [];
      const ans = Number(item?.answer);
      if (!qText || opts.length !== 4 || !Number.isInteger(ans) || ans < 0 || ans > 3) continue;
      const stemKey = qText.toLowerCase().replace(/\s+/g, " ");
      if (seenStems.has(stemKey)) continue;
      seenStems.add(stemKey);
      valid.push({
        q: qText,
        options: opts,
        answer: ans,
        explanation: String(item?.explanation || "").trim(),
        cognitiveType: String(item?.cognitiveType || "conocimiento").trim(),
      });
      if (valid.length === expectedCount) break;
    }

    if (valid.length < expectedCount) {
      lastErr = `${model} solo devolvió ${valid.length}/${expectedCount} preguntas válidas.`;
      emit(`⚠ ${lastErr} Probando siguiente modelo...`);
      continue;
    }

    emit(`⚖ Validando ${valid.length} preguntas y balanceando respuestas A/B/C/D (sin rachas de 3+)...`);
    const quizId = `aiq_${params.subject}_${unitLabel}${classFileName ? "_" + classFileName : ""}_${Date.now().toString(36)}`;
    const balanced = balanceAnswerDistribution(valid).map((item, idx) => ({
      id: `${quizId}_q${idx + 1}`,
      subject: params.subject,
      unit: unitLabel,
      classDoc: params.classDoc || "",
      source: "ai_generated",
      block: scope === "class" ? `Clase ${classFileName}` : `${unitLabel} · IA #${attemptNumber}`,
      q: item.q,
      options: item.options,
      answer: item.answer,
      explanation: item.explanation,
      cognitiveType: item.cognitiveType,
    }));

    const dist = [0, 0, 0, 0];
    for (const bq of balanced) dist[bq.answer]++;
    emit(`✓ Cuestionario listo (${model}): ${balanced.length} preguntas · A:${dist[0]} B:${dist[1]} C:${dist[2]} D:${dist[3]}`);

    return {
      quizId,
      evalType: scope === "class" ? "ai_class" : "ai_unit",
      scope,
      subject: params.subject,
      unit: unitLabel,
      classDoc: params.classDoc || "",
      attemptNumber,
      title,
      model,
      sourceFiles,
      generatedAt: nowISO(),
      questions: balanced,
    };
  }

  throw new Error(lastErr || "No se pudo generar el cuestionario con Gemini.");
}

function embedAudioInMarkdown(absDocPath, mp3BaseName, voiceLabel = "Álvaro") {
  const md = fs.readFileSync(absDocPath, "utf8");
  if (md.includes(`![[${mp3BaseName}]]`)) return false;
  const block = `\n> [!tip] 🎧 Audio explicativo de la clase (6–8 min · ${voiceLabel})\n> ![[${mp3BaseName}]]\n`;
  const lines = md.split(/\r?\n/);
  const h1Idx = lines.findIndex((l) => /^#\s+/.test(l));
  if (h1Idx !== -1) {
    lines.splice(h1Idx + 1, 0, block);
    fs.writeFileSync(absDocPath, lines.join("\n").replace(/\n{3,}/g, "\n\n"), "utf8");
  } else {
    fs.writeFileSync(absDocPath, block.trimStart() + "\n" + md, "utf8");
  }
  return true;
}

async function generateClassAudio(config, relDocPath, meta = {}) {
  const cleanRel = String(relDocPath || "").replace(/^\/+/, "");
  const absDocPath = path.resolve(config.vaultRoot, cleanRel);
  if (!absDocPath.startsWith(path.resolve(config.vaultRoot)) || !fs.existsSync(absDocPath)) {
    throw new Error(`No existe el apunte ${cleanRel}`);
  }
  if (!fs.existsSync(VENV_TTS_PYTHON) && !fs.existsSync(EDGE_TTS_BIN)) {
    throw new Error(`No se encontró edge-tts en ${EDGE_TTS_BIN}`);
  }

  const audioCfg = config.audio || {};
  const voice = audioCfg.voice || "es-ES-AlvaroNeural";
  const rate = audioCfg.rate || "+0%";
  const voiceShort = voice.includes("Elvira") ? "Elvira" : "Álvaro";

  const mdContent = fs.readFileSync(absDocPath, "utf8");
  emitEvt({ type: "stage", step: "audio", label: `[1/3] Redactando guion hablado (6–8 min · ${voiceShort})...` });
  console.log(`🎧 [1/3] Redactando guion hablado (6–8 min · ${voiceShort}) para ${cleanRel}...`);

  const { script, model } = await generateSpokenScriptWithGemini(config, mdContent, {
    ...meta,
    relDocPath: cleanRel,
  });
  const words = script.split(/\s+/).filter(Boolean).length;
  emitEvt({
    type: "audio_progress",
    pct: 0,
    label: `[2/3] Guion listo (${words} palabras · ${model}). Sintetizando voz ${voiceShort}...`,
  });
  console.log(`📝 [2/3] Guion de voz listo (${words} palabras · ${model}). Sintetizando MP3 con ${voiceShort}...`);

  const mp3BaseName = path.basename(cleanRel).replace(/\.md$/i, ".mp3");
  const relAudioDir = path.posix.join(path.posix.dirname(cleanRel.replace(/\\/g, "/")), "Audio");
  const relMp3Path = path.posix.join(relAudioDir, mp3BaseName);
  const absMp3Path = path.resolve(config.vaultRoot, relMp3Path);
  fs.mkdirSync(path.dirname(absMp3Path), { recursive: true });
  const tmpScript = path.join(CACHE_DIR, `audio_script_${Date.now()}.txt`);
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(tmpScript, script, "utf8");

  try {
    await new Promise((resolve, reject) => {
      const usePythonModule = fs.existsSync(VENV_TTS_PYTHON);
      const proc = spawn(
        usePythonModule ? VENV_TTS_PYTHON : EDGE_TTS_BIN,
        [
          ...(usePythonModule ? ["-m", "edge_tts"] : []),
          "--voice", voice, "--rate", rate, "--file", tmpScript, "--write-media", absMp3Path,
        ],
        { stdio: ["ignore", "pipe", "pipe"] }
      );
      let errOut = "";
      let lastReportedPct = -1;
      let lastReportAt = 0;
      const heartbeat = setInterval(() => {
        if (fs.existsSync(absMp3Path)) {
          const kb = Math.round(fs.statSync(absMp3Path).size / 1024);
          if (kb > 0 && Date.now() - lastReportAt >= 3500) {
            lastReportAt = Date.now();
            const estPct = Math.min(95, Math.max(5, Math.round((kb / 2400) * 100)));
            emitEvt({
              type: "audio_progress",
              pct: estPct,
              kb,
              label: `[2/3] Sintetizando voz ${voiceShort}... ${kb} KB generados`,
            });
            console.log(`🔊 [2/3] Sintetizando MP3 (${voiceShort})... ${kb} KB`);
          }
        }
      }, 2500);

      proc.stderr.on("data", (d) => {
        const chunk = d.toString();
        errOut += chunk;
        const m = chunk.match(/(\d{1,3})%/);
        if (m) {
          const pct = Number(m[1]);
          if (pct >= lastReportedPct + 15 || (pct === 100 && lastReportedPct < 100)) {
            lastReportedPct = pct;
            lastReportAt = Date.now();
            const kbM = chunk.match(/(\d+)\s*KB/i);
            const kbTxt = kbM ? ` (${kbM[1]} KB)` : "";
            emitEvt({
              type: "audio_progress",
              pct,
              label: `[2/3] Sintetizando voz ${voiceShort}... ${pct}%${kbTxt}`,
            });
            console.log(`🔊 [2/3] Sintetizando MP3 (${voiceShort})... ${pct}%${kbTxt}`);
          }
        }
      });
      proc.on("error", (e) => {
        clearInterval(heartbeat);
        reject(e);
      });
      proc.on("close", (code) => {
        clearInterval(heartbeat);
        if (code === 0 && fs.existsSync(absMp3Path)) resolve();
        else reject(new Error(`edge-tts salió con código ${code}: ${errOut.slice(0, 220)}`));
      });
    });
  } finally {
    try { fs.unlinkSync(tmpScript); } catch {}
  }

  let durationSec = 0;
  try {
    const durStr = execFileSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", absMp3Path],
      { encoding: "utf8", timeout: 5000 }
    ).trim();
    durationSec = Math.round(parseFloat(durStr) || 0);
  } catch {}

  const sizeBytes = fs.statSync(absMp3Path).size;
  let embedded = false;
  if (audioCfg.embedInMd !== false) {
    embedded = embedAudioInMarkdown(absDocPath, path.basename(absMp3Path), voiceShort);
  }

  const mm = Math.floor(durationSec / 60);
  const ss = String(durationSec % 60).padStart(2, "0");
  console.log(
    `✅ [3/3] Audio guardado en ${relMp3Path} (${mm}:${ss} · ${(sizeBytes / 1024 / 1024).toFixed(2)} MB${embedded ? " · incrustado en .md" : ""})`
  );
  return { audioPath: relMp3Path, words, durationSec, sizeBytes };
}

async function processSingleFile(config, state, fileId) {
  const rec = state.records[fileId];
  if (!rec) throw new Error(`No se encontró la grabación ${fileId} en processed_classes.json`);

  // Step 1: Extract transcript from Drive if missing
  const rawExists = rec.rawTranscriptFile && fs.existsSync(path.join(ROOT_DIR, rec.rawTranscriptFile));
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

async function runBatchPending(config, state, subjectFilter = null) {
  const queue = Object.entries(state.records || {})
    .filter(([, rec]) => {
      if (subjectFilter && !subjectFilter.has(rec.subject)) return false;
      return rec.status === "detected" || rec.status === "pending_redaction" || rec.status === "error";
    })
    .sort((a, b) => (a[1].date || "9999").localeCompare(b[1].date || "9999"));

  if (queue.length === 0) {
    console.log("✓ No hay vídeos pendientes para transcribir en cadena.");
    return { okCount: 0, failCount: 0, total: 0 };
  }

  const filterLbl = subjectFilter ? ` [${[...subjectFilter].join(", ")}]` : " (todas)";
  console.log(`⛓ Iniciando transcripción + audio en cadena${filterLbl}: ${queue.length} clase(s)...`);

  let okCount = 0;
  let failCount = 0;

  for (let i = 0; i < queue.length; i++) {
    const [fileId, rec] = queue[i];
    const subjName = config.subjects?.[rec.subject]?.name || rec.subject;
    const itemLabel = `${subjName} (${rec.date || fileId})`;
    console.log(`\n════════ [${i + 1}/${queue.length}] ${itemLabel} ════════`);
    emitEvt({
      type: "batch_item",
      index: i + 1,
      total: queue.length,
      label: itemLabel,
      fileId,
    });

    try {
      await processSingleFile(config, state, fileId);
      okCount++;
      // Re-index immediately after each completed class so PC & mobile stay live mid-batch
      runSync(config, state, false);
    } catch (err) {
      failCount++;
      state.records[fileId].status = "error";
      state.records[fileId].error = err.message;
      state.records[fileId].updatedAt = nowISO();
      writeJson(STATE_PATH, state);
      console.error(`  ✗ Error en [${i + 1}/${queue.length}] ${itemLabel}: ${err.message}`);
    }
  }

  console.log(`\n🏁 Cadena finalizada: ${okCount}/${queue.length} completadas${failCount ? ` · ${failCount} con error` : ""}.`);
  await sendNotification(
    `🏁 Cadena completada (${okCount}/${queue.length})`,
    `${okCount} clase(s) redactadas con audio${failCount ? ` · ${failCount} error(es)` : ""}`
  );
  return { okCount, failCount, total: queue.length };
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

function countLocalUnitPdfs(config, subj) {
  const subjDir = path.join(config.vaultRoot, subj.folder);
  if (!fs.existsSync(subjDir)) return 0;
  let n = 0;
  for (const entry of fs.readdirSync(subjDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^U\d+$/i.test(entry.name)) continue;
    const p = path.join(subjDir, entry.name, "pdfPROM.pdf");
    if (fs.existsSync(p) && fs.statSync(p).size > 500) n++;
  }
  return n;
}

async function fetchPrometeoUnitPdfs(cdp, sessionId, promotionId) {
  const token = await getPrometeoFirebaseToken(cdp, sessionId);
  const script = `(async () => {
    const headers = { Authorization: 'Bearer ' + ${JSON.stringify(token)}, Accept: 'application/json' };
    const getJson = async (p) => {
      const r = await fetch('${PROMETEO_API_BASE}' + p, { headers });
      if (!r.ok) return null;
      return r.json();
    };
    const mods = await getJson('/api/promotions/${promotionId}/modules');
    const modList = Array.isArray(mods) ? mods : (mods && (mods.data || mods.modules)) || [];
    const found = [];

    const extractPdfUrls = (obj, acc = new Set()) => {
      if (!obj) return acc;
      if (typeof obj === 'string') {
        const matches = obj.match(/https?:\\/\\/[^"'\\s<>\\\\]+\\.pdf(?:\\?[^"'\\s<>\\\\]*)?/gi);
        if (matches) matches.forEach(u => acc.add(u));
        return acc;
      }
      if (Array.isArray(obj)) {
        for (const x of obj) extractPdfUrls(x, acc);
        return acc;
      }
      if (typeof obj === 'object') {
        for (const v of Object.values(obj)) extractPdfUrls(v, acc);
      }
      return acc;
    };

    for (const mod of modList) {
      const mName = mod.title || mod.name || '';
      if (/clases?\\s+grabadas?|grabaciones|plataforma\\s+de\\s+test|tutor[ií]a/i.test(mName)) continue;
      const uMatch = mName.match(/\\b(?:unidad|ut|ud|m[oó]dulo|tema|unit)\\s*(\\d+)\\b/i);
      if (!uMatch) continue;
      const unit = 'U' + Number(uMatch[1]);
      const modId = mod._id || mod.id;

      const lessonsRes = await getJson('/api/promotions/${promotionId}/modules/' + modId + '/lessons');
      const lessons = Array.isArray(lessonsRes) ? lessonsRes : (lessonsRes && (lessonsRes.data || lessonsRes.lessons)) || [];

      // Prioritize lessons that look like PDF/temario/hoja de ruta, then check remaining
      const prioritized = [...lessons].sort((a, b) => {
        const score = (x) => /pdf|temario|apuntes|hoja de ruta|descarg|manual/i.test(x.title || x.name || '') ? 0 : 1;
        return score(a) - score(b);
      });

      let pdfUrl = '';
      for (const les of prioritized) {
        const lid = les._id || les.id;
        const mRes = await getJson('/api/promotions/${promotionId}/modules/' + modId + '/lessons/' + lid + '/microlearnings');
        const micros = Array.isArray(mRes) ? mRes : (mRes && (mRes.data || mRes.microlearnings)) || [];
        for (const ml of micros) {
          const mid = ml._id || ml.id;
          const det = await getJson('/api/promotions/${promotionId}/modules/' + modId + '/lessons/' + lid + '/microlearnings/' + mid);
          if (!det) continue;
          const urls = [...extractPdfUrls(det)];
          if (urls.length > 0) {
            pdfUrl = urls[0];
            break;
          }
        }
        if (pdfUrl) break;
      }

      if (pdfUrl) {
        found.push({ unit, moduleName: mName, pdfUrl });
      }
    }
    return { count: found.length, found };
  })()`;
  return evalInSession(cdp, sessionId, script);
}

async function runDownloadPdfs(config, subjectFilter = null) {
  const filterLabel = subjectFilter ? ` [${[...subjectFilter].join(", ")}]` : "";
  console.log(`📥 Buscando y descargando PDFs oficiales de Prometeo${filterLabel}...`);

  const cdp = await connectBraveCDP(config);
  let downloaded = 0;
  let skipped = 0;
  try {
    const { targetId, sessionId, created } = await openPrometeoSession(cdp, config.prometeoOrigin);
    try {
      for (const [subjKey, subj] of Object.entries(config.subjects || {})) {
        if (subjectFilter && !subjectFilter.has(subjKey)) continue;
        if (!subj.promotionId) {
          if (subjectFilter) console.warn(`  ⚠ ${subj.name} no tiene ID de Prometeo configurado.`);
          continue;
        }
        console.log(`  → Revisando unidades de ${subj.name} (${subj.folder})...`);
        const res = await fetchPrometeoUnitPdfs(cdp, sessionId, subj.promotionId);
        const list = res?.found || [];
        if (!list.length) {
          console.log(`    (sin PDFs descargables encontrados)`);
          continue;
        }
        for (const item of list) {
          const unitDir = path.join(config.vaultRoot, subj.folder, item.unit);
          const destPath = path.join(unitDir, "pdfPROM.pdf");
          if (fs.existsSync(destPath) && fs.statSync(destPath).size > 500) {
            skipped++;
            continue;
          }
          fs.mkdirSync(unitDir, { recursive: true });
          const resp = await fetch(item.pdfUrl);
          if (!resp.ok) {
            console.warn(`    ✗ HTTP ${resp.status} descargando ${subj.folder}/${item.unit}/pdfPROM.pdf`);
            continue;
          }
          const buf = Buffer.from(await resp.arrayBuffer());
          if (buf.length < 500) {
            console.warn(`    ✗ Archivo demasiado pequeño para ${subj.folder}/${item.unit}/pdfPROM.pdf`);
            continue;
          }
          fs.writeFileSync(destPath, buf);
          // Clear cached PDF TOC so Gemini refreshes unit summary on next redaction
          for (const suf of ["", "_v2"]) {
            const tocCache = path.join(PDF_TOC_DIR, `${subj.folder}_${item.unit}${suf}.txt`);
            if (fs.existsSync(tocCache)) fs.unlinkSync(tocCache);
          }
          downloaded++;
          console.log(`    ✓ Guardado ${subj.folder}/${item.unit}/pdfPROM.pdf (${(buf.length / 1024).toFixed(0)} KB)`);
        }
      }
    } finally {
      if (created) await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    }
  } finally {
    cdp.close();
  }

  console.log(`✓ PDFs completados: ${downloaded} descargado(s), ${skipped} ya existían (no sobrescritos).`);
  if (downloaded > 0) {
    await sendNotification(
      `📥 ${downloaded} PDF${downloaded === 1 ? "" : "s"} descargado${downloaded === 1 ? "" : "s"}`,
      `Guardados en sus carpetas U*/pdfPROM.pdf e indexados en Obsidian.`
    );
  }
  return { downloaded, skipped };
}

// ---------- Stage 3: Generate auto_status.js & Sync tracker_clases ----------

function runSync(config, state, doPublish = false) {
  reconcileWithLocalNotes(config, state);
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
      audioPath: r.audioPath || "",
      audioDurationSec: r.audioDurationSec || 0,
      error: r.error || "",
      updatedAt: r.updatedAt || "",
    }))
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  const subjectsSummary = {};
  for (const [k, s] of Object.entries(config.subjects || {})) {
    const subjItems = items.filter((i) => i.subject === k);
    const localNotes = scanLocalClassNotes(config, s);
    subjectsSummary[k] = {
      name: s.name,
      folder: s.folder,
      code: s.code,
      promotionId: s.promotionId || "",
      enabled: Boolean(s.enabled && s.promotionId),
      rawEnabled: Boolean(s.enabled),
      localMdCount: localNotes.count,
      localPdfCount: countLocalUnitPdfs(config, s),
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
    audio: config.audio || { enabled: true, voice: "es-ES-AlvaroNeural", rate: "+0%", targetMinutes: "6-8", embedInMd: true },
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
  ".mp3": "audio/mpeg",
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

function startStreamJob(args, initialRes, setRunning, meta = {}) {
  setRunning(true);
  const job = {
    id: `job_${Date.now()}`,
    action: meta.action || "task",
    title: meta.title || "Proceso en marcha",
    isRedact: Boolean(meta.isRedact),
    startedAt: Date.now(),
    status: "running",
    events: [],
    subscribers: new Set(),
  };

  const attachSubscriber = (subRes) => {
    subRes.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
    });
    const writeEvt = (obj) => {
      if (!subRes.writableEnded) {
        try { subRes.write(`data: ${JSON.stringify(obj)}\n\n`); } catch {}
      }
    };
    writeEvt({
      type: "job_meta",
      id: job.id,
      action: job.action,
      title: job.title,
      isRedact: job.isRedact,
      startedAt: job.startedAt,
      status: job.status,
    });
    for (const ev of job.events) writeEvt(ev);
    if (job.status === "running") {
      job.subscribers.add(subRes);
      subRes.on("close", () => job.subscribers.delete(subRes));
    } else if (!subRes.writableEnded) {
      subRes.end();
    }
  };
  job.attachSubscriber = attachSubscriber;

  const broadcast = (obj) => {
    // Coalesce consecutive md_chunk events in buffer to keep replay compact & fast
    const prev = job.events[job.events.length - 1];
    if (obj.type === "md_chunk" && prev && prev.type === "md_chunk") {
      prev.text += obj.text || "";
    } else if (job.events.length < 2500) {
      job.events.push(obj);
    }
    const payload = `data: ${JSON.stringify(obj)}\n\n`;
    for (const sub of Array.from(job.subscribers)) {
      if (sub.writableEnded) {
        job.subscribers.delete(sub);
        continue;
      }
      try { sub.write(payload); } catch { job.subscribers.delete(sub); }
    }
  };

  if (initialRes) attachSubscriber(initialRes);

  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], {
    cwd: __dirname,
    env: { ...process.env, AUTO_STREAM_EVENTS: "1" },
  });

  let stdoutBuf = "";
  let stderrBuf = "";
  const flushLines = (buf, isErr) => {
    const lines = buf.split(/\r?\n/);
    const rem = lines.pop() || "";
    for (const line of lines) {
      if (!line) continue;
      if (!isErr && line.startsWith("@@EVT@@")) {
        try {
          broadcast(JSON.parse(line.slice(7)));
          continue;
        } catch {}
      }
      broadcast({ type: isErr ? "err" : "log", line });
    }
    return rem;
  };

  child.stdout.on("data", (d) => {
    stdoutBuf = flushLines(stdoutBuf + d.toString(), false);
  });
  child.stderr.on("data", (d) => {
    stderrBuf = flushLines(stderrBuf + d.toString(), true);
  });
  child.on("close", (code) => {
    if (stdoutBuf.trim()) flushLines(stdoutBuf + "\n", false);
    if (stderrBuf.trim()) flushLines(stderrBuf + "\n", true);
    job.status = code === 0 ? "ok" : "error";
    setRunning(false);
    broadcast({ type: "done", ok: code === 0, exitCode: code });
    for (const sub of Array.from(job.subscribers)) {
      if (!sub.writableEnded) {
        try { sub.end(); } catch {}
      }
    }
    job.subscribers.clear();
  });

  return job;
}

function readWindowJsonJs(filePath, varName) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const prefix = `window.${varName} = `;
    const idx = raw.indexOf(prefix);
    if (idx === -1) return null;
    const jsonPart = raw.slice(idx + prefix.length).trim().replace(/;\s*$/, "");
    return JSON.parse(jsonPart);
  } catch {
    return null;
  }
}

function startLocalServer(port = 4173) {
  let running = false;
  let currentJob = null;
  const setRunning = (v) => { running = v; };
  const ALLOWED_ORIGINS = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    "https://dano913.github.io",
    "null",
  ]);

  const isAllowedOrigin = (origin) => {
    if (!origin) return false;
    if (ALLOWED_ORIGINS.has(origin)) return true;
    return /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/i.test(origin);
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://127.0.0.1:${port}`);
    const origin = req.headers.origin;
    if (isAllowedOrigin(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin === "null" ? "*" : origin);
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
      const config = loadConfig({ subjects: {} });
      const liveStatus = readWindowJsonJs(STATUS_JS_PATH, "TRACKER_AUTOTRANSCRIBE");
      const liveFiles = readWindowJsonJs(path.join(__dirname, "..", "src", "js", "files_index.js"), "TRACKER_FILES");
      const activeJob = currentJob
        ? {
            id: currentJob.id,
            action: currentJob.action,
            title: currentJob.title,
            isRedact: currentJob.isRedact,
            status: currentJob.status,
            startedAt: currentJob.startedAt,
          }
        : null;
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, localBridge: true, running, activeJob, state, config, liveStatus, liveFiles }));
      return;
    }

    if (reqUrl.pathname === "/api/auto-stream-attach" && req.method === "GET") {
      if (!currentJob) {
        res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "No hay ningún proceso reciente en consola." }));
        return;
      }
      currentJob.attachSubscriber(res);
      return;
    }

    if (reqUrl.pathname === "/api/auto-config" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      try {
        const patch = JSON.parse(body || "{}");
        const config = loadConfig(null);
        if (!config) throw new Error("auto_config.json no encontrado");
        if (patch.audio && typeof patch.audio === "object") {
          config.audio = {
            enabled: true,
            voice: "es-ES-AlvaroNeural",
            rate: "+0%",
            targetMinutes: "6-8",
            embedInMd: true,
            ...(config.audio || {}),
          };
          if (typeof patch.audio.enabled === "boolean") config.audio.enabled = patch.audio.enabled;
          if (typeof patch.audio.embedInMd === "boolean") config.audio.embedInMd = patch.audio.embedInMd;
          if (typeof patch.audio.voice === "string" && /^es-[A-Z]{2}-[A-Za-z]+Neural$/.test(patch.audio.voice.trim())) {
            config.audio.voice = patch.audio.voice.trim();
          }
          writeJson(CONFIG_PATH, config);
          const state = readJson(STATE_PATH, { version: 1, records: {}, upcoming: [] });
          runSync(config, state, false);
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: true, audio: config.audio }));
          return;
        }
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

    if (reqUrl.pathname === "/api/auto-stream" && req.method === "POST") {
      if (running) {
        res.writeHead(409, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Ya hay una tarea en curso." }));
        return;
      }
      let body = "";
      for await (const chunk of req) body += chunk;
      try {
        const parsed = body ? JSON.parse(body) : {};
        const action = String(parsed.action || "");
        const args = [];
        if (action === "watch") {
          args.push("--watch");
          if (parsed.subject && parsed.subject !== "ALL" && /^[a-z0-9_,]+$/i.test(String(parsed.subject))) {
            args.push("--subject", String(parsed.subject));
          }
        } else if (action === "run") {
          if (parsed.subject && parsed.subject !== "ALL" && /^[a-z0-9_,]+$/i.test(String(parsed.subject))) {
            args.push("--subject", String(parsed.subject));
          }
        } else if (action === "batch") {
          args.push("--batch");
          if (parsed.subject && parsed.subject !== "ALL" && /^[a-z0-9_,]+$/i.test(String(parsed.subject))) {
            args.push("--subject", String(parsed.subject));
          }
        } else if (action === "transcribe-one") {
          const fileId = String(parsed.fileId || "").trim();
          if (!/^[a-zA-Z0-9_-]{10,}$/.test(fileId)) throw new Error("fileId inválido");
          args.push("--file", fileId);
        } else if (action === "pdfs") {
          args.push("--pdfs");
          if (parsed.subject && parsed.subject !== "ALL" && /^[a-z0-9_,]+$/i.test(String(parsed.subject))) {
            args.push("--subject", String(parsed.subject));
          }
        } else if (action === "discover") {
          args.push("--discover");
        } else if (action === "audio") {
          const docPath = String(parsed.docPath || "").trim();
          if (!docPath || docPath.includes("..") || !/\.md$/i.test(docPath)) {
            throw new Error("docPath inválido para generar audio");
          }
          args.push("--audio", docPath);
        } else {
          throw new Error(`Acción desconocida: ${action}`);
        }
        const isRedact = action === "transcribe-one" || action === "run" || action === "batch";
        const defaultTitle =
          action === "audio"
            ? `🎧 Generando audio · ${String(parsed.docPath || "").split("/").pop()}`
            : action === "batch"
            ? "⛓ Transcribir + Audio en cadena"
            : action === "transcribe-one"
            ? "✍ Transcribiendo clase"
            : action === "watch"
            ? "🔍 Buscando vídeos en Prometeo"
            : action === "pdfs"
            ? "📥 Descargando PDFs oficiales"
            : "Proceso en marcha";
        currentJob = startStreamJob(args, res, setRunning, {
          action,
          title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : defaultTitle,
          isRedact,
        });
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

    if (reqUrl.pathname === "/api/auto-pdfs" && req.method === "POST") {
      if (running) {
        res.writeHead(409, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Ya hay una tarea en curso." }));
        return;
      }
      let body = "";
      for await (const chunk of req) body += chunk;
      const args = ["--pdfs"];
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

    if (reqUrl.pathname === "/api/auto-mark-done" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      try {
        const parsed = JSON.parse(body || "{}");
        const config = loadConfig(null);
        const state = readJson(STATE_PATH, { version: 1, records: {}, upcoming: [] });
        let marked = 0;
        if (parsed.fileId) {
          const rec = state.records[String(parsed.fileId)];
          if (!rec) throw new Error("Grabación no encontrada");
          rec.status = "done";
          rec.manualBaseline = true;
          rec.updatedAt = nowISO();
          marked = 1;
        } else {
          const targetSubj = parsed.subject && parsed.subject !== "ALL" ? String(parsed.subject) : null;
          for (const rec of Object.values(state.records || {})) {
            if (targetSubj && rec.subject !== targetSubj) continue;
            if (rec.status === "detected" || rec.status === "pending_redaction" || rec.status === "error") {
              rec.status = "done";
              rec.manualBaseline = true;
              rec.updatedAt = nowISO();
              marked++;
            }
          }
        }
        writeJson(STATE_PATH, state);
        if (config) runSync(config, state, false);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, marked }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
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

    // Shared Quiz State Sync (lossless bidirectional merge across PC 127.0.0.1 and Tailscale mobile)
    if (reqUrl.pathname === "/api/quiz-sync" && (req.method === "GET" || req.method === "POST")) {
      try {
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        const sharedPath = path.join(CACHE_DIR, "quiz_shared_state.json");
        const readShared = () => {
          try {
            return fs.existsSync(sharedPath) ? JSON.parse(fs.readFileSync(sharedPath, "utf8")) : null;
          } catch {
            return null;
          }
        };
        const mergeQuizPayload = (a, b) => {
          const s1 = a && typeof a === "object" ? a : {};
          const s2 = b && typeof b === "object" ? b : {};
          const histMap = new Map();
          for (const item of [...(s1.history || []), ...(s2.history || [])]) {
            if (!item || !item.id) continue;
            const prev = histMap.get(item.id);
            if (!prev) {
              histMap.set(item.id, item);
            } else {
              const mergedItem = { ...prev, ...item };
              if (prev.details && (!item.details || !item.details.length)) mergedItem.details = prev.details;
              if (prev.excludeFromProgress || item.excludeFromProgress) mergedItem.excludeFromProgress = true;
              histMap.set(item.id, mergedItem);
            }
          }
          const history = Array.from(histMap.values())
            .sort((x, y) => String(y.date || "").localeCompare(String(x.date || "")))
            .slice(0, 1000);
          const finishedIds = new Set(history.map((h) => h.id));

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
          absorbWrong(s1);
          absorbWrong(s2);
          const wrongIds = Object.entries(wrongLog).filter(([, ev]) => ev.wrong).map(([qid]) => qid);

          const favorites = Array.from(new Set([...(s1.favorites || []), ...(s2.favorites || [])]));
          const customMap = new Map();
          for (const q of [...(s1.customQuestions || []), ...(s2.customQuestions || [])]) {
            if (q && q.id) customMap.set(q.id, q);
          }
          const customQuestions = Array.from(customMap.values());

          const p1 = s1.pending && !finishedIds.has(s1.pending.id) ? s1.pending : null;
          const p2 = s2.pending && !finishedIds.has(s2.pending.id) ? s2.pending : null;
          let pending = null;
          if (p1 && p2) pending = String(p1.savedAt || "") >= String(p2.savedAt || "") ? p1 : p2;
          else pending = p1 || p2;

          const r1 = typeof s1.progressResetAt === "string" ? s1.progressResetAt : "";
          const r2 = typeof s2.progressResetAt === "string" ? s2.progressResetAt : "";
          const progressResetAt = r1 >= r2 ? r1 : r2;

          return { favorites, wrongIds, wrongLog, history, pending, customQuestions, progressResetAt };
        };

        if (req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: true, state: readShared() }));
          return;
        }

        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const existing = readShared();
        const merged = mergeQuizPayload(existing, body.state || body);
        fs.writeFileSync(sharedPath, JSON.stringify(merged), "utf8");
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, state: merged }));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // Deep-study guides for failed questions (cached across PC + mobile in .auto_cache/mistake_guides.json)
    if (reqUrl.pathname === "/api/mistake-guides" && req.method === "GET") {
      try {
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        const guidesPath = path.join(CACHE_DIR, "mistake_guides.json");
        const guides = fs.existsSync(guidesPath) ? JSON.parse(fs.readFileSync(guidesPath, "utf8")) : {};
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, guides }));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // Layer 0 (0 tokens, instant): local notes excerpt matching the question
    if (reqUrl.pathname === "/api/mistake-guide/notes-excerpt" && req.method === "POST") {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const config = loadConfig(null) || {};
        const resNotes = extractRelevantNotesForQuestion(config, body?.q, 3200);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, ...resNotes }));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (reqUrl.pathname === "/api/mistake-guide/generate" && req.method === "POST") {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const qid = body?.q?.id;
        if (!qid) throw new Error("Falta q.id");

        fs.mkdirSync(CACHE_DIR, { recursive: true });
        const guidesPath = path.join(CACHE_DIR, "mistake_guides.json");
        const guides = fs.existsSync(guidesPath) ? JSON.parse(fs.readFileSync(guidesPath, "utf8")) : {};
        if (!body.force && guides[qid]) {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: true, cached: true, guide: guides[qid] }));
          return;
        }

        const config = loadConfig(null) || {};
        const guide = await generateMistakeGuideWithGemini(config, body);
        if (!body.force && Array.isArray(guides[qid]?.practiceExercises) && guides[qid].practiceExercises.length) {
          guide.practiceExercises = guides[qid].practiceExercises;
        }
        guides[qid] = guide;
        fs.writeFileSync(guidesPath, JSON.stringify(guides, null, 2), "utf8");
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, cached: false, guide }));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // On-demand practice exercises (separate lighter call, cached into mistake_guides.json)
    if (reqUrl.pathname === "/api/mistake-guide/exercises" && req.method === "POST") {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const qid = body?.q?.id;
        if (!qid) throw new Error("Falta q.id");

        fs.mkdirSync(CACHE_DIR, { recursive: true });
        const guidesPath = path.join(CACHE_DIR, "mistake_guides.json");
        const guides = fs.existsSync(guidesPath) ? JSON.parse(fs.readFileSync(guidesPath, "utf8")) : {};
        const existing = guides[qid] || { questionId: qid, subject: body.q.subject || "", unit: body.q.unit || "" };
        if (!body.force && Array.isArray(existing.practiceExercises) && existing.practiceExercises.length > 0) {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: true, cached: true, guide: existing }));
          return;
        }

        const config = loadConfig(null) || {};
        const { exercises, model } = await generateMistakeExercisesWithGemini(config, body);
        existing.practiceExercises = exercises;
        existing.exercisesModel = model;
        existing.exercisesGeneratedAt = new Date().toISOString();
        guides[qid] = existing;
        fs.writeFileSync(guidesPath, JSON.stringify(guides, null, 2), "utf8");
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, cached: false, guide: existing }));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // Sync Reader: load Markdown document + cached word-level timestamps if up-to-date
    if (reqUrl.pathname === "/api/sync-reader" && req.method === "GET") {
      try {
        const rel = String(reqUrl.searchParams.get("doc") || "").replace(/^\/+/, "").trim();
        const config = loadConfig(null);
        const vaultRoot = path.resolve(config?.vaultRoot || DEFAULT_VAULT_ROOT);
        const absDoc = path.resolve(vaultRoot, rel);
        if (!rel || !absDoc.startsWith(vaultRoot + path.sep) || !absDoc.toLowerCase().endsWith(".md") || !fs.existsSync(absDoc)) {
          res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: `No se encontró el documento ${rel || "(vacío)"}` }));
          return;
        }
        const markdown = fs.readFileSync(absDoc, "utf8");
        const docHash = crypto.createHash("sha256").update(markdown).digest("hex").slice(0, 16);
        const baseName = path.basename(rel).replace(/\.md$/i, "");
        const relDir = path.posix.dirname(rel.replace(/\\/g, "/"));
        const relSyncMp3 = path.posix.join(relDir, "Audio", `${baseName}.sync.mp3`);
        const relSyncJson = path.posix.join(relDir, "Audio", `${baseName}.sync.json`);
        const absSyncMp3 = path.resolve(vaultRoot, relSyncMp3);
        const absSyncJson = path.resolve(vaultRoot, relSyncJson);

        let sync = null;
        let hasSync = false;
        if (fs.existsSync(absSyncMp3) && fs.existsSync(absSyncJson)) {
          try {
            const parsed = JSON.parse(fs.readFileSync(absSyncJson, "utf8"));
            if (parsed && parsed.docHash === docHash && Array.isArray(parsed.words) && parsed.words.length > 0) {
              sync = parsed;
              hasSync = true;
            }
          } catch {}
        }

        const audioUrl = hasSync
          ? `/vault/${relSyncMp3.split("/").map(encodeURIComponent).join("/")}?h=${docHash}`
          : "";

        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" });
        res.end(JSON.stringify({ ok: true, relPath: rel, markdown, docHash, hasSync, audioUrl, sync }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // Sync Reader: synthesize verbatim audio + WordBoundary timestamps with live SSE progress
    if (reqUrl.pathname === "/api/sync-reader/generate" && req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const wantStream = reqUrl.searchParams.get("stream") === "1" || String(req.headers.accept || "").includes("text/event-stream");
      const sendSse = (evt, payload) => {
        if (wantStream && !res.writableEnded) res.write(`event: ${evt}\ndata: ${JSON.stringify(payload)}\n\n`);
      };
      if (wantStream) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
      }
      try {
        const body = JSON.parse(raw || "{}");
        const rel = String(body.relPath || "").replace(/^\/+/, "").trim();
        const speakText = String(body.speakText || "").trim();
        const docWords = Array.isArray(body.docWords) ? body.docWords : [];
        const docHash = String(body.docHash || "");
        const config = loadConfig(null);
        const vaultRoot = path.resolve(config?.vaultRoot || DEFAULT_VAULT_ROOT);
        const absDoc = path.resolve(vaultRoot, rel);
        if (!rel || !absDoc.startsWith(vaultRoot + path.sep) || !fs.existsSync(absDoc)) {
          throw new Error(`Documento no encontrado: ${rel}`);
        }
        if (!speakText || docWords.length === 0) {
          throw new Error("El documento no contiene texto narrable para sincronizar.");
        }

        const venvPython = path.join(ROOT_DIR, ".venv-tts", "bin", "python");
        const scriptPath = path.join(__dirname, "sync_tts.py");
        if (!fs.existsSync(venvPython) || !fs.existsSync(scriptPath)) {
          throw new Error("Falta .venv-tts o scripts/sync_tts.py para generar marcas temporales.");
        }

        const audioCfg = config?.audio || {};
        const baseName = path.basename(rel).replace(/\.md$/i, "");
        const isUnitTemario = /^u\d+tema/i.test(baseName) || /temario/i.test(baseName);
        const engine = String(body.engine || (isUnitTemario && process.env.GEMINI_API_KEY ? "gemini" : "edge")).toLowerCase();
        const geminiVoice = String(body.geminiVoice || "Orus");
        const voice = String(body.voice || audioCfg.voice || "es-ES-AlvaroNeural");
        const rate = String(audioCfg.rate || "+0%");
        const relDir = path.posix.dirname(rel.replace(/\\/g, "/"));
        const relSyncMp3 = path.posix.join(relDir, "Audio", `${baseName}.sync.mp3`);
        const relSyncJson = path.posix.join(relDir, "Audio", `${baseName}.sync.json`);
        const absSyncMp3 = path.resolve(vaultRoot, relSyncMp3);
        const absSyncJson = path.resolve(vaultRoot, relSyncJson);

        fs.mkdirSync(CACHE_DIR, { recursive: true });
        const tmpIn = path.join(CACHE_DIR, `sync_tts_in_${Date.now()}.json`);
        fs.writeFileSync(tmpIn, JSON.stringify({
          speakText,
          docWords,
          engine,
          geminiVoice,
          allowFallback: body.allowFallback !== false,
          voice,
          rate,
          docHash,
          outMp3: absSyncMp3,
          outJson: absSyncJson,
        }), "utf8");

        const logMsg = (m) => {
          console.log(`[sync-tts] ${m}`);
          sendSse("log", { line: m });
        };
        logMsg(`🎙️ Sintetizando lectura sincronizada (${docWords.length} palabras · ${engine === "gemini" ? `Gemini ${geminiVoice}` : voice})...`);

        try {
          await new Promise((resolve, reject) => {
            const proc = spawn(venvPython, [scriptPath, tmpIn], { stdio: ["ignore", "pipe", "pipe"] });
            let errOut = "";
            let outBuf = "";
            proc.stdout.on("data", (chunk) => {
              outBuf += chunk.toString();
              const lines = outBuf.split(/\r?\n/);
              outBuf = lines.pop() || "";
              for (const line of lines) {
                if (line.startsWith("PROGRESS ")) logMsg(`⏳ ${line.slice(9)}`);
                else if (line.startsWith("DONE ")) logMsg(`✓ ${line.slice(5)}`);
              }
            });
            proc.stderr.on("data", (chunk) => { errOut += chunk.toString(); });
            proc.on("error", reject);
            proc.on("close", (code) => {
              if (code === 0) resolve();
              else reject(new Error(errOut.trim() || `sync_tts.py terminó con código ${code}`));
            });
          });
        } finally {
          if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn);
        }

        const sync = JSON.parse(fs.readFileSync(absSyncJson, "utf8"));
        const audioUrl = `/vault/${relSyncMp3.split("/").map(encodeURIComponent).join("/")}?h=${docHash}`;
        if (wantStream) {
          sendSse("done", { ok: true, audioUrl, sync });
          res.end();
        } else {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: true, audioUrl, sync }));
        }
      } catch (err) {
        if (wantStream) {
          sendSse("log", { line: `✗ Error: ${err.message}` });
          sendSse("error_evt", { ok: false, error: err.message });
          if (!res.writableEnded) res.end();
        } else {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: err.message }));
        }
      }
      return;
    }

    // Generate a fresh AI quiz (10Q class or 30Q unit) following the Master Protocol (supports SSE ?stream=1)
    if (reqUrl.pathname === "/api/generate-quiz" && req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const wantStream = reqUrl.searchParams.get("stream") === "1" || String(req.headers.accept || "").includes("text/event-stream");
      if (wantStream) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        const sendSse = (evt, payload) => {
          if (!res.writableEnded) res.write(`event: ${evt}\ndata: ${JSON.stringify(payload)}\n\n`);
        };
        try {
          const body = JSON.parse(raw || "{}");
          const config = loadConfig(null);
          if (!config) throw new Error("auto_config.json no encontrado");
          const result = await generateQuizWithGemini(config, body, (line) => sendSse("log", { line }));
          sendSse("done", { ok: true, ...result });
        } catch (err) {
          sendSse("log", { line: `✗ Error: ${err.message}` });
          sendSse("error_evt", { ok: false, error: err.message });
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }
      try {
        const body = JSON.parse(raw || "{}");
        const config = loadConfig(null);
        if (!config) throw new Error("auto_config.json no encontrado");
        const result = await generateQuizWithGemini(config, body);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, ...result }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // Open a vault file directly in its native desktop app (Obsidian for .md/.pdf, Loupe for .svg/images)
    if (reqUrl.pathname === "/api/open-vault-file" && req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      try {
        const body = JSON.parse(raw || "{}");
        const rel = String(body?.relPath || "").trim();
        const config = loadConfig(null);
        const vaultRoot = path.resolve(config?.vaultRoot || DEFAULT_VAULT_ROOT);
        const absFile = path.resolve(vaultRoot, rel);
        if (!rel || !absFile.startsWith(vaultRoot + path.sep) || !fs.existsSync(absFile)) {
          res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: "Archivo no encontrado en el vault" }));
          return;
        }
        const ext = path.extname(absFile).toLowerCase();
        const isImage = [".svg", ".png", ".jpg", ".jpeg", ".webp"].includes(ext);
        let cmd, args, appLabel;
        if (isImage) {
          cmd = "loupe";
          args = [absFile];
          appLabel = "Visor de imágenes (Loupe)";
        } else {
          const uri = `obsidian://open?vault=${encodeURIComponent("DAW2")}&file=${encodeURIComponent(rel)}`;
          cmd = "obsidian";
          args = [uri];
          appLabel = "Obsidian";
        }
        const child = spawn(cmd, args, {
          detached: true,
          stdio: "ignore",
          env: process.env,
        });
        child.on("error", () => {
          const fb = spawn("xdg-open", [absFile], { detached: true, stdio: "ignore", env: process.env });
          fb.unref();
        });
        child.unref();
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, relPath: rel, app: appLabel }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // Responsive dark HTML viewer for SVGs & images (used on mobile / remote browser)
    if (reqUrl.pathname === "/vault-view" && req.method === "GET") {
      const rel = String(reqUrl.searchParams.get("file") || "").trim();
      const safeUrl = "/vault/" + rel.split("/").map(encodeURIComponent).join("/");
      const title = rel.split("/").pop() || "Visor";
      const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title.replace(/[<>&"]/g, "")}</title><style>html,body{margin:0;height:100%;background:#11131a;display:flex;align-items:center;justify-content:center;overflow:auto}img{max-width:100vw;max-height:100vh;object-fit:contain;display:block;cursor:zoom-in}img.zoomed{max-width:none;max-height:none;cursor:zoom-out}</style></head><body><img src="${safeUrl}" alt="" onclick="this.classList.toggle('zoomed')"></body></html>`;
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
      res.end(html);
      return;
    }

    // Serve media & document assets (.mp3, .svg, .png, .jpg, .webp, .pdf) from Obsidian vault
    if (reqUrl.pathname.startsWith("/vault/") && (req.method === "GET" || req.method === "HEAD")) {
      const VAULT_MIME = {
        ".mp3": "audio/mpeg",
        ".svg": "image/svg+xml; charset=utf-8",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".pdf": "application/pdf",
      };
      const config = loadConfig(null);
      const vaultRoot = path.resolve(config?.vaultRoot || DEFAULT_VAULT_ROOT);
      const rel = decodeURIComponent(reqUrl.pathname.slice("/vault/".length));
      const absFile = path.resolve(vaultRoot, rel);
      const ext = path.extname(absFile).toLowerCase();
      const mime = VAULT_MIME[ext];
      if (
        !absFile.startsWith(vaultRoot + path.sep) ||
        !mime ||
        !fs.existsSync(absFile)
      ) {
        res.writeHead(404);
        res.end("Vault file not found");
        return;
      }
      const stat = fs.statSync(absFile);
      const range = req.headers.range;
      if (range && ext === ".mp3") {
        const m = range.match(/bytes=(\d*)-(\d*)/);
        const start = m && m[1] ? parseInt(m[1], 10) : 0;
        const end = m && m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
        res.writeHead(206, {
          "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Accept-Ranges": "bytes",
          "Content-Length": end - start + 1,
          "Content-Type": mime,
          "Cache-Control": "no-cache",
        });
        if (req.method === "HEAD") { res.end(); return; }
        fs.createReadStream(absFile, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          "Content-Length": stat.size,
          "Accept-Ranges": "bytes",
          "Content-Type": mime,
          "Cache-Control": "no-cache",
        });
        if (req.method === "HEAD") { res.end(); return; }
        fs.createReadStream(absFile).pipe(res);
      }
      return;
    }

    let relPath = reqUrl.pathname === "/" ? "/index.html" : reqUrl.pathname;
    const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, "");
    const absPath = path.join(ROOT_DIR, safePath);
    if (!absPath.startsWith(ROOT_DIR) || !fs.existsSync(absPath) || fs.statSync(absPath).isDirectory()) {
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
  const config = loadConfig(null);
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

  // Single note audio generation mode (--audio <relDocPath.md>)
  const audioIdx = args.indexOf("--audio");
  if (audioIdx !== -1 && args[audioIdx + 1]) {
    const relDocPath = args[audioIdx + 1].trim();
    const matchedSubj = Object.values(config.subjects || {}).find((s) =>
      relDocPath.startsWith(`${s.folder}/`)
    );
    const unitM = relDocPath.match(/\/(U\d+)\//i);
    try {
      const audioRes = await generateClassAudio(config, relDocPath, {
        subjectName: matchedSubj?.name || "2.º de DAW",
        unit: unitM ? unitM[1].toUpperCase() : "",
      });
      for (const rec of Object.values(state.records || {})) {
        if (rec.docPath === relDocPath) {
          rec.audioPath = audioRes.audioPath;
          rec.audioDurationSec = audioRes.durationSec || undefined;
          rec.updatedAt = nowISO();
        }
      }
      writeJson(STATE_PATH, state);
      emitEvt({
        type: "audio_ready",
        audioPath: audioRes.audioPath,
        durationSec: audioRes.durationSec,
        words: audioRes.words,
      });
    } catch (err) {
      console.error(`✗ Error generando audio para ${relDocPath}: ${err.message}`);
      process.exitCode = 1;
      return;
    }
    runSync(config, state, args.includes("--publish"));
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
  const onlyPdfs = args.includes("--pdfs");
  const onlyBatch = args.includes("--batch");
  const doPublish = args.includes("--publish");
  const runAll = !onlyWatch && !onlyScan && !onlyRedact && !onlySync && !onlyPdfs && !onlyBatch;

  state.lastRunAt = nowISO();
  try {
    if (onlyPdfs) {
      await runDownloadPdfs(config, subjectFilter);
    } else if (onlyBatch) {
      await runBatchPending(config, state, subjectFilter);
    } else if (onlyWatch) {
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
