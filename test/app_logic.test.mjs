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
