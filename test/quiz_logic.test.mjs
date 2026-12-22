import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadQuizLogic() {
  const code = readFileSync(path.join(ROOT, "src/js/quiz_logic.js"), "utf8");
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "src/js/quiz_logic.js" });
  return sandbox.window.TRACKER_QUIZ_LOGIC;
}

const QL = loadQuizLogic();
const plain = (v) => JSON.parse(JSON.stringify(v));
const NOW = Date.parse("2026-12-22T12:00:00.000Z");

test("getAttemptMultiplier aplica penalización por intento", () => {
  assert.equal(QL.getAttemptMultiplier(1), 1.0);
  assert.equal(QL.getAttemptMultiplier(2), 0.5);
  assert.equal(QL.getAttemptMultiplier(3), 0.25);
  assert.equal(QL.getAttemptMultiplier(4), 0.15);
  assert.equal(QL.getAttemptMultiplier(0), 1.0);
  assert.equal(QL.getAttemptMultiplier("x"), 1.0);
});

test("getAgeFactor decae con la antigüedad y respeta fecha inválida", () => {
  const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString();
  assert.equal(QL.getAgeFactor("", NOW), 1.0);
  assert.equal(QL.getAgeFactor("no-es-fecha", NOW), 1.0);
  assert.equal(QL.getAgeFactor(daysAgo(0), NOW), 1.0);
  assert.equal(QL.getAgeFactor(daysAgo(7), NOW), 1.0);
  assert.equal(QL.getAgeFactor(daysAgo(10), NOW), 0.9);
  assert.equal(QL.getAgeFactor(daysAgo(20), NOW), 0.75);
  assert.equal(QL.getAgeFactor(daysAgo(45), NOW), 0.6);
  const old = QL.getAgeFactor(daysAgo(120), NOW);
  assert.ok(old >= 0.35 && old < 0.6);
});

test("inferEvalType clasifica por evalType, título, fuente, classDoc y total", () => {
  assert.equal(QL.inferEvalType({ evalType: "kahoot" }), "kahoot");
  assert.equal(QL.inferEvalType({ title: "Kahoot tema 3", total: 10 }), "kahoot");
  assert.equal(
    QL.inferEvalType({ title: "Examen", details: [{ q: { source: "exalumno" } }], total: 20 }),
    "exalumno"
  );
  assert.equal(QL.inferEvalType({ title: "Clase", classDoc: "U1C1.md", total: 30 }), "ai_class");
  assert.equal(QL.inferEvalType({ title: "Prueba", total: 10 }), "ai_class");
  assert.equal(QL.inferEvalType({ title: "Examen unidad", total: 30 }), "ai_unit");
});

test("formatQuizActionLabel genera ordinales y fallback numérico", () => {
  assert.equal(QL.formatQuizActionLabel(0, "unit"), "Realizar primer cuestionario de la unidad");
  assert.equal(QL.formatQuizActionLabel(1, "class"), "Realizar segundo cuestionario de clase");
  assert.equal(QL.formatQuizActionLabel(3, "unit"), "Realizar cuarto cuestionario de la unidad");
  assert.equal(QL.formatQuizActionLabel(4, "unit"), "Realizar cuestionario 5");
  assert.equal(QL.formatQuizActionLabel(-2, "unit"), "Realizar primer cuestionario de la unidad");
});

test("isCountedForProgress respeta exclusión y corte de progreso", () => {
  const cutoff = "2026-12-08T13:30:00.000Z";
  assert.equal(QL.isCountedForProgress({ excludeFromProgress: true, date: "2026-12-20" }, cutoff), false);
  assert.equal(QL.isCountedForProgress({ date: "2026-12-01T00:00:00.000Z" }, cutoff), false);
  assert.equal(QL.isCountedForProgress({ date: "2026-12-09T00:00:00.000Z" }, cutoff), true);
  assert.equal(QL.isCountedForProgress({ date: "fecha-mala" }, cutoff), true);
  assert.equal(QL.isCountedForProgress(null, cutoff), false);
});

