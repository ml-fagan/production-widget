"use client";

import { useCallback, useEffect, useState, Fragment } from "react";
import { onAuthStateChanged } from "firebase/auth";
import Tabs from "../Tabs.js";
import SubTabs from "../SubTabs.js";
import SignIn from "../SignIn.js";
import { auth, firebaseConfigured } from "../../lib/firebaseClient.js";
import { useCapabilities } from "../../lib/useCapabilities.js";
import PreOrderForm from "../PreOrderForm.js";
import LineEditor from "../LineEditor.js";
import { splitMaterialName } from "../../lib/materialGroups.js";
import { workingDaysBetweenStamps } from "../../lib/workingDays.js";
import { PAGE_WIDTH, HEADER_HEIGHT, HEADER_GAP } from "../../lib/layout.js";
import { JobStateBadge } from "../../lib/jobState.js";
import { refreshLoop } from "../../lib/refresh.js";
import { errorText } from "../../lib/routeError.js";
import "./materials.css";

// Material orders board.
//
// Alice works line by line, not job by job: one job can need three materials
// from three suppliers landing weeks apart. Each line moves to order → ordered
// → completed and carries the date she expects it, which is what Duncan
// schedules against. A job is only "in" when every line is.
//
// Purely procurement status — ordered it, delivered it? Where a material
// physically is (stock, what stage a job's at) lives on the Stock page.
//
// Pre-orders sit in the same list. Jordan or Duncan flag material for a job
// that hasn't been handed over yet, and until now that only showed on the
// Stock page — so the thing most needing Alice's attention was the thing she
// had to go looking for. They're tinted and badged so she can tell at a
// glance that there's no handover behind them, and otherwise they behave like
// any other line: order it, put the PO on, book it in.

const BRAND = {
  bg: "#f5f3ef",
  card: "#ffffff",
  ink: "#1c1b19",
  sub: "#6b6862",
  line: "#e5e1d8",
  green: "#408152",
  amber: "#a86b12",
  red: "#a3312c",
};

const REFRESH_MS = 15 * 60 * 1000;
const HANDOVER_APP = "https://decorhandover.lyphex.com";

const VIEWS = [
  // The three stages of buying something, then the list of what hasn't been
  // asked for yet. A line leaves Outstanding the moment Alice orders it, so
  // what's left in front of her is only what she still has to do.
  { key: "outstanding", label: "Outstanding" },
  { key: "ordered", label: "Ordered" },
  // Two things finish here and the name used to mention only one: material
  // that was ordered and has landed, and material off the rack that somebody
  // walked over and confirmed. Nothing was ordered for the second kind.
  { key: "complete", label: "Ordered / confirmed" },
  // There is no "Off the rack" tab any more. Where material physically is
  // belongs on the Stock register, which is the one place that answers it for
  // the whole factory; this board's job is the paperwork — what was ordered,
  // and what has been confirmed in. A line filled off a rack finishes here
  // like any other, under All in.
  // Last, because it's the start of the list's life rather than a stage of
  // it: raised here, and from that moment it's sitting in Outstanding with
  // everything else waiting to be ordered.
  { key: "preorders", label: "Pre-orders" },
  // Called off. Mick, 9 December, about six lines of 23158-1: "they were
  // ordered and aren't wanted now."
  //
  // Its own tab rather than a hidden state, because a cancelled line is
  // still a thing that happened — a supplier was asked for something and
  // has to be told otherwise, and the purchase order is still out there.
  // Off the three working tabs so Alice's list is only live work, and here
  // so nobody has to open a handover to find out what became of it.
  { key: "cancelled", label: "Cancelled" },
];

function fmtTime(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString("en-AU", { hour: "2-digit", minute: "2-digit" });
}

