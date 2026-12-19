import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// Carga un script de "navegador" (usa window.*) en un contexto aislado.
function loadWindow(relPath) {
  const code = readFileSync(path.join(ROOT, relPath), "utf8");
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: relPath });
  return sandbox.window;
}

function loadJson(relPath) {
  return JSON.parse(readFileSync(path.join(ROOT, relPath), "utf8"));
}

// --- data.js -----------------------------------------------------------

test("data.js expone TRACKER_DATA con asignaturas y horario coherentes", () => {
  const w = loadWindow("data.js");
  const d = w.TRACKER_DATA;
  assert.ok(d, "TRACKER_DATA debe existir");

  assert.equal(typeof d.subjects, "object");
  assert.ok(!Array.isArray(d.subjects), "subjects debe ser un objeto (mapa)");
  assert.ok(Object.keys(d.subjects).length >= 8, "se esperan las asignaturas del curso");

  assert.ok(Array.isArray(d.schedule) && d.schedule.length > 0, "horario no vacío");
  const subjectKeys = new Set(Object.keys(d.subjects));
  for (const s of d.schedule) {
    assert.ok(subjectKeys.has(s.subject), `asignatura desconocida en horario: ${s.subject}`);
    assert.match(s.start, /^\d{2}:\d{2}$/);
    assert.match(s.end, /^\d{2}:\d{2}$/);
  }

  assert.ok(Array.isArray(d.terms) && d.terms.length >= 2, "trimestres presentes");
  assert.ok(Array.isArray(d.milestones) && d.milestones.length > 0, "hitos presentes");
  assert.ok(
    d.officialExams && Array.isArray(d.officialExams.ordinaria) && d.officialExams.ordinaria.length > 0,
    "exámenes ordinarios presentes"
  );
});

// --- files_index.js ----------------------------------------------------

test("files_index.js expone TRACKER_FILES con índice no vacío", () => {
  const w = loadWindow("src/js/files_index.js");
  const f = w.TRACKER_FILES;
  assert.ok(f, "TRACKER_FILES debe existir");
  assert.ok(typeof f.generatedAt === "string" && f.generatedAt.length > 0, "generatedAt presente");
  assert.ok(Array.isArray(f.files) && f.files.length > 0, "files no vacío");
  assert.ok(Array.isArray(f.syncAudios), "syncAudios debe ser array");
  assert.equal(typeof f.unitDocs, "object", "unitDocs debe ser objeto");
});

// --- bancos de tests ---------------------------------------------------

function assertQuestionShape(q, label) {
  assert.equal(typeof q.id, "string", `${label}: id string`);
  assert.equal(typeof q.q, "string", `${label}: enunciado string`);
  assert.ok(Array.isArray(q.options) && q.options.length >= 2, `${label}: options >= 2`);
  assert.ok(
    Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.options.length,
    `${label}: answer índice válido`
  );
  assert.equal(typeof q.explanation, "string", `${label}: explanation string`);
}

test("quiz_daw2_bank.js expone preguntas con estructura válida", () => {
  const w = loadWindow("src/js/quiz_daw2_bank.js");
  const qs = w.TRACKER_QUIZ_DAW2;
  assert.ok(Array.isArray(qs) && qs.length > 0, "banco DAW2 no vacío");
  for (const q of qs.slice(0, 50)) assertQuestionShape(q, "DAW2");
});

test("quiz_exalumno_bank.js expone preguntas con estructura válida", () => {
  const w = loadWindow("src/js/quiz_exalumno_bank.js");
  const qs = w.TRACKER_QUIZ_EXALUMNO;
  assert.ok(Array.isArray(qs) && qs.length > 0, "banco exalumno no vacío");
  for (const q of qs.slice(0, 50)) assertQuestionShape(q, "exalumno");
});

// --- actividades -------------------------------------------------------

test("activities_bank.js expone packs con actividades", () => {
  const w = loadWindow("src/js/activities_bank.js");
  const packs = w.TRACKER_ACTIVITIES;
  assert.ok(Array.isArray(packs) && packs.length > 0, "packs presentes");
  for (const p of packs) {
    assert.equal(typeof p.id, "string");
    assert.equal(typeof p.subject, "string");
    assert.ok(Array.isArray(p.activities), `pack ${p.id} debe tener activities`);
  }
});

// --- JSONs de configuración y estado ----------------------------------

test("auto_config.json es JSON válido con estructura esperada", () => {
  const cfg = loadJson("assets/data/auto_config.json");
  assert.equal(typeof cfg.vaultRoot, "string");
  assert.equal(typeof cfg.geminiModel, "string");
  assert.equal(typeof cfg.subjects, "object");
  assert.ok(Object.keys(cfg.subjects).length > 0, "config debe listar asignaturas");
  assert.equal(typeof cfg.audio, "object");
});

test("processed_classes.json es JSON válido con records", () => {
  const st = loadJson("assets/data/processed_classes.json");
  assert.ok(st.version >= 1, "version presente");
  assert.equal(typeof st.records, "object", "records debe ser objeto");
});

// --- index.html: los scripts referenciados existen --------------------

test("index.html referencia solo scripts existentes", () => {
  const html = readFileSync(path.join(ROOT, "index.html"), "utf8");
  const re = /<script src="([^"]+)"/g;
  let m;
  const missing = [];
  while ((m = re.exec(html)) !== null) {
    const src = m[1].split("?")[0]; // quitar ?v=NN
    const abs = path.join(ROOT, src);
    if (!existsSync(abs)) missing.push(src);
  }
  assert.deepEqual(missing, [], "scripts referenciados deben existir");
});

test("index.html no carga los bancos generados en el arranque", () => {
  const html = readFileSync(path.join(ROOT, "index.html"), "utf8");
  for (const rel of [
    "src/js/quiz_daw2_bank.js",
    "src/js/quiz_exalumno_bank.js",
    "src/js/activities_bank.js",
  ]) {
    assert.ok(!html.includes(rel), `${rel} debe cargarse bajo demanda`);
  }
});

test("index.html y sync_reader.html referencian hojas de estilo existentes y balanceadas", () => {
  for (const file of ["index.html", "sync_reader.html"]) {
    const html = readFileSync(path.join(ROOT, file), "utf8");
    const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(links.length > 0, `${file} debe cargar hojas de estilo`);
    for (const ref of links) {
      const rel = ref.split("?")[0];
      const abs = path.join(ROOT, rel);
      assert.ok(existsSync(abs), `${file}: hoja de estilo inexistente ${rel}`);
      const css = readFileSync(abs, "utf8");
      assert.equal(
        (css.match(/\{/g) || []).length,
        (css.match(/\}/g) || []).length,
        `${rel}: llaves desbalanceadas`
      );
    }
  }
});

test("sync_reader.html referencia solo recursos locales existentes", () => {
  const html = readFileSync(path.join(ROOT, "sync_reader.html"), "utf8");
  const re = /(?:src|href)="([^"]+)"/g;
  let m;
  const missing = [];
  while ((m = re.exec(html)) !== null) {
    const ref = m[1];
    if (/^(https?:|#|data:)/.test(ref)) continue;
    const rel = ref.split("?")[0];
    if (!existsSync(path.join(ROOT, rel))) missing.push(ref);
  }
  assert.deepEqual(missing, [], "recursos locales referenciados deben existir");
});