test("countCompletedForTarget filtra por sujeto único, unidad, tipo, clase y origen IA", () => {
  const history = [
    { id: "1", subjectKeys: ["servidor"], unitId: "U1", evalType: "ai_unit", quizVersionId: "aiq_1", grade10: 8, date: "2026-12-10", details: [] },
    { id: "2", subjectKeys: ["servidor", "nube"], unitId: "U1", evalType: "ai_unit", quizVersionId: "aiq_2", grade10: 8, date: "2026-12-10", details: [] },
    { id: "3", subjectKeys: ["servidor"], unitId: "u1", evalType: "exalumno", quizVersionId: "q_3", grade10: 7, date: "2026-12-11", details: [] },
    { id: "4", subjectKeys: ["servidor"], unitId: "U1", evalType: "ai_unit", quizVersionId: "q_4", grade10: 6, date: "2026-12-11", details: [] },
    { id: "5", subjectKeys: ["servidor"], unitId: "U1", evalType: "ai_unit", quizVersionId: "aiq_5", grade10: 9, date: "2026-12-01", details: [] },
    { id: "6", subjectKeys: ["servidor"], unitId: "U2", evalType: "ai_unit", quizVersionId: "aiq_6", grade10: 9, date: "2026-12-12", classDoc: "U2C1.md", details: [] },
  ];
  const cutoff = "2026-12-08T13:30:00.000Z";
  assert.equal(QL.countCompletedForTarget({ subject: "servidor" }, history, cutoff), 4);
  assert.equal(QL.countCompletedForTarget({ subject: "servidor", unitId: "U1" }, history, cutoff), 3);
  assert.equal(
    QL.countCompletedForTarget({ subject: "servidor", unitId: "U1", evalType: "ai_unit", onlyAiGenerated: true }, history, cutoff),
    1
  );
  assert.equal(QL.countCompletedForTarget({ subject: "servidor", classDoc: "U2C1.md" }, history, cutoff), 1);
});

test("countExistingDiskUnitQuizzes cuenta bloques de 30 preguntas", () => {
  const daw2 = [
    ...Array.from({ length: 60 }, () => ({ subject: "servidor", unit: "U1" })),
    ...Array.from({ length: 29 }, () => ({ subject: "servidor", unit: "U2" })),
    ...Array.from({ length: 30 }, () => ({ subject: "nube", unit: "U1" })),
  ];
  assert.equal(QL.countExistingDiskUnitQuizzes("servidor", "u1", daw2), 2);
  assert.equal(QL.countExistingDiskUnitQuizzes("servidor", "U2", daw2), 0);
  assert.equal(QL.countExistingDiskUnitQuizzes("nube", "U1", daw2), 1);
  assert.equal(QL.countExistingDiskUnitQuizzes("servidor", "U9", null), 0);
});

test("countExistingAndCompletedQuizzes combina disco e IA/unidad o clase", () => {
  const history = [
    { subjectKeys: ["servidor"], unitId: "U1", evalType: "ai_unit", quizVersionId: "aiq_1", grade10: 8, date: "2026-12-10", details: [] },
    { subjectKeys: ["servidor"], unitId: "U1", classDoc: "U1C1.md", evalType: "ai_class", quizVersionId: "aiq_2", grade10: 8, date: "2026-12-10", details: [] },
  ];
  const daw2 = Array.from({ length: 30 }, () => ({ subject: "servidor", unit: "U1" }));
  const deps = { history, progressResetAt: "2026-12-08T13:30:00.000Z", daw2 };
  assert.equal(QL.countExistingAndCompletedQuizzes("unit", "servidor", "U1", "", deps), 2);
  assert.equal(QL.countExistingAndCompletedQuizzes("class", "servidor", "U1", "U1C1.md", deps), 1);
});

test("collectPreviousQuestionStems reúne enunciados del banco y del historial", () => {
  const daw2 = [
    { subject: "servidor", unit: "U1", q: "Pregunta banco U1" },
    { subject: "nube", unit: "U1", q: "Pregunta banco nube" },
  ];
  const history = [
    {
      subjectKeys: ["servidor"],
      unitId: "U1",
      classDoc: "",
      details: [{ q: { q: "Pregunta historial U1" } }],
    },
    {
      subjectKeys: ["servidor"],
      unitId: "U1",
      classDoc: "U1C1.md",
      details: [{ q: { q: "Pregunta clase" } }],
    },
  ];
  const deps = { history, daw2 };
  assert.deepEqual(
    plain(QL.collectPreviousQuestionStems({ subject: "servidor", unitId: "U1" }, deps)),
    ["Pregunta banco U1", "Pregunta historial U1", "Pregunta clase"]
  );
  assert.deepEqual(
    plain(QL.collectPreviousQuestionStems({ subject: "servidor", unitId: "U1", classDoc: "U1C1.md" }, deps)),
    ["Pregunta clase"]
  );
});

