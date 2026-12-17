/**
 * The schedule board is ordered by what is happening, not by the promise.
 *
 *   node scripts/out-date-check.mjs
 *
 * Mick, 16 December: "if he changes the 'actual' date, it would superseed
 * the commited and shold jump up the list of whats going out soonest.
 * commited is whats told to the client, teh actual is whats happening."
 *
 * The board said "soonest out first" and sorted on the committed date. So
 * 19730-2 — committed 7 January, actual 17 December — sat underneath two
 * jobs going out after it, on the board whose whole job is to say what is
 * next. Duncan moves a date because something changed on the floor, and
 * the board went on showing the order he had moved away from.
 *
 * Two columns, two different facts, and the reason this is a sort change
 * and not a rename. Committed is the promise: it is what the client was
 * told, and the lead time and the late warnings are measured against it,
 * so it must not move when the floor does. Actual is what is happening.
 *
 * Pure arithmetic over fixtures in memory. Writes nothing.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const page = readFileSync(join(ROOT, "app/board/page.js"), "utf8");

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
const eq = (name, got, want) =>
  ok(name, got === want, `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);

/** The rule, as the board holds it. */
const outDate = (h) => h?.schedule?.actualDate || h?.schedule?.committedDate || "";

const job = (jobId, committedDate, actualDate = "") => ({
  jobId,
  schedule: { committedDate, actualDate, completedAt: null },
});

console.log("\nWhich date a row is ordered on");
{
  eq("the committed one, where that is all there is", outDate(job("a", "2027-01-07")), "2027-01-07");
  eq(
    "the actual one the moment Duncan sets it",
    outDate(job("b", "2027-01-07", "2026-12-17")),
    "2026-12-17"
  );
  eq(
    "even when it is LATER than the promise",
    outDate(job("c", "2026-12-21", "2027-02-02")),
    "2027-02-02",
    "supersede means supersede — a job that has slipped belongs where it is now going, not where it was promised"
  );
  eq("and nothing, where neither is set", outDate(job("d", "")), "");
}

console.log("\n19730, as it was on the board");
{
  const rows = [
    job("19730-1", "2026-12-21", "2026-12-21"),
    job("19730-2", "2027-01-07", "2026-12-17"),
    job("19730-4", "2027-01-07", "2027-01-07"),
  ];
  const sorted = [...rows].sort((a, b) => {
    const x = outDate(a);
    const y = outDate(b);
    if (!x && !y) return a.jobId.localeCompare(b.jobId);
    if (!x) return 1;
    if (!y) return -1;
    return x.localeCompare(y);
  });
  eq("the one going out on the 17th is first", sorted[0].jobId, "19730-2");
  eq("then the 21st", sorted[1].jobId, "19730-1");
  eq("then January", sorted[2].jobId, "19730-4");
}

console.log("\nUndated work still collects at the bottom");
{
  const rows = [job("late", "", ""), job("soon", "2026-12-18"), job("alsolate", "", "")];
  const sorted = [...rows].sort((a, b) => {
    const x = outDate(a);
    const y = outDate(b);
    if (!x && !y) return a.jobId.localeCompare(b.jobId);
    if (!x) return 1;
    if (!y) return -1;
    return x.localeCompare(y);
  });
  eq("dated work first", sorted[0].jobId, "soon");
  eq("then the undated, by number", sorted[1].jobId, "alsolate");
  eq(
    "and an actual with no commitment is NOT undated",
    outDate(job("x", "", "2026-12-20")) !== "",
    true
  );
}

console.log("\nHow the board holds it");
{
  ok(
    "one rule, at module scope",
    /^const outDate = \(h\) => h\?\.schedule\?\.actualDate \|\| h\?\.schedule\?\.committedDate \|\| "";$/m.test(
      page
    )
  );
  ok("the sort uses it", /const x = outDate\(a\);\s*const y = outDate\(b\);/.test(page));
  ok("and so does the undated count", /rows\.filter\(\(r\) => !outDate\(r\)\)\.length/.test(page));
  ok(
    "the LEAD is still measured on the promise",
    /computedLead\(approval, s\.committedDate, closedowns\)/.test(page),
    "what the client was told does not move because the floor did"
  );
  ok(
    "and so is the material-is-late warning",
    /row\.materialAvailableDate > s\.committedDate/.test(page),
    "same reason: it is a question about the commitment"
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
