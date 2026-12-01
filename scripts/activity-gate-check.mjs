/**
 * The activity log is not readable without signing in.
 *
 *   node scripts/activity-gate-check.mjs
 *
 * Mick, 1 December: "Why can I see activity when I'm not signed in? There
 * should be a block to anyone without being signed in."
 *
 * He was right, and it was open at all three layers:
 *
 *   1. lib/useCapabilities — the signed-out capability object spread the
 *      signed-in one and only turned off the WRITE flags, so `tabs` still
 *      carried `activity` and the tab was offered to everybody.
 *   2. app/activity/page.js — loaded and rendered the log unconditionally.
 *      "Sign in to see the log" was printed in the corner above a table that
 *      was already on screen.
 *   3. app/api/activity — sent JOB_API_SECRET on every GET. That is the
 *      machine credential, and the handover app's gate short-circuits on it,
 *      so the whole log came back. The file's own comment claimed it passed
 *      the reader's ID token through. It never did.
 *
 * Only the feed's staff password stood in the way, and that is shared — it
 * cannot say which of thirteen people is reading, which is the one thing the
 * log is about.
 *
 * Reads source, and the handover app's live gate. Writes nothing.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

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

/**
 * Does the sweep below catch the thing it was written for?
 *
 * A check that only passes on fixed code proves nothing. This is the GET as
 * it stood on 1 December, and the one that replaced it.
 */
console.log("\nThe sweep catches what it is for");
{
  const sendsSecretOnRead = (src) => {
    const get = /export async function GET\(([\s\S]*?)\n\}/.exec(src);
    if (!get) return false;
    // A read that hands `call` no bearer falls through to the machine secret.
    return !/call\([^)]*,\s*\{ method: "GET" \},\s*idToken\s*\)/.test(get[1]);
  };

  ok(
    "the old GET, which sent the machine secret",
    sendsSecretOnRead(`export async function GET(req) {
  const url = new URL(req.url);
  const scope = url.searchParams.get("scope");
  const query = scope ? "?x" : "";
  return call(\`/api/activity\${query}\`, { method: "GET" });
}`)
  );
  ok(
    "and clears the one that forwards the reader's token",
    !sendsSecretOnRead(`export async function GET(req) {
  const idToken = (req.headers.get("authorization") || "").replace(/^Bearer\\s+/i, "").trim();
  if (!idToken) return Response.json({ ok: false, error: "sign_in_required" }, { status: 403 });
  const query = "";
  return call(\`/api/activity\${query}\`, { method: "GET" }, idToken);
}`)
  );
}

console.log("\nThe proxy reads on the reader's token, never on the secret");
{
  const route = read("app/api/activity/route.js");
  const get = /export async function GET\(([\s\S]*?)\n\}/.exec(route)?.[1] ?? "";

  ok("a GET with no Authorization header is refused here", /sign_in_required/.test(get) && /403/.test(get));
  ok("and never reaches the handover app", /if \(!idToken\)/.test(get) && get.indexOf("if (!idToken)") < get.indexOf("return call"));
  ok("the token is what goes on, as the bearer", /call\(`\/api\/activity\$\{query\}`, \{ method: "GET" \}, idToken\)/.test(get));
  ok(
    "JOB_API_SECRET is not named anywhere in the read path",
    !/JOB_API_SECRET|secret/.test(get),
    "the secret satisfies the handover app's gate outright — that was the hole"
  );
  ok(
    "a POST still carries it, since appending is gated on the body's idToken",
    /return call\("\/api\/activity", \{ method: "POST"/.test(route) &&
      !/method: "POST"[^)]*\}, /.test(route)
  );
}

console.log("\nThe page does not render a log it hasn't been allowed to read");
{
  const page = read("app/activity/page.js");
  ok(
    "it stops before fetching when nobody is signed in",
    /if \(!firebaseConfigured\(\) \|\| !auth\(\)\.currentUser\) \{[\s\S]{0,120}setEntries\(\[\]\)/.test(page)
  );
  ok("the read carries the ID token", /Authorization: `Bearer \$\{idToken\}`/.test(page));
  ok(
    "and signed out it returns the sign-in box instead of the table",
    /if \(!user\) \{[\s\S]{0,2000}<SignIn user=\{user\}/.test(page)
  );
  ok(
    "it reloads when the user changes, so a sign-out clears what is on screen",
    /\}, \[load, user\]\);/.test(page)
  );
  /** The giveaway that the old gate was a label: the table rendered anyway. */
  ok(
    'the corner no longer says "Sign in to see the log" over a rendered log',
    !/Sign in to see the log/.test(page)
  );
}

console.log("\nThe tab is not offered to a browser that hasn't signed in");
{
  const caps = read("lib/useCapabilities.js");
  ok(
    "the signed-out object sets its own tab list",
    /const NOTHING = \{[\s\S]*?tabs: EVERYTHING\.tabs\.filter\(\(t\) => t !== "activity"\)/.test(caps),
    "it used to inherit EVERYTHING.tabs whole, activity included"
  );
  ok("and the signed-in one still has it", /"activity"/.test(/const EVERYTHING = \{[\s\S]*?\n\};/.exec(caps)?.[0] ?? ""));
}

console.log("\nThe other reader of the log sends a token too");
{
  const materials = read("app/materials/page.js");
  const call = /\/api\/activity\?scope=handover[\s\S]{0,320}?\);/.exec(materials)?.[0] ?? "";
  ok("the material line's history is read on the token", /Authorization: `Bearer \$\{idToken\}`/.test(call), call ? "" : "couldn't find the call");
}

/**
 * The handover app owns the log, and its own gate is what ultimately decides.
 * Live, because the point is what the server does, not what the source says.
 */
console.log("\nThe handover app turns away a read with no token");
if (process.env.CHECK_OFFLINE) {
  /**
   * Skipped inside the build gate, on purpose. A check that reaches another
   * production service can stop a deploy because that service is having a
   * bad morning, which is worse than no check at all. `npm run check:live`
   * runs it.
   */
  console.log("  skip — live check, CHECK_OFFLINE is set (npm run check:live)");
} else {
  const BASE = "https://decorhandover.lyphex.com";
  try {
    const res = await fetch(`${BASE}/api/activity`, { cache: "no-store" });
    const json = await res.json().catch(() => ({}));
    ok(
      "no Authorization at all gets nothing",
      res.status === 403 && json.error === "sign_in_required",
      `got ${res.status} ${JSON.stringify(json).slice(0, 80)}`
    );

    const res2 = await fetch(`${BASE}/api/activity`, {
      cache: "no-store",
      headers: { Authorization: "Bearer not-a-real-token" },
    });
    ok("nor does a token it can't verify", res2.status === 403, `got ${res2.status}`);
  } catch (err) {
    console.log(`  skip — couldn't reach ${BASE}: ${err.message}`);
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
