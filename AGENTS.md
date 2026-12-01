# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.

# Before you push

`npm run build`. It runs `npm run check` first and stops before
`next build` if anything fails. Nothing reaches a branch without it.

`npm run check:live` runs the checks that reach Firestore or another
service. The gate deliberately skips those: if this build could be stopped
by `decorhandover.lyphex.com` having a bad morning, a check would be able
to block a deploy for a reason that has nothing to do with the code.

Adding a script to `scripts/` means adding it to the roster in
`scripts/check-all.mjs`. One that isn't classified fails the run by name,
on purpose: a check nobody listed is a check nobody runs.

# A green build is not a working screen

On 1 December a comment shipped to the schedule board as visible text,
sitting where Duncan's committed and actual date boxes go — the dates the
whole factory runs on, on the one screen that sets them. A bare `/* … */`
in JSX children is a string, not a comment, and React renders it. The
build passed, the lint passed, every check in both repos passed. Mick
found it by looking at it. The same week, "unnamed material" printed
against eight of 21027-1's nine lines on a picking list, found the same
way.

Both were the same mistake: treating a clean build as evidence the screen
was right. It isn't, and no check here reads a rendered page.
`jsx-comment-check.mjs` now catches that one shape; it does not catch the
class.

**So if a change touches something a person looks at, look at it.**
`preview_start` this app (`production-feed-dev`, and
`decorhandover-dev` alongside it, since this app reads that one), load the
page the change is on, and read what is actually rendered — not the diff,
and not the test output. Screenshot it for the person who asked. Use real
data: both of those bugs were invisible against fixtures and obvious
against a real job.

# What this app is

The factory's boards, reading the handover app's API — this repo holds no
Firestore credentials of its own and proxies everything through
`HANDOVER_APP_URL` with `JOB_API_SECRET`.

That secret says "this request came from the feed". It cannot say *who* is
asking, so anything personal — the activity log, the access list — must
forward the signed-in person's own ID token instead and let the handover
app decide. See the header of `app/api/access/route.js`, and
`activity-gate-check.mjs` for what happens when that is forgotten.

The whole app sits behind a shared staff password. Shared is the point:
it is not identity, and it is not a gate on anything that needs to know
who is reading.
