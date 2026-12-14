/**
 * A row Veronica has just recharged leaves To charge without a refresh.
 *
 *   node scripts/invoice-move-check.mjs
 *
 * Mick, 14 December: "She clicks recharge, and it doesnt remove from her to
 * charge folder. It is only when she refreshes the app that she can see its
 * happened."
 *
 * TWO things put a row on To charge, and only one of them was being read
 * freshly. `recharge` comes through `invoiceOf`, which prefers the response
 * to the write that just happened. The drift came straight off the row the
 * last fetch handed over. So recording a recharge cleared the first and left
 * the second, `rechargePending` stayed true, and the row sat exactly where
 * it was until she reloaded the app.
 *
 * The rule for when a snapshot is retaken lives at the write, so the route
 * now says it did — `resnapped` — rather than this board inferring it from
 * which button was pressed. The handover app's recharge-test pins that end;
 * this pins that the board reads it, and reads the drift through the same
 * door as everything else on the row.
 *
 * Reads source. Writes nothing, and touches no money.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const page = readFileSync(join(ROOT, "app/invoicing/page.js"), "utf8");

let pass = 0;
let fail = 0;
function ok(name, cond, detail = "") {
  if (cond) {
    pass += 1;
    console.log(`  ok   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}${detail ? ` \u2014 ${detail}` : ""}`);
  }
}

console.log("\nThe drift comes through the same door as the invoice");
ok(
  "there is one reader for it",
  /const driftOf = \(h\) => \(resnapped\[h\.jobId\] \? \[\] : h\.invoiceDrift \?\? \[\]\);/.test(page),
  "read straight off the row, it is whatever the last refresh said"
);
ok(
  "and the tab test uses it",
  /Boolean\(rechargeOf\(h\) \|\| driftOf\(h\)\.length > 0\)/.test(page),
  "this is the test that decides which list she sees the row on"
);
ok(
  "nothing reads h.invoiceDrift behind its back",
  (page.match(/h\.invoiceDrift/g) ?? []).length === 1,
  "the one left is inside driftOf itself"
);

console.log("\nThe route is what says a snapshot was retaken");
ok(
  "the board records what it was told",
  /if \(json\.resnapped\) setResnapped/.test(page),
  "rather than working out for itself which buttons retake one"
);
ok(
  "and forgets it when a fetch lands",
  /setData\(json\);[\s\S]{0,420}?setResnapped\(\{\}\);/.test(page),
  "a job that drifts AGAIN after a recharge has to be able to say so"
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