test("computeUnitConsolidation calcula índice K, nivel y confianza", () => {
  const empty = QL.computeUnitConsolidation("servidor", "U1", [], NOW);
  assert.equal(empty.count, 0);
  assert.equal(empty.indexK, null);
  assert.equal(empty.level.key, "none");

  const date = "2026-12-20T10:00:00.000Z";
  const history = [
    { id: "a", subjectKeys: ["servidor"], unitId: "U1", evalType: "ai_unit", quizVersionId: "aiq_a", grade10: 9, date, details: [] },
    { id: "b", subjectKeys: ["servidor"], unitId: "U1", evalType: "exalumno", quizVersionId: "q_b", grade10: 8, date, details: [] },
    { id: "c", subjectKeys: ["servidor"], unitId: "U1", evalType: "kahoot", quizVersionId: "k_c", grade10: 10, date, details: [] },
    { id: "old", subjectKeys: ["servidor"], unitId: "U1", evalType: "kahoot", quizVersionId: "k_old", grade10: 1, date: "2026-12-01T10:00:00.000Z", details: [] },
    { id: "excluded", subjectKeys: ["servidor"], unitId: "U1", evalType: "ai_unit", grade10: 0, date, excludeFromProgress: true, details: [] },
  ];
  const res = QL.computeUnitConsolidation("servidor", "U1", history, NOW, "2026-12-08T13:30:00.000Z");
  assert.equal(res.count, 3);
  assert.equal(res.indexK, 91.2);
  assert.equal(res.level.key, "consolidado");
  assert.equal(res.distinctModalities, 3);
  assert.equal(res.hasGlobalUnitExam, true);
  assert.equal(res.solidGlobalResults, true);
  assert.ok(res.pendingConditions.includes("Faltan 2 evaluaciones para Dominio"));
  assert.ok(Array.isArray(res.recommendations) && res.recommendations.length > 0);
});

test("utilidades de preguntas: badge, modKey, duración y parser de importación", () => {
  assert.deepEqual(plain(QL.sourceBadgeInfo("daw2")), { label: "📚 DAW2", cls: "src-daw2" });
  assert.deepEqual(plain(QL.sourceBadgeInfo("exalumno")), { label: "🎓 Exalumno", cls: "src-ex" });
  assert.deepEqual(plain(QL.sourceBadgeInfo("otro")), { label: "📥 JSON", cls: "src-json" });
  assert.equal(QL.modKey({ subject: "s", source: "daw2", unit: "U1", module: "m" }), "s__daw2__U1__m");
  assert.equal(QL.formatDuration(0), "00:00");
  assert.equal(QL.formatDuration(125), "02:05");
  assert.equal(QL.formatDuration(-10), "00:00");

  const raw = JSON.stringify([
    { question: "¿Capital de Francia?", options: ["Madrid", "París"], answer: 1, explanation: "París", unit: "Unidad 2" },
    { pregunta: "¿2+2?", opciones: ["3", "4"], respuestaCorrecta: "B" },
    { options: ["sin enunciado"], answer: 0 },
  ]);
  const parsed = QL.parseImportedJson(raw, "servidor", "U1", "Banco", 1700000000000);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].id, "imp_servidor_1700000000000_0");
  assert.equal(parsed[0].unit, "U2");
  assert.equal(parsed[0].answer, 1);
  assert.equal(parsed[1].options[1], "4");
  assert.equal(parsed[1].answer, 1);
  const atlas = QL.parseImportedJson(
    JSON.stringify({ questions: [{ q: "Atlas", options: { A: "uno", B: "dos" }, correctAnswer: "B" }] }),
    "servidor",
    "U1",
    "Atlas",
    42
  );
  assert.equal(atlas[0].answer, 1);
  assert.throws(() => QL.parseImportedJson("{}", "servidor", "U1", "X"), /array de preguntas|preguntas/);
});
