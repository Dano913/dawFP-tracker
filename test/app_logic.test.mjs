import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function loadAppLogic() {
  const code = readFileSync(path.join(ROOT, "src/js/app_logic.js"), "utf8");
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "src/js/app_logic.js" });
  return sandbox.window.TRACKER_APP_LOGIC;
}

const AL = loadAppLogic();
const plain = (v) => JSON.parse(JSON.stringify(v));
const DATA = {
  terms: [
    { id: "T1", start: "2026-09-01", end: "2026-12-22" },
    { id: "T2", start: "2027-01-08", end: "2027-03-31" },
  ],
  holidays: { "2026-12-25": { name: "Navidad" } },
  courseStart: "2026-09-01",
  liveClassesEnd: "2027-03-31",
  reviewPeriod: { start: "2027-04-01", end: "2027-04-15" },
  unitOptions: [
    { id: "U1", label: "Unidad 1", short: "U1" },
    { id: "U2", label: "Unidad 2", short: "U2" },
  ],
};

test("escHtml escapa caracteres peligrosos y valores nulos", () => {
  assert.equal(AL.escHtml(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  assert.equal(AL.escHtml(null), "");
  assert.equal(AL.escHtml(0), "0");
});

test("helpers de fecha YMD con zona local", () => {
  assert.equal(AL.pad2(3), "03");
  assert.equal(AL.pad2(12), "12");
  const d = new Date(2026, 11, 22, 18, 30);
  assert.equal(AL.toYMD(d), "2026-12-22");
  const parsed = AL.parseYMD("2026-12-22");
  assert.equal(parsed.getFullYear(), 2026);
  assert.equal(parsed.getMonth(), 11);
  assert.equal(parsed.getDate(), 22);
  assert.equal(parsed.getHours(), 0);
  assert.equal(AL.formatShortDate("2026-12-22"), "Mar 22 dic");
  assert.equal(AL.formatFullDate("2026-12-22"), "22/12/2026");
});

test("getMondayYMD devuelve el lunes de la semana (incluido domingo)", () => {
  assert.equal(AL.getMondayYMD("2026-12-22"), "2026-12-21");
  assert.equal(AL.getMondayYMD("2026-12-21"), "2026-12-21");
  assert.equal(AL.getMondayYMD("2026-12-27"), "2026-12-21");
  assert.equal(AL.getMondayYMD("2027-01-01"), "2026-12-28");
});

test("getTermForDate e isLectivoDate aplican trimestres, festivos y periodos", () => {
  assert.equal(AL.getTermForDate("2026-12-22", DATA), "T1");
  assert.equal(AL.getTermForDate("2026-12-23", DATA), "T1");
  assert.equal(AL.getTermForDate("2027-01-08", DATA), "T2");
  assert.equal(AL.getTermForDate("2027-02-01", DATA), "T2");
  assert.equal(AL.isLectivoDate("2026-12-22", DATA), true);
  assert.equal(AL.isLectivoDate("2026-12-25", DATA), false);
  assert.equal(AL.isLectivoDate("2027-04-05", DATA), true);
  assert.equal(AL.isLectivoDate("2027-04-20", DATA), false);
  assert.equal(AL.isLectivoDate("2026-08-31", DATA), false);
});

test("tiempo y unidades usan las opciones de datos", () => {
  assert.equal(AL.timeToMinutes("07:30"), 450);
  assert.equal(AL.timeToMinutes("00:00"), 0);
  assert.equal(AL.unitOrderIndex("U1", DATA.unitOptions), 0);
  assert.equal(AL.unitOrderIndex("U2", DATA.unitOptions), 1);
  assert.equal(AL.unitOrderIndex("U9", DATA.unitOptions), 998);
  assert.equal(AL.unitOrderIndex("", DATA.unitOptions), 999);
  assert.equal(AL.unitLabel("U1", DATA.unitOptions), "Unidad 1");
  assert.equal(AL.unitLabel("U9", DATA.unitOptions), "U9");
  assert.equal(AL.unitLabel("", DATA.unitOptions), "Sin unidad asignada");
  assert.equal(AL.unitShort("U2", DATA.unitOptions), "U2");
  assert.equal(AL.unitShort("U9", DATA.unitOptions), "U9");
  assert.equal(AL.unitShort("", DATA.unitOptions), "—");
});

test("skipReasonLabel traduce motivos conocidos y conserva desconocidos", () => {
  assert.equal(AL.skipReasonLabel(""), "");
  assert.equal(AL.skipReasonLabel("festivo"), "🎉 Festivo / puente");
  assert.equal(AL.skipReasonLabel("otro"), "📌 Otro motivo");
  assert.equal(AL.skipReasonLabel("personalizado"), "personalizado");
});

test("emptyState y normalizeState validan el estado persistido", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(AL.emptyState())), {
    records: {},
    extras: [],
    units: {},
    reminders: [],
    prefs: { compact: false },
  });
  const normalized = AL.normalizeState({
    records: { r1: { unit: "U1" } },
    extras: ["x"],
    units: { "servidor__U1": { mastery: 2 } },
    reminders: [{ id: 1 }],
    prefs: { compact: true },
  });
  assert.deepEqual(plain(normalized.records), { r1: { unit: "U1" } });
  assert.deepEqual(plain(normalized.extras), ["x"]);
  assert.deepEqual(plain(normalized.units), { "servidor__U1": { mastery: 2 } });
  assert.deepEqual(plain(normalized.reminders), [{ id: 1 }]);
  assert.deepEqual(plain(normalized.prefs), { compact: true });

  const broken = AL.normalizeState({ records: "no", extras: 5, units: null, reminders: "x", prefs: null });
  assert.deepEqual(plain(broken.records), {});
  assert.deepEqual(plain(broken.extras), []);
  assert.deepEqual(plain(broken.units), {});
  assert.deepEqual(plain(broken.reminders), []);
  assert.deepEqual(plain(broken.prefs), { compact: false });
  assert.deepEqual(JSON.parse(JSON.stringify(AL.normalizeState(null))), JSON.parse(JSON.stringify(AL.emptyState())));
});

