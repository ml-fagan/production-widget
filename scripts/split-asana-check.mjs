/**
 * A load of a split job is checked against ITS OWN CRM and ITS OWN date.
 *
 *   node scripts/split-asana-check.mjs
 *
 * Duncan splits a handover when it won't go on one truck. Both systems then
 * carry the loads rather than the job: the board holds 21027-1-1, -1-2 and
 * -1-3, and so does Asana's "3. Production". The parent 21027-1 is not a task
 * anywhere, and never will be — nobody makes one.
 *
 * /api/handovers used to run the check once, for the parent, against the
 * parent's roll-up date, and the overview then drew one row per load and
 * stamped that single answer on all of them. So three rows wore a red "!"
 * for a job nobody had made a task for, while each load's own date matched
 * Asana to the day. Five of the eight flags on the board on 1 December were
 * that, and nothing else.
 *
 * Mick, 1 December: "when Duncan has to split a handover into multiple
 * parts, the new CRM on the schedule board searches the new CRM in Asana,
 * and that date."
 *
 * Pure arithmetic over fixtures in memory, plus a source sweep. Writes
 * nothing, and reaches nothing over the network.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { buildAsanaLookup, checkAgainstAsana } from "../lib/asana.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

let pass = 0;
let fail = 0;
function ok(name, cond, detail = "") {
  if (cond) {
    pass += 1;
    console.log(`  ok   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/** 21027-1 as it actually stands: three dated loads, one with no date yet. */
const TASKS = [
  { name: "21027-1-1 - Wollondilly Anglican College - Part 1 FC1 x230 Typical", due_on: "2026-12-04" },
  { name: "21027-1-2 - Wollondilly Anglican College - Part 1 CFC7 x255 Panels", due_on: "2026-12-16" },
  { name: "21027-1-3 - Wollondilly Anglican College - Part 1 CFC4/CFC5/CFC6/MDF", due_on: "2026-12-18" },
];
const LOOKUP = buildAsanaLookup(TASKS);

const dated = (d) => ({ committedDate: d, actualDate: d, completedAt: null });
const JOB = {
  jobId: "21027-1",
  project: "Wollondilly Anglican College - Initial Order",
  // The parent's roll-up: blank committed until every load has one.
  jobSchedule: { committedDate: "", actualDate: "2026-12-18", completedAt: null },
  despatch: [
    { jobId: "21027-1-1", jobSchedule: dated("2026-12-04") },
    { jobId: "21027-1-2", jobSchedule: dated("2026-12-16") },
    { jobId: "21027-1-3", jobSchedule: dated("2026-12-18") },
    { jobId: "21027-1-4", jobSchedule: { committedDate: "", actualDate: "", completedAt: null } },
  ],
};

/** /api/handovers — the two shapes, old and new. */
const checkOne = (crm, schedule) =>
  checkAgainstAsana(
    { crm, dispatch: schedule?.actualDate || schedule?.committedDate || null },
    LOOKUP
  );
const serveNew = (h) => ({
  ...h,
  asanaCheck: checkOne(h.jobId, h.jobSchedule),
  despatch: (h.despatch ?? []).map((p) => ({ ...p, asanaCheck: checkOne(p.jobId, p.jobSchedule) })),
});
const serveOld = (h) => ({ ...h, asanaCheck: checkOne(h.jobId, h.jobSchedule) });

/** app/page.js — one row per load. */
const rowsFrom = (h, carryPart) =>
  (h.despatch ?? []).length
    ? h.despatch.map((part) => ({
        ...h,
        jobId: part.jobId,
        jobSchedule: part.jobSchedule,
        ...(carryPart ? { asanaCheck: part.asanaCheck ?? null } : {}),
      }))
    : [h];

console.log("\nThe check it replaced really was wrong");
{
  /**
   * A check that only passes on fixed code proves nothing. This is the whole
   * pipeline as it stood on 1 December.
   */
  const before = rowsFrom(serveOld(JOB), false).filter((r) => r.jobSchedule.committedDate);
  ok(
    "every load of 21027-1 showed a red !",
    before.length === 3 && before.every((r) => r.asanaCheck.status === "warn"),
    before.map((r) => `${r.jobId}:${r.asanaCheck.status}`).join(" ")
  );
  ok(
    "and all three wore the same answer, about the parent",
    new Set(before.map((r) => JSON.stringify(r.asanaCheck))).size === 1
  );
  ok(
    "which was a job Asana has no task for",
    checkOne("21027-1", JOB.jobSchedule).reason === "no_match",
    "nobody makes a task for the parent — both systems carry the loads"
  );
}

