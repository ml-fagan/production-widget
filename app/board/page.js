"use client";

import { useCallback, useEffect, useMemo, useState, Fragment } from "react";
import { onAuthStateChanged } from "firebase/auth";
import Tabs from "../Tabs.js";
import SubTabs from "../SubTabs.js";
import SignIn from "../SignIn.js";
import { auth, firebaseConfigured } from "../../lib/firebaseClient.js";
import { confirmAndDeleteJob, deleteLinkStyle } from "../deleteJob.js";
import { useCapabilities } from "../../lib/useCapabilities.js";
import { PAGE_WIDTH, HEADER_HEIGHT, HEADER_GAP } from "../../lib/layout.js";
import { refreshLoop } from "../../lib/refresh.js";
import Closedowns from "./Closedowns.js";
import {
  PROCESS_COLUMNS,
  CELL_COLOURS,
  NEXT_STATE,
  cellState,
  approvalFor,
  boardLeadFor,
  computedLead,
  editKey,
  leadShade,
  onStream,
  scheduleFieldFor,
} from "../../lib/board.js";

/**
 * The schedule board — Production Schedule 2026 Current.xlsx as a live table.
 *
 * A job appears here the moment Mitch hands it over, with the job number,
 * project, product and material already filled in and the process cells shaded
 * for the route he assigned. Duncan sets the dates and clicks cells as work
 * moves; nothing is typed twice.
 *
 * Materials is the exception: it mirrors Alice's ordering, amber once ordered
 * and green once it's arrived, so it isn't clickable here.
 *
 * This runs alongside Jordan's spreadsheet for now. The feed's main table still
 * reads the Excel, so nothing downstream changes until you decide to switch.
 */

const BRAND = {
  bg: "#f5f3ef",
  card: "#ffffff",
  ink: "#1c1b19",
  sub: "#6b6862",
  line: "#e5e1d8",
  green: "#408152",
  blue: "#004CFB",
  red: "#a3312c",
};

/**
 * Waste read at a glance. The bands are deliberately wide — this is a figure
 * to notice across a lot of jobs, not a target to hit on any one of them, and
 * a nest with awkward panel sizes will sit high however well it was run.
 *
 * Negative isn't a good result but a disagreement: more was charged and handed
 * back than was bought for the job, so it reads as a problem.
 */
function wasteColour(percent) {
  if (percent < 0) return BRAND.red;
  if (percent <= 15) return BRAND.green;
  if (percent <= 25) return "#a86b12";
  return BRAND.red;
}

const REFRESH_MS = 15 * 60 * 1000;
const HANDOVER_APP = "https://decorhandover.lyphex.com";

/**
 * Whether dating a job warns that its material is short on the rack.
 *
 * OFF since 26 November 2026, at Mitch's request. The warning is working
 * exactly as designed and that is the problem: material confirmations are
 * running behind, so almost every job Duncan dates is short on the register
 * and he was answering the same dialog all day. A warning that fires on
 * nearly everything stops being read, and the one that matters goes with
 * the rest.
 *
 * Nothing is hidden by this. The MATERIALS cell on every row still says
 * where the job's material has got to — "5 of 7 out", "material in" — so
 * Duncan can see the state of it whenever he wants to; he is just not
 * stopped and asked about it on the way past.
 *
 * TO TURN IT BACK ON: set this to true. Nothing else changed. The route
 * still works the shortfalls out and still sends them down, and the
 * acknowledgement it records still has an author and a time — which is why
 * the flag skips the asking rather than auto-answering it. Recording that
 * Duncan saw a warning he was never shown would be worse than not asking.
 */
const WARN_ON_SHORT_MATERIAL = false;

/** "16 Sep" — a date read at a glance rather than one being typed into. */
function fmtDay(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "short" });
}

/**
 * The day a job is actually going out.
 *
 * Mick, 16 December: "if he changes the 'actual' date, it would superseed
 * the commited and shold jump up the list of whats going out soonest.
 * commited is whats told to the client, teh actual is whats happening."
 *
 * Two columns, two different facts. Committed is the promise — it is what
 * the client was told and what the lead time and the late warnings are
 * measured against, so it does not move when the floor does. Actual is
 * Duncan's revised finish date: what is happening.
 *
 * This board is ordered by what is happening. It said "soonest out first"
 * and sorted on the promise, so 19730-2 — committed 7 January, actual
 * 17 December — sat below two jobs going out after it, on the board whose
 * whole job is to say what is next.
 *
 * The same precedence the critical path already uses. Not `completedAt`:
 * a job that has gone has left this board entirely.
 */
const outDate = (h) => h?.schedule?.actualDate || h?.schedule?.committedDate || "";