test("generateSessions genera, ordena, numera y clasifica sesiones con dependencias inyectadas", () => {
  const data = {
    terms: [{ id: "T1", start: "2026-09-01", end: "2026-09-30" }],
    holidays: {},
    courseStart: "2026-09-01",
    liveClassesEnd: "2026-09-04",
    reviewPeriod: { start: "2026-10-01", end: "2026-10-02" },
    subjects: {
      servidor: { name: "Servidor", short: "SRV", startDate: "2026-09-01" },
    },
    schedule: [
      { day: 2, start: "10:00", end: "11:00", subject: "servidor", meet: "https://meet" },
    ],
    specialSessions: [
      { date: "2026-09-01", start: "09:00", end: "09:30", subject: "servidor" },
    ],
  };
  const now = new Date(2026, 8, 1, 10, 30, 0);
  const records = {
    "2026-09-01_09:00_servidor": {},
    "2026-09-01_10:00_servidor": { skipped: true, skipReason: "examen" },
  };
  const deps = {
    data,
    extras: [{ id: "ex1", date: "2026-09-01", start: "12:00", end: "13:00", subject: "servidor" }],
    getRecord: (id) => ({ ...(records[id] || {}) }),
    autoByKey: new Map([["servidor__2026-09-01", { unit: "u1", docPath: "SRV/U1/U1C2SRV.md" }]]),
    noteByKey: new Map(),
  };
  const sessions = AL.generateSessions(now, deps);
  assert.equal(sessions.length, 3);
  assert.deepEqual(plain(sessions.map((s) => s.start)), ["09:00", "10:00", "12:00"]);
  const [first, second, third] = sessions;
  assert.equal(first.term, "T1");
  assert.equal(first.unitAuto, true);
  assert.equal(first.rec.unit, "U1");
  assert.equal(first.seqNum, 1);
  assert.equal(first.unitSeq, 2);
  assert.equal(second.seqNum, null);
  assert.equal(second.unitSeq, null);
  assert.equal(third.isExtra, true);
  assert.equal(third.seqNum, 2);
  assert.equal(third.unitSeq, 2);
});

test("getFilteredSessions filtra por término, asignatura, unidad, estado, búsqueda y orden", () => {
  const data = {
    subjects: {
      servidor: { name: "Servidor", short: "SRV" },
      nube: { name: "Nube", short: "NUB" },
    },
  };
  const sessions = [
    { id: "a", date: "2026-12-10", start: "08:00", term: "T1", subject: "servidor", seqNum: 1, unitSeq: 1, rec: { r: true, p: true, skipped: false, skipReason: "", note: "", unit: "U1" } },
    { id: "b", date: "2026-12-11", start: "09:00", term: "T1", subject: "servidor", seqNum: 2, unitSeq: 2, rec: { r: true, p: false, skipped: false, skipReason: "", note: "repaso", unit: "U2" } },
    { id: "c", date: "2026-12-12", start: "10:00", term: "T2", subject: "nube", seqNum: null, unitSeq: null, rec: { r: false, p: false, skipped: false, skipReason: "", note: "", unit: "" } },
    { id: "d", date: "2026-12-13", start: "11:00", term: "T1", subject: "servidor", seqNum: null, unitSeq: null, rec: { r: false, p: false, skipped: true, skipReason: "festivo", note: "", unit: "" } },
  ];
  const deps = {
    data,
    autoByKey: new Map([["nube__2026-12-12", { status: "detected" }]]),
    getUnitMeta: (subject, unit) => ({ title: unit === "U2" ? "Redes" : "" }),
  };
  const base = { term: "ALL", subject: "ALL", unit: "ALL", status: "ALL", sort: "ASC", search: "" };
  const ids = (ui) => plain(AL.getFilteredSessions(sessions, { ...base, ...ui }, deps).map((s) => s.id));

  assert.deepEqual(ids({}), ["a", "b", "c", "d"]);
  assert.deepEqual(ids({ term: "T2" }), ["c"]);
  assert.deepEqual(ids({ subject: "servidor" }), ["a", "b", "d"]);
  assert.deepEqual(ids({ unit: "U1" }), ["a"]);
  assert.deepEqual(ids({ unit: "NONE" }), ["c", "d"]);
  assert.deepEqual(ids({ status: "DONE" }), ["a"]);
  assert.deepEqual(ids({ status: "R_NO_P" }), ["b"]);
  assert.deepEqual(ids({ status: "SKIPPED" }), ["d"]);
  assert.deepEqual(ids({ status: "AUTO_NEW" }), ["c"]);
  assert.deepEqual(ids({ search: "redes" }), ["b"]);
  assert.deepEqual(ids({ search: "festivo" }), ["d"]);
  assert.deepEqual(ids({ sort: "DESC" }), ["d", "c", "b", "a"]);
});