console.log("\nNow each load asks about itself");
{
  const rows = rowsFrom(serveNew(JOB), true).filter((r) => r.jobSchedule.committedDate);
  ok("three dated loads, three rows", rows.length === 3);
  for (const r of rows) {
    ok(
      `${r.jobId} matches its own task`,
      r.asanaCheck.status === "ok" && r.asanaCheck.reason === "match",
      JSON.stringify(r.asanaCheck)
    );
  }
  ok(
    "each against its own date, not the job's",
    rows.map((r) => r.asanaCheck.asanaDue).join(",") === "2026-12-04,2026-12-16,2026-12-18"
  );
  ok(
    "the undated fourth load never reaches the schedule",
    !rowsFrom(serveNew(JOB), true).filter((r) => r.jobSchedule.committedDate).some((r) => r.jobId === "21027-1-4")
  );
}

console.log("\nIt still flags a load that genuinely disagrees");
{
  const wrong = {
    ...JOB,
    despatch: [{ jobId: "21027-1-2", jobSchedule: dated("2026-12-21") }],
  };
  const [row] = rowsFrom(serveNew(wrong), true);
  ok("a load moved off Asana's date warns", row.asanaCheck.status === "warn");
  ok("and says which date it expected", row.asanaCheck.asanaDue === "2026-12-16", JSON.stringify(row.asanaCheck));
  ok("as a date disagreement, not a missing task", row.asanaCheck.reason === "date_mismatch");

  /**
   * The flag used to be wrong in BOTH directions: a load inherited the
   * parent's tick as readily as its miss.
   */
  const inherited = rowsFrom(serveOld({ ...wrong, jobId: "21027-1-1", jobSchedule: dated("2026-12-04") }), false);
  ok(
    "where it used to inherit a tick it had not earned",
    inherited[0].asanaCheck.status === "ok" && row.asanaCheck.status === "warn",
    "same load, same date — the old shape said ok because the parent matched"
  );
}

console.log("\nAn unsplit job is unaffected");
{
  const plain = {
    jobId: "21027-1-1",
    jobSchedule: dated("2026-12-04"),
    despatch: [],
  };
  const rows = rowsFrom(serveNew(plain), true);
  ok("one row", rows.length === 1);
  ok("checked on its own CRM", rows[0].asanaCheck.status === "ok");
}

console.log("\nAnd Asana being unreachable is still not a date disagreement");
{
  const dark = (h) => ({
    ...h,
    asanaCheck: { status: "warn", reason: "asana_unavailable", error: "Missing ASANA_TOKEN." },
    despatch: (h.despatch ?? []).map((p) => ({
      ...p,
      asanaCheck: { status: "warn", reason: "asana_unavailable", error: "Missing ASANA_TOKEN." },
    })),
  });
  const rows = rowsFrom(dark(JOB), true);
  ok("every load says so", rows.every((r) => r.asanaCheck.reason === "asana_unavailable"));
}

console.log("\nThe code says what these fixtures say");
{
  const route = read("app/api/handovers/route.js");
  ok(
    "the route checks each despatch part",
    /despatch: \(h\.despatch \?\? \[\]\)\.map\(\(part\) => \(\{\s*\n\s*\.\.\.part,\s*\n\s*asanaCheck: checkOne\(part\.jobId, part\.jobSchedule\)/.test(route)
  );
  ok(
    "on the resolved schedule, which is what the row shows",
    /asanaCheck: checkOne\(h\.jobId, h\.jobSchedule\)/.test(route),
    "`h.schedule` is only the first production line's — the row shows `jobSchedule`"
  );
  ok(
    "and nothing reads the raw schedule for the flag any more",
    !/dispatch: h\.schedule\?\./.test(route)
  );

  const page = read("app/page.js");
  ok(
    "the overview takes the load's own check rather than the job's",
    /asanaCheck: part\.asanaCheck \?\? null/.test(page),
    "spreading the parent is what carried the wrong answer down"
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