/** "22 Sept, 10:27 am" — the way Duncan's completed list writes a stamp. */
function fmtStamp(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString("en-AU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtDay(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "short" });
}

// Stock skips ordering but still gets confirmed — "we have stock" at handover
// isn't the same as someone having looked on the floor.
//
// The handover app works the state out the same way and sends it down, so this
// only stands in for a row that predates the field.
function effectiveState(m) {
  return m.state || "to_order";
}

/**
 * How many a quantity means. "2 Rolls", "37 + 3 Spare" — every number counts,
 * matching the rule the handover app uses, so 200 of 300 means the same thing
 * on both screens.
 */
function countOf(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const found = String(value ?? "").match(/\d+(?:\.\d+)?/g);
  return found ? found.reduce((sum, n) => sum + Number(n), 0) : 0;
}

/**
 * How many to buy: what the nest needs plus whatever spare was asked for.
 *
 * The handover app works this out and sends it down; the fallback is for a
 * record that predates spare existing, where the quantity was the whole story.
 */
function orderQty(m) {
  return m.orderQty != null ? countOf(m.orderQty) : countOf(m.quantity) + countOf(m.spare);
}

/** "200 of 300 in · 100 to come", for a line that arrived in more than one drop. */
function receivedLabel(m) {
  const had = countOf(m.receivedQty);
  const want = orderQty(m);
  if (!had) return "";
  return want > had ? `${had} of ${want} in · ${want - had} to come` : `${had} in`;
}

/**
 * How long a line took: the day it was marked ordered to the day it was marked
 * in.
 *
 * Both stamps were already on the record and neither was ever shown, so
 * "how long does PFP actually take?" was a question you answered by
 * remembering. Null when either end is missing — plenty of lines predate the
 * stamps, and a made-up number is worse than a dash.
 *
 * It measures our experience of the supplier, not their promise: the clock
 * starts when Alice places it and stops when the dock books it in, which is
 * the number that matters when Duncan asks whether he can commit to a date.
 *
 * Counted in working days, because that is what Duncan is committing to. An
 * order placed Friday and delivered Tuesday waited two working days, not
 * four — the supplier wasn't idle over the weekend and neither were we, and
 * a figure that counts Saturday and Sunday quietly adds two days a week to
 * every lead time and four to the long ones.
 */
function leadDays(m) {
  if (!m.orderedAt || !m.completedAt) return null;
  const from = new Date(m.orderedAt).getTime();
  const to = new Date(m.completedAt).getTime();
  if (Number.isNaN(from) || Number.isNaN(to) || to < from) return null;
  return workingDaysBetweenStamps(m.orderedAt, m.completedAt);
}

/**
 * Everything about one line, opened underneath it.
 *
 * The board is a queue and stays one: eleven columns of what Alice is working
 * through, which is the right shape for the job and the wrong shape for "hang
 * on, what IS this one?". That question wants the handover behind the line,
 * the dates the job is promised for, every stamp on the line itself and what
 * anybody has changed — none of which belongs in a column, and all of which
 * previously meant opening the handover app in another tab and reading it
 * back against the row.
 *
 * So the row opens instead. One click from where you already are, and the
 * queue is still a queue when you shut it.
 *
 * The history is the last section and shows what happened to THIS line, plus
 * anything logged against the job as a whole — sending it to production is
 * not a change to any one line, but it is the event most likely to explain
 * one.
 *
 * It says plainly when there is nothing. A log that started last Tuesday has
 * nothing to say about a line ordered in September, and "no history" reading
 * as "nothing ever happened" would be the one way this could mislead — which
 * it would do exactly when somebody is trying to settle a dispute.
 */
// The board's button style, in the one place that needs it outside the
// component. `btn` down there is local to MaterialsPage and this panel is not.
const MINI_BTN = {
  border: `1px solid ${BRAND.line}`,
  background: BRAND.card,
  color: BRAND.ink,
  borderRadius: 8,
  padding: "2px 9px",
  fontSize: 11,
  cursor: "pointer",
  fontFamily: "inherit",
  whiteSpace: "nowrap",
};

/**
 * One pair in the detail panel. Dashes rather than blanks: an empty space
 * reads as a rendering fault, where a dash says plainly that nobody filled it
 * in.
 */
function Fact({ brand, label, value, title }) {
  return (
    <div style={{ display: "flex", gap: 8, fontSize: 12, padding: "1px 0" }} title={title}>
      <span style={{ color: brand.sub, minWidth: 96, flexShrink: 0 }}>{label}</span>
      <span style={{ minWidth: 0, wordBreak: "break-word" }}>
        {value === "" || value == null ? <span style={{ color: "#b3afa6" }}>—</span> : value}
      </span>
    </div>
  );
}

function Column({ brand, heading, children }) {
  return (
    <div style={{ flex: "1 1 260px", minWidth: 240 }}>
      <div
        style={{
          fontSize: 11,
          letterSpacing: "0.07em",
          textTransform: "uppercase",
          color: brand.sub,
          marginBottom: 4,
        }}
      >
        {heading}
      </div>
      {children}
    </div>
  );
}

function LineHistory({ brand, state, onClose }) {
  const mine = (state.entries ?? []).filter((e) => !e.lineId || e.lineId === state.lineId);
  const m = state.line ?? {};
  const s = m.schedule ?? {};
  const days = leadDays(m);
  const who = (addr) => (addr ? String(addr).split("@")[0] : "");
  const stampedBy = (at, by, fmt = fmtStamp) =>
    at ? `${fmt(at)}${by ? ` · ${who(by)}` : ""}` : "";

  return (
    <div style={{ padding: "4px 0" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 8 }}>
        <strong style={{ fontSize: 12 }}>{state.name}</strong>
        <span style={{ fontSize: 11, color: brand.sub, marginRight: "auto" }}>
          {state.jobId}
          {m.project ? ` · ${m.project}` : ""}
        </span>
        <button onClick={onClose} style={MINI_BTN}>
          Hide
        </button>
      </div>

      {/* The two halves of the question. "What is this job?" is the handover's
          to answer and "what has happened to this line?" is the board's, and
          they were previously two different screens. */}
      <div style={{ display: "flex", gap: 28, flexWrap: "wrap", marginBottom: 10 }}>
        <Column brand={brand} heading="The job">
          <Fact brand={brand} label="Client" value={m.client} />
          <Fact brand={brand} label="Project" value={m.project} />
          <Fact brand={brand} label="Product" value={m.product} />
          <Fact
            brand={brand}
            label="Where it's up to"
            value={m.jobState ? <JobStateBadge state={m.jobState} /> : ""}
          />
          <Fact
            brand={brand}
            label="Sent"
            value={stampedBy(m.sentAt, m.sentBy)}
            title="When the handover was sent to production, and by whom"
          />
          {/* Mitch's note is free text and sometimes an entire cutting list —
              16025-1 carries forty panel IDs in it. Boxed and scrollable, so
              a long one is still readable without pushing the dates and the
              history off the bottom of the panel. */}
          {m.materialNote && (
            <Fact
              brand={brand}
              label="Note"
              value={
                <em
                  style={{
                    display: "block",
                    maxHeight: 54,
                    overflowY: "auto",
                    paddingRight: 4,
                  }}
                >
                  {m.materialNote}
                </em>
              }
            />
          )}
        </Column>

        <Column brand={brand} heading="Dates">
          {/* Shown the way the board shows a date — "13 Oct" — with the
              written date on hover, because that is the one place the year
              matters and a committed date can be next year's. */}
          <Fact
            brand={brand}
            label="Approval"
            value={fmtDay(s.approvalDate || m.approvalDate)}
            title={s.approvalDate || m.approvalDate || ""}
          />
          <Fact
            brand={brand}
            label="Committed"
            value={fmtDay(s.committedDate)}
            title={`The date the job is promised for${s.committedDate ? ` — ${s.committedDate}` : ""}`}
          />
          <Fact
            brand={brand}
            label="Actual"
            value={fmtDay(s.actualDate)}
            title={`The date Duncan has it down to finish${s.actualDate ? ` — ${s.actualDate}` : ""}`}
          />
          {/* The board calls this "despatched": off the floor and gone. It is
              a stamp rather than a typed date, so it carries a name with it. */}
          <Fact
            brand={brand}
            label="Despatched"
            value={stampedBy(s.completedAt, s.completedBy, fmtDay)}
            title="Stamped when the job went out the door"
          />
        </Column>

        <Column brand={brand} heading="This line">
          <Fact brand={brand} label="Size" value={size(m)} />
          <Fact
            brand={brand}
            label="Quantity"
            value={
              orderQty(m)
                ? `${orderQty(m)}${
                    countOf(m.spare) ? ` — ${countOf(m.quantity)} + ${countOf(m.spare)} spare` : ""
                  }`
                : ""
            }
            title="What's bought: what the nest needs plus whatever spare was asked for"
          />
          <Fact
            brand={brand}
            label="Supplier"
            value={m.fromStock ? "Off the rack" : m.supplier}
          />
          {m.decorPress && (
            <Fact
              brand={brand}
              label="DecorPress"
              value="Pressed here — order board and face"
              title="Not bought already pressed. The order is the raw board and the decorative face, usually from different suppliers."
            />
          )}
          <Fact brand={brand} label="PO" value={m.poNumber} />
          <Fact brand={brand} label="OC" value={m.ocNumber} />
          {(m.extraOrders ?? []).length > 0 && (
            <Fact
              brand={brand}
              label="Also on"
              value={(m.extraOrders ?? [])
                .map((o) => [o.poNumber, o.ocNumber].filter(Boolean).join(" / "))
                .filter(Boolean)
                .join(", ")}
              title="The other orders placed against this line"
            />
          )}
          {m.note && <Fact brand={brand} label="Note" value={<em>{m.note}</em>} />}
        </Column>

        <Column brand={brand} heading="What's happened">
          <Fact
            brand={brand}
            label="Expected"
            value={fmtDay(m.expectedDate)}
            title={m.expectedDate || ""}
          />
          <Fact brand={brand} label="Ordered" value={stampedBy(m.orderedAt, m.orderedBy)} />
          <Fact brand={brand} label="Arrived" value={stampedBy(m.completedAt, m.completedBy)} />
          <Fact brand={brand} label="Received" value={receivedLabel(m)} />
          <Fact
            brand={brand}
            label="Lead"
            value={m.fromStock ? "off the rack" : days === null ? "" : `${days} working ${days === 1 ? "day" : "days"}`}
          />
          {m.stockDrawnAt && (
            <Fact
              brand={brand}
              label="Drawn"
              value={`${countOf(m.stockDrawnQty) || ""} ${fmtStamp(m.stockDrawnAt)}`.trim()}
              title="When the sheets came off the register against this job"
            />
          )}
        </Column>
      </div>

      <div style={{ fontSize: 11, letterSpacing: "0.07em", textTransform: "uppercase", color: brand.sub, marginBottom: 4 }}>
        History
      </div>
      {state.loading && <div style={{ fontSize: 12, color: brand.sub }}>Reading…</div>}
      {!state.loading && mine.length === 0 && (
        <div style={{ fontSize: 12, color: brand.sub }}>
          Nothing logged against this line. The log only knows what has happened
          since it was switched on — it can&apos;t say what came before.
        </div>
      )}
      {mine.map((e) => (
        <div
          key={e.id}
          style={{
            fontSize: 12,
            borderTop: `1px solid ${brand.line}`,
            padding: "4px 0",
            display: "flex",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <span style={{ color: brand.sub, whiteSpace: "nowrap", minWidth: 118 }}>
            {fmtStamp(e.at)}
          </span>
          <span style={{ whiteSpace: "nowrap", minWidth: 110 }}>
            {String(e.by).split("@")[0]}
          </span>
          <span style={{ minWidth: 130 }}>{e.action}</span>
          <span style={{ flex: 1, minWidth: 180 }}>
            {(e.changes ?? []).map((c, i) => (
              <span key={i} style={{ marginRight: 10, whiteSpace: "nowrap" }}>
                <span style={{ color: brand.sub }}>{c.field}</span>{" "}
                <span style={{ color: "#b3afa6" }}>{c.from}</span>
                <span style={{ color: brand.sub }}> → </span>
                <strong style={{ fontWeight: 600 }}>{c.to}</strong>
              </span>
            ))}
            {e.note && <span style={{ color: brand.amber }}>{e.note}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * The three ways a pre-order leaves the board, and what each one meant.
 *
 * Said in the words somebody would use rather than the stored value, because
 * "moved_to_stock" and "already_in_stock" are near opposites and look almost
 * identical written down: one kept buying and dropped the job, the other
 * stopped buying because the material was already here.
 */
const CLOSED_PRE_ORDER_STATES = {
  cancelled: { label: "Cancelled", hint: "The order was called off" },
  moved_to_stock: {
    label: "Moved to stock",
    hint: "Still bought, but as general stock — the CRM never became a job",
  },
  already_in_stock: {
    label: "Already in stock",
    hint: "Never ordered — it was on the racks already",
  },
};

function size(m) {
  if (!m.length || !m.width) return "—";
  return `${m.length} × ${m.width}${m.thickness ? ` × ${m.thickness}` : ""}`;
}

/**
 * The two halves of what a line is made of.
 *
 * Both a handover material and a pre-order now carry the finish and the
 * substrate as separate fields, because Alice orders them separately. Older
 * records only have the joined name, so it gets pulled back apart the same way
 * the stock register does it.
 */
function halves(m) {
  // A custom one-off is not a finish on a substrate — it's a rod, an angle, a
  // length of tube. Splitting its description would make two columns out of a
  // sentence that was never two things.
  if (m.custom) return { finish: m.name || "", substrate: "" };
  if (m.finish || m.substrate) return { finish: m.finish || "", substrate: m.substrate || "" };
  return splitMaterialName(m.name || "");
}

/**
 * The same board, however it was typed. Finish, substrate and thickness — not
 * the sheet size, because two sizes of the same board go on one order as two
 * lines, and that is exactly the order worth combining.
 */
function batchKey(m) {
  const { finish, substrate } = halves(m);
  return [finish, substrate, m.thickness ?? ""]
    .map((x) => String(x).trim().toLowerCase())
    .join("|");
}

/** One key for both kinds of row, since they share every piece of state. */
function keyOf(m) {
  return m.isPreOrder ? `pre:${m.id}` : `${m.jobId}:${m.id}`;
}

export default function MaterialsPage() {
  const [data, setData] = useState(null);
  const [preOrders, setPreOrders] = useState([]);
  const [error, setError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [view, setView] = useState("outstanding");
  // How the Ordered list is stacked: by job, by when it should land, or by
  // when it was bought. Only that tab — placing orders and chasing them are
  // two jobs and they don't want the same order.
  const [orderSort, setOrderSort] = useState("job");
  const [user, setUser] = useState(null);
  // Whether this person may change anything here, as opposed to read it.
  const caps = useCapabilities(user);
  const canEdit = caps.materials;
  // What's been typed into a Received box but not saved yet, keyed by line.
  // The box was uncontrolled before, which meant a re-render could quietly
  // put the old number back under her cursor.
  const [received, setReceived] = useState({});
  // Same idea for the PO number: typed here, read out the back when the truck
  // arrives, so it's the one thing tying a docket to a job.
  const [po, setPo] = useState({});
  // The supplier's own number for the order — their OC. Ours is the PO; half
  // of them quote theirs back when you ring about a late delivery.
  const [oc, setOc] = useState({});
  const [pending, setPending] = useState({});
  // Which shared-material group is expanded, if any. Opening one lists its
  // lines outright rather than filtering the board — the lines are usually in
  // different tabs, and a filter can only ever show you the one you're on.
  const [batchOpen, setBatchOpen] = useState(null);
  const [showPreOrder, setShowPreOrder] = useState(false);
  const [preOrderSaving, setPreOrderSaving] = useState(false);
  // Which pre-order is open for correcting, if any.
  const [editId, setEditId] = useState(null);
  // Which line on the ordering board is open for correcting — either kind.
  const [editLine, setEditLine] = useState(null);
  const [lineSaving, setLineSaving] = useState(false);
  // Which pre-order has its delete-confirm row open, and what's typed in it.
  const [deleteId, setDeleteId] = useState(null);
  const [deleteText, setDeleteText] = useState("");
  // Whether the closed pre-orders are showing. Shut by default: they aren't
  // work, they're a record to check when somebody asks.
  const [showClosed, setShowClosed] = useState(false);
  /**
   * The line whose history is open, and what the log said about it.
   *
   * Fetched per job rather than per line — a job's whole history is a handful
   * of rows, and asking once means opening the second line on the same job
   * costs nothing.
   */
  const [history, setHistory] = useState(null);
  const [historyCache, setHistoryCache] = useState({});
  // What the server stored, adopted after each write so what's on screen is
  // its answer rather than our guess.
  const [stored, setStored] = useState({});
  /**
   * What the racks hold, for the lines claiming to come off them.
   *
   * Null until it loads, and null is "don't know" rather than "nothing" —
   * a slow fetch must never accuse a line of claiming material that isn't
   * there. Worked out by the handover app from its own open handovers, the
   * same numbers Mitch sees beside his picking list, because two screens
   * computing it separately is two screens that can disagree about whether a
   * sheet is free.
   */
  const [available, setAvailable] = useState(null);

  useEffect(() => {
    if (!firebaseConfigured()) return;
    return onAuthStateChanged(auth(), setUser);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // All three, together, so Refresh means the whole board. A pre-order or
      // a stock balance failing to load shouldn't hide the jobs — the
      // handovers are the part that must be right.
      const [res, preRes, stockRes] = await Promise.all([
        fetch("/api/handovers", { cache: "no-store" }),
        fetch("/api/pre-orders", { cache: "no-store" }).catch(() => null),
        fetch("/api/material-stock/available", { cache: "no-store" }).catch(() => null),
      ]);
      const json = await res.json();
      if (!json.ok) throw new Error(errorText(json, "Failed to load handovers"));
      setData(json);
      setError(null);
      const preJson = preRes ? await preRes.json().catch(() => null) : null;
      if (preJson?.ok) setPreOrders(preJson.preOrders || []);
      const stockJson = stockRes ? await stockRes.json().catch(() => null) : null;
      if (stockJson?.ok) setAvailable(stockJson.materials || []);
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    return refreshLoop(load, REFRESH_MS);
  }, [load]);

  const linesFor = (h) => stored[h.jobId] ?? h.materials ?? [];

  /**
   * Open one line's history.
   *
   * Clicking the same line again shuts it, the way every other toggle on this
   * board behaves. A job already read is served from memory — the log doesn't
   * change while you are looking at it.
   */
  const openHistory = useCallback(
    async (line) => {
      const key = `${line.jobId}:${line.id}`;
      if (history?.key === key) {
        setHistory(null);
        return;
      }
      // The line itself goes into the state, so the panel can show the job and
      // the line without the board having to thread a dozen props through.
      const base = { key, jobId: line.jobId, lineId: line.id, name: line.name, line };
      setHistory({ ...base, loading: true, entries: [] });
      const cached = historyCache[line.jobId];
      if (cached) {
        setHistory({ ...base, loading: false, entries: cached });
        return;
      }
      try {
        // The log is read on the reader's own token, not on the feed's shared
        // secret — so this panel is empty for a browser that hasn't signed in,
        // the same as the Activity tab itself.
        const current = firebaseConfigured() ? auth().currentUser : null;
        const idToken = current ? await current.getIdToken() : "";
        const res = await fetch(
          `/api/activity?scope=handover&key=${encodeURIComponent(line.jobId)}`,
          { cache: "no-store", headers: idToken ? { Authorization: `Bearer ${idToken}` } : {} }
        );
        const json = await res.json();
        const entries = json.ok ? json.entries || [] : [];
        setHistoryCache((c) => ({ ...c, [line.jobId]: entries }));
        setHistory({ ...base, loading: false, entries });
      } catch {
        setHistory({ ...base, loading: false, entries: [] });
      }
    },
    [history, historyCache]
  );

  /**
   * Can the racks actually cover this line?
   *
   * Matched on the claim id rather than by re-deciding which rack rows a
   * material lands on. The handover app worked that out when it built these
   * rows — name, thickness and size, with a sizeless claim landing on every
   * size — and a second implementation here would be a second answer to the
   * same question, disagreeing on exactly the awkward lines it matters for.
   *
   * The line's OWN claim is added back before comparing. A line already
   * claiming the rack is counted in `claimed`, so the free figure has it
   * subtracted — compare against that and a line perfectly covered by stock
   * reads as short of it, which is an alarm that fires on the healthy case.
   *
   * Null when the balances haven't loaded, when the line isn't claiming the
   * rack, or when it's already confirmed: all three mean there is nothing to
   * say, which is different from having nothing to give.
   *
   * Null for a custom one-off too, and that one matters. The register has
   * never heard of a length of aluminium channel and never will — it has no
   * size to be booked under — so comparing one against the register would
   * print "register has 0/230" in red on every custom line Alice ever claims.
   * An alarm that fires on the healthy case is an alarm nobody reads.
   */
  const rackFor = (m) => {
    if (!available || !m.fromStock || m.custom || m.stockDrawnAt) return null;
    const wanted = orderQty(m) || countOf(m.quantity) || 0;
    if (wanted <= 0) return null;
    const claimId = `${m.jobId}#${m.id}`;
    let canGive = 0;
    let rows = 0;
    for (const row of available) {
      const mine = (row.claims || [])
        .filter((c) => c.id === claimId)
        .reduce((sum, c) => sum + (Number(c.quantity) || 0), 0);
      if (!mine) continue;
      rows += 1;
      const others = (Number(row.claimed) || 0) - mine;
      canGive += Math.max(0, (Number(row.onHand) || 0) - others);
    }
    // No rack row carries this claim at all: either the register has never
    // heard of the material, or every sheet of it is spoken for elsewhere.
    return { wanted, canGive, rows, short: canGive < wanted };
  };

  /**
   * "Seen it" on a job Mitch sent back.
   *
   * Clears the message and nothing else. It is not Alice agreeing the material
   * is right — if the change needs another order she raises one the ordinary
   * way — it is her saying the message landed, so it stops shouting at her
   * every time she opens the board.
   */
  const clearRecheck = useCallback(async (jobId) => {
    if (!canEdit) {
      setActionError("This board is Alice's — you can see it, but not change it.");
      return;
    }
    const key = `recheck:${jobId}`;
    setPending((p) => ({ ...p, [key]: true }));
    setActionError(null);
    try {
      const current = firebaseConfigured() ? auth().currentUser : null;
      const idToken = current ? await current.getIdToken() : null;
      const res = await fetch("/api/material-recheck", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId, idToken }),
      });
      const json = await res.json().catch(() => null);
      if (!json?.ok) throw new Error(json?.error || `Failed (${res.status})`);
      // Cleared where it is shown, rather than waiting for the next poll —
      // the board reads a shared cache and this is the one row she just acted
      // on.
      setData((d) =>
        d
          ? {
              ...d,
              awaiting: (d.awaiting ?? []).map((h) => (h.jobId === jobId ? { ...h, materialRecheck: null } : h)),
              scheduled: (d.scheduled ?? []).map((h) => (h.jobId === jobId ? { ...h, materialRecheck: null } : h)),
            }
          : d
      );
    } catch (e) {
      setActionError(`Couldn't clear that for ${jobId}. ${String(e.message || e)}`);
    } finally {
      setPending((p) => {
        const next = { ...p };
        delete next[key];
        return next;
      });
    }
  }, [canEdit]);

  const setLine = useCallback(async (jobId, lineId, patch) => {
    if (!canEdit) {
      setActionError("This board is Alice's — you can see it, but not change it.");
      return;
    }
    // Claiming a line is ordered or in needs a name against it. Clearing one
    // back to "to order" only withdraws a claim.
    let idToken = null;
    const claiming = patch.state === "ordered" || patch.state === "completed";
    if (claiming) {
      const current = firebaseConfigured() ? auth().currentUser : null;
      if (!current) {
        setActionError("Sign in first so this is recorded against your name.");
        return;
      }
      idToken = await current.getIdToken();
    } else if (firebaseConfigured() && auth().currentUser) {
      idToken = await auth().currentUser.getIdToken();
    }

    const key = `${jobId}:${lineId}`;
    setPending((p) => ({ ...p, [key]: true }));
    setActionError(null);
    try {
      const res = await fetch("/api/material-line", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId, lineId, idToken, ...patch }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(errorText(json, "Update failed"));
      setStored((s) => ({ ...s, [jobId]: json.materials }));
    } catch (e) {
      setActionError(`Couldn't update ${jobId}. ${String(e.message || e)}`);
    } finally {
      setPending((p) => ({ ...p, [key]: false }));
    }
  }, [canEdit]);

  /**
   * Calling a line off, and putting it back.
   *
   * Its own writer rather than a patch through `setLine`, because it is not
   * a step along the same road: it needs a reason, it is allowed in states
   * where that route refuses, and it never touches the order. Nothing is
   * deleted — the line keeps its PO, its dates and its history, and stops
   * being part of what the job needs. See handovers/material-cancel.
   */
  /**
   * The rows asking why, as `${jobId}:${lineId}` → the reason being typed.
   *
   * A row rather than a dialog: see cancelLine. Keyed the same way `pending`
   * is, so the two line up on the same row.
   */
  const [cancelling, setCancelling] = useState({});

  const cancelLine = useCallback(async (jobId, lineId, cancelling, why) => {
    if (!canEdit) {
      setActionError("This board is Alice's — you can see it, but not change it.");
      return;
    }
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in first so this is recorded against your name.");
      return;
    }

    /*
      The reason comes from the box on the row, not from a dialog.

      It was a window.prompt first, which is what the write-off on the stock
      register uses — and it does not run at all in the desktop app's own
      browser, where it throws "prompt() is not supported" and the click
      does nothing. A dialog was the wrong home for it anyway: the reason is
      the point of the whole feature, and a one-line modal is a poor place
      to write the sentence somebody will read back in March.
    */
    const reason = cancelling ? String(why || "").trim() : "";
    if (cancelling && !reason) {
      setActionError("Say why it's being cancelled — the supplier may still have to be told.");
      return;
    }

    const key = `${jobId}:${lineId}`;
    setPending((p) => ({ ...p, [key]: true }));
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch("/api/material-cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId, lineId, cancelled: cancelling, reason, idToken }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(errorText(json, "Couldn't cancel it"));
      // Shut the box before the reload, so a successful cancel does not
      // leave the row still asking why.
      setCancelling((c) => {
        const next = { ...c };
        delete next[key];
        return next;
      });
      // The route returns no materials, so the board reads the job again
      // rather than guessing what the line now says.
      await load();
    } catch (e) {
      setActionError(`Couldn't update ${jobId}. ${String(e.message || e)}`);
    } finally {
      setPending((p) => ({ ...p, [key]: false }));
    }
  }, [canEdit, load]);

  // Same moves on a pre-order: order it, date it, put the PO on. The record
  // lives in its own collection rather than inside a handover, because the
  // job it's for may not have been written yet — so it's a different endpoint,
  // not a different way of working.
  const setPreOrder = useCallback(async (id, patch) => {
    if (!canEdit) {
      setActionError("This board is Alice's — you can see it, but not change it.");
      return;
    }
    const current = firebaseConfigured() ? auth().currentUser : null;
    const claiming =
      patch.state === "ordered" || patch.state === "completed" || patch.state === "cancelled";
    if (claiming && !current) {
      setActionError("Sign in first so this is recorded against your name.");
      return;
    }
    const idToken = current ? await current.getIdToken() : null;

    const key = `pre:${id}`;
    setPending((p) => ({ ...p, [key]: true }));
    setActionError(null);
    try {
      const res = await fetch("/api/pre-orders/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, idToken, ...patch }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(errorText(json, "Update failed"));
      setPreOrders((prev) => prev.map((p) => (p.id === id ? { ...p, ...json.preOrder } : p)));
    } catch (e) {
      setActionError(`Couldn't update that pre-order. ${String(e.message || e)}`);
    } finally {
      setPending((p) => ({ ...p, [key]: false }));
    }
  }, [canEdit]);

  /**
   * A pre-order landing.
   *
   * Not the same as closing a job's line: jobs may have claimed some of it off
   * their picking lists since it was raised, so those claims are filled first
   * and the balance becomes stock. That arithmetic is the handover app's, done
   * in one batch — all this does is say how many turned up.
   */
  const preOrderArrived = useCallback(async (po, arrived) => {
    if (!canEdit) {
      setActionError("This board is Alice's — you can see it, but not change it.");
      return;
    }
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in first so this is recorded against your name.");
      return;
    }
    const key = `pre:${po.id}`;
    setPending((p) => ({ ...p, [key]: true }));
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch("/api/pre-orders/arrive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: po.id, arrived: String(arrived ?? "").trim(), idToken }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(errorText(json, "Update failed"));
      // Jobs, stock and the pre-order all moved at once, so reload rather than
      // patching three lists and hoping they agree.
      load();
      const parts = [];
      if (json.allocations?.length) {
        parts.push(
          `${json.allocations.reduce((s, a) => s + a.allocated, 0)} to ${[
            ...new Set(json.allocations.map((a) => a.jobId)),
          ].join(", ")}`
        );
      }
      if (json.toStock > 0) parts.push(`${json.toStock} into stock`);
      // The order stays open for the rest, so say so rather than letting a
      // part delivery look like a finished one.
      if (json.stillToCome > 0) parts.push(`${json.stillToCome} still to come from the supplier`);
      if (json.short > 0) parts.push(`${json.short} short — those job lines stay outstanding`);
      if (parts.length) setActionError(`Booked in: ${parts.join(" · ")}.`);
    } catch (e) {
      setActionError(`Couldn't record that arrival. ${String(e.message || e)}`);
    } finally {
      setPending((p) => ({ ...p, [key]: false }));
    }
  }, [canEdit, load]);

  /**
   * Taking an arrival back off, for the one booked in on the wrong row.
   *
   * Arriving a pre-order is not a state flip — it puts the load on the stock
   * register and fills every job line that claimed a share — so undoing it has
   * to undo all three. The server reverses exactly what that arrival wrote
   * rather than working it out again, and offsets the ledger entries instead
   * of deleting them: a mis-click is still something that happened.
   */
  const undoArrival = useCallback(async (po) => {
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in first so this is recorded against your name.");
      return;
    }
    if (
      !window.confirm(
        `Undo the arrival of ${po.name || po.id}?\n\n` +
          `It comes back off the stock register, any job line it filled goes back to waiting, ` +
          `and the order reopens. The history keeps both halves.`
      )
    ) {
      return;
    }
    const key = `pre:${po.id}`;
    setPending((p) => ({ ...p, [key]: true }));
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch("/api/pre-orders/unarrive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: po.id, idToken }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(errorText(json, "Couldn't undo that arrival"));
      load();
      setActionError(
        `Arrival undone: ${json.reversedEntries} stock ${json.reversedEntries === 1 ? "entry" : "entries"} reversed` +
          (json.jobs?.length ? `, ${json.jobs.join(", ")} back to waiting` : "") +
          `. The order is ${json.state === "ordered" ? "open again for the rest" : "back in Outstanding"}.`
      );
    } catch (e) {
      setActionError(`Couldn't undo that arrival. ${String(e.message || e)}`);
    } finally {
      setPending((p) => ({ ...p, [key]: false }));
    }
  }, [load]);

  // Raising one. Jordan or Duncan know a job's coming — a quote, a heads-up
  // from drafting — and the lead time should start now rather than when Mitch
  // gets round to writing the handover.
  const addPreOrder = useCallback(async (entries) => {
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in first so this is recorded against your name.");
      return false;
    }
    setPreOrderSaving(true);
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      // A job needing three materials is three pre-orders: each is ordered,
      // arrives and gets claimed on its own. The form asks once; this writes
      // one record per line, in the order they were typed.
      const saved = [];
      for (const entry of entries) {
        const res = await fetch("/api/pre-orders/add", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...entry, idToken }),
        });
        const json = await res.json();
        if (!json.ok) {
          // Whatever got in stays in — the rest is still on screen to retry.
          if (saved.length) setPreOrders((prev) => [...saved.reverse(), ...prev]);
          throw new Error(
            saved.length
              ? `${saved.length} saved, then "${entry.finish}" failed: ${errorText(json, "save failed")}`
              : errorText(json, "Save failed")
          );
        }
        saved.push(json.preOrder);
      }
      setPreOrders((prev) => [...saved.reverse(), ...prev]);
      return true;
    } catch (e) {
      setActionError(String(e.message || e));
      return false;
    } finally {
      setPreOrderSaving(false);
    }
  }, []);

  /**
   * Putting a pre-order right.
   *
   * Jordan raises one off a quote and the finish or the count often isn't
   * settled yet, so it stays his to correct until Alice buys it. After that
   * the server refuses: the record is then what a supplier has been asked for.
   * The stamp lives on the pre-order itself — the material order downstream
   * just reads the new numbers, since what it needs to know is what to buy.
   */
  const updatePreOrder = useCallback(async (id, entry) => {
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in first so the change is recorded against your name.");
      return false;
    }
    setPreOrderSaving(true);
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch("/api/pre-orders/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, idToken, ...entry }),
      });
      const json = await res.json();
      if (!json.ok) {
        throw new Error(
          json.error === "already_ordered"
            ? "It's been ordered — the details are what the supplier was asked for now, so they can't be changed here."
            : errorText(json, "Save failed")
        );
      }
      setPreOrders((prev) => prev.map((p) => (p.id === id ? { ...p, ...json.preOrder } : p)));
      return true;
    } catch (e) {
      setActionError(String(e.message || e));
      return false;
    } finally {
      setPreOrderSaving(false);
    }
  }, []);

  // The CRM never turned into a job — the material's still coming, it just
  // isn't earmarked anymore, so it becomes ordinary stock rather than sitting
  // here waiting for a handover that will never be written.
  const movePreOrderToStock = useCallback(async (id) => {
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in first so this is recorded against your name.");
      return;
    }
    const key = `pre:${id}`;
    setPending((p) => ({ ...p, [key]: true }));
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch("/api/pre-orders/move-to-stock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, idToken }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(errorText(json, "Update failed"));
      setPreOrders((prev) => prev.map((p) => (p.id === id ? json.preOrder : p)));
    } catch (e) {
      setActionError(`Couldn't move that pre-order to stock. ${String(e.message || e)}`);
    } finally {
      setPending((p) => ({ ...p, [key]: false }));
    }
  }, []);

  /**
   * Don't buy it — it's on the racks already.
   *
   * The near opposite of Move to stock, which is why it needs its own word:
   * that one keeps buying and drops the job, this one stops buying because
   * the material is already here. Cancel used to be the only door, and it is
   * the wrong one — six weeks later nobody can tell a duplicate from a
   * mistake from something covered by stock, which is exactly what somebody
   * needs to know before raising the same pre-order again.
   *
   * Nothing is written to the register: the sheets are already on it.
   */
  const preOrderAlreadyInStock = useCallback(async (id) => {
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in first so this is recorded against your name.");
      return;
    }
    const key = `pre:${id}`;
    setPending((p) => ({ ...p, [key]: true }));
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch("/api/pre-orders/already-in-stock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, idToken }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(errorText(json, "Update failed"));
      setPreOrders((prev) => prev.map((p) => (p.id === id ? json.preOrder : p)));
    } catch (e) {
      setActionError(`Couldn't close that pre-order as already in stock. ${String(e.message || e)}`);
    } finally {
      setPending((p) => ({ ...p, [key]: false }));
    }
  }, []);

  /**
   * Back on the board after being closed.
   *
   * The three ways out sit on one row of small buttons, and all three were
   * one-way. A mis-click took the record off the board with nothing to undo
   * it, which is how somebody raises the same pre-order a fortnight later and
   * the material gets bought twice.
   *
   * Folding it into stock wrote a register entry, and the handover app
   * reverses that one when it reopens — an offset, not a delete, because the
   * move did happen.
   */
  const reopenPreOrder = useCallback(async (id) => {
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in first so this is recorded against your name.");
      return;
    }
    const key = `pre:${id}`;
    setPending((p) => ({ ...p, [key]: true }));
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch("/api/pre-orders/reopen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, idToken }),
      });
      const json = await res.json();
      if (!json.ok) {
        throw new Error(
          json.error === "no_stock_entry_recorded"
            ? "this one was folded into stock before the board started recording which entry it wrote, so reopening it can't take the material back off the register. Do that by hand on the Stock tab."
            : errorText(json, "Update failed")
        );
      }
      setPreOrders((prev) => prev.map((p) => (p.id === id ? json.preOrder : p)));
    } catch (e) {
      setActionError(`Couldn't reopen that pre-order — ${String(e.message || e)}`);
    } finally {
      setPending((p) => ({ ...p, [key]: false }));
    }
  }, []);

  // Genuinely erases it — for a mis-entry, not for "we don't need this
  // anymore", which is Cancel and keeps the record.
  const deletePreOrder = useCallback(async (id) => {
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in first so this is recorded against your name.");
      return;
    }
    const key = `pre:${id}`;
    setPending((p) => ({ ...p, [key]: true }));
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch("/api/pre-orders/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, idToken }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(errorText(json, "Delete failed"));
      setPreOrders((prev) => prev.filter((p) => p.id !== id));
      setDeleteId(null);
      setDeleteText("");
    } catch (e) {
      setActionError(`Couldn't delete that pre-order. ${String(e.message || e)}`);
    } finally {
      setPending((p) => ({ ...p, [key]: false }));
    }
  }, []);

  /**
   * Correcting what a line is for, from the board it's ordered from.
   *
   * The two kinds are stored in different places — a picking-list line lives
   * inside its handover, a pre-order in its own record — but they describe the
   * same thing, so one form feeds both and the endpoint is the only
   * difference. Both refuse once the line has been ordered.
   */
  const saveLine = useCallback(async (row, patch) => {
    if (!canEdit) {
      setActionError("This board is Alice's — you can see it, but not change it.");
      return;
    }
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in first so the change is recorded against your name.");
      return;
    }
    setLineSaving(true);
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch(
        row.isPreOrder ? "/api/pre-orders/update" : "/api/material-line",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            row.isPreOrder
              ? { id: row.id, idToken, ...patch }
              : { jobId: row.jobId, lineId: row.id, idToken, ...patch }
          ),
        }
      );
      const json = await res.json();
      if (!json.ok) {
        throw new Error(
          json.error === "already_ordered"
            ? "It's been ordered — the line is what the supplier was asked for now."
            : errorText(json, "Save failed")
        );
      }
      if (row.isPreOrder) {
        setPreOrders((prev) => prev.map((p) => (p.id === row.id ? { ...p, ...json.preOrder } : p)));
      } else {
        setStored((st) => ({ ...st, [row.jobId]: json.materials }));
      }
      setEditLine(null);
    } catch (e) {
      setActionError(String(e.message || e));
    } finally {
      setLineSaving(false);
    }
  }, [canEdit]);

  // One call for either kind of row, so the cells below don't each have to
  // know which they're rendering.
  const patchRow = useCallback(
    (row, patch) => (row.isPreOrder ? setPreOrder(row.id, patch) : setLine(row.jobId, row.id, patch)),
    [setPreOrder, setLine]
  );

  /**
   * Handovers somebody sent that haven't been released yet.
   *
   * Kept off this board entirely rather than shown greyed out. Alice orders
   * from what is in front of her, and a row she can read is a row she can
   * act on — the PO goes to the supplier whether or not the screen meant her
   * to raise it. So the hold has to be the row not being there.
   *
   * It is counted rather than hidden, though: the line under the heading says
   * how many are waiting, so a job held up by a review somebody has forgotten
   * is visible from the board that is waiting for it. See /review.
   */
  const everything = [...(data?.awaiting ?? []), ...(data?.scheduled ?? [])];
  const heldForReview = everything.filter((h) => h.review && !h.review.material);
  const all = everything.filter((h) => !(h.review && !h.review.material));
  const q = query.trim().toLowerCase();
  // Searched on the halves as well as the joined name: "Show the 3" on a
  // shared board filters by the finish, and a line whose name was typed some
  // other way would drop out of its own batch.
  const matching = q
    ? all.filter((h) =>
        [
          h.jobId,
          h.project,
          h.client,
          ...(h.materials || []).flatMap((m) => [
            m.name,
            m.finish,
            m.substrate,
            m.poNumber,
            m.ocNumber,
          ]),
        ]
          .join(" ")
          .toLowerCase()
          .includes(q)
      )
    : all;

  // Flattened to one row per material line — Alice works line by line, not
  // job by job, so the list reads like the schedule board's rows rather than
  // a stack of per-job cards.
  const jobLines = matching.flatMap((h) =>
    linesFor(h).map((m) => ({
      ...m,
      jobId: h.jobId,
      project: h.project || h.client || "",
      fibreCement: h.fibreCement,
      materialNote: h.materialNote || "",
      /**
       * The job behind the line, for the detail panel.
       *
       * Carried on the row rather than looked up again when the panel opens:
       * the handover is already in hand here, and a second lookup keyed on the
       * job number is a way of ending up with two answers to the same
       * question. The columns show none of this — it's the context Alice
       * wants once she stops to ask about one line.
       */
      client: h.client || "",
      product: h.product || "",
      jobState: h.state || "",
      schedule: h.schedule || null,
      approvalDate: h.approvalDate || "",
      /**
       * When Mitch sent the handover to production, and who sent it.
       *
       * Named `sentAt` rather than `loggedAt` on purpose: a pre-order row
       * already carries `loggedAt` meaning when Jordan raised it, and the two
       * would be spread onto rows of the same list. One name, two meanings, in
       * one array is how a line ends up reporting the wrong date.
       */
      sentAt: h.loggedAt || null,
      sentBy: h.loggedBy || "",
      // Mitch saying the job moved after she ordered. Job-level, so it rides
      // down on every line and only the first row of the job shows it.
      materialRecheck: h.materialRecheck || null,
    }))
  );

  // Pre-orders, as rows of the same list, and as the Pre-orders tab's own
  // list. Cancelled ones, ones already folded into general stock, and ones
  // that turned out to be on the racks already are finished with — the record
  // stays, but there's nothing left to do.
  /**
   * The ones that have been closed, newest first.
   *
   * Kept out of the working list and findable on purpose: a record that
   * vanishes is a record nobody can check, and the question "didn't we
   * already decide about this one?" is exactly what gets asked before someone
   * raises the same pre-order again.
   */
  const closedPreOrders = preOrders
    .filter((p) => CLOSED_PRE_ORDER_STATES[p.state])
    .sort((a, b) => String(b.resolvedAt ?? "").localeCompare(String(a.resolvedAt ?? "")));

  /**
   * Raised, and still with Mitch.
   *
   * A pre-order is bought before the handover exists — whoever raises it is
   * working from a quote, and the person who knows what the job will actually
   * need has not written it down yet. So it goes past him before anybody
   * rings a supplier, and until he has let it through it is not work on this
   * board: the ordering routes refuse it, so a row offering a PO box would be
   * offering something that cannot be saved.
   *
   * Shown in its own group rather than hidden, because whoever raised it
   * needs to see where it went. A record that vanishes on the person who
   * created it reads as a record that failed to save.
   *
   * Absent `review` means it predates this and was never held — see
   * preOrderHeld in the handover app. Reading it the other way round would
   * hold the fifty-eight already on the system all at once.
   */
  const heldPreOrders = preOrders
    .filter((p) => !CLOSED_PRE_ORDER_STATES[p.state])
    .filter((p) => p.review && !p.review.released)
    .sort((a, b) => String(a.review?.at ?? "").localeCompare(String(b.review?.at ?? "")));

  const preOrderLines = preOrders
    .filter((p) => !CLOSED_PRE_ORDER_STATES[p.state])
    .filter((p) => !(p.review && !p.review.released))
    .filter(
      (p) =>
        !q ||
        [
          p.crm,
          p.project,
          p.name,
          p.finish,
          p.substrate,
          p.supplier,
          p.poNumber,
          p.ocNumber,
          p.note,
        ]
          .join(" ")
          .toLowerCase()
          .includes(q)
    )
    .map((p) => ({
      ...p,
      isPreOrder: true,
      // The CRM is typed by hand and may not be a job yet, which is the whole
      // point of a pre-order — so it reads as the job number but doesn't
      // promise there's a handover behind it.
      jobId: p.crm || "Stock",
      hasHandover: Boolean(p.crm) && all.some((h) => h.jobId === p.crm),
      project: p.project || "",
      state: p.state || "to_order",
    }));

  // Pre-orders first: they're the ones with nothing behind them yet, so
  // they're the ones that get forgotten.
  const allLines = [...preOrderLines, ...jobLines];
  /**
   * Which list a line belongs in — the three stages of buying something.
   *
   * Outstanding is work for Alice: nothing has been ordered yet. Ordered is
   * work for the supplier and then the dock: it's bought, and what's left is
   * waiting for it. A part delivery stays in Ordered, because some of it is
   * still on a truck somewhere.
   */
  const bucketOf = (m) => {
    /**
     * Called off, before anything else.
     *
     * A cancelled line has usually been ordered and may have part-arrived,
     * so every test below would claim it and put it back on a working tab
     * as something still to do. The handover app works the state out the
     * same way and for the same reason — see `lineState` there.
     */
    if (effectiveState(m) === "cancelled") return "cancelled";
    /**
     * "It's on the rack" is a claim, not a fact.
     *
     * Mitch writes a handover from what he expects to be there. Whether it
     * actually is — right colour, right size, right quantity, not already
     * promised to another job — is Alice's to establish, and she is the only
     * one who can. So a line off the rack starts in Outstanding beside
     * everything else she has to settle, and only reaches the Off the rack tab
     * once she's confirmed it.
     *
     * It used to go straight to that tab unconfirmed, which put the claim
     * somewhere she had to go and look for it, on a tab that read as a record
     * of decided things. Material nobody had checked sat there looking
     * settled, and the first anyone knew was the job asking for it.
     */
    if (m.fromStock) {
      const stockState = effectiveState(m);
      if (stockState === "completed") return "complete";
      /**
       * The rack was bare, so she bought it.
       *
       * A line can start off the rack and end up on order: somebody goes to
       * look, it isn't there, and Alice orders the shortfall. From that moment
       * it is an order like any other and belongs with them — it used to sit
       * in Outstanding however many times she'd ordered it, because being off
       * the rack was treated as a fact about the line rather than where it
       * started.
       */
      if (stockState === "ordered" || stockState === "part_received") return "ordered";
      return "outstanding";
    }
    const state = effectiveState(m);
    if (state === "completed") return "complete";
    if (state === "ordered" || state === "part_received") return "ordered";
    return "outstanding";
  };
  /**
   * Completed is a record of what we bought, so material fetched off a rack
   * isn't in it — nothing was bought.
   */
  const isPurchase = (m) => !m.fromStock;
  const counts = {
    outstanding: allLines.filter((m) => bucketOf(m) === "outstanding").length,
    ordered: allLines.filter((m) => bucketOf(m) === "ordered").length,
    complete: allLines.filter((m) => bucketOf(m) === "complete").length,
    // How much of Outstanding is a stock claim waiting on her rather than an
    // order waiting to be placed. Two different jobs in one list, so the
    // subtitle says which is which.
    stockToConfirm: allLines.filter((m) => bucketOf(m) === "outstanding" && m.fromStock)
      .length,
    preorders: preOrderLines.length,
    cancelled: allLines.filter((m) => bucketOf(m) === "cancelled").length,
  };
  // The Pre-orders tab has a list of its own below, so the shared table stands
  // down for it.
  const inView =
    view === "preorders" ? [] : allLines.filter((m) => bucketOf(m) === view);

  // Kept together by job. A job needing three boards is three orders to place,
  // but it is still one job, and a row of it sitting on its own three rows down
  // reads like somebody else's. Order within the list is otherwise untouched.
  const lines = (() => {
    /**
     * Ordered, read the other way round.
     *
     * Grouped by job, the list answers "what's on this job" — right for
     * placing orders, useless for chasing them. Once material is bought the
     * question changes to "what should have been here by now", and that reads
     * down a column of dates, not down a column of job numbers. A line with no
     * date goes last either way: it isn't late, nobody has said when it's due.
     */
    if (view === "ordered" && orderSort !== "job") {
      const key = (m) => (orderSort === "expected" ? m.expectedDate : m.orderedAt) || "";
      return [...inView].sort((a, b) => {
        const x = key(a);
        const y = key(b);
        if (!x && !y) return 0;
        if (!x) return 1;
        if (!y) return -1;
        // Soonest expected first, because that's the one to ring about.
        // Oldest ordered first, for the same reason.
        return x < y ? -1 : x > y ? 1 : 0;
      });
    }
    const ordered = inView;
    const byJob = new Map();
    for (const m of ordered) {
      const key = String(m.jobId || "");
      if (!byJob.has(key)) byJob.set(key, []);
      byJob.get(key).push(m);
    }
    return [...byJob.values()].flat();
  })();

  /**
   * The same board wanted by more than one job.
   *
   * Two jobs each pre-ordering Smartlook Tasmanian Oak on CharCore are two
   * orders to two suppliers on two days, for one thing. Nothing in the record
   * says so — each line only knows its own job — so it's worked out here and
   * put in front of her while she can still act on it: anything not yet in,
   * whichever tab she's on.
   */
  const batches = (() => {
    const map = new Map();
    for (const m of allLines) {
      if (bucketOf(m) === "complete" || m.fromStock) continue;
      const key = batchKey(m);
      if (key.replace(/\|/g, "") === "") continue;
      const { finish, substrate } = halves(m);
      const group = map.get(key) ?? {
        key,
        finish,
        substrate,
        // What to type into the filter to see this group — a board is named
        // by its finish, but plenty are only a substrate: Versilux, FC sheet,
        // anything sold raw. Filtering on the finish alone searched for an
        // empty string and the button did nothing.
        term: finish || substrate,
        rows: [],
      };
      group.rows.push(m);
      map.set(key, group);
    }
    // Two lines of one job is just a job with two sizes on it. It takes two
    // jobs before there is anything to combine.
    return [...map.values()].filter(
      (g) => new Set(g.rows.map((r) => r.jobId)).size > 1
    );
  })();
  const batchFor = (m) => batches.find((g) => g.key === batchKey(m)) || null;

  /**
   * How long material actually takes, by supplier.
   *
   * Every completed line with both stamps on it, averaged — overall and per
   * supplier, slowest first, because the useful question is which of them to
   * order from earlier rather than what the average across all of them is.
   */
  const leadReview = (() => {
    const done = allLines
      .filter((m) => bucketOf(m) === "complete" && isPurchase(m))
      .map((m) => ({ ...m, days: leadDays(m) }))
      // Ordered and booked in the same day is somebody catching the record up
      // after the fact, not a supplier delivering within the hour. Counting
      // those as nought-day leads halves the average and tells you nothing.
      .filter((m) => m.days !== null && m.days > 0);
    if (done.length === 0) return { lines: 0, average: 0, bySupplier: [], longest: null };

    const mean = (xs) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
    const groups = new Map();
    for (const m of done) {
      const supplier = (m.supplier || "").trim() || "No supplier named";
      const list = groups.get(supplier) ?? [];
      list.push(m.days);
      groups.set(supplier, list);
    }
    const slowest = done.reduce((a, b) => (b.days > a.days ? b : a));
    return {
      lines: done.length,
      average: mean(done.map((m) => m.days)),
      longest: { days: slowest.days, name: halves(slowest).finish || slowest.name || slowest.jobId },
      bySupplier: [...groups.entries()]
        .map(([supplier, days]) => ({
          supplier,
          lines: days.length,
          average: mean(days),
          min: Math.min(...days),
          max: Math.max(...days),
        }))
        .sort((a, b) => b.average - a.average),
    };
  })();


  const btn = {
    border: `1px solid ${BRAND.line}`,
    background: BRAND.card,
    color: BRAND.ink,
    borderRadius: 8,
    padding: "4px 10px",
    fontSize: 12,
    cursor: "pointer",
    fontFamily: "inherit",
    whiteSpace: "nowrap",
  };
  // Dense, line-by-line rows — same feel as the schedule board rather than a
  // stack of per-job cards.
  const th = {
    fontWeight: 600,
    fontSize: 11,
    textAlign: "left",
    padding: "6px 10px",
    borderBottom: `1px solid ${BRAND.line}`,
    whiteSpace: "nowrap",
    color: BRAND.sub,
  };
  const td = {
    padding: "5px 10px",
    borderBottom: `1px solid ${BRAND.line}`,
    fontSize: 12,
    whiteSpace: "nowrap",
  };

  /**
   * The column you act in, pinned to the right edge.
   *
   * Eleven columns don't fit a laptop, so the table scrolls sideways — and the
   * buttons were the thing that scrolled off, which is the one column that
   * can't. Pinned, they're always under the cursor and the detail slides
   * beneath them.
   *
   * The background has to be set explicitly or the scrolling cells show
   * through, and it has to match the row: a pre-order row is tinted. The edge
   * is a shadow rather than a border because a collapsed-border table drops
   * the border on a sticky cell.
   */
  const stickyEnd = (background) => ({
    position: "sticky",
    right: 0,
    background,
    boxShadow: `-1px 0 0 ${BRAND.line}, -7px 0 7px -7px rgba(0,0,0,0.14)`,
  });

  return (
    <main className="mt">
      {/* Wide enough for the table this page exists for. It was capped at
          1000px like a page of prose, which meant a horizontal scrollbar on a
          screen with 900px of empty margin either side.

          1800 now, like the schedule board and allocation rather than the
          narrow pages: eleven columns and three editable fields need the room.
          At 1500 the table still overran by about seventy pixels, and what
          fell off the end was Expected — the column Alice has to type in. */}
      <div style={{ maxWidth: PAGE_WIDTH, margin: "0 auto" }}>
        <header
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            marginBottom: HEADER_GAP,
            minHeight: HEADER_HEIGHT,
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <div>
            <h1 style={{ fontSize: 20, fontWeight: 600, margin: 0, letterSpacing: "-0.01em" }}>
              Material orders
            </h1>
            <p style={{ fontSize: 13, color: BRAND.sub, margin: "2px 0 0" }}>
              {view === "preorders"
                ? "Material wanted for a job that hasn't been handed over yet"
                : `${lines.length} ${lines.length === 1 ? "line" : "lines"} · ${
                    view === "outstanding"
                        ? // Two jobs in one list: place the orders, and settle
                          // whether the stock somebody expects is really there.
                          // Only mention the second when there is some.
                          counts.stockToConfirm > 0
                          ? `order each one, then mark it Ordered · ${counts.stockToConfirm} off the rack to check`
                          : "order each one, then mark it Ordered"
                      : view === "ordered"
                        ? "placed, and waiting on the supplier — tick each one as it lands"
                      : view === "cancelled"
                        ? "called off — the purchase orders are still out there, so somebody may still have to tell the supplier"
                        : "the record: everything ordered in, and everything confirmed off the racks"
                  }`}
            </p>
            {/* A job held for review is a job that isn't on this board yet.
                Said out loud, so one sitting in somebody's queue is visible
                from here rather than simply missing. */}
            {heldForReview.length > 0 && (
              <p style={{ fontSize: 12, color: BRAND.amber, margin: "4px 0 0" }}>
                {heldForReview.length}{" "}
                {heldForReview.length === 1 ? "handover is" : "handovers are"} waiting to be
                released for ordering — {heldForReview.map((h) => h.jobId).join(", ")}
              </p>
            )}
          </div>
          <div style={{ textAlign: "right", fontSize: 12, color: BRAND.sub }}>
            <SignIn user={user} brand={BRAND} />
            <button onClick={load} className="mt-btn" style={{ padding: "6px 12px", fontSize: 13 }}>
              {loading ? "Refreshing…" : "Refresh"}
            </button>
            <div style={{ marginTop: 6 }}>
              {data?.fetchedAt ? `Updated ${fmtTime(data.fetchedAt)}` : ""}
            </div>
          </div>
        </header>

        <Tabs
          tabs={caps.tabs}
          current="materials"
          counts={{
            // Everything not yet in — what's still to buy and what's bought
            // but not arrived. The split between those two is Alice's
            // business; to everyone else it's one number: material the
            // factory is still waiting on.
            materials: counts.outstanding + counts.ordered,
            // Shown on every strip so finished-but-unbilled work reaches
            // Veronica wherever she is, rather than only once she looks.
            invoicing: all.filter((h) => h.state === "despatched").length,
          }}
        />

        <SubTabs
          items={VIEWS.map((v) => ({ ...v, count: counts[v.key] }))}
          current={view}
          onChange={setView}
        />

        {actionError && (
          <div
            style={{
              background: "#fdf4e6",
              border: `1px solid ${BRAND.amber}`,
              color: BRAND.amber,
              borderRadius: 8,
              padding: "10px 14px",
              fontSize: 13,
              marginBottom: 16,
            }}
          >
            {actionError}
          </div>
        )}

        {error && (
          <div
            style={{
              background: "#fbeceb",
              border: "1px solid #a3312c",
              color: "#a3312c",
              borderRadius: 8,
              padding: "10px 14px",
              fontSize: 13,
              marginBottom: 16,
            }}
          >
            Couldn&apos;t load handovers. {error}
          </div>
        )}

        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter by job, project or material"
          style={{
            width: "100%",
            border: `1px solid ${BRAND.line}`,
            background: BRAND.card,
            borderRadius: 8,
            padding: "8px 12px",
            fontSize: 13,
            fontFamily: "inherit",
            marginBottom: 16,
            boxSizing: "border-box",
          }}
        />

        {/* Chasing an order is a different job from placing one, and it reads
            down a column of dates rather than of job numbers. */}
        {view === "ordered" && lines.length > 0 && (
          <div
            style={{
              display: "flex",
              gap: 12,
              alignItems: "baseline",
              marginBottom: 12,
              fontSize: 12,
              color: BRAND.sub,
              flexWrap: "wrap",
            }}
          >
            <span>Stack by:</span>
            {[
              { key: "job", label: "Job" },
              { key: "expected", label: "Expected in" },
              { key: "ordered", label: "When ordered" },
            ].map((s) => (
              <button
                key={s.key}
                onClick={() => setOrderSort(s.key)}
                style={{
                  border: "none",
                  background: "none",
                  padding: 0,
                  cursor: "pointer",
                  fontFamily: "inherit",
                  fontSize: 12,
                  fontWeight: orderSort === s.key ? 600 : 400,
                  color: orderSort === s.key ? BRAND.ink : BRAND.green,
                  textDecoration: orderSort === s.key ? "none" : "underline",
                }}
              >
                {s.label}
              </button>
            ))}
            {/* Anything whose date has been and gone, once the dates are what
                you're reading. Said here rather than left to be noticed. */}
            {orderSort === "expected" &&
              (() => {
                const today = new Date().toISOString().slice(0, 10);
                const late = lines.filter((m) => m.expectedDate && m.expectedDate < today).length;
                const undated = lines.filter((m) => !m.expectedDate).length;
                const bits = [];
                if (late) bits.push(`${late} past its date`);
                if (undated) bits.push(`${undated} with no date`);
                return bits.length ? (
                  <span style={{ marginLeft: "auto", color: late ? BRAND.red : BRAND.sub }}>
                    {bits.join(" · ")}
                  </span>
                ) : null;
              })()}
          </div>
        )}

        {view === "preorders" && (
          <>
            <div style={{ display: "flex", gap: 8, marginBottom: 16, alignItems: "baseline" }}>
              <p style={{ fontSize: 12, color: BRAND.sub, margin: 0, flex: 1 }}>
                Raised here, and from that moment it&apos;s sitting in Outstanding to be ordered like
                anything else. When it lands, whatever a job has claimed goes to that job and the
                rest onto the racks.
              </p>
              <button
                onClick={() => setShowPreOrder((v) => !v)}
                disabled={!canEdit}
                title={canEdit ? undefined : "You can see these, but not raise one."}
                style={{
                  border: `1px solid ${BRAND.green}`,
                  background: BRAND.green,
                  color: "#fff",
                  borderRadius: 8,
                  padding: "8px 16px",
                  fontSize: 13,
                  fontWeight: 500,
                  cursor: "pointer",
                  fontFamily: "inherit",
                  whiteSpace: "nowrap",
                  opacity: canEdit ? 1 : 0.5,
                }}
              >
                + Pre-order material
              </button>
            </div>

            {showPreOrder && (
              <PreOrderForm
                brand={BRAND}
                saving={preOrderSaving}
                onCancel={() => setShowPreOrder(false)}
                onSubmit={async (entries) => {
                  const ok = await addPreOrder(entries);
                  if (ok) setShowPreOrder(false);
                }}
              />
            )}

            {preOrderLines.length === 0 ? (
              <p className="mt-sub">Nothing pre-ordered right now.</p>
            ) : (
              <div
                style={{
                  overflowX: "auto",
                  background: BRAND.card,
                  border: `1px solid ${BRAND.line}`,
                  borderRadius: 8,
                }}
              >
                <table style={{ borderCollapse: "collapse", width: "100%" }}>
                  <thead>
                    <tr>
                      <th className="mt-th">CRM</th>
                      <th className="mt-th">Project</th>
                      <th className="mt-th">Size</th>
                      <th className="mt-th" style={{ textAlign: "right" }}>Qty</th>
                      <th className="mt-th">Finish</th>
                      <th className="mt-th">Substrate</th>
                      <th className="mt-th">Supplier</th>
                      <th className="mt-th">Status</th>
                      <th className="mt-th"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {preOrderLines.map((p) => {
                      const key = `pre:${p.id}`;
                      const busy = pending[key];
                      const state = effectiveState(p);
                      return (
                        <Fragment key={p.id}>
                          <tr>
                            <td className="mt-td">
                              {p.hasHandover ? (
                                <a
                                  href={`${HANDOVER_APP}/${encodeURIComponent(p.crm)}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  style={{ color: BRAND.green, textDecoration: "none", fontWeight: 600 }}
                                >
                                  {p.crm}
                                </a>
                              ) : (
                                <span
                                  style={{ fontWeight: 600, fontStyle: "italic", color: BRAND.sub }}
                                  title="No handover under this number yet — which is the point of a pre-order"
                                >
                                  {p.crm}
                                </span>
                              )}
                            </td>
                            <td className="mt-td" style={{ whiteSpace: "normal", minWidth: 140 }}>
                              {p.project || "—"}
                              {(p.loggedBy || p.note) && (
                                <div className="mt-hint">
                                  {p.loggedBy ? p.loggedBy.split("@")[0] : ""}
                                  {p.loggedBy && p.note ? " · " : ""}
                                  {p.note || ""}
                                </div>
                              )}
                              {/* Says the record isn't quite what was first
                                  written, and whose doing that was. */}
                              {p.editedAt && (
                                <div style={{ fontSize: 11, color: BRAND.amber }}>
                                  edited {fmtDay(p.editedAt)}
                                  {p.editedBy ? ` by ${p.editedBy.split("@")[0]}` : ""}
                                </div>
                              )}
                            </td>
                            <td className="mt-td">{size(p)}</td>
                            <td className="mt-td" style={{ textAlign: "right", whiteSpace: "normal" }}>
                              {p.quantity || "—"}
                              {/* Claimed by a job off its picking list — worth
                                  seeing before it lands, because it decides how
                                  much of the delivery is actually spare. */}
                              {p.reserved > 0 && (
                                <div style={{ fontSize: 11, color: BRAND.green }}>
                                  {p.reserved} claimed ·{" "}
                                  {[...new Set((p.reservedBy || []).map((r) => r.jobId))].join(", ")}
                                </div>
                              )}
                            </td>
                            <td className="mt-td" style={{ whiteSpace: "normal", minWidth: 140 }}>
                              {halves(p).finish || "—"}
                            </td>
                            <td className="mt-td" style={{ whiteSpace: "normal", minWidth: 100, color: BRAND.sub }}>
                              {halves(p).substrate || "—"}
                            </td>
                            <td className="mt-td" style={{ color: BRAND.sub }}>{p.supplier || "—"}</td>
                            <td className="mt-td">
                              {state === "completed" ? (
                                <span style={{ color: BRAND.green, fontWeight: 500 }}>✓ Arrived</span>
                              ) : state === "ordered" ? (
                                <span style={{ color: BRAND.amber }}>
                                  On order{p.poNumber ? ` · PO ${p.poNumber}` : ""}
                                  {p.ocNumber ? ` · their ${p.ocNumber}` : ""}
                                  {/* A part delivery leaves it here, owing the
                                      rest — the number she's chasing. */}
                                  {countOf(p.receivedQty) > 0 && (
                                    <div style={{ fontSize: 11 }}>
                                      {receivedLabel(p)}
                                    </div>
                                  )}
                                </span>
                              ) : (
                                <span style={{ color: BRAND.sub }}>Waiting to be ordered</span>
                              )}
                            </td>
                            {/* Ordering and booking in happen in Outstanding,
                                with the rest of her work. What's left here is
                                what only a pre-order can need: it never became
                                a job, or it shouldn't have been typed. */}
                            <td className="mt-td" style={{ textAlign: "right" }}>
                              <span style={{ display: "inline-flex", gap: 6 }}>
                                {/* Only until Alice buys it. After that the
                                    record is what a supplier was asked for,
                                    and the server says so too. */}
                                {state === "to_order" && (
                                  <button
                                    onClick={() => {
                                      setEditId(editId === p.id ? null : p.id);
                                      setDeleteId(null);
                                    }}
                                    disabled={busy || !canEdit}
                                    title="Put it right — the finish, the count, whatever's changed since"
                                    className="mt-btn" style={{ opacity: busy ? 0.6 : 1 }}
                                  >
                                    {editId === p.id ? "Close" : "Edit"}
                                  </button>
                                )}
                                {/* Don't buy it — we've already got it.

                                    Only before it's been ordered: once there
                                    is a PO against it there is a delivery
                                    coming, and closing that as "we had it all
                                    along" leaves the dock holding a docket
                                    that matches nothing. That case is a
                                    cancellation, which is a different word for
                                    a different thing. The route refuses it
                                    too. */}
                                {state === "to_order" && (
                                  <button
                                    onClick={() => preOrderAlreadyInStock(p.id)}
                                    disabled={busy || !canEdit}
                                    title="It's on the racks already — close this without ordering. Nothing is added to the register; the sheets are already on it, and the job claims them through its picking list when the handover is written."
                                    className="mt-btn" style={{ color: BRAND.green, opacity: busy ? 0.6 : 1 }}
                                  >
                                    Already in stock
                                  </button>
                                )}
                                {state !== "completed" && (
                                  <>
                                    <button
                                      onClick={() => movePreOrderToStock(p.id)}
                                      disabled={busy || !canEdit}
                                      title="The CRM never turned into a job, but the material is still coming — keep it as general stock when it lands"
                                      className="mt-btn" style={{ color: BRAND.green, opacity: busy ? 0.6 : 1 }}
                                    >
                                      Move to stock
                                    </button>
                                    <button
                                      onClick={() => patchRow(p, { state: "cancelled" })}
                                      disabled={busy || !canEdit}
                                      title="Cancel this pre-order entirely — keeps the record"
                                      className="mt-btn" style={{ color: BRAND.sub, opacity: busy ? 0.6 : 1 }}
                                    >
                                      Cancel
                                    </button>
                                  </>
                                )}
                                <button
                                  onClick={() => {
                                    setDeleteId(deleteId === p.id ? null : p.id);
                                    setDeleteText("");
                                  }}
                                  disabled={busy || !canEdit}
                                  title="Erase it — for a mis-entry, not for not needing it anymore"
                                  className="mt-btn" style={{ color: BRAND.red, opacity: busy ? 0.6 : 1 }}
                                >
                                  Delete
                                </button>
                              </span>
                            </td>
                          </tr>
                          {editId === p.id && (
                            <tr>
                              <td colSpan={9} style={{ padding: 0, background: BRAND.bg }}>
                                <div style={{ padding: "12px 10px 0" }}>
                                  <PreOrderForm
                                    brand={BRAND}
                                    saving={preOrderSaving}
                                    initial={p}
                                    onCancel={() => setEditId(null)}
                                    onSubmit={async (entries) => {
                                      const ok = await updatePreOrder(p.id, entries[0]);
                                      if (ok) setEditId(null);
                                    }}
                                  />
                                </div>
                              </td>
                            </tr>
                          )}
                          {deleteId === p.id && (
                            <tr>
                              <td colSpan={10} className="mt-td" style={{ background: BRAND.bg }}>
                                <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                                  <span style={{ color: BRAND.red }}>
                                    Type <strong>delete</strong> to permanently erase this pre-order:
                                  </span>
                                  <input
                                    autoFocus
                                    value={deleteText}
                                    onChange={(e) => setDeleteText(e.target.value)}
                                    style={{
                                      border: `1px solid ${BRAND.line}`,
                                      borderRadius: 4,
                                      padding: "3px 8px",
                                      fontSize: 12,
                                      fontFamily: "inherit",
                                      width: 100,
                                    }}
                                  />
                                  <button
                                    onClick={() => deletePreOrder(p.id)}
                                    disabled={busy || deleteText.trim().toLowerCase() !== "delete"}
                                    className="mt-btn" style={{ background: BRAND.red,
                                      borderColor: BRAND.red,
                                      color: "#fff",
                                      opacity:
                                        busy || deleteText.trim().toLowerCase() !== "delete" ? 0.5 : 1 }}
                                  >
                                    {busy ? "Deleting…" : "Confirm delete"}
                                  </button>
                                  <button
                                    onClick={() => {
                                      setDeleteId(null);
                                      setDeleteText("");
                                    }}
                                    className="mt-btn" style={{ background: BRAND.card }}
                                  >
                                    Cancel
                                  </button>
                                </span>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Raised, and still with Mitch.

                Not work on this board — the ordering routes refuse a held
                pre-order, so a row offering a PO box would be offering
                something that cannot be saved. Shown anyway, and plainly,
                because whoever raised it needs to see where it went: a record
                that vanishes on the person who created it reads as one that
                failed to save. */}
            {heldPreOrders.length > 0 && (
              <div style={{ marginTop: 20 }}>
                <div style={{ fontSize: 12, color: BRAND.sub, marginBottom: 6 }}>
                  Waiting on Mitch&apos;s review · {heldPreOrders.length} — nothing has been
                  bought yet
                </div>
                <div style={{ display: "grid", gap: 6 }}>
                  {heldPreOrders.map((p) => (
                    <div
                      key={p.id}
                      style={{
                        border: `1px dashed ${BRAND.line}`,
                        borderLeft: `3px solid ${BRAND.green}`,
                        borderRadius: 8,
                        background: BRAND.card,
                        padding: "8px 12px",
                        fontSize: 13,
                        display: "flex",
                        gap: 12,
                        alignItems: "baseline",
                        flexWrap: "wrap",
                        opacity: 0.8,
                      }}
                    >
                      <strong style={{ minWidth: 70 }}>{p.crm || "Stock"}</strong>
                      <span style={{ flex: "1 1 220px", minWidth: 0 }}>
                        {p.quantity ? `${p.quantity} × ` : ""}
                        {p.name || p.project || "—"}
                      </span>
                      <span className="mt-meta">
                        raised by {String(p.review?.by || p.loggedBy || "").split("@")[0]}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* The ones that have been closed.

                Collapsed, because they are not work — but findable, because a
                record that vanishes is a record nobody can check, and "didn't
                we already decide about this one?" is exactly the question
                asked before somebody raises the same pre-order again. */}
            {closedPreOrders.length > 0 && (
              <div style={{ marginTop: 20 }}>
                <button
                  onClick={() => setShowClosed((s) => !s)}
                  style={{
                    background: "none",
                    border: "none",
                    padding: 0,
                    color: BRAND.sub,
                    cursor: "pointer",
                    fontSize: 12,
                    fontFamily: "inherit",
                  }}
                >
                  {showClosed ? "▾" : "▸"} Closed · {closedPreOrders.length}
                </button>
                {showClosed && (
                  <div
                    style={{
                      marginTop: 8,
                      overflowX: "auto",
                      background: BRAND.card,
                      border: `1px solid ${BRAND.line}`,
                      borderRadius: 8,
                    }}
                  >
                    <table style={{ borderCollapse: "collapse", width: "100%" }}>
                      <thead>
                        <tr>
                          <th className="mt-th">CRM</th>
                          <th className="mt-th">Project</th>
                          <th className="mt-th">Size</th>
                          <th className="mt-th" style={{ textAlign: "right" }}>Qty</th>
                          <th className="mt-th">Finish</th>
                          <th className="mt-th">Closed as</th>
                          <th className="mt-th">By</th>
                          <th className="mt-th"></th>
                        </tr>
                      </thead>
                      <tbody>
                        {closedPreOrders.map((p) => {
                          const closed = CLOSED_PRE_ORDER_STATES[p.state] ?? {
                            label: p.state,
                            hint: "",
                          };
                          const busy = pending[`pre:${p.id}`];
                          return (
                            <tr key={p.id}>
                              <td className="mt-td" style={{ color: BRAND.sub }}>{p.crm || "Stock"}</td>
                              <td className="mt-td" style={{ whiteSpace: "normal", minWidth: 160, color: BRAND.sub }}>
                                {p.project || "—"}
                              </td>
                              <td className="mt-td" style={{ color: BRAND.sub }}>{size(p)}</td>
                              <td className="mt-td" style={{ textAlign: "right", color: BRAND.sub }}>
                                {p.quantity || "—"}
                              </td>
                              <td className="mt-td" style={{ whiteSpace: "normal", color: BRAND.sub }}>
                                {halves(p).finish || p.name || "—"}
                              </td>
                              <td className="mt-td" title={closed.hint}>
                                {closed.label}
                              </td>
                              <td className="mt-td" style={{ color: BRAND.sub, whiteSpace: "nowrap" }}>
                                {p.resolvedBy ? p.resolvedBy.split("@")[0] : "—"}
                                {p.resolvedAt ? ` · ${fmtDay(p.resolvedAt)}` : ""}
                              </td>
                              <td className="mt-td" style={{ textAlign: "right" }}>
                                <button
                                  onClick={() => reopenPreOrder(p.id)}
                                  disabled={busy || !canEdit}
                                  title={
                                    p.state === "moved_to_stock"
                                      ? "Put it back on the board, and take the material back off the register"
                                      : "Put it back on the board, waiting to be ordered"
                                  }
                                  className="mt-btn" style={{ opacity: busy ? 0.6 : 1 }}
                                >
                                  {busy ? "Reopening…" : "Reopen"}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {!loading && view !== "preorders" && lines.length === 0 && (
          <p className="mt-sub">
            {all.length === 0
              ? "Nothing handed over yet."
              : view === "outstanding"
                ? "Nothing left to order."
                : view === "ordered"
                  ? "Nothing on order — everything's either still to buy or already in."
                : view === "cancelled"
                  ? "Nothing has been called off."
                  : "Nothing in yet — this fills up as material arrives and as stock is confirmed."}
          </p>
        )}

        {/* The same board, wanted by two jobs. Worth seeing before she places
            either order rather than after both have shipped. */}
        {/* What the suppliers actually do, as opposed to what they say. Only
            on the completed tab: a lead time is a finished thing, and the two
            working lists are about what hasn't finished. */}
        {view === "complete" && leadReview.lines > 0 && (
          <div
            style={{
              background: BRAND.card,
              border: `1px solid ${BRAND.line}`,
              borderRadius: 8,
              padding: "12px 14px",
              fontSize: 13,
              marginBottom: 16,
            }}
          >
            <strong>
              {leadReview.average} {leadReview.average === 1 ? "day" : "days"} average
            </strong>
            <span style={{ color: BRAND.sub }}>
              {" "}
              from ordered to in, across {leadReview.lines}{" "}
              {leadReview.lines === 1 ? "line" : "lines"}
              {leadReview.longest && (
                <>
                  {" "}
                  · longest {leadReview.longest.days} days ({leadReview.longest.name})
                </>
              )}
            </span>
            {leadReview.bySupplier.length > 1 && (
              <table style={{ borderCollapse: "collapse", marginTop: 8, fontSize: 12 }}>
                <tbody>
                  {leadReview.bySupplier.map((r) => (
                    <tr key={r.supplier}>
                      <td style={{ padding: "2px 14px 2px 0" }}>{r.supplier}</td>
                      <td style={{ padding: "2px 14px 2px 0", fontWeight: 600 }}>
                        {r.average} {r.average === 1 ? "day" : "days"}
                      </td>
                      <td style={{ padding: "2px 0", color: BRAND.sub }}>
                        {r.lines} {r.lines === 1 ? "order" : "orders"} · {r.min}–{r.max} days
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div style={{ color: BRAND.sub, fontSize: 11, marginTop: 6 }}>
              Ordered to booked in, in <strong>working days</strong> — what we wait, not what was
              quoted, and not counting the weekend. Stock, same-day catch-ups and anything ordered
              before the stamps existed aren&apos;t counted.
            </div>
          </div>
        )}

        {/* Only on Outstanding: this is a prompt about what to buy, and the
            other tabs are about what's already been bought. */}
        {view === "outstanding" && batches.length > 0 && (
          <div
            style={{
              background: "#fdf8ee",
              border: `1px solid ${BRAND.amber}`,
              borderRadius: 8,
              padding: "10px 14px",
              fontSize: 13,
              marginBottom: 16,
            }}
          >
            <strong style={{ color: BRAND.amber }}>
              {batches.length === 1 ? "One material is" : `${batches.length} materials are`} wanted by
              more than one job
            </strong>
            <span style={{ color: BRAND.sub }}> — could go on one order.</span>
            {batches.map((g) => {
              const open = batchOpen === g.key;
              return (
                <div key={g.key} style={{ marginTop: 4 }}>
                  {[g.finish, g.substrate].filter(Boolean).join(" on ")}:{" "}
                  {[...new Set(g.rows.map((r) => r.jobId))].join(", ")}
                  <button
                    onClick={() => setBatchOpen(open ? null : g.key)}
                    className="mt-btn" style={{ marginLeft: 8, padding: "1px 8px", fontSize: 11 }}
                  >
                    {open ? "Hide" : `Show the ${g.rows.length}`}
                  </button>
                  {/* Listed here rather than filtered into the table below,
                      because the lines are rarely all in one tab: one job has
                      ordered its share and the other hasn't, and a filter on
                      Outstanding would quietly show only half of it. */}
                  {open && (
                    <table
                      style={{
                        borderCollapse: "collapse",
                        fontSize: 12,
                        marginTop: 6,
                        background: BRAND.card,
                        border: `1px solid ${BRAND.line}`,
                        borderRadius: 4,
                      }}
                    >
                      <tbody>
                        {g.rows.map((r) => (
                          <tr key={keyOf(r)}>
                            <td style={{ padding: "3px 12px 3px 8px", fontWeight: 600 }}>
                              {r.jobId}
                              {r.isPreOrder && (
                                <span style={{ marginLeft: 5, fontSize: 11, color: BRAND.amber }}>
                                  pre-order
                                </span>
                              )}
                            </td>
                            <td style={{ padding: "3px 12px 3px 0" }}>{r.project || "—"}</td>
                            <td style={{ padding: "3px 12px 3px 0", color: BRAND.sub }}>
                              {size(r)}
                            </td>
                            <td style={{ padding: "3px 12px 3px 0", textAlign: "right" }}>
                              {orderQty(r) || r.quantity || "—"}
                            </td>
                            <td style={{ padding: "3px 12px 3px 0", color: BRAND.sub }}>
                              {r.supplier || "—"}
                            </td>
                            {/* Which tab it's sitting in, so "the other one is
                                already on order" is visible from here. */}
                            <td style={{ padding: "3px 8px 3px 0" }}>
                              {bucketOf(r) === "outstanding" ? (
                                <span style={{ color: BRAND.amber }}>still to order</span>
                              ) : bucketOf(r) === "ordered" ? (
                                <span style={{ color: BRAND.sub }}>
                                  on order{r.poNumber ? ` · PO ${r.poNumber}` : ""}
                                </span>
                              ) : (
                                <span style={{ color: BRAND.green }}>in</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Finished orders are a record, not a worklist: what was bought, from
            whom, under which number, when it was placed, when it turned up and
            how long that took — one line each, the way the schedule board
            lists completed jobs. The working tabs keep the boxes and buttons;
            there's nothing left to do to these. */}
        {view === "complete" && lines.length > 0 && (
          <div
            style={{
              overflowX: "auto",
              background: BRAND.card,
              border: `1px solid ${BRAND.line}`,
              borderRadius: 8,
            }}
          >
            <table style={{ borderCollapse: "collapse", width: "100%" }}>
              <thead>
                <tr>
                  <th className="mt-th">Job</th>
                  <th className="mt-th">Project</th>
                  <th className="mt-th">Material</th>
                  <th className="mt-th" style={{ textAlign: "right" }}>Qty</th>
                  <th className="mt-th">Supplier</th>
                  <th className="mt-th">PO</th>
                  <th className="mt-th" title="The supplier's own order confirmation or sales number">
                    OC
                  </th>
                  <th className="mt-th">Ordered</th>
                  <th className="mt-th">Arrived</th>
                  <th className="mt-th" style={{ textAlign: "right" }}>Lead</th>
                  <th style={{ ...th, ...stickyEnd(BRAND.card), zIndex: 2 }} />
                </tr>
              </thead>
              <tbody>
                {lines.map((m, i) => {
                  const key = keyOf(m);
                  const busy = pending[key];
                  const pre = Boolean(m.isPreOrder);
                  const { finish, substrate } = halves(m);
                  const days = leadDays(m);
                  const sameJobAbove = i > 0 && lines[i - 1].jobId === m.jobId;
                  const sameJobBelow = i + 1 < lines.length && lines[i + 1].jobId === m.jobId;
                  const cell = { ...td, borderBottom: sameJobBelow ? "none" : td.borderBottom };
                  return (
                    // Two rows while the panel is open under it, so the row
                    // itself never changes shape.
                    <Fragment key={key}>
                    <tr style={pre ? { background: "#fdf8ee" } : undefined}>
                      <td className="mt-td">
                        {sameJobAbove ? (
                          <span className="mt-cont">↳</span>
                        ) : pre && !m.hasHandover ? (
                          <span style={{ fontWeight: 600 }}>{m.jobId}</span>
                        ) : (
                          <a
                            href={`${HANDOVER_APP}/${encodeURIComponent(m.jobId)}`}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: BRAND.green, textDecoration: "none", fontWeight: 600 }}
                          >
                            {m.jobId}
                          </a>
                        )}
                        {pre && !sameJobAbove && (
                          <span
                            style={{
                              marginLeft: 5,
                              fontSize: 11,
                              fontWeight: 600,
                              color: BRAND.amber,
                              border: `1px solid ${BRAND.amber}`,
                              borderRadius: 4,
                              padding: "0 4px",
                            }}
                          >
                            {m.forStock ? "FOR STOCK" : "PRE-ORDER"}
                          </span>
                        )}
                      </td>
                      <td className="mt-td" style={{ whiteSpace: "normal", minWidth: 130 }}>
                        {sameJobAbove ? "" : m.project || "—"}
                      </td>
                      <td className="mt-td" style={{ whiteSpace: "normal", minWidth: 160 }}>
                        {finish || m.name || "—"}
                        {/* The surface, where Mitch named one — see the
                            ordering table above for why it travels. */}
                        {m.surface && (
                          <span style={{ color: BRAND.sub }}> · {m.surface}</span>
                        )}
                        {substrate && (
                          <span style={{ color: BRAND.sub }}> on {substrate}</span>
                        )}
                        <div className="mt-hint">{size(m)}</div>
                      </td>
                      <td className="mt-td" style={{ textAlign: "right" }}>{orderQty(m) || m.quantity || "—"}</td>
                      {/* Nobody supplied it — it came off a rack. Saying so in
                          the supplier column, rather than "Stock", keeps the
                          register out of a question about buying. */}
                      <td className="mt-td" style={{ color: BRAND.sub }}>
                        {m.fromStock ? "Off the rack" : m.supplier || "—"}
                      </td>
                      <td className="mt-td">{m.poNumber || "—"}</td>
                      <td className="mt-td">{m.ocNumber || "—"}</td>
                      {/* A stock line was never ordered from anybody — it was
                          fetched off a rack and confirmed, so there's no lead
                          to quote and a zero would be a lie.
 */}
                      <td className="mt-td" style={{ color: BRAND.sub, whiteSpace: "nowrap" }}>
                        {m.fromStock || !m.orderedAt ? (
                          "—"
                        ) : (
                          <>
                            {fmtStamp(m.orderedAt)}
                            {m.orderedBy && (
                              <div style={{ fontSize: 11 }}>{m.orderedBy.split("@")[0]}</div>
                            )}
                          </>
                        )}
                      </td>
                      <td className="mt-td" style={{ color: BRAND.sub, whiteSpace: "nowrap" }}>
                        {m.completedAt ? (
                          <>
                            {fmtStamp(m.completedAt)}
                            {m.completedBy && (
                              <div style={{ fontSize: 11 }}>{m.completedBy.split("@")[0]}</div>
                            )}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="mt-td" style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        {m.fromStock ? (
                          <span style={{ color: BRAND.sub }}>stock</span>
                        ) : days === null ? (
                          <span style={{ color: BRAND.sub }}>—</span>
                        ) : (
                          <strong>{days} {days === 1 ? "day" : "days"}</strong>
                        )}
                      </td>
                      <td
                        style={{
                          ...cell,
                          ...stickyEnd(pre ? "#fdf8ee" : BRAND.card),
                          textAlign: "right",
                        }}
                      >
                        {/* The same panel the other tabs open. It belongs here
                            most of all: this is the finished list, which is
                            where somebody goes to ask what actually happened
                            to a line — what it cost in lead time, who booked
                            it in, and whether anybody changed it on the way
                            through. */}
                        {!pre && (
                          <button
                            onClick={() => openHistory(m)}
                            title="The job, the dates, and who changed this line"
                            className="mt-btn" style={{ marginRight: 6, color: BRAND.sub }}
                          >
                            Details
                          </button>
                        )}
                        {!pre && (
                          <button
                            onClick={() => setLine(m.jobId, m.id, { state: "ordered" })}
                            disabled={busy || !canEdit}
                            title="Put it back on order — booked in by mistake"
                            className="mt-btn" style={{ color: BRAND.sub, opacity: busy ? 0.6 : 1 }}
                          >
                            Undo
                          </button>
                        )}
                      </td>
                    </tr>
                    {history?.key === `${m.jobId}:${m.id}` && (
                      <tr>
                        <td colSpan={11} className="mt-td" style={{ background: "#faf9f6", whiteSpace: "normal" }}>
                          <LineHistory
                            brand={BRAND}
                            state={history}
                            onClose={() => setHistory(null)}
                          />
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Lines filled off a rack rather than bought: what's been promised to
            a job, whether it's been fetched yet, and who confirmed it. Alice
            needs this even though there's nothing to buy — it's material spoken
            for, and the only other place it shows is as a reserved figure
            against a material rather than against a job. */}
        {view !== "complete" && lines.length > 0 && (
          <div
            style={{
              overflowX: "auto",
              background: BRAND.card,
              border: `1px solid ${BRAND.line}`,
              borderRadius: 8,
            }}
          >
            <table style={{ borderCollapse: "collapse", width: "100%" }}>
              <thead>
                <tr>
                  <th className="mt-th">Job</th>
                  <th className="mt-th">Project</th>
                  <th className="mt-th">Size</th>
                  <th className="mt-th" style={{ textAlign: "right" }}>Qty</th>
                  <th className="mt-th">Finish</th>
                  <th className="mt-th">Substrate</th>
                  <th className="mt-th">Supplier</th>
                  <th className="mt-th">PO</th>
                  <th className="mt-th" title="The supplier's own order confirmation or sales number">
                    OC
                  </th>
                  <th className="mt-th">Expected</th>
                  <th style={{ ...th, ...stickyEnd(BRAND.card), zIndex: 2 }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((m, i) => {
                  const key = keyOf(m);
                  const busy = pending[key];
                  const state = effectiveState(m);
                  const done = state === "completed";
                  const pre = Boolean(m.isPreOrder);
                  // One job, several boards: said once and then left blank, so
                  // the eye reads it as a block rather than as three unrelated
                  // lines that happen to share a number.
                  const sameJobAbove = i > 0 && lines[i - 1].jobId === m.jobId;
                  const sameJobBelow = i + 1 < lines.length && lines[i + 1].jobId === m.jobId;
                  const batch = batchFor(m);
                  return (
                    // Two rows while the editor is open beneath it, so the row
                    // itself never changes shape.
                    <Fragment key={key}>
                    <tr
                      // Tinted, so a row with no handover behind it doesn't read
                      // as one that has.
                      style={pre ? { background: "#fdf8ee" } : undefined}
                    >
                      <td className="mt-td" style={{ borderBottom: sameJobBelow ? "none" : td.borderBottom }}>
                        {sameJobAbove ? (
                          <span className="mt-cont" title={`Still ${m.jobId}`}>
                            ↳
                          </span>
                        ) : pre && !m.hasHandover ? (
                          <span style={{ fontWeight: 600 }} title="No handover logged under this number yet">
                            {m.jobId || "—"}
                          </span>
                        ) : (
                          <a
                            href={`${HANDOVER_APP}/${encodeURIComponent(m.jobId)}`}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: BRAND.green, textDecoration: "none", fontWeight: 600 }}
                          >
                            {m.jobId}
                          </a>
                        )}
                        {pre && !sameJobAbove && (
                          <span
                            title={
                              m.hasHandover
                                ? `Pre-order — raised before the handover existed${m.loggedBy ? ` by ${m.loggedBy}` : ""}. The job is logged now.`
                                : `Pre-ordered${m.loggedBy ? ` by ${m.loggedBy}` : ""} — no handover under this number yet. Order it anyway; it's wanted.`
                            }
                            style={{
                              marginLeft: 5,
                              fontSize: 11,
                              fontWeight: 600,
                              letterSpacing: "0.03em",
                              color: BRAND.amber,
                              border: `1px solid ${BRAND.amber}`,
                              borderRadius: 4,
                              padding: "0 4px",
                            }}
                          >
                            PRE-ORDER
                          </span>
                        )}
                        {m.fibreCement && (
                          <span style={{ marginLeft: 5, fontSize: 11, color: BRAND.sub, border: `1px solid ${BRAND.line}`, borderRadius: 4, padding: "0 4px" }}>
                            FC
                          </span>
                        )}
                      </td>
                      <td
                        className="mt-td" style={{ whiteSpace: "normal",
                          minWidth: 140,
                          borderBottom: sameJobBelow ? "none" : td.borderBottom }}
                      >
                        {sameJobAbove ? "" : m.project || "—"}
                        {/* Who asked for it and why, since there's no handover
                            to open and read. */}
                        {/* Mitch's note about ordering this job — said once,
                            under the job it belongs to rather than against a
                            line, because that's what it's about. */}
                        {!sameJobAbove && m.materialNote && (
                          <div
                            style={{
                              fontSize: 11,
                              color: BRAND.amber,
                              marginTop: 2,
                              // Written in a box with room for a few lines, so
                              // the lines it was written with are kept.
                              whiteSpace: "pre-wrap",
                            }}
                          >
                            {m.materialNote}
                          </div>
                        )}
                        {/* Mitch's note about THIS material, on every row that
                            has one rather than once under the job — it names a
                            line, so it belongs against that line. The job note
                            above still says what is true of all of them. */}
                        {m.note && (
                          <div
                            style={{
                              fontSize: 11,
                              color: BRAND.amber,
                              marginTop: 2,
                              whiteSpace: "pre-wrap",
                              fontWeight: 500,
                            }}
                            title="Mitch's note about this material"
                          >
                            ↳ {m.note}
                          </div>
                        )}
                        {/* Who asked for it, and when.
                            
                            The name was here; the date wasn't, so there was no
                            telling a pre-order raised this morning from one
                            raised three weeks ago — which is the thing that
                            decides which to ring about first. */}
                        {/* When it landed on Alice's board.

                            A pre-order has said this since the pre-order stamp
                            went in; a handover line said nothing, so a job sent
                            through this morning looked exactly like one sent a
                            fortnight ago. That's the thing that decides what to
                            ring about first. */}
                        {!pre && !sameJobAbove && m.sentAt && (
                          <div className="mt-hint">
                            {/* Named, not assumed to be Mitch: of the five
                                jobs on Outstanding today, four were sent by
                                Sarah. */}
                            <span
                              title={`Handover sent to production ${fmtStamp(m.sentAt)}${
                                m.sentBy ? ` by ${m.sentBy}` : ""
                              }`}
                            >
                              sent {fmtStamp(m.sentAt)}
                            </span>
                            {m.sentBy ? ` · ${m.sentBy.split("@")[0]}` : ""}
                          </div>
                        )}
                        {/* Mitch changed the job after Alice ordered.
                            Nothing on her lines moved — his edit doesn't touch
                            her purchase orders — so without this the board has
                            no way to show it and she finds out when the job
                            comes up short. */}
                        {!pre && !sameJobAbove && m.materialRecheck && (
                          <div
                            style={{
                              marginTop: 3,
                              fontSize: 11,
                              background: "#fdf3e3",
                              border: `1px solid ${BRAND.amber}`,
                              borderRadius: 4,
                              padding: "4px 7px",
                              whiteSpace: "normal",
                              maxWidth: 280,
                            }}
                          >
                            <strong style={{ color: BRAND.amber }}>
                              Changed since you ordered
                            </strong>
                            <div style={{ color: BRAND.sub }}>
                              {m.materialRecheck.by
                                ? m.materialRecheck.by.split("@")[0]
                                : "somebody"}
                              {m.materialRecheck.at ? ` · ${fmtStamp(m.materialRecheck.at)}` : ""}
                            </div>
                            {m.materialRecheck.note && (
                              <div style={{ marginTop: 2 }}>
                                <em>{m.materialRecheck.note}</em>
                              </div>
                            )}
                            {canEdit && (
                              <button
                                onClick={() => clearRecheck(m.jobId)}
                                disabled={pending[`recheck:${m.jobId}`]}
                                title="You've read it. This only clears the message — it doesn't say the material is right."
                                style={{ ...MINI_BTN, marginTop: 4 }}
                              >
                                {pending[`recheck:${m.jobId}`] ? "…" : "Seen it"}
                              </button>
                            )}
                          </div>
                        )}
                        {pre && !sameJobAbove && (m.loggedBy || m.note || m.loggedAt) && (
                          <div className="mt-hint">
                            {m.loggedAt && (
                              <span title={`Asked for ${fmtStamp(m.loggedAt)}`}>
                                asked for {fmtStamp(m.loggedAt)}
                              </span>
                            )}
                            {m.loggedAt && m.loggedBy ? " · " : ""}
                            {m.loggedBy ? m.loggedBy.split("@")[0] : ""}
                            {(m.loggedAt || m.loggedBy) && m.note ? " · " : ""}
                            {m.note || ""}
                          </div>
                        )}
                        {pre && m.reserved > 0 && (
                          <div style={{ fontSize: 11, color: BRAND.amber }}>
                            {m.reserved} claimed by {[...new Set((m.reservedBy || []).map((r) => r.jobId))].join(", ")}
                          </div>
                        )}
                      </td>
                      <td className="mt-td">{size(m)}</td>
                      <td className="mt-td" style={{ textAlign: "right", whiteSpace: "normal" }}>
                        {/* What to buy, not what the nest needs — they differ
                            whenever spare was asked for, and buying is what
                            this board is for. */}
                        {orderQty(m) || m.quantity || "—"}
                        {countOf(m.spare) > 0 && (
                          <div className="mt-hint">
                            {countOf(m.quantity)} + {countOf(m.spare)} spare
                          </div>
                        )}
                        {/* The short version of a part delivery, where the eye
                            lands rather than out in the status column. */}
                        {receivedLabel(m) && !done && (
                          <div style={{ fontSize: 11, color: BRAND.amber }}>
                            {receivedLabel(m)}
                          </div>
                        )}
                      </td>
                      <td className="mt-td" style={{ whiteSpace: "normal", minWidth: 140 }}>
                        {halves(m).finish || "—"}
                        {/*
                          How the face is textured — Chalk, Natural, Absolute
                          Grain. Mick, 15 December: "It will need to go to the
                          material order board for alice so she know when she
                          is ordering." Two surfaces of one finish are two
                          products with two codes at the supplier, so it sits
                          with the name rather than in a column of its own.

                          Shown only where Mitch has said. Printing "NA"
                          against every line written before this existed would
                          be a claim nobody made.
                        */}
                        {m.surface && (
                          <span
                            title="The surface finish Mitch asked for"
                            style={{
                              marginLeft: 5,
                              fontSize: 11,
                              color: BRAND.ink,
                              background: "#efece4",
                              border: `1px solid ${BRAND.line}`,
                              borderRadius: 4,
                              padding: "0 5px",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {m.surface}
                          </span>
                        )}
                        {/* Not a board off the material list — something to go
                            and find. Marked, because "ring around for this
                            one" is a different afternoon to "order this from
                            Polytec", and the row otherwise looks the same. */}
                        {m.custom && (
                          <span
                            title="A custom one-off — no stock item, nothing on the racks. Source it, PO it, book it in like any other order."
                            style={{
                              marginLeft: 5,
                              fontSize: 11,
                              fontWeight: 600,
                              letterSpacing: "0.03em",
                              color: BRAND.green,
                              border: `1px solid ${BRAND.green}`,
                              borderRadius: 4,
                              padding: "0 4px",
                              whiteSpace: "nowrap",
                            }}
                          >
                            CUSTOM
                          </span>
                        )}
                        {/* We press this one ourselves, so what goes on the
                            order is the board and the face rather than the
                            finished panel. Work that used to be bought in
                            pressed is now done here, and the row looks
                            identical either way — which is exactly how
                            somebody orders the pressed product out of habit. */}
                        {m.decorPress && (
                          <span
                            title="Pressed here, not bought pressed. Order the raw board and the decorative face separately — usually different suppliers and different lead times."
                            style={{
                              marginLeft: 5,
                              fontSize: 11,
                              fontWeight: 600,
                              letterSpacing: "0.03em",
                              color: "#6b3fa0",
                              border: "1px solid #6b3fa0",
                              borderRadius: 4,
                              padding: "0 4px",
                              whiteSpace: "nowrap",
                            }}
                          >
                            DECORPRESS
                          </span>
                        )}
                        {/* Another job wants this same board. Said on the line,
                            because this is where she decides what to order. */}
                        {batch && view === "outstanding" && (
                          <button
                            onClick={() => {
                              setBatchOpen(batchOpen === batch.key ? null : batch.key);
                              window.scrollTo({ top: 0, behavior: "smooth" });
                            }}
                            title={`Also wanted by ${[...new Set(batch.rows.map((r) => r.jobId))]
                              .filter((id) => id !== m.jobId)
                              .join(", ")} — click to list them`}
                            style={{
                              marginLeft: 6,
                              background: "none",
                              border: `1px solid ${BRAND.amber}`,
                              borderRadius: 4,
                              color: BRAND.amber,
                              cursor: "pointer",
                              fontSize: 11,
                              fontWeight: 600,
                              fontFamily: "inherit",
                              padding: "0 4px",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {new Set(batch.rows.map((r) => r.jobId)).size} JOBS
                          </button>
                        )}
                      </td>
                      <td className="mt-td" style={{ whiteSpace: "normal", minWidth: 100, color: BRAND.sub }}>
                        {halves(m).substrate || "—"}
                      </td>
                      <td className="mt-td" style={{ color: BRAND.sub }}>
                        {m.fromStock ? "Off the rack" : m.supplier || "—"}
                      </td>
                      {/* The supplier's order number. Nothing in the job says
                          it, so it has to be typed once — here, where the order
                          is placed — and from then on it's what the warehouse
                          matches a delivery docket against. Stock never has
                          one: nothing was bought. */}
                      <td className="mt-td">
                        {m.fromStock ? (
                          <span style={{ color: BRAND.sub }}>—</span>
                        ) : (
                          (() => {
                            const saved = String(m.poNumber ?? "");
                            const draft = po[key] ?? saved;
                            const changed = draft.trim() !== saved.trim();
                            const clear = () =>
                              setPo((p) => {
                                const next = { ...p };
                                delete next[key];
                                return next;
                              });
                            const save = () => {
                              if (!changed) return clear();
                              patchRow(m, { poNumber: draft.trim() });
                              clear();
                            };
                            return (
                              <input
                                value={draft}
                                onChange={(e) => setPo((p) => ({ ...p, [key]: e.target.value }))}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") save();
                                  if (e.key === "Escape") clear();
                                }}
                                onBlur={save}
                                disabled={busy || !canEdit}
                                placeholder="PO"
                                title="Purchase order number — what the warehouse will see on the docket"
                                aria-label={`PO number for ${m.name || m.jobId}`}
                                style={{
                                  width: 90,
                                  border: `1px solid ${changed ? BRAND.amber : BRAND.line}`,
                                  borderRadius: 4,
                                  padding: "2px 6px",
                                  fontSize: 12,
                                  fontFamily: "inherit",
                                }}
                              />
                            );
                          })()
                        )}
                        {/* The rest of the order, when it was bought from more
                            than one place. Under the first PO rather than in a
                            column of its own: most lines have none, and a
                            column of blanks is worse than a line that appears
                            when there's something to say. */}
                        {(m.extraOrders ?? []).map((extra) => (
                          <div
                            key={extra.id}
                            style={{ fontSize: 11, color: BRAND.sub, marginTop: 2 }}
                            title={`Also ordered from ${extra.supplier || "somewhere"}${
                              extra.ocNumber ? ` · their ref ${extra.ocNumber}` : ""
                            }`}
                          >
                            + {extra.poNumber || "no PO"}
                            {extra.quantity ? ` (${extra.quantity})` : ""}
                            {extra.supplier ? ` · ${extra.supplier}` : ""}
                            {/* Its own due date when it has one. Two suppliers
                                are two lead times, and the line's single date
                                could only ever answer for one of them. */}
                            {extra.expectedDate && (
                              <span style={{ color: BRAND.amber, marginLeft: 4 }}>
                                due {fmtDay(extra.expectedDate)}
                              </span>
                            )}
                          </div>
                        ))}
                      </td>
                      {/* Theirs, beside ours. Same rules: typed once where the
                          order is placed, and read by whoever has to chase it. */}
                      <td className="mt-td">
                        {m.fromStock ? (
                          <span style={{ color: BRAND.sub }}>—</span>
                        ) : (
                          (() => {
                            const saved = String(m.ocNumber ?? "");
                            const draft = oc[key] ?? saved;
                            const changed = draft.trim() !== saved.trim();
                            const clear = () =>
                              setOc((p) => {
                                const next = { ...p };
                                delete next[key];
                                return next;
                              });
                            const save = () => {
                              if (!changed) return clear();
                              patchRow(m, { ocNumber: draft.trim() });
                              clear();
                            };
                            return (
                              <input
                                value={draft}
                                onChange={(e) => setOc((p) => ({ ...p, [key]: e.target.value }))}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") save();
                                  if (e.key === "Escape") clear();
                                }}
                                onBlur={save}
                                disabled={busy || !canEdit}
                                placeholder="OC"
                                title="The supplier's own number for this order — what they quote back when you ring"
                                aria-label={`Supplier OC for ${m.name || m.jobId}`}
                                style={{
                                  width: 90,
                                  border: `1px solid ${changed ? BRAND.amber : BRAND.line}`,
                                  borderRadius: 4,
                                  padding: "2px 6px",
                                  fontSize: 12,
                                  fontFamily: "inherit",
                                }}
                              />
                            );
                          })()
                        )}
                      </td>
                      <td className="mt-td">
                        {/* A date that's been and gone on something still
                            waiting is the whole point of the column. Marked
                            rather than left to be spotted by reading. */}
                        {(() => {
                          const overdue =
                            state !== "completed" &&
                            m.expectedDate &&
                            m.expectedDate < new Date().toISOString().slice(0, 10);
                          return (
                            /* On blur, not on change — a date input fires
                               while it is still being navigated, so arrowing
                               back a month wrote one expected date per month
                               on the way. Keyed on the saved value so a date
                               changed elsewhere still lands in the box. */
                            <input
                              key={`${m.id}-expected-${m.expectedDate || ""}`}
                              type="date"
                              defaultValue={m.expectedDate || ""}
                              onBlur={(e) => {
                                if (e.target.value !== (m.expectedDate || "")) {
                                  patchRow(m, { expectedDate: e.target.value });
                                }
                              }}
                              title={
                                overdue
                                  ? "This date has passed and it isn't in yet"
                                  : m.fromStock
                                    ? "Optional — set or update this even for stock, if there's any uncertainty on timing"
                                    : undefined
                              }
                              style={{
                                border: `1px solid ${overdue ? BRAND.red : BRAND.line}`,
                                color: overdue ? BRAND.red : "inherit",
                                borderRadius: 4,
                                padding: "2px 6px",
                                fontSize: 12,
                                fontFamily: "inherit",
                                /* Wide enough for dd/mm/yyyy and the picker
                                   button. A date input has no width of its own
                                   to defend, so the full-width table squeezed
                                   it down to "dd/m" and the calendar button
                                   off the end — leaving a column you could
                                   read but not set. */
                                width: 138,
                                minWidth: 138,
                                boxSizing: "border-box",
                              }}
                            />
                          );
                        })()}
                      </td>
                      <td
                        style={{
                          ...td,
                          ...stickyEnd(pre ? "#fdf8ee" : BRAND.card),
                          textAlign: "right",
                        }}
                      >
                        {/* Correctable until it's ordered, and only until
                            then — after that the line is what a supplier was
                            asked for. Stock lines aren't being bought.

                            It stays reachable afterwards for one thing: a
                            second PO, which is written the day the second
                            order is placed and so always after this closes. */}
                        {/* The whole line, opened under it: the job behind it,
                            its dates, every stamp on the line, and what has
                            been changed since.

                            Here rather than only on the Activity page because
                            this is where the question gets asked: somebody is
                            checking off a delivery, the count doesn't match
                            what the job says, and the answer should be one
                            click from the row rather than a tab away. The
                            queue stays a queue — the row opens, the board
                            doesn't become a different screen. */}
                        {!pre && (
                          <button
                            onClick={() => openHistory(m)}
                            title="The job, the dates, and who changed this line"
                            className="mt-btn" style={{ marginRight: 6, color: BRAND.sub }}
                          >
                            Details
                          </button>
                        )}
                        {/* Nothing moves on a line that has been called off,
                            so it is not offered an edit or a second PO. The
                            route refuses both; the button would just be a
                            click that produces an error message. Put it back
                            first. */}
                        {!m.fromStock && canEdit && state !== "cancelled" && (
                          <button
                            onClick={() => setEditLine(editLine === key ? null : key)}
                            title={
                              state === "to_order"
                                ? "Put this line right — the board, the size, the count, the supplier"
                                : "Ordered — the material is fixed, but you can add another PO"
                            }
                            className="mt-btn" style={{ marginRight: 6 }}
                          >
                            {editLine === key ? "Close" : state === "to_order" ? "Edit" : "+ PO"}
                          </button>
                        )}
                        {pre ? (
                          /* A pre-order runs the same course — order it, then
                             book it in — but landing isn't just closing a line.
                             Any job that has claimed some of it off its picking
                             list gets filled first and the balance goes to
                             stock, which the handover app works out in one go.
                             So the last step is Arrived, not All in. */
                          done ? (
                            <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                              <span
                                style={{ color: BRAND.green, fontSize: 12, fontWeight: 500 }}
                                title={
                                  m.arrivedQty
                                    ? `${m.arrivedQty} arrived — split between the jobs that claimed it and stock`
                                    : "Arrived — split between the jobs that claimed it and stock"
                                }
                              >
                                ✓ Arrived
                              </span>
                              {/* The one state that had no way back. Booking a
                                  delivery in on the wrong row put it on the
                                  register and filled other people's job lines,
                                  and the only fix was to unpick it by hand. */}
                              <button
                                onClick={() => undoArrival(m)}
                                disabled={busy || !canEdit}
                                title="Booked in by mistake — takes it back off the register and reopens the order"
                                className="mt-btn" style={{ background: BRAND.red,
                                  borderColor: BRAND.red,
                                  color: "#fff",
                                  opacity: busy ? 0.6 : 1 }}
                              >
                                Undo
                              </button>
                            </span>
                          ) : state === "to_order" ? (
                            <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                              <button
                                onClick={() => patchRow(m, { state: "ordered" })}
                                disabled={busy || !canEdit}
                                title="Ordered with the supplier — same as any other line"
                                className="mt-btn" style={{ opacity: busy ? 0.6 : 1 }}
                              >
                                Ordered
                              </button>
                              {/* The same decision a job line makes with "From
                                  stock", said about a pre-order: don't buy it,
                                  we've already got it.

                                  It lives on the Pre-orders tab too, but this
                                  is where Alice is actually standing when she
                                  decides — Outstanding is the list of things
                                  to buy, and the moment to say "not this one"
                                  is while looking at it, not a tab away.

                                  Only "Already in stock" is mirrored here.
                                  Move to stock, Cancel and Delete are about
                                  tidying up a record rather than settling
                                  today's buying, and they stay on the tab that
                                  is for the records. */}
                              <button
                                onClick={() => preOrderAlreadyInStock(m.id)}
                                disabled={busy || !canEdit}
                                title="It's on the racks already — close this without ordering. Nothing is added to the register; the sheets are already on it."
                                className="mt-btn" style={{ color: BRAND.green, opacity: busy ? 0.6 : 1 }}
                              >
                                Already in stock
                              </button>
                            </span>
                          ) : (
                            <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                              {(() => {
                                const draft = received[key] ?? "";
                                // What's still owed, so the box defaults to the
                                // rest of a part-delivered order rather than to
                                // the whole of it a second time.
                                const owed = orderQty(m) - countOf(m.receivedQty);
                                return (
                                  <>
                                    <input
                                      type="number"
                                      min="0"
                                      placeholder={String(owed > 0 ? owed : m.quantity ?? "")}
                                      value={draft}
                                      onChange={(e) =>
                                        setReceived((r) => ({ ...r, [key]: e.target.value }))
                                      }
                                      disabled={busy || !canEdit}
                                      title="How many turned up. Leave it blank if the lot came."
                                      aria-label={`Arrived of ${m.quantity} for ${m.name}`}
                                      style={{
                                        width: 54,
                                        border: `1px solid ${draft ? BRAND.amber : BRAND.line}`,
                                        borderRadius: 4,
                                        padding: "2px 6px",
                                        fontSize: 12,
                                        fontFamily: "inherit",
                                      }}
                                    />
                                    <span className="mt-hint">
                                      of {m.quantity || "—"}
                                    </span>
                                    <button
                                      onClick={() => {
                                        preOrderArrived(m, draft);
                                        setReceived((r) => {
                                          const next = { ...r };
                                          delete next[key];
                                          return next;
                                        });
                                      }}
                                      disabled={busy || !canEdit}
                                      title="It's here — fills any job that claimed it, the rest goes to stock"
                                      className="mt-btn" style={{ background: BRAND.green,
                                        borderColor: BRAND.green,
                                        color: "#fff",
                                        opacity: busy ? 0.6 : 1 }}
                                    >
                                      Arrived
                                    </button>
                                  </>
                                );
                              })()}
                              <button
                                onClick={() => patchRow(m, { state: "to_order" })}
                                disabled={busy || !canEdit}
                                className="mt-btn" style={{ background: BRAND.red,
                                  borderColor: BRAND.red,
                                  color: "#fff",
                                  opacity: busy ? 0.6 : 1 }}
                                title="Back to to-order"
                              >
                                Undo
                              </button>
                            </span>
                          )
                        ) : m.fromStock ? (
                          done ? (
                            <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                              <span
                                style={{ color: BRAND.green, fontSize: 12, fontWeight: 500 }}
                                title={m.completedBy ? `Stock confirmed by ${m.completedBy}` : "Stock confirmed"}
                              >
                                ✓ In stock
                              </span>
                              <button
                                onClick={() => setLine(m.jobId, m.id, { state: "to_order" })}
                                disabled={busy}
                                className="mt-btn" style={{ background: BRAND.red,
                                  borderColor: BRAND.red,
                                  color: "#fff",
                                  opacity: busy ? 0.6 : 1 }}
                              >
                                Undo
                              </button>
                            </span>
                          ) : (
                            <span
                              style={{ display: "inline-flex", gap: 6, alignItems: "center" }}
                            >
                              {/* What the register makes of the claim, before
                                  anybody has walked over.

                                  Mitch gets this beside his picking list and
                                  Alice got nothing, which was the wrong way
                                  round: he ticks a line weeks out, she is
                                  deciding today whether to buy. A line that
                                  reads short here is one where the sheets are
                                  on no rack the register knows about, so
                                  confirming it promises Duncan material that
                                  may not exist.

                                  Said quietly when it adds up, because the
                                  reassuring case is most of them and a board
                                  shouting on every row stops being read. */}
                              {(() => {
                                const rack = rackFor(m);
                                if (!rack || m.rackCheckedAt) return null;
                                return (
                                  <span
                                    style={{
                                      fontSize: 11,
                                      fontWeight: rack.short ? 600 : 400,
                                      color: rack.short ? BRAND.red : BRAND.sub,
                                      whiteSpace: "nowrap",
                                    }}
                                    title={
                                      rack.short
                                        ? `This line wants ${rack.wanted}. The register can account for ${rack.canGive} of them${
                                            rack.rows === 0
                                              ? " — it has no record of this material at all."
                                              : ", once the other jobs' claims are taken off."
                                          } Either it isn't on the racks, or it's there under another name. Worth a look before you confirm it.`
                                        : `The register can account for all ${rack.wanted} this line wants — ${rack.canGive} on the racks once the other jobs' claims are taken off.`
                                    }
                                  >
                                    {/* Deliberately not the word "free": the
                                        register's own free figure has THIS
                                        line's claim taken off it, and two
                                        screens showing different numbers for
                                        one word is worse than one screen
                                        saying less. */}
                                    {rack.short
                                      ? `register has ${rack.canGive}/${rack.wanted}`
                                      : "rack covers it"}
                                  </span>
                                );
                              })()}
                              {/* What the warehouse found when they went and
                                  looked. A short rack or a bare one is the
                                  thing she has to act on, and without this it
                                  reached her as an ordinary unconfirmed line
                                  with no hint that anybody had been. */}
                              {m.rackCheckedAt && (() => {
                                const want = orderQty(m) || countOf(m.quantity) || 0;
                                const got = Number(m.rackFound) || 0;
                                const bare = got === 0;
                                return (
                                  <span
                                    style={{
                                      fontSize: 11,
                                      fontWeight: 600,
                                      color: bare ? BRAND.red : BRAND.amber,
                                      whiteSpace: "nowrap",
                                    }}
                                    title={`Checked${
                                      m.rackCheckedBy ? ` by ${m.rackCheckedBy}` : ""
                                    } — ${bare ? "nothing on the rack" : `${got} of ${want} there`}. ${
                                      bare ? want : want - got
                                    } to buy.`}
                                  >
                                    {bare ? "rack bare" : `only ${got}/${want}`} · buy{" "}
                                    {bare ? want : want - got}
                                  </span>
                                );
                              })()}
                              {/* The other way it can go.

                                  Somebody looks, the rack is bare or short,
                                  and she buys it instead — from that moment
                                  it's an order like any other and moves to
                                  the Ordered tab with its expected date. It
                                  used to have no way out except confirming
                                  material that wasn't there. */}
                              <button
                                onClick={() =>
                                  // Giving up the claim as well as ordering it:
                                  // the line isn't coming off a rack any more,
                                  // and everything downstream reads that one
                                  // flag — what it claims, what's on order,
                                  // which tab it sits on, and whether the
                                  // delivery books onto the register.
                                  setLine(m.jobId, m.id, { state: "ordered", fromStock: false })
                                }
                                disabled={busy}
                                title="Not on the rack after all — ordered it instead"
                                className="mt-btn" style={{ opacity: busy ? 0.6 : 1 }}
                              >
                                Ordered
                              </button>
                              <button
                                onClick={() => setLine(m.jobId, m.id, { state: "completed" })}
                                disabled={busy}
                                title={
                                  // Says what confirming commits to, which is
                                  // the question the figure beside it raises.
                                  // The sheets stay on the register until the
                                  // job is committed to a date — they are
                                  // spoken for from here, not spent.
                                  //
                                  // A custom one-off is never on the register,
                                  // so it must not claim to reserve anything:
                                  // confirming it marks the line in and that
                                  // is the whole of it.
                                  m.custom
                                    ? "We have it and it's this job's. Records the check against your name and marks the line in. A custom one-off never goes on the register, so there's nothing to reserve."
                                    : "It's on the rack and it's this job's. Records the check against your name, marks the line in, and the register keeps these sheets reserved for this job until it's scheduled."
                                }
                                className="mt-btn" style={{ background: BRAND.green,
                                  borderColor: BRAND.green,
                                  color: "#fff",
                                  opacity: busy ? 0.6 : 1 }}
                              >
                                Confirm stock
                              </button>
                            </span>
                          )
                        ) : (
                          <span style={{ display: "inline-flex", gap: 6 }}>
                            {state === "to_order" && (
                              <button
                                onClick={() => setLine(m.jobId, m.id, { state: "ordered" })}
                                disabled={busy}
                                className="mt-btn" style={{ opacity: busy ? 0.6 : 1 }}
                              >
                                Ordered
                              </button>
                            )}
                            {/* It came through as something to buy and it's
                                already on the racks.

                                Alice is the one who knows that, and until now
                                the board gave her nowhere to say it: she
                                either bought it again or rang Mitch to change
                                the handover. This claims the rack rather than
                                asserting the sheets are there — the line moves
                                to "off the rack, to confirm", somebody counts,
                                and a bare rack puts it straight back here.

                                Not offered for a line already claiming a
                                pre-order — that's a share of something bought
                                for it, a different promise. The route refuses
                                that as well.

                                Offered for a custom one-off, which it wasn't
                                until now. The old rule confused the register
                                with the building: the register has never heard
                                of a length of aluminium channel, but the
                                workshop often has one on the floor, and Alice
                                was left either buying a second or ringing
                                Mitch. Claiming it keeps it off the register
                                entirely — it just marks the line in. */}
                            {state === "to_order" && !m.preOrderId && (
                              <button
                                onClick={() => setLine(m.jobId, m.id, { fromStock: true })}
                                disabled={busy}
                                title={
                                  m.custom
                                    ? "We already have this one — claim it instead of buying it. Someone still confirms it's there, and nothing goes on the register."
                                    : "It's already on the racks — claim it off stock instead of buying it. Someone still confirms it's there."
                                }
                                className="mt-btn" style={{ opacity: busy ? 0.6 : 1 }}
                              >
                                From stock
                              </button>
                            )}
                            {(state === "ordered" || state === "part_received") && (
                              <>
                                {/* What's landed so far. A big order rarely
                                    arrives at once, and a line that can only be
                                    ordered or delivered can't say 200 of 300 —
                                    which is the thing Duncan needs to know. */}
                                {(() => {
                                  const stored = String(m.receivedQty ?? "");
                                  const draft = received[key] ?? stored;
                                  const changed = draft.trim() !== stored.trim();
                                  const save = () => {
                                    if (!changed) return;
                                    setLine(m.jobId, m.id, { receivedQty: draft.trim() });
                                    // Dropped so the box falls back to what
                                    // came back from the server, rather than
                                    // showing a draft that may not have saved.
                                    setReceived((r) => {
                                      const next = { ...r };
                                      delete next[key];
                                      return next;
                                    });
                                  };
                                  return (
                                    <span
                                      style={{ display: "inline-flex", gap: 4, alignItems: "center" }}
                                    >
                                      <input
                                        type="number"
                                        min="0"
                                        placeholder="0"
                                        value={draft}
                                        onChange={(e) =>
                                          setReceived((r) => ({ ...r, [key]: e.target.value }))
                                        }
                                        onKeyDown={(e) => {
                                          if (e.key === "Enter") save();
                                          if (e.key === "Escape") {
                                            setReceived((r) => {
                                              const next = { ...r };
                                              delete next[key];
                                              return next;
                                            });
                                          }
                                        }}
                                        onBlur={save}
                                        disabled={busy}
                                        title="How many have landed. Set the Expected date to when the rest is due."
                                        aria-label={`Received of ${m.quantity}`}
                                        style={{
                                          width: 54,
                                          border: `1px solid ${changed ? BRAND.amber : BRAND.line}`,
                                          borderRadius: 4,
                                          padding: "2px 6px",
                                          fontSize: 12,
                                          fontFamily: "inherit",
                                        }}
                                      />
                                      <span className="mt-hint">
                                        of {orderQty(m) || m.quantity || "—"}
                                      </span>
                                      {/* An explicit way to commit it. Relying
                                          on the blur alone meant typing a
                                          number and navigating away lost it,
                                          with nothing on screen to say so. */}
                                      {changed && (
                                        <button
                                          onClick={save}
                                          disabled={busy}
                                          className="mt-btn" style={{ background: BRAND.amber,
                                            borderColor: BRAND.amber,
                                            color: "#fff",
                                            opacity: busy ? 0.6 : 1 }}
                                        >
                                          Save
                                        </button>
                                      )}
                                    </span>
                                  );
                                })()}
                                <button
                                  onClick={() => setLine(m.jobId, m.id, { state: "completed" })}
                                  disabled={busy}
                                  className="mt-btn" style={{ background: BRAND.green,
                                    borderColor: BRAND.green,
                                    color: "#fff",
                                    opacity: busy ? 0.6 : 1 }}
                                  title="All in — closes the line whatever the count says"
                                >
                                  All in
                                </button>
                                <button
                                  onClick={() => setLine(m.jobId, m.id, { state: "to_order", receivedQty: "" })}
                                  disabled={busy}
                                  className="mt-btn" style={{ background: BRAND.red,
                                    borderColor: BRAND.red,
                                    color: "#fff",
                                    opacity: busy ? 0.6 : 1 }}
                                  title="Back to to-order"
                                >
                                  Undo
                                </button>
                              </>
                            )}
                            {done && (
                              <>
                                <span
                                  style={{ color: BRAND.green, fontSize: 12, fontWeight: 500 }}
                                  title={m.completedBy ? `Delivered — confirmed by ${m.completedBy}` : "Delivered"}
                                >
                                  ✓ Delivered
                                </span>
                                <button
                                  onClick={() => setLine(m.jobId, m.id, { state: "ordered" })}
                                  disabled={busy}
                                  className="mt-btn" style={{ background: BRAND.red,
                                    borderColor: BRAND.red,
                                    color: "#fff",
                                    opacity: busy ? 0.6 : 1 }}
                                >
                                  Undo
                                </button>
                              </>
                            )}
                            {/* Called off, and the way back.

                                A quiet link rather than a button, and last,
                                because it is the rare one — it sits beside
                                four things Alice does every day and should
                                not compete with them for a glance.

                                Not offered on a delivered line: the material
                                is in the building and on the register, and
                                the honest action there is a stock movement.
                                The route refuses it as well. */}
                            {state === "cancelled" ? (
                              <button
                                onClick={() => cancelLine(m.jobId, m.id, false)}
                                disabled={busy}
                                title={
                                  m.cancelledReason
                                    ? `Cancelled: ${m.cancelledReason}`
                                    : "Put it back on Alice's list"
                                }
                                className="mt-btn" style={{ opacity: busy ? 0.6 : 1 }}
                              >
                                Put back
                              </button>
                            ) : (
                              !done &&
                              cancelling[key] === undefined && (
                                <button
                                  onClick={() =>
                                    setCancelling((c) => ({ ...c, [key]: "" }))
                                  }
                                  disabled={busy}
                                  title="Not wanted any more. Keeps the purchase order and the history, and takes it off this list."
                                  style={{
                                    border: "none",
                                    background: "none",
                                    color: BRAND.sub,
                                    fontSize: 12,
                                    fontFamily: "inherit",
                                    textDecoration: "underline",
                                    cursor: "pointer",
                                    padding: 0,
                                    opacity: busy ? 0.6 : 1,
                                  }}
                                >
                                  Cancel
                                </button>
                              )
                            )}
                          </span>
                        )}
                        {/* Why — asked on the row, before anything happens.

                            Required, and the Cancel button stays disabled
                            until there is something in it: a line vanishing
                            off Alice's board with no explanation is the thing
                            this exists to prevent. Somebody still has to ring
                            the supplier, and "the job changed" and "we ordered
                            it twice" are two different phone calls. */}
                        {cancelling[key] !== undefined && (
                          <div
                            style={{
                              display: "flex",
                              gap: 6,
                              alignItems: "center",
                              flexWrap: "wrap",
                              marginTop: 4,
                            }}
                          >
                            <input
                              value={cancelling[key]}
                              autoFocus
                              placeholder="Why is it not wanted?"
                              onChange={(e) =>
                                setCancelling((c) => ({ ...c, [key]: e.target.value }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && cancelling[key].trim()) {
                                  cancelLine(m.jobId, m.id, true, cancelling[key]);
                                }
                                if (e.key === "Escape") {
                                  setCancelling((c) => {
                                    const next = { ...c };
                                    delete next[key];
                                    return next;
                                  });
                                }
                              }}
                              style={{
                                flex: "1 1 220px",
                                minWidth: 160,
                                border: `1px solid ${BRAND.line}`,
                                borderRadius: 5,
                                padding: "3px 7px",
                                fontSize: 12,
                                fontFamily: "inherit",
                              }}
                            />
                            <button
                              onClick={() => cancelLine(m.jobId, m.id, true, cancelling[key])}
                              disabled={busy || !cancelling[key].trim()}
                              title={
                                cancelling[key].trim()
                                  ? "Nothing is deleted — it keeps its purchase order and its history, and comes off this list."
                                  : "Say why first"
                              }
                              className="mt-btn"
                              style={{
                                background: BRAND.red,
                                borderColor: BRAND.red,
                                color: "#fff",
                                opacity: busy || !cancelling[key].trim() ? 0.6 : 1,
                              }}
                            >
                              Cancel it
                            </button>
                            <button
                              onClick={() =>
                                setCancelling((c) => {
                                  const next = { ...c };
                                  delete next[key];
                                  return next;
                                })
                              }
                              disabled={busy}
                              className="mt-btn"
                              style={{ opacity: busy ? 0.6 : 1 }}
                            >
                              Leave it
                            </button>
                          </div>
                        )}
                        {/* Why it was called off, against the line rather
                            than buried in the handover's history. Whoever
                            looks at this tab is usually asking exactly
                            that. */}
                        {state === "cancelled" && (
                          <div style={{ fontSize: 11, color: BRAND.amber, marginTop: 2 }}>
                            cancelled{m.cancelledAt ? ` ${fmtDay(m.cancelledAt)}` : ""}
                            {m.cancelledBy ? ` · ${m.cancelledBy.split("@")[0]}` : ""}
                            {m.cancelledReason ? ` · ${m.cancelledReason}` : ""}
                          </div>
                        )}
                        {/* Who put it on order and when. It was in the record
                            all along; nobody could see it without opening the
                            handover. */}
                        {m.orderedAt && state !== "to_order" && (
                          <div style={{ fontSize: 11, color: BRAND.sub, marginTop: 2 }}>
                            ordered {fmtDay(m.orderedAt)}
                            {m.orderedBy ? ` · ${m.orderedBy.split("@")[0]}` : ""}
                            {/* And when it actually turned up, which is the
                                other half of every lead time question. */}
                            {done && m.completedAt && (
                              <>
                                {" → in "}
                                {fmtDay(m.completedAt)}
                                {leadDays(m) !== null && (
                                  <strong style={{ color: BRAND.ink }}>
                                    {" "}
                                    · {leadDays(m)} {leadDays(m) === 1 ? "day" : "days"}
                                  </strong>
                                )}
                              </>
                            )}
                          </div>
                        )}
                        {/* Booked in before anyone marked it ordered — no lead
                            to work out, but the arrival is still worth saying. */}
                        {done && !m.orderedAt && m.completedAt && (
                          <div style={{ fontSize: 11, color: BRAND.sub, marginTop: 2 }}>
                            in {fmtDay(m.completedAt)}
                            {m.completedBy ? ` · ${m.completedBy.split("@")[0]}` : ""}
                          </div>
                        )}
                      </td>
                    </tr>
                    {history?.key === `${m.jobId}:${m.id}` && (
                      <tr>
                        <td colSpan={11} className="mt-td" style={{ background: "#faf9f6", whiteSpace: "normal" }}>
                          <LineHistory
                            brand={BRAND}
                            state={history}
                            onClose={() => setHistory(null)}
                          />
                        </td>
                      </tr>
                    )}
                    {editLine === key && (
                      <tr>
                        <td colSpan={11} className="mt-td" style={{ background: "#faf9f6", whiteSpace: "normal" }}>
                          <LineEditor
                            brand={BRAND}
                            line={{ ...m, ...halves(m) }}
                            /* Once it's ordered the material is what a
                               supplier was asked for, and the server refuses
                               to change it. Saying so here stops her typing
                               into a box that will be rejected. */
                            locked={effectiveState(m) !== "to_order"}
                            saving={lineSaving}
                            onCancel={() => setEditLine(null)}
                            onSave={(patch) => saveLine(m, patch)}
                          />
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </main>
  );
}
