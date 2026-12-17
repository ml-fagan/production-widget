/**
 * Every check in this repo, run as one gate.
 *
 *   npm run check          — the gate (also runs before every build)
 *   npm run check:live     — the ones that reach Firestore or the network
 *
 * Why this exists
 * ---------------
 * On 1 December a comment shipped to the schedule board as visible text,
 * where Duncan's committed and actual date boxes go. The build passed. The
 * lint passed. Every check in both repos passed. It was found by Mick
 * looking at the screen — the second time that week, after "unnamed
 * material" printed against eight of nine lines on a picking list.
 *
 * The checks were not the problem. There were thirty of them and they were
 * good. The problem was that running them was a thing somebody had to
 * remember, so "all checks pass" meant "all the checks I thought to run".
 *
 * So this runs them, and `prebuild` runs this. A build is the thing nobody
 * forgets — it is how Mick verifies and it is what Vercel does on a push —
 * and from here a failing check stops one.
 *
 * The roster
 * ----------
 * Every file in scripts/ is classified below, and a file that isn't breaks
 * this run by name. That is deliberate, and it is the same discipline as
 * handoverOwnership: a new script is a decision about whether it guards
 * anything, and the cheapest moment to make that decision is while writing
 * it. Without it the roster rots into a list of whatever was true in 2026,
 * which is how we got here.
 *
 * Only `suite` runs automatically, and only pure checks are in it: no
 * Firestore, no network, no writes anywhere. The gate must be safe to run
 * on a build server by somebody who has not read it.
 */
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * suite  — pure, exits non-zero on failure, runs in the gate
 * live   — reads Firestore or the network; run by hand
 * report — prints a worklist, reaches no verdict, so cannot gate anything
 * tool   — DOES something. Never run automatically, ever.
 * lib    — not a script
 */
const ROSTER = {
  "check-all.mjs": ["lib", "this file"],
  "out-date-check.mjs": ["suite", "the schedule board is ordered by what is happening, not the promise"],
  "invoice-move-check.mjs": ["suite", "a recharged row leaves To charge without a refresh"],
  "jsx-comment-check.mjs": ["suite", "a comment rendering as text — the 1 December bug"],
  "split-asana-check.mjs": ["suite", "a load of a split job is checked on its own CRM"],
  "activity-gate-check.mjs": [
    "suite",
    "the activity log is not readable signed out — its live half skips under CHECK_OFFLINE",
  ],
  "asana-alignment.mjs": ["report", "where the board and Asana disagree, and why"],
};

const ORDER = ["suite", "live", "report", "tool", "lib"];

const files = readdirSync(HERE).filter((f) => f.endsWith(".mjs"));
const unclassified = files.filter((f) => !ROSTER[f]);
const missing = Object.keys(ROSTER).filter((f) => !files.includes(f));

if (unclassified.length || missing.length) {
  console.error("\nThe roster in scripts/check-all.mjs is out of date.\n");
  for (const f of unclassified) {
    console.error(`  ${f} is not classified.`);
  }
  for (const f of missing) {
    console.error(`  ${f} is on the roster but no longer exists.`);
  }
  console.error(
    "\nSay what it is — suite, live, report, tool or lib — and why. A check\n" +
      "nobody listed is a check nobody runs, which is the whole reason this\n" +
      "file exists.\n"
  );
  process.exit(1);
}

const live = process.argv.includes("--live");
const suite = Object.entries(ROSTER)
  .filter(([, [role]]) => (live ? role === "live" : role === "suite"))
  .map(([file]) => file);

if (!suite.length) {
  console.log(live ? "\nNo live checks in this repo.\n" : "\nNo checks in this repo.\n");
  process.exit(0);
}

console.log(`\n${suite.length} ${live ? "live checks" : "checks"}\n`);

const failed = [];
for (const file of suite) {
  const started = Date.now();
  const run = spawnSync(process.execPath, [join(HERE, file)], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    /**
     * The gate must not depend on another service being up. Vercel builds
     * the feed; if a check reached decorhandover.lyphex.com and that was
     * having a bad morning, the feed could not deploy — a check that can
     * stop a deploy for a reason unrelated to the code is worse than no
     * check at all.
     */
    env: { ...process.env, ...(live ? {} : { CHECK_OFFLINE: "1" }) },
  });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const out = `${run.stdout || ""}${run.stderr || ""}`;
  /**
   * The check's own last line, not Node's. These scripts import .js modules
   * from a package with no `"type"`, which makes Node print a reparsing
   * warning on stderr — and that was landing in this column instead of the
   * result it is meant to show.
   */
  const summary =
    (run.stdout || "")
      .trim()
      .split(/\r?\n/)
      .filter((l) => l.trim() && !/^\(node:\d+\)|^Warning:|^To eliminate|^Reparsing|^\(Use `node/.test(l))
      .pop() || "(no output)";

  if (run.status === 0) {
    console.log(`  ok    ${file.padEnd(26)} ${summary}  (${secs}s)`);
  } else {
    failed.push(file);
    console.log(`  FAIL  ${file.padEnd(26)} exit ${run.status}  (${secs}s)`);
    console.log(
      out
        .trimEnd()
        .split(/\r?\n/)
        .map((l) => `          ${l}`)
        .join("\n")
    );
  }
}

const byRole = ORDER.map((role) => {
  const names = Object.entries(ROSTER).filter(([, [r]]) => r === role);
  return names.length ? `${names.length} ${role}` : null;
}).filter(Boolean);

if (failed.length) {
  console.log(`\n${failed.length} of ${suite.length} failed: ${failed.join(", ")}\n`);
  process.exit(1);
}
console.log(`\nAll ${suite.length} passed.  (scripts/: ${byRole.join(", ")})\n`);
