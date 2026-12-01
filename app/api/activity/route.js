export const dynamic = "force-dynamic";

// The activity log, proxied. The handover app owns it, like everything else
// that touches Firestore — the feed holds no credentials of its own.
//
// A READ carries the signed-in person's ID token and nothing else. This file
// used to say that and not do it: it sent the shared machine secret on every
// GET, which is the one credential that satisfies the handover app's gate
// outright, so the whole log — who changed what, on every job, for everybody
// — came back to a browser that had never signed in. The staff password on
// the feed was the only thing in the way, and that is shared.
//
// So the secret is deliberately NOT sent on a GET. The handover app falls
// through to checking the token, and a call without one gets nothing however
// it authenticated — the rule the timeline is built on, for the same reason.
//
// A POST still carries it. Appending is already gated on `idToken` in the
// body, which the handover app verifies and attributes the entry to; the
// secret there only says the call came from the feed.

async function call(path, init, bearer) {
  const base = process.env.HANDOVER_APP_URL;
  const secret = process.env.JOB_API_SECRET;
  if (!base || !secret) {
    return Response.json(
      { ok: false, error: "Handover app not configured." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const res = await fetch(`${base.replace(/\/$/, "")}${path}`, {
      headers: {
        // `bearer` is the caller's ID token on a read, the machine secret on
        // a write. Never both, and never the secret on a read.
        Authorization: `Bearer ${bearer === undefined ? secret : bearer}`,
        "Content-Type": "application/json",
      },
      cache: "no-store",
      ...init,
    });
    const json = await res.json().catch(() => ({
      ok: false,
      error: `Handover app returned ${res.status}`,
    }));
    return Response.json(json, {
      status: res.ok ? 200 : res.status,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return Response.json(
      { ok: false, error: String(err.message || err) },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function GET(req) {
  // The browser's own ID token, forwarded as-is. Turned away here rather than
  // sent on without one, so an unauthenticated read never reaches Firestore.
  const idToken = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!idToken) {
    return Response.json(
      { ok: false, error: "sign_in_required" },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  const url = new URL(req.url);
  const scope = url.searchParams.get("scope");
  const key = url.searchParams.get("key");
  const query = scope && key ? `?scope=${encodeURIComponent(scope)}&key=${encodeURIComponent(key)}` : "";
  return call(`/api/activity${query}`, { method: "GET" }, idToken);
}

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  return call("/api/activity", { method: "POST", body: JSON.stringify(body) });
}