export default function BoardPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  // FC runs as a separate schedule, the way the spreadsheet keeps it in its
  // own block. Same columns, different list.
  const [stream, setStream] = useState("standard");
  const [user, setUser] = useState(null);
  // The schedule is the one board a viewer may work; deleting a record isn't.
  const caps = useCapabilities(user);
  // Edits applied locally the moment they're made, so typing doesn't wait on a
  // round trip. Replaced by the stored schedule once the write comes back.
  const [edits, setEdits] = useState({});
  // Leftover-stock panel: which job it's open for, and whether we're still
  // asking or already showing the per-material quantity form.
  const [leftoverOpen, setLeftoverOpen] = useState(null);
  const [leftoverStep, setLeftoverStep] = useState("ask");
  const [leftoverSaving, setLeftoverSaving] = useState(false);
  const [stockEntries, setStockEntries] = useState([]);
  // Mark-complete: which job's inline confirm row is open, and whether the
  // request is in flight.
  // Which job's material list is open. One at a time: it's a look-up, not
  // something to leave spread across the board.
  const [materialsOpen, setMaterialsOpen] = useState(null);
  // Which job's note is open for writing, and which job's approval date has
  // been clicked to reveal its picker. Both are one-at-a-time for the same
  // reason as the material list: they're a detour, not a column.
  const [commentOpen, setCommentOpen] = useState(null);
  const [approvalOpen, setApprovalOpen] = useState(null);
  const [completeOpen, setCompleteOpen] = useState(null);
  const [completing, setCompleting] = useState(false);

  useEffect(() => {
    if (!firebaseConfigured()) return;
    return onAuthStateChanged(auth(), setUser);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/handovers", { cache: "no-store" });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Failed to load handovers");
      setData(json);
      setError(null);
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setLoading(false);
    }
  }, []);

  // Stock assigned to a job shows up on its row so the floor knows to pull
  // it off the shelf instead of waiting on a delivery.
  const loadStock = useCallback(async () => {
    try {
      const res = await fetch("/api/material-stock", { cache: "no-store" });
      const json = await res.json();
      if (json.ok) setStockEntries(json.entries || []);
    } catch {
      // Leaves the board working off the schedule alone.
    }
  }, []);

  useEffect(() => {
    load();
    loadStock();
    return refreshLoop(() => {
      load();
      loadStock();
    }, REFRESH_MS);
  }, [load, loadStock]);

  /**
   * What the register holds of a material, by name and size.
   *
   * A line ticked "In stock" is a promise that the sheets are on a rack: Alice
   * orders nothing and the job is scheduled as if the material is there. When
   * the register disagrees — because the stock was never entered, or went on a
   * card under another name — the first anybody hears of it is the morning the
   * job is cut. The ledger is right here, so it may as well say so.
   */
  const stockBalance = useCallback(
    (m) => {
      const num = (v) => {
        const found = String(v ?? "").match(/-?\d+(?:\.\d+)?/);
        return found ? Number(found[0]) : "";
      };
      const size = (e) => [num(e.length), num(e.width), num(e.thickness)].join("|");
      const name = String(m.name || "").trim().toLowerCase();
      return stockEntries
        .filter(
          (e) => String(e.name || "").trim().toLowerCase() === name && size(e) === size(m)
        )
        .reduce((sum, e) => sum + (Number(e.quantity) || 0), 0);
    },
    [stockEntries]
  );

  // Only "used" entries (negative) assigned to this exact job — a leftover
  // logged *from* this job is the opposite direction and isn't "fetch this".
  const stockForJob = useCallback(
    (jobId) => {
      const used = stockEntries.filter((e) => e.jobId === jobId && Number(e.quantity) < 0);
      const map = new Map();
      for (const e of used) {
        const key = [e.name, e.length, e.width, e.thickness].join("|");
        const size = [e.length, e.width, e.thickness].filter(Boolean).join("×");
        const bucket = map.get(key) || { name: e.name, size, qty: 0 };
        bucket.qty += Math.abs(Number(e.quantity) || 0);
        map.set(key, bucket);
      }
      return [...map.values()];
    },
    [stockEntries]
  );

  /**
   * One row per job PER BOARD.
   *
   * A job used to belong to one board or the other, because `fibreCement` was
   * a two-way switch. It isn't any more: a handover with Versilux screens and
   * MDF slat on it runs on both lines, and each line has its own dates —
   * they finish on different days, which is the whole reason the schedule was
   * ever split in two.
   *
   * So a row is a job AND a board, and it carries that board's schedule.
   * Local edits are keyed the same way, or dating the MDF half would move the
   * fibre cement half under Duncan's hands.
   */
  const rowsFor = useCallback(
    (which) => {
      const jobs = [...(data?.awaiting ?? []), ...(data?.scheduled ?? [])];

      /**
       * A job that goes out in more than one load is more than one row.
       *
       * Duncan could not fit it on one truck, so the handover was split — see
       * the Split despatch button in the handover app — and each load needs
       * its own date, its own process cells and its own despatch. They are
       * numbered 21398-1-1 and 21398-1-2, and the job itself does not appear:
       * dating it as a whole would be dating a truck that does not exist.
       *
       * The material behind them is not split and never is. One picking list,
       * one order, one set of purchase orders — which is why a load carries
       * no material of its own here.
       */
      const all = jobs.flatMap((h) =>
        (h.despatch ?? []).length
          ? h.despatch.map((part, i) => ({
              ...h,
              jobId: part.jobId,
              partOf: h.jobId,
              partId: part.id,
              /**
               * Which load of how many, so the row can say so.
               *
               * Without it 21516-6-1 reads as a job whose number happens to
               * end in -1, and the thing Duncan most needs to know about it
               * — that there is another truck, and the client's job is not
               * finished when this one goes — is nowhere on the board.
               */
              partOrder: i + 1,
              partTotal: h.despatch.length,
              /** The load's own number, for the ticket link. */
              partSuffix: part.suffix,
              /** More on this truck than was ordered — see the split panel. */
              partShortfall: part.shortfall ?? null,
              // The load's own dates, in the same shape a job carries them.
              schedule: part.schedule,
              fcSchedule: part.fcSchedule,
              /**
               * And its own steps.
               *
               * Two loads of one job are usually different products going
               * through different machines — DecorZen Solid on one truck and
               * DecorZen Micro on the next — so showing the job's whole list
               * against both told Duncan nothing about either.
               */
              processes: part.processes ?? h.processes,
              // What is on this truck, rather than what the job sells.
              product:
                (part.invoiceLines ?? [])
                  .map((l) => [l.code, l.name].filter(Boolean).join(" "))
                  .join(", ") || h.product,
              /**
               * The same thing as a list, so the cell can show all of it.
               *
               * A load of five products joined into one line was cut off at
               * the column width — 21027-1-3 read "CFC4 DecorLux - Solid,
               * CFC5a …" and the other four were only in the tooltip. The
               * products are what the row is ABOUT, so they get their own
               * lines rather than an ellipsis.
               *
               * Products only, which is what this column has always meant: a
               * job's own Product cell is its products, and a load's lines
               * are products AND the materials and accessories billed beside
               * them. Listing all of those put eight rows of screws and
               * backing strip in the cell for 21027-1-4 and made one row
               * three hundred pixels tall. The full list, quantities and all,
               * is a click away on `load`.
               */
              productLines: (part.invoiceLines ?? [])
                .filter((l) => l.source === "product")
                .map((l) => [l.code, l.name].filter(Boolean).join(" "))
                .filter(Boolean),
            }))
          : [h]
      );

      return all
        .filter((h) => onStream(h, which))
        .map((h) => ({
          ...h,
          stream: which,
          schedule: {
            // Which field holds this line's dates depends on whether the job
            // runs on one line or two — see scheduleFieldFor.
            ...(h[scheduleFieldFor(h, which)] || {}),
            ...(edits[editKey(h.jobId, which)] || {}),
          },
          // So the row can say the other half exists, and is somewhere else.
          onBothLines: onStream(h, "standard") && onStream(h, "fc"),
        }));
    },
    [data, edits]
  );

  const mergedRows = useMemo(() => rowsFor(stream), [rowsFor, stream]);

  /**
   * The days the factory is shut, as the leads on this board are measured.
   *
   * Comes down with the jobs. Empty until the first load, and empty is the
   * honest answer for a year nobody has filled in — the lead is then the plain
   * span it has always been.
   */
  const closedowns = useMemo(() => data?.closedowns ?? [], [data]);

  const rows = useMemo(() => {
    const inStream = mergedRows.filter((h) => !h.schedule?.completedAt);
    const q = query.trim().toLowerCase();
    const matching = q
      ? inStream.filter((h) =>
          [h.jobId, h.partOf, h.project, h.client, h.product]
            .filter(Boolean)
            .join(" ")
            .toLowerCase()
            .includes(q)
        )
      : inStream;
    // Soonest out first, like the spreadsheet. Jobs with no date yet collect at
    // the bottom — they can't be ordered against dated work, and they're the
    // ones the count at the top of the page is pointing at.
    return matching.sort((a, b) => {
      const x = outDate(a);
      const y = outDate(b);
      if (!x && !y) return a.jobId.localeCompare(b.jobId);
      if (!x) return 1;
      if (!y) return -1;
      return x.localeCompare(y);
    });
  }, [mergedRows, query]);

  /**
   * Finished jobs, newest first — kept as a stamp (who, when) rather than
   * deleted, once they've dropped off the active board above.
   *
   * This board's own, now that a row is a job and a board. A job whose MDF
   * half went out on Tuesday reads as finished here and is still live on the
   * fibre cement board, which is the truth about it.
   */
  const completedRows = useMemo(
    () =>
      mergedRows
        .filter((h) => h.schedule?.completedAt)
        .sort((a, b) => (b.schedule.completedAt || "").localeCompare(a.schedule.completedAt || "")),
    [mergedRows]
  );

  /*
    Jobs with no date at all, which is what the count at the top points at
    and what the sort collects at the bottom. Through `outDate`, so a job
    Duncan has given an actual to but not a commitment is not called
    undated on the board that just put it in order.
  */
  const undated = rows.filter((r) => !outDate(r)).length;
  // Each board counts what is live on IT. A job on both is counted on both,
  // because it is two things to build.
  const streamCounts = {
    standard: rowsFor("standard").filter((h) => !h.schedule?.completedAt).length,
    fc: rowsFor("fc").filter((h) => !h.schedule?.completedAt).length,
  };

  const save = useCallback(
    async (row, patch) => {
      /**
       * The row may be one load of a split job.
       *
       * Its `jobId` is 21398-1-2, which is what Duncan reads and what keys
       * the optimistic edit — but the record behind it is the handover, and
       * the write has to name both. See lib/despatchSplit.
       */
      const jobId = row.partOf || row.jobId;
      const partId = row.partId || "";
      const stream = row.stream || "standard";
      // Checked before the optimistic update, not after: showing a cell as
      // changed and then refusing to save it is worse than not moving at all.
      const current = firebaseConfigured() ? auth().currentUser : null;
      if (!current) {
        setActionError("Sign in to edit the schedule — changes are recorded against your name.");
        return;
      }
      // The floor clicks jobs forward; the dates, priority and comment are
      // Duncan's. Same endpoint, so the patch decides which is which.
      const onlySteps = Object.keys(patch).every((k) => k === "processState");
      if (!(onlySteps ? caps.processSteps : caps.schedule)) {
        setActionError(
          onlySteps
            ? "You can see the schedule, but not change it."
            : "Only a manager sets the dates — you can still click a job forward."
        );
        return;
      }
      const key = editKey(row.jobId, stream);
      setEdits((e) => ({ ...e, [key]: { ...(e[key] || {}), ...patch } }));
      setActionError(null);
      try {
        const idToken = await current.getIdToken();
        const res = await fetch("/api/schedule-edit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobId, partId, stream, patch, idToken }),
        });
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || "Update failed");

        /**
         * The date is saved. The rack may not agree with it.
         *
         * Committing a job no longer takes its stock off the register — that
         * happens when the job completes and the sheets are actually cut — so
         * this is the moment to say the material isn't there. Told, not
         * stopped: scheduling ahead of a delivery is normal, and a block would
         * only be worked around. Saying yes records who knew.
         *
         * Off since 26 November 2026 — see WARN_ON_SHORT_MATERIAL.
         */
        if (WARN_ON_SHORT_MATERIAL && json.shortfalls?.length) {
          const lines = json.shortfalls
            .map((s) => `  ${s.name} — wants ${s.wanted}, register has ${s.onRegister}, ${s.short} short`)
            .join("\n");
          const go = window.confirm(
            `${jobId} is short on the rack:\n\n${lines}\n\n` +
              `The date is saved either way. Record that you've seen this and are going ahead?`
          );
          if (go) {
            await fetch("/api/schedule-edit", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ jobId, partId, stream, patch, idToken, acknowledgeShortfall: true }),
            });
          }
          setActionError(
            `${jobId}: ${json.shortfalls.length} material${json.shortfalls.length === 1 ? "" : "s"} short on the rack. ` +
              `The date is set; the shortfall shows again when the job completes.`
          );
        }
      } catch (e) {
        setActionError(`Couldn't save ${jobId}. ${String(e.message || e)}`);
      }
    },
    [caps.schedule, caps.processSteps]
  );

  const cycleCell = (row, column) => {
    const state = cellState(row, column);
    if (state === "none" || column.toLowerCase() === "materials") return;
    const next = NEXT_STATE[state] || "todo";
    save(row, {
      processState: { ...(row.schedule?.processState || {}), [column]: next },
    });
  };

  // Logs whatever's left over from a job's own picking list — Alice sees it
  // on Material stock from here on, free to use on a different job.
  const submitLeftover = useCallback(async (row, lines) => {
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in to log leftover stock — it's recorded against your name.");
      return;
    }
    const entries = lines
      .filter((l) => Number(l.quantity) > 0)
      .map((l) => ({
        name: l.name,
        length: l.length,
        width: l.width,
        thickness: l.thickness,
        quantity: Number(l.quantity),
        jobId: row.jobId,
        project: row.project || row.client || "",
        source: "leftover",
      }));
    if (entries.length === 0) {
      setLeftoverOpen(null);
      return;
    }
    setLeftoverSaving(true);
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch("/api/material-stock/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries, idToken }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Save failed");
      setLeftoverOpen(null);
    } catch (e) {
      setActionError(`Couldn't log leftover stock for ${row.jobId}. ${String(e.message || e)}`);
    } finally {
      setLeftoverSaving(false);
    }
  }, []);

  // Drops a job off the board and the production schedule's active list,
  // stamping who and when rather than deleting anything.
  const completeJob = useCallback(async (row) => {
    // One load of a split job, or the whole job. The record is the handover
    // either way — see the note on `save`.
    const jobId = row.partOf || row.jobId;
    const partId = row.partId || "";
    const stream = row.stream || "standard";
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in to mark a job complete — it's recorded against your name.");
      return;
    }
    setCompleting(true);
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch("/api/handovers/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId, partId, stream, completed: true, idToken }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Update failed");
      const key = editKey(row.jobId, stream);
      setEdits((e) => ({
        ...e,
        [key]: { ...(e[key] || {}), completedAt: json.schedule.completedAt, completedBy: json.schedule.completedBy },
      }));
      setCompleteOpen(null);
    } catch (e) {
      setActionError(`Couldn't mark ${jobId} complete. ${String(e.message || e)}`);
    } finally {
      setCompleting(false);
    }
  }, []);

  // Undoes a mark-complete — a mis-click shouldn't need a trip to Firestore.
  const reopenJob = useCallback(async (row) => {
    const jobId = row.partOf || row.jobId;
    const partId = row.partId || "";
    const stream = row.stream || "standard";
    const current = firebaseConfigured() ? auth().currentUser : null;
    if (!current) {
      setActionError("Sign in to reopen a job — it's recorded against your name.");
      return;
    }
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch("/api/handovers/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId, partId, stream, completed: false, idToken }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Update failed");
      const key = editKey(row.jobId, stream);
      setEdits((e) => ({ ...e, [key]: { ...(e[key] || {}), completedAt: null, completedBy: "" } }));
    } catch (e) {
      setActionError(`Couldn't reopen ${jobId}. ${String(e.message || e)}`);
    }
  }, []);

  const deleteJob = useCallback(async (row) => {
    const result = await confirmAndDeleteJob(row);
    if (result.cancelled) return;
    if (result.error) {
      setActionError(result.error);
      return;
    }
    setActionError(null);
    // Drop it locally rather than waiting for the next refresh.
    setData((d) =>
      d
        ? {
            ...d,
            awaiting: (d.awaiting || []).filter((h) => h.jobId !== row.jobId),
            scheduled: (d.scheduled || []).filter((h) => h.jobId !== row.jobId),
          }
        : d
    );
  }, []);

  const th = {
    fontWeight: 600,
    fontSize: 11,
    textAlign: "left",
    padding: "6px 6px",
    borderBottom: `1px solid ${BRAND.line}`,
    whiteSpace: "nowrap",
    verticalAlign: "bottom",
  };
  const td = {
    padding: "3px 6px",
    borderBottom: `1px solid ${BRAND.line}`,
    fontSize: 12,
    whiteSpace: "nowrap",
  };
  const input = {
    border: `1px solid ${BRAND.line}`,
    borderRadius: 6,
    padding: "3px 6px",
    fontSize: 12,
    fontFamily: "inherit",
    background: BRAND.card,
  };
  // The first two columns stay put while the rest scrolls sideways. Twenty
  // columns will never fit a screen at once; what actually hurt was scrolling
  // out to the process steps and no longer knowing which row you were on.
  const JOB_W = 150;
  const PROJECT_W = 160;
  const stickyJob = {
    position: "sticky",
    left: 0,
    background: BRAND.card,
    zIndex: 2,
    width: JOB_W,
    minWidth: JOB_W,
  };
  const stickyProject = {
    position: "sticky",
    left: JOB_W,
    background: BRAND.card,
    zIndex: 2,
    width: PROJECT_W,
    minWidth: PROJECT_W,
    // A hairline where the frozen part ends, so it reads as an edge rather
    // than as text sliding under text.
    boxShadow: `1px 0 0 ${BRAND.line}`,
  };
  /**
   * The other edge. Twenty-one columns don't fit a screen, and the two that
   * scrolled out of reach were the job number — already pinned — and the
   * buttons at the far end, which is the column you actually click in.
   *
   * Unpinned for print, where there is no scrollport and a sticky cell only
   * lands on top of something else. The `sticky-end` class is what the print
   * block overrides.
   */
  const stickyEnd = {
    position: "sticky",
    right: 0,
    background: BRAND.card,
    zIndex: 2,
    boxShadow: `-1px 0 0 ${BRAND.line}, -7px 0 7px -7px rgba(0,0,0,0.14)`,
  };
  const totalCols = 11 + PROCESS_COLUMNS.length;

  return (
    <main
      style={{
        fontFamily: "Inter, system-ui, sans-serif",
        background: BRAND.bg,
        color: BRAND.ink,
        minHeight: "100vh",
        padding: 24,
        boxSizing: "border-box",
      }}
    >
      <style>{`
        @media print {
          @page { size: landscape; margin: 8mm; }
          .no-print { display: none !important; }
          body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          .print-table-wrapper {
            overflow: visible !important;
            border: none !important;
            border-radius: 0 !important;
          }
          /* Nothing is scrolling on paper, so a pinned column would only sit
             on top of the one beside it. */
          .sticky-end {
            position: static !important;
            box-shadow: none !important;
          }
          .print-table {
            min-width: 0 !important;
            width: 100% !important;
            font-size: 10px !important;
          }
          .print-table th, .print-table td {
            border: 1px solid #000 !important;
            white-space: normal !important;
            /* Nothing scrolls on paper, so nothing needs pinning to the left
               edge of a viewport that isn't there. */
            position: static !important;
            box-shadow: none !important;
            max-width: none !important;
            overflow: visible !important;
          }
          /* Cell inputs read like plain gridded text on paper, not form fields. */
          .print-table input, .print-table select {
            border: none !important;
            background: transparent !important;
            padding: 0 !important;
            width: auto !important;
            font: inherit !important;
            color: inherit !important;
          }
        }
      `}</style>
      {/*
        The schedule board is the widest table here, but it was the only page
        with no measure at all — it ran to the edge of whatever monitor it was
        opened on while every other board stopped, so moving between tabs made
        the page appear to jump. Wider than the rest, because it has the most
        columns and prints landscape; bounded, because nothing else isn't.
      */}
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
              Schedule board
            </h1>
            <p style={{ fontSize: 13, color: BRAND.sub, margin: "2px 0 0" }}>
              {rows.length} handed-over {rows.length === 1 ? "job" : "jobs"}
              {undated > 0 && `, ${undated} still without a date`} · soonest out
              first
            </p>
          </div>
          <div className="no-print" style={{ textAlign: "right", fontSize: 12, color: BRAND.sub }}>
            <SignIn user={user} brand={BRAND} />
            <button
              // The stock ledger too, since the board now reads it to check
              // what's ticked as stock — refreshing half of it was confusing.
              onClick={() => {
                load();
                loadStock();
              }}
              style={{ ...input, padding: "6px 12px", fontSize: 13, cursor: "pointer" }}
            >
              {loading ? "Refreshing…" : "Refresh"}
            </button>
            <button
              onClick={() => window.print()}
              title="Print a landscape, gridded copy of this board to walk the factory with"
              style={{ ...input, marginLeft: 8, padding: "6px 12px", fontSize: 13, cursor: "pointer" }}
            >
              Print
            </button>
          </div>
        </header>

        <div className="no-print">
          <Tabs
            tabs={caps.tabs}
            current="board"
            counts={{
              materials: rows.filter((r) => r.materialOrder?.state !== "arrived").length,
              // Out the door and not charged. Shown on every tab strip so it
              // reaches Veronica wherever she happens to be.
              invoicing: mergedRows.filter((r) => r.state === "despatched").length,
            }}
          />
        </div>

        {actionError && (
          <div
            style={{
              background: "#fdf4e6",
              border: "1px solid #a86b12",
              color: "#a86b12",
              borderRadius: 8,
              padding: "10px 14px",
              fontSize: 13,
              marginBottom: 12,
            }}
          >
            {actionError}
          </div>
        )}
        {error && (
          <div
            style={{
              background: "#fbeceb",
              border: `1px solid ${BRAND.red}`,
              color: BRAND.red,
              borderRadius: 8,
              padding: "10px 14px",
              fontSize: 13,
              marginBottom: 12,
            }}
          >
            Couldn&apos;t load handovers. {error}
          </div>
        )}

        <SubTabs
          items={[
            { key: "standard", label: "Standard production", count: streamCounts.standard },
            { key: "fc", label: "Fibre cement", count: streamCounts.fc },
          ]}
          current={stream}
          onChange={setStream}
        />

        <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 12 }}>
          <input
            className="no-print"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by job, project or product"
            style={{ ...input, flex: 1, maxWidth: 360, padding: "7px 10px", fontSize: 13 }}
          />
          <Legend />
          {/*
            The shutdown calendar, up here with the legend rather than down in
            a settings page: it is read as often as the legend is — it explains
            why a lead says what it says — and typed about twice a year.
          */}
          <div style={{ marginLeft: "auto" }}>
            <Closedowns
              closedowns={closedowns}
              canEdit={caps.schedule}
              onChanged={(next) => setData((d) => (d ? { ...d, closedowns: next } : d))}
            />
          </div>
        </div>

        {!loading && rows.length === 0 && (
          <p style={{ fontSize: 13, color: BRAND.sub }}>
            Nothing handed over yet. Jobs appear here the moment Mitch sends one to
            production.
          </p>
        )}

        {rows.length > 0 && (
          <div
            className="print-table-wrapper"
            style={{ overflowX: "auto", background: BRAND.card, border: `1px solid ${BRAND.line}`, borderRadius: 10 }}
          >
            <table className="print-table" style={{ borderCollapse: "collapse", width: "100%", minWidth: 1500 }}>
              <thead>
                <tr>
                  <th style={{ ...th, ...stickyJob, zIndex: 3 }}>Job</th>
                  <th style={{ ...th, ...stickyProject, zIndex: 3 }}>Project</th>
                  {/* Two ticks, one column: how it leaves the building. */}
                  <th style={{ ...th, textAlign: "center" }} title="Luminaire / Boxed">
                    Pack
                  </th>
                  <th style={th}>Product</th>
                  <th style={th}>Committed</th>
                  <th style={th}>Actual</th>
                  <th style={{ ...th, textAlign: "center" }} title="Lead time in weeks">Lead</th>
                  {PROCESS_COLUMNS.map((c) => (
                    <th
                      key={c}
                      style={{
                        ...th,
                        textAlign: "center",
                        writingMode: "vertical-rl",
                        transform: "rotate(180deg)",
                        height: 90,
                        padding: "6px 2px",
                      }}
                    >
                      {c}
                    </th>
                  ))}
                  <th style={th} title="Priority">Pri</th>
                  <th style={{ ...th, textAlign: "center" }}>Note</th>
                  <th style={th}>Material</th>
                  <th className="sticky-end" style={{ ...th, ...stickyEnd }} />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const s = row.schedule || {};
                  const lead = boardLeadFor(row, closedowns);
                  const approval = approvalFor(row);
                  // A job whose last material lands after the date it's committed
                  // to is a miss nobody is currently told about — both numbers
                  // are already on the row, they were just never compared.
                  const late = Boolean(
                    row.materialAvailableDate &&
                      s.committedDate &&
                      row.materialAvailableDate > s.committedDate
                  );
                  // Shown but not saved: the date is the handover's until Duncan
                  // types one of his own.
                  const approvalFromHandover = !s.approvalDate && Boolean(approval);
                  const auto = computedLead(approval, s.committedDate, closedowns);
                  /**
                   * The row's key is WHICH THING this is, not what it is
                   * called.
                   *
                   * It was `row.jobId`, which is the name on screen — and a
                   * load of a split job is NAMED 21516-6-2 while a handover
                   * document can be called 21516-6-2 as well. The two
                   * numbering schemes collide head on. React then has two
                   * siblings claiming one key, reconciles them wrongly, and
                   * renders a third row that is a copy of the first: 21516-6
                   * had one document and two loads, and the board drew four
                   * rows, three of them keyed the same.
                   *
                   * A load is its job plus its part id; a job is itself. The
                   * duplicate NAME is a separate problem and still wants
                   * solving, but no naming decision anybody makes should be
                   * able to put phantom rows on Duncan's board.
                   */
                  const rowKey = row.partId ? `${row.partOf}#${row.partId}` : row.jobId;
                  return (
                    <Fragment key={rowKey}>
                    <tr>
                      <td style={{ ...td, ...stickyJob }}>
                        {/*
                          The row's number, linking to the RECORD behind it.

                          For one load of a split job those are different
                          things: the row is 20417-1-1 and the handover is
                          20417-1. Linking to the row's own number opened a
                          blank new form in the handover app — a despatch is
                          not a document — and on 17 November somebody edited
                          it, sent it, and created a second real handover
                          answering to the name of a despatch.
                        */}
                        <a
                          href={`${HANDOVER_APP}/${encodeURIComponent(row.partOf || row.jobId)}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: BRAND.blue, textDecoration: "none", fontWeight: 600 }}
                        >
                          {row.jobId}
                        </a>
                        {" · "}
                        {/*
                          The ticket for THIS load, where the row is one.

                          A split job is four tickets, not four copies of
                          one: 21027-1-1 is DecorLux Solid and 21027-1-4 is
                          slats and screws, and the floor handed the whole
                          job's list for either has been told nothing about
                          what to make. The handover is still what the link
                          names — a despatch is not a document — with the
                          load beside it.
                        */}
                        <a
                          href={`${HANDOVER_APP}/${encodeURIComponent(
                            row.partOf || row.jobId
                          )}/ticket${
                            row.partOf && row.partSuffix
                              ? `?load=${encodeURIComponent(row.partSuffix)}`
                              : ""
                          }`}
                          target="_blank"
                          rel="noreferrer"
                          title={
                            row.partOf
                              ? `Job ticket for ${row.jobId} — what is on this load`
                              : "Job ticket — printable cover page for the floor"
                          }
                          style={{ color: BRAND.sub, textDecoration: "none", fontSize: 11 }}
                        >
                          ticket
                        </a>
                        {/*
                          What is actually on THIS load.

                          Both links above go to the handover, and they have
                          to: a despatch is not a document, and linking a load
                          to its own number is what created a phantom handover
                          on 17 November. But the handover is the whole job —
                          four loads of it — so from a row that is one load,
                          neither link answers the question the row raises.
                        */}
                        {/*
                          That this row is one truck of several.

                          The number alone does not say it: 21516-6-1 reads
                          as a job whose number ends in -1, and Duncan has no
                          way to tell from the board that there is another
                          load behind it. The job he was handed is 21516-6;
                          what he is dating here is part of it, and the
                          client's job is not done until the other part goes.

                          The material is not split and never is — one
                          picking list, one order, one set of purchase
                          orders, all against the job — so the tooltip says
                          that too, because it is the next thing anybody
                          asks.
                        */}
                        {row.partOf && row.partTotal > 1 && (
                          <span
                            title={`One of ${row.partTotal} loads of ${row.partOf}, which was split because it would not go on one truck. The material was ordered for the whole job and is not split with it.`}
                            style={{
                              marginLeft: 6,
                              fontSize: 10,
                              color: BRAND.sub,
                              border: `1px solid ${BRAND.line}`,
                              borderRadius: 4,
                              padding: "1px 4px",
                              whiteSpace: "nowrap",
                            }}
                          >
                            split {row.partOrder} of {row.partTotal}
                          </span>
                        )}
                        {/*
                          And where this one is carrying more than was
                          ordered. Somebody said yes to that during the
                          split; Duncan is the one who finds out on the
                          floor, so it is on his row rather than only in the
                          handover app.
                        */}
                        {row.partShortfall && (
                          <span
                            title={`${row.partShortfall.lines
                              .map(
                                (s) =>
                                  `${s.short}${s.unit === "m2" ? " m²" : s.unit ? ` ${s.unit}` : ""} more ${
                                    s.code || s.name
                                  } than was ordered`
                              )
                              .join(", ")} — acknowledged by ${String(
                              row.partShortfall.by || ""
                            ).split("@")[0]}. The extra comes from a pre-order to Alice or off the rack.`}
                            style={{
                              marginLeft: 6,
                              fontSize: 10,
                              color: "#92400e",
                              border: "1px solid #fcd34d",
                              background: "#fffbeb",
                              borderRadius: 4,
                              padding: "1px 4px",
                              whiteSpace: "nowrap",
                            }}
                          >
                            short on material
                          </span>
                        )}
                        {row.partOf && (
                          <>
                            {" · "}
                            <a
                              href={`${HANDOVER_APP}/despatches/${encodeURIComponent(row.jobId)}`}
                              target="_blank"
                              rel="noreferrer"
                              title="What is on this load — read-only"
                              style={{ color: BRAND.sub, textDecoration: "none", fontSize: 11 }}
                            >
                              load
                            </a>
                          </>
                        )}
                        {/*
                          The other half of the job, and where it is.

                          Without it this row is indistinguishable from a job
                          that runs here alone — and the difference matters:
                          this date is one of two, and the job does not leave
                          the building until the other board has caught up.
                        */}
                        {row.onBothLines && (
                          <span
                            onClick={() => setStream(stream === "fc" ? "standard" : "fc")}
                            title={`Also on ${
                              stream === "fc" ? "standard production" : "fibre cement"
                            } — click to see that half`}
                            style={{
                              marginLeft: 6,
                              fontSize: 10,
                              color: BRAND.sub,
                              border: `1px solid ${BRAND.line}`,
                              borderRadius: 4,
                              padding: "0 4px",
                              cursor: "pointer",
                              whiteSpace: "nowrap",
                            }}
                          >
                            + {stream === "fc" ? "std" : "FC"}
                          </span>
                        )}
                        {/* Approval sat in a date picker of its own, 150px wide,
                            for a date that is nearly always the handover's and
                            almost never retyped. It reads better as a line under
                            the job, and clicking it still opens the picker. */}
                        <div style={{ fontSize: 11, color: BRAND.sub, marginTop: 1 }}>
                          {approvalOpen === row.jobId ? (
                            /*
                              Saved when the field is LEFT, not as it changes.

                              A native date input fires `change` the moment it
                              holds a complete date, so pressing Up on the
                              month segment to get back to October saves the
                              1st of every month on the way past. Mick hit it
                              on the project sheet: "it just selected the 1st
                              of the month and chose that."

                              `defaultValue`, because a controlled value that
                              only updates after the save would fight the
                              keyboard while somebody is still typing.
                            */
                            <input
                              autoFocus
                              type="date"
                              defaultValue={approval || ""}
                              onBlur={(e) => {
                                if (e.target.value !== (approval || "")) {
                                  save(row, { approvalDate: e.target.value });
                                }
                                setApprovalOpen(null);
                              }}
                              style={{ ...input, width: 128, fontSize: 11, padding: "1px 4px" }}
                            />
                          ) : (
                            <button
                              onClick={() => setApprovalOpen(row.jobId)}
                              title={
                                approvalFromHandover
                                  ? "Approved on the handover — click to set your own date"
                                  : "Approval date — click to change"
                              }
                              style={{
                                background: "none",
                                border: "none",
                                padding: 0,
                                font: "inherit",
                                color: approval ? BRAND.sub : "#b3afa6",
                                cursor: "pointer",
                                fontStyle: approvalFromHandover ? "italic" : "normal",
                              }}
                            >
                              {approval ? `approved ${fmtDay(approval)}` : "no approval date"}
                            </button>
                          )}
                        </div>
                      </td>
                      <td
                        style={{
                          ...td,
                          ...stickyProject,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          maxWidth: PROJECT_W,
                        }}
                        title={row.project || row.client || ""}
                      >
                        {row.project || row.client || "—"}
                      </td>
                      {/* Luminaire and Boxed were a column each for one tick
                          apiece. Same two ticks, a third of the width. */}
                      <td style={{ ...td, textAlign: "center" }}>
                        <label
                          title="Luminaire"
                          style={{ fontSize: 11, color: BRAND.sub, marginRight: 6, cursor: "pointer" }}
                        >
                          <input
                            type="checkbox"
                            checked={Boolean(s.lumin)}
                            onChange={(e) => save(row, { lumin: e.target.checked })}
                            style={{ verticalAlign: "middle", marginRight: 1 }}
                          />
                          L
                        </label>
                        <label title="Boxed" style={{ fontSize: 11, color: BRAND.sub, cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={Boolean(s.box)}
                            onChange={(e) => save(row, { box: e.target.checked })}
                            style={{ verticalAlign: "middle", marginRight: 1 }}
                          />
                          B
                        </label>
                      </td>
                      {/*
                        Every product on the row, one per line.

                        Capped in width but not in height: a job sells one
                        product and a load can carry six, and which six is the
                        thing Duncan is reading the row for.
                      */}
                      <td
                        style={{
                          ...td,
                          maxWidth: 190,
                          minWidth: 136,
                          whiteSpace: "normal",
                          lineHeight: 1.3,
                        }}
                        title={row.product || ""}
                      >
                        {row.productLines?.length ? (
                          row.productLines.map((name, i) => (
                            <div key={`${name}-${i}`}>{name}</div>
                          ))
                        ) : (
                          row.product || "—"
                        )}
                      </td>
                      {["committedDate", "actualDate"].map((field) => (
                        <td style={td} key={field}>
                          {/*
                            On blur — see the approval above. These two are
                            the dates the whole factory runs on, and arrowing
                            back a month was committing a date per month on
                            the way.

                            Keyed on the saved value so the box picks up a
                            date that changed underneath — a refresh, or the
                            same job moved on another screen.

                            The braces are not optional: without them this is
                            a text node, and it shipped as one on 1 December —
                            every row of the board printed the comment where
                            Duncan's two date boxes should have been.
                          */}
                          <input
                            key={`${row.jobId}-${field}-${s[field] || ""}`}
                            type="date"
                            defaultValue={s[field] || ""}
                            onBlur={(e) => {
                              if (e.target.value !== (s[field] || "")) {
                                save(row, { [field]: e.target.value });
                              }
                            }}
                            style={{ ...input, width: 104 }}
                          />
                        </td>
                      ))}
                      <td style={{ ...td, textAlign: "center", background: leadShade(lead) }}>
                        <input
                          value={lead ?? ""}
                          placeholder={auto == null ? "—" : String(auto)}
                          onChange={(e) => {
                            const v = e.target.value.trim();
                            save(row, {
                              leadWeeks: v === "" ? null : Number(v) || 0,
                            });
                          }}
                          style={{ ...input, width: 52, textAlign: "center", background: "transparent" }}
                          title={
                            auto != null && lead !== auto
                              ? `Overridden — the dates give ${auto}`
                              : "Calculated from approval to committed; type to override"
                          }
                        />
                      </td>
                      {PROCESS_COLUMNS.map((c) => {
                        const state = cellState(row, c);
                        const isMaterials = c.toLowerCase() === "materials";
                        return (
                          <td
                            key={c}
                            onClick={() => cycleCell(row, c)}
                            title={
                              isMaterials
                                ? `Materials — ${CELL_COLOURS[state].label} (set by Alice)`
                                : state === "none"
                                  ? "Not part of this job"
                                  : `${c} — ${CELL_COLOURS[state].label}. Click to advance.`
                            }
                            style={{
                              ...td,
                              padding: 0,
                              width: 24,
                              minWidth: 24,
                              background: CELL_COLOURS[state].bg,
                              cursor:
                                state === "none" || isMaterials ? "default" : "pointer",
                              borderRight: `1px solid ${BRAND.line}`,
                            }}
                          />
                        );
                      })}
                      <td style={td}>
                        <input
                          value={s.priority || ""}
                          onChange={(e) => save(row, { priority: e.target.value })}
                          style={{ ...input, width: 52, textAlign: "center" }}
                        />
                      </td>
                      {/* A 160px box on every row for something most rows never
                          have. It opens underneath now, with room to write in. */}
                      <td style={{ ...td, textAlign: "center" }}>
                        <button
                          onClick={() => {
                            setCommentOpen(commentOpen === row.jobId ? null : row.jobId);
                            setMaterialsOpen(null);
                          }}
                          title={s.comment || "Add a note"}
                          style={{
                            background: "none",
                            border: "none",
                            padding: 0,
                            font: "inherit",
                            fontSize: 12,
                            cursor: "pointer",
                            color: s.comment ? BRAND.ink : "#b3afa6",
                          }}
                        >
                          {s.comment ? "✎ note" : "+"}
                        </button>
                      </td>
                      <td style={{ ...td, minWidth: 120 }}>
                        {(() => {
                          const status = materialStatus(row);
                          const colour =
                            status.tone === "green"
                              ? BRAND.green
                              : status.tone === "red"
                                ? BRAND.red
                                : status.tone === "amber"
                                  ? "#a86b12"
                                  : BRAND.sub;
                          // The due date used to be a column of its own. It only
                          // ever means something next to what's outstanding, so
                          // it sits under it: "1 of 2 out · due 16 Sep".
                          const due = row.materialAvailableDate ? (
                            <span
                              style={{ color: late ? BRAND.red : BRAND.sub, fontWeight: late ? 600 : 400 }}
                              title={
                                late
                                  ? `Material lands ${row.materialAvailableDate}, after the committed date ${s.committedDate}. The job cannot start on time.`
                                  : "When the last outstanding material is expected"
                              }
                            >
                              due {fmtDay(row.materialAvailableDate)}
                              {late ? " ⚠" : ""}
                            </span>
                          ) : status.tone === "green" ? null : (
                            <span
                              style={{ color: BRAND.red }}
                              title="Material still outstanding, with no expected date entered"
                            >
                              no date
                            </span>
                          );
                          if (status.lines.length === 0) {
                            return (
                              <span style={{ color: BRAND.sub }}>
                                — {due && <span style={{ fontSize: 11 }}>· {due}</span>}
                              </span>
                            );
                          }
                          return (
                            <span style={{ display: "inline-block" }}>
                            <button
                              onClick={() =>
                                setMaterialsOpen(materialsOpen === row.jobId ? null : row.jobId)
                              }
                              title="What this job is waiting on — click for the list"
                              style={{
                                background: "none",
                                border: "none",
                                padding: 0,
                                font: "inherit",
                                fontSize: 12,
                                cursor: "pointer",
                                color: colour,
                                fontWeight: 500,
                                whiteSpace: "nowrap",
                              }}
                            >
                              {status.label}{" "}
                              <span style={{ color: BRAND.sub }}>
                                {materialsOpen === row.jobId ? "▾" : "▸"}
                              </span>
                            </button>
                            {due && <div style={{ fontSize: 11 }}>{due}</div>}
                            </span>
                          );
                        })()}
                      </td>
                      <td className="sticky-end" style={{ ...td, ...stickyEnd, whiteSpace: "nowrap" }}>
                        <button
                          onClick={() => {
                            if (leftoverOpen === row.jobId) {
                              setLeftoverOpen(null);
                            } else {
                              setLeftoverOpen(row.jobId);
                              setLeftoverStep("ask");
                              setCompleteOpen(null);
                            }
                          }}
                          style={{ ...input, padding: "3px 8px", cursor: "pointer", background: BRAND.card }}
                        >
                          Leftover
                        </button>
                        <button
                          onClick={() => {
                            setCompleteOpen(completeOpen === row.jobId ? null : row.jobId);
                            setLeftoverOpen(null);
                          }}
                          style={{
                            ...input,
                            padding: "3px 8px",
                            cursor: "pointer",
                            background: BRAND.card,
                            color: BRAND.green,
                            borderColor: BRAND.green,
                            marginLeft: 6,
                          }}
                        >
                          Despatch
                        </button>
                      </td>
                    </tr>
                    {commentOpen === row.jobId && (
                      <tr key={`${rowKey}-comment`}>
                        <td
                          colSpan={totalCols}
                          style={{ ...td, background: "#faf9f6", padding: "8px 14px" }}
                        >
                          <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                            <span style={{ color: BRAND.sub, fontSize: 12 }}>Note</span>
                            <input
                              autoFocus
                              value={s.comment || ""}
                              onChange={(e) => save(row, { comment: e.target.value })}
                              placeholder="Anything the floor or the office needs to know about this job"
                              style={{ ...input, flex: 1, maxWidth: 640, padding: "5px 8px" }}
                            />
                            <button
                              onClick={() => setCommentOpen(null)}
                              style={{ ...input, padding: "4px 10px", cursor: "pointer" }}
                            >
                              Done
                            </button>
                          </span>
                        </td>
                      </tr>
                    )}
                    {/* The full picture, in its own row so opening it can't
                        change the height of the grid above. */}
                    {materialsOpen === row.jobId && (
                      <tr key={`${rowKey}-materials`}>
                        <td
                          colSpan={totalCols}
                          style={{
                            ...td,
                            whiteSpace: "normal",
                            background: "#faf9f6",
                            padding: "10px 14px",
                          }}
                        >
                          <table style={{ borderCollapse: "collapse", fontSize: 12 }}>
                            <tbody>
                              {materialStatus(row).lines.map((m) => {
                                const state = m.state || "to_order";
                                const done = state === "completed";
                                return (
                                  <tr key={m.id}>
                                    <td style={{ padding: "2px 14px 2px 0", textAlign: "right" }}>
                                      {m.quantity || "—"}
                                    </td>
                                    <td style={{ padding: "2px 14px 2px 0" }}>{m.name || "—"}</td>
                                    <td style={{ padding: "2px 14px 2px 0", color: BRAND.sub }}>
                                      {m.length && m.width
                                        ? `${m.length} × ${m.width}${m.thickness ? ` × ${m.thickness}` : ""}`
                                        : ""}
                                    </td>
                                    <td
                                      style={{
                                        padding: "2px 0",
                                        color: done
                                          ? BRAND.green
                                          : m.fromStock
                                            ? BRAND.red
                                            : "#a86b12",
                                      }}
                                    >
                                      {done
                                        ? `✓ in${m.fromStock ? " (stock)" : ""}`
                                        : m.fromStock
                                          ? stockBalance(m) > 0
                                            ? "on the shelf — fetch and confirm"
                                            : "ticked as stock, but the register hasn't got it"
                                          : state === "part_received"
                                            ? `part received${m.expectedDate ? `, rest ${m.expectedDate}` : ""}`
                                            : state === "ordered"
                                              ? `ordered${m.expectedDate ? `, due ${m.expectedDate}` : ""}`
                                              : "to order"}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>

                          {/* Already drawn off the shelf against this job, so the
                              floor knows to go and get it rather than wait. */}
                          {stockForJob(row.jobId).length > 0 && (
                            <div style={{ marginTop: 8, color: BRAND.red, fontSize: 12 }}>
                              Drawn from stock:{" "}
                              {stockForJob(row.jobId)
                                .map((e) => `${e.qty} × ${e.name}${e.size ? ` (${e.size})` : ""}`)
                                .join(" · ")}
                            </div>
                          )}
                        </td>
                      </tr>
                    )}

                    {leftoverOpen === row.jobId && (
                      <tr key={`${row.jobId}-leftover`}>
                        <td colSpan={totalCols} style={{ ...td, background: BRAND.bg, padding: "10px 12px" }}>
                          <LeftoverPanel
                            row={row}
                            step={leftoverStep}
                            saving={leftoverSaving}
                            onNo={() => setLeftoverOpen(null)}
                            onYes={() => setLeftoverStep("form")}
                            onSubmit={(lines) => submitLeftover(row, lines)}
                            onCancel={() => setLeftoverOpen(null)}
                          />
                        </td>
                      </tr>
                    )}
                    {completeOpen === row.jobId && (
                      <tr key={`${row.jobId}-complete`}>
                        <td colSpan={totalCols} style={{ ...td, background: BRAND.bg, padding: "10px 12px" }}>
                          <div style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 13 }}>
                            <span>
                              Mark {row.jobId} complete? It&apos;ll come off this board and the production schedule.
                            </span>
                            <button
                              onClick={() => setCompleteOpen(null)}
                              style={{
                                border: `1px solid ${BRAND.line}`,
                                background: "#fff",
                                color: BRAND.sub,
                                borderRadius: 6,
                                padding: "3px 12px",
                                fontSize: 13,
                                cursor: "pointer",
                                fontFamily: "inherit",
                              }}
                            >
                              Cancel
                            </button>
                            <button
                              disabled={completing}
                              onClick={() => completeJob(row)}
                              style={{
                                border: `1px solid ${BRAND.green}`,
                                background: BRAND.green,
                                color: "#fff",
                                borderRadius: 6,
                                padding: "3px 12px",
                                fontSize: 13,
                                cursor: "pointer",
                                fontFamily: "inherit",
                                opacity: completing ? 0.6 : 1,
                              }}
                            >
                              {completing ? "Marking…" : "Mark despatched"}
                            </button>
                          </div>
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

        <h2 className="no-print" style={{ fontSize: 15, fontWeight: 600, margin: "24px 0 8px" }}>
          Completed
        </h2>
        {completedRows.length === 0 ? (
          <p className="no-print" style={{ fontSize: 13, color: BRAND.sub }}>
            Nothing marked complete yet.
          </p>
        ) : (
          <div
            className="no-print"
            style={{ overflowX: "auto", background: BRAND.card, border: `1px solid ${BRAND.line}`, borderRadius: 10 }}
          >
            <table style={{ borderCollapse: "collapse", width: "100%" }}>
              <thead>
                <tr>
                  <th style={th}>CRM</th>
                  <th style={th}>Job name</th>
                  <th style={th}>Completed</th>
                  <th style={th}>By</th>
                  {/* The figure had no heading at all, which left a percentage
                      sitting on its own meaning nothing. */}
                  <th style={th} title="What was bought, less what was billed, less what went back on the racks — the material that ended up in the bin">
                    Wastage
                  </th>
                  {/* Kept apart from waste on purpose: a sheet back on the rack
                      is over-ordering, not waste. One's a cutting problem and
                      one's an ordering problem, and adding them together hides
                      both. */}
                  <th style={th} title="Whole sheets and offcuts logged back to stock — over-ordered rather than wasted, and still ours">
                    Leftover
                  </th>
                  <th style={th}></th>
                </tr>
              </thead>
              <tbody>
                {completedRows.map((row) => (
                  <tr key={row.jobId}>
                    <td style={td}>{row.jobId}</td>
                    <td style={td}>{row.project || row.client || "—"}</td>
                    <td style={td}>{fmtStamp(row.schedule.completedAt)}</td>
                    <td style={{ ...td, color: BRAND.sub }}>{row.schedule.completedBy || "—"}</td>
                    {/* What the saw ate on this job: bought, less what was
                        billed as area, less what went back on the shelf. Only
                        shown once the job is off the floor, which is when the
                        leftovers have been logged and the figure finally means
                        something. */}
                    <td style={td}>
                      {row.wastage ? (
                        <span
                          style={{ color: wasteColour(row.wastage.percent), fontWeight: 500 }}
                          title={[
                            `${row.wastage.orderedM2} m² bought`,
                            `less ${row.wastage.chargedM2} m² charged`,
                            `less ${row.wastage.leftoverM2} m² back on the racks`,
                            `= ${row.wastage.wasteM2} m² in the bin`,
                          ].join(" · ")}
                        >
                          {row.wastage.percent}%
                          {/* The area itself under the percentage: a percent of
                              a small job and a percent of a big one are not the
                              same amount of material. */}
                          <div style={{ fontSize: 11, fontWeight: 400, color: BRAND.sub }}>
                            {row.wastage.wasteM2} m²
                          </div>
                        </span>
                      ) : (
                        <span
                          style={{ color: BRAND.sub }}
                          title="Only worked out for a job billed by area"
                        >
                          —
                        </span>
                      )}
                    </td>
                    <td style={td}>
                      {row.wastage ? (
                        <span
                          title={`${row.wastage.leftoverM2} m² of what was bought went back on the racks for the next job`}
                        >
                          {row.wastage.leftoverM2} m²
                        </span>
                      ) : (
                        <span style={{ color: BRAND.sub }}>—</span>
                      )}
                    </td>
                    <td style={td}>
                      <button
                        onClick={() => reopenJob(row)}
                        style={{
                          background: "none",
                          border: "none",
                          color: BRAND.blue,
                          cursor: "pointer",
                          fontFamily: "inherit",
                          fontSize: 12,
                          padding: 0,
                        }}
                      >
                        Reopen
                      </button>
                      {/* Despatch alone isn't enough: deleting a job Veronica
                          hasn't charged takes the basis for the invoice with it.
                          The handover app decides — see isDeletable — so the
                          button and the endpoint can't disagree. */}
                      {row.deletable && caps.manage ? (
                        <button
                          onClick={() => deleteJob(row)}
                          title="Remove this job and its record completely"
                          style={{ ...deleteLinkStyle, marginLeft: 12 }}
                        >
                          Delete
                        </button>
                      ) : (
                        <span
                          title="Not charged yet — Veronica still needs this record"
                          style={{ marginLeft: 12, fontSize: 12, color: BRAND.sub }}
                        >
                          not charged
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </main>
  );
}

function fmtStamp(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/**
 * The Material column in one line.
 *
 * It used to list every material in full, and a job with four of them made a
 * cell four lines deep while its neighbours were one — which pulled the whole
 * grid out of line and made the process cells, the thing the board is actually
 * for, impossible to read across. Duncan needs one fact here: is he waiting on
 * anything. The detail is a click away.
 */
function materialStatus(row) {
  const lines = (row.materials || []).filter((m) => m.name || m.quantity);
  if (lines.length === 0) return { label: "—", tone: "sub", lines };

  const out = lines.filter((m) => (m.state || "to_order") !== "completed");
  const fromStock = lines.filter((m) => m.fromStock && (m.state || "to_order") !== "completed");

  if (out.length === 0) {
    return { label: `✓ all ${lines.length} in`, tone: "green", lines };
  }

  // Stock is called out because it's the one kind Duncan can act on himself:
  // it's on a rack now, it just has to be fetched and confirmed.
  const bits = [`${out.length} of ${lines.length} out`];
  if (fromStock.length > 0) bits.push(`${fromStock.length} from stock`);
  return {
    label: bits.join(" · "),
    tone: fromStock.length > 0 ? "red" : "amber",
    lines,
  };
}

function Legend() {
  return (
    <div style={{ display: "flex", gap: 10, fontSize: 11, color: "#6b6862", flexWrap: "wrap" }}>
      {["todo", "doing", "done"].map((k) => (
        <span key={k} style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <span
            style={{
              width: 12,
              height: 12,
              borderRadius: 3,
              background: CELL_COLOURS[k].bg,
              border: "1px solid #e5e1d8",
              display: "inline-block",
            }}
          />
          {CELL_COLOURS[k].label}
        </span>
      ))}
    </div>
  );
}

// Duncan's optional prompt when a job's dispatched or packed: quick to say no
// to, quick to log a few sheets against when there's something worth keeping.
function LeftoverPanel({ row, step, saving, onNo, onYes, onSubmit, onCancel }) {
  const materials = (row.materials || []).filter((m) => m.name);
  const [qty, setQty] = useState({});

  if (step === "ask") {
    return (
      <div style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 13 }}>
        <span>Any material left over for {row.jobId}?</span>
        <button
          onClick={onNo}
          style={{
            border: "1px solid #e5e1d8",
            background: "#fff",
            borderRadius: 6,
            padding: "3px 12px",
            fontSize: 13,
            cursor: "pointer",
            fontFamily: "inherit",
          }}
        >
          No
        </button>
        <button
          onClick={onYes}
          style={{
            border: "1px solid #408152",
            background: "#408152",
            color: "#fff",
            borderRadius: 6,
            padding: "3px 12px",
            fontSize: 13,
            cursor: "pointer",
            fontFamily: "inherit",
          }}
        >
          Yes
        </button>
      </div>
    );
  }

  if (materials.length === 0) {
    return (
      <div style={{ fontSize: 13, color: "#6b6862" }}>
        No materials listed on this handover to log leftovers against.{" "}
        <button
          onClick={onCancel}
          style={{ background: "none", border: "none", color: "#004CFB", cursor: "pointer", fontFamily: "inherit" }}
        >
          Close
        </button>
      </div>
    );
  }

  return (
    <div>
      <table style={{ borderCollapse: "collapse", fontSize: 13, marginBottom: 8 }}>
        <thead>
          <tr style={{ textAlign: "left", color: "#6b6862" }}>
            <th style={{ fontWeight: 500, padding: "2px 12px 2px 0" }}>Size</th>
            <th style={{ fontWeight: 500, padding: "2px 12px 2px 0" }}>Material</th>
            <th style={{ fontWeight: 500, padding: "2px 12px 2px 0" }}>Ordered qty</th>
            {/* What was asked for spare, as a reminder of roughly what should
                be there. Deliberately not filled into the box: four spare come
                back as five when a panel comes off the nest, or as none when
                two get damaged, and what goes on the racks is what's counted. */}
            <th style={{ fontWeight: 500, padding: "2px 12px 2px 0" }}>Spare ordered</th>
            <th style={{ fontWeight: 500 }}>Leftover — count it</th>
          </tr>
        </thead>
        <tbody>
          {materials.map((m) => (
            <tr key={m.id}>
              <td style={{ padding: "2px 12px 2px 0" }}>
                {m.length && m.width ? `${m.length} × ${m.width}${m.thickness ? ` × ${m.thickness}` : ""}` : "—"}
              </td>
              <td style={{ padding: "2px 12px 2px 0" }}>{m.name}</td>
              <td style={{ padding: "2px 12px 2px 0", color: "#6b6862" }}>
                {m.orderQty ?? m.quantity ?? "—"}
              </td>
              <td style={{ padding: "2px 12px 2px 0", color: "#a86b12" }}>
                {Number(m.spare) > 0 ? m.spare : "—"}
              </td>
              <td style={{ padding: "2px 0" }}>
                <input
                  type="number"
                  min="0"
                  value={qty[m.id] ?? ""}
                  onChange={(e) => setQty((q) => ({ ...q, [m.id]: e.target.value }))}
                  style={{
                    width: 60,
                    border: "1px solid #e5e1d8",
                    borderRadius: 6,
                    padding: "3px 6px",
                    fontSize: 13,
                    fontFamily: "inherit",
                  }}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ display: "flex", gap: 8 }}>
        <button
          disabled={saving}
          onClick={() =>
            onSubmit(
              materials.map((m) => ({ ...m, quantity: Number(qty[m.id]) || 0 }))
            )
          }
          style={{
            border: "1px solid #408152",
            background: "#408152",
            color: "#fff",
            borderRadius: 6,
            padding: "5px 14px",
            fontSize: 13,
            cursor: "pointer",
            fontFamily: "inherit",
            opacity: saving ? 0.6 : 1,
          }}
        >
          {saving ? "Saving…" : "Save leftover stock"}
        </button>
        <button
          onClick={onCancel}
          style={{
            border: "1px solid #e5e1d8",
            background: "#fff",
            color: "#6b6862",
            borderRadius: 6,
            padding: "5px 14px",
            fontSize: 13,
            cursor: "pointer",
            fontFamily: "inherit",
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
