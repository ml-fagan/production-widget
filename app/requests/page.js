"use client";

import { useCallback, useEffect, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import Tabs from "../Tabs.js";
import SubTabs from "../SubTabs.js";
import SignIn from "../SignIn.js";
import { auth, firebaseConfigured } from "../../lib/firebaseClient.js";
import { useCapabilities } from "../../lib/useCapabilities.js";
import { PAGE_WIDTH, HEADER_HEIGHT, HEADER_GAP } from "../../lib/layout.js";
import "./requests.css";

// Requests — what people want these boards to do that they don't.
//
// Most of what's here started as a sentence somebody said while walking past a
// screen. The ones said on a busy day were never said again, and the ones said
// twice got built. This is that conversation written down: anyone raises one,
// everyone can read them, and a manager answers.
//
// Deliberately not email. Another inbox is another thing to ignore; a request
// lands on a tab with a count on it, the same way work does.
//
// First board on the token set — see requests.css, and the brief it follows.
// The colours below are gone from here: they live in app/tokens.css now, and
// a value written in one place is the whole point of the exercise.

/**
 * What each state is called, and the modifier that colours it.
 *
 * `planned` was the electric blue. See .rq-btn-planned for why it is ink and
 * not green.
 */
const STATUS = {
  new: { label: "New", modifier: "rq-btn-quiet", tone: "var(--amber)" },
  planned: { label: "Planned", modifier: "rq-btn-planned", tone: "var(--ink)" },
  done: { label: "Done", modifier: "rq-btn-done", tone: "var(--green)" },
  declined: { label: "Not doing", modifier: "rq-btn-quiet", tone: "var(--muted)" },
};

/**
 * SignIn is shared by every board and takes a palette object, so it is not
 * this commit's to convert — one board per commit, and that component is on
 * all twelve.
 *
 * `blue` is the key it reads for its link colour. The value here is the
 * green, so this board shows no electric blue anywhere; the key keeps its
 * name until SignIn itself is converted and can stop having one.
 */
const BRAND = {
  card: "#ffffff",
  ink: "#1c1b19",
  sub: "#6b6862",
  line: "#e5e1d8",
  green: "#408152",
  blue: "#408152",
};

function fmtStamp(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export default function RequestsPage() {
  const [requests, setRequests] = useState([]);
  const [error, setError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState(null);
  const caps = useCapabilities(user);
  // Answering is a manager's; raising one is anybody's, which is the point.
  const canAnswer = caps.manage;
  const [text, setText] = useState("");
  // "I can't get into something" is a different job from "this would be
  // better if": it has a person waiting on it and one screen to go and fix it
  // on. Ticking this is what puts it in front of whoever holds Admin.
  const [aboutAccess, setAboutAccess] = useState(false);
  const [saving, setSaving] = useState(false);
  const [replyTo, setReplyTo] = useState(null);
  const [reply, setReply] = useState("");
  const [showDone, setShowDone] = useState(false);
  // Deleting is one click away, not none — the second click is the answer to
  // "did you mean that one?"
  const [confirmDelete, setConfirmDelete] = useState(null);

  useEffect(() => {
    if (!firebaseConfigured()) return;
    return onAuthStateChanged(auth(), setUser);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/requests", { cache: "no-store" });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Failed to load requests");
      setRequests(json.requests || []);
      setError(null);
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const send = useCallback(async (payload) => {
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in first, so we know who to come back to.");
      return false;
    }
    setSaving(true);
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch("/api/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, idToken }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Save failed");
      await load();
      return true;
    } catch (e) {
      setActionError(String(e.message || e));
      return false;
    } finally {
      setSaving(false);
    }
  }, [load]);

  const open = requests.filter((r) => r.status !== "done" && r.status !== "declined");
  const closed = requests.filter((r) => r.status === "done" || r.status === "declined");
  const shown = showDone ? closed : open;

  return (
    <main className="rq">
      {/* 1500 for the header and the tab strip, the same as the boards. The
          strip needs about 1223px to sit on one row; under that it wraps and
          the quiet links, pushed along with margin-left:auto, land beside
          MONEY instead of out at the right. The reading column below keeps its
          own width — this page is prose and a form, not a table. */}
      <div style={{ maxWidth: PAGE_WIDTH, margin: "0 auto" }}>
        <header
          className="rq-head"
          style={{ marginBottom: HEADER_GAP, minHeight: HEADER_HEIGHT }}
        >
          <div>
            <h1 className="rq-title">Request a change</h1>
            <p className="rq-standfirst">
              About these screens, not the work on them — anything you want them to do that they
              don&apos;t. Michael reads them.
            </p>
          </div>
          <div className="rq-who">
            <SignIn user={user} brand={BRAND} />
            <button className="rq-btn" onClick={load}>
              {loading ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </header>

        <Tabs tabs={caps.tabs} current="requests" counts={{ requests: open.length }} />

        <div className="rq-column">
          {actionError && <div className="rq-notice rq-notice-warn">{actionError}</div>}
          {error && (
            <div className="rq-notice rq-notice-bad">Couldn&apos;t load requests. {error}</div>
          )}

          {/* The box comes first: the whole thing fails if raising one is a
              journey. Type it, send it, carry on. */}
          <div className="rq-card">
            <textarea
              className="rq-write"
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={3}
              placeholder="What would make this easier? A button in the wrong place, a number you can't see, something you're still writing down twice…"
            />
            <div className="rq-controls">
              <button
                className="rq-btn rq-btn-go"
                onClick={async () => {
                  const ok = await send({
                    action: "raise",
                    text,
                    topic: aboutAccess ? "access" : "change",
                  });
                  if (ok) {
                    setText("");
                    setAboutAccess(false);
                  }
                }}
                disabled={saving || !text.trim()}
              >
                {saving ? "Sending…" : "Send it"}
              </button>
              <label className={`rq-tick${aboutAccess ? " rq-tick-on" : ""}`}>
                <input
                  type="checkbox"
                  checked={aboutAccess}
                  onChange={(e) => setAboutAccess(e.target.checked)}
                />
                I can&apos;t get into something
              </label>
              <span className="rq-aside">
                {aboutAccess
                  ? "It'll show on the Access screen too, next to the box that fixes it."
                  : "It goes on the list below with your name on it — everyone can see what's been asked for, so nobody asks twice."}
              </span>
            </div>
          </div>

          <SubTabs
            items={[
              { key: "open", label: "Open", count: open.length },
              { key: "closed", label: "Answered", count: closed.length },
            ]}
            current={showDone ? "closed" : "open"}
            onChange={(key) => setShowDone(key === "closed")}
          />

          {!loading && shown.length === 0 && (
            <p className="rq-empty">
              {showDone
                ? "Nothing answered yet."
                : "Nothing outstanding — the box above is empty and so is the list."}
            </p>
          )}

          {shown.map((r) => {
            const status = STATUS[r.status] || STATUS.new;
            const closedStatus = r.status === "done" || r.status === "declined";
            /* `status` already falls back to New, so this needs no second one. */
            const tone = status.tone;
            return (
              <section
                key={r.id}
                className="rq-item"
                /* The one value on this page that is per-row rather than per
                   class: the left edge is the colour of the state it is in. */
                style={{ borderLeft: `3px solid ${tone}` }}
              >
                <div className="rq-item-head">
                  <span className="rq-state" style={{ color: tone }}>
                    {status.label.toUpperCase()}
                  </span>
                  {r.topic === "access" && (
                    <span className="rq-tag" title="Shows on the Access screen as well">
                      ACCESS
                    </span>
                  )}
                  <span className="rq-meta">
                    {r.raisedBy ? r.raisedBy.split("@")[0] : "someone"} · {fmtStamp(r.raisedAt)}
                    {r.screen ? ` · ${r.screen}` : ""}
                  </span>
                </div>
                <p className="rq-text">{r.text}</p>

                {r.reply && (
                  <p className="rq-answer">
                    <strong className="rq-answer-by">
                      {r.answeredBy ? r.answeredBy.split("@")[0] : "answer"}
                      {r.answeredAt ? ` · ${fmtStamp(r.answeredAt)}` : ""}
                    </strong>
                    <br />
                    {r.reply}
                  </p>
                )}

                {canAnswer && (
                  <div className="rq-actions">
                    {replyTo === r.id ? (
                      <div className="rq-reply-row">
                        <input
                          className="rq-reply"
                          autoFocus
                          value={reply}
                          onChange={(e) => setReply(e.target.value)}
                          placeholder="Say what's happening with it"
                        />
                        {["planned", "done", "declined"].map((s) => (
                          <button
                            key={s}
                            className={`rq-btn ${STATUS[s].modifier}`}
                            onClick={async () => {
                              const ok = await send({
                                action: "answer",
                                id: r.id,
                                status: s,
                                reply,
                              });
                              if (ok) {
                                setReplyTo(null);
                                setReply("");
                              }
                            }}
                            disabled={saving}
                          >
                            {STATUS[s].label}
                          </button>
                        ))}
                        <button className="rq-btn" onClick={() => setReplyTo(null)}>
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          className="rq-btn rq-btn-act"
                          onClick={() => {
                            setReplyTo(r.id);
                            setReply(r.reply || "");
                            setConfirmDelete(null);
                          }}
                        >
                          Answer
                        </button>
                        {/* Only once it's been dealt with. An open request is
                            somebody still waiting on you. */}
                        {closedStatus &&
                          (confirmDelete === r.id ? (
                            <>
                              <span className="rq-confirm">Clear it for good?</span>
                              <button
                                className="rq-btn rq-btn-bad"
                                onClick={async () => {
                                  const ok = await send({ action: "delete", id: r.id });
                                  if (ok) setConfirmDelete(null);
                                }}
                                disabled={saving}
                              >
                                {saving ? "Clearing…" : "Yes, delete"}
                              </button>
                              <button className="rq-btn" onClick={() => setConfirmDelete(null)}>
                                Keep it
                              </button>
                            </>
                          ) : (
                            <button
                              className="rq-btn rq-btn-quiet"
                              onClick={() => setConfirmDelete(r.id)}
                            >
                              Delete
                            </button>
                          ))}
                      </>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
    </main>
  );
}
