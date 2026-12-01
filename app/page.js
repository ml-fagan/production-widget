"use client";

import { useEffect, useState, useCallback } from "react";
import { baseCrm, crmLooksValid } from "../lib/crmUtils.js";
import Tabs from "./Tabs.js";
import SignIn from "./SignIn.js";
import { useCapabilities } from "../lib/useCapabilities.js";
import { boardLeadFor, streamsOf } from "../lib/board.js";
import { onAuthStateChanged } from "firebase/auth";
import { auth, firebaseConfigured } from "../lib/firebaseClient.js";
import { PAGE_WIDTH, HEADER_HEIGHT, HEADER_GAP } from "../lib/layout.js";
import { refreshLoop } from "../lib/refresh.js";

const BRAND = {
  bg: "#f5f3ef",
  card: "#ffffff",
  ink: "#1c1b19",
  sub: "#6b6862",
  line: "#e5e1d8",
  green: "#408152",
  blue: "#004CFB",
  amber: "#a86b12",
  red: "#a3312c",
};

// Auto-refresh cadence while the window is open (ms). 15 min.
const REFRESH_MS = 15 * 60 * 1000;

// Pending generated links, remembered per-browser only (personal convenience
// for whoever drafts these — not shared across staff/devices).
const PENDING_LINKS_KEY = "decor-pending-client-links";

function leadColor(l) {
  if (l == null) return BRAND.sub;
  if (l >= 6) return BRAND.red;
  if (l >= 4.5) return BRAND.amber;
  return BRAND.green;
}

function fmtDate(s) {
  if (!s) return "—";
  const d = new Date(s + "T00:00:00");
  return d.toLocaleDateString("en-AU", { day: "2-digit", month: "short" });
}

function fmtTime(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString("en-AU", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function Page() {
  // This page is the one people land on, and it was drawing the tab strip
  // with no list at all — which meant the full row, Access included, for
  // anybody who opened it. The links only ever went to screens that refuse
  // them, but a nav that offers what it can't give is worse than one that
  // doesn't offer it.
  const [user, setUser] = useState(null);
  const caps = useCapabilities(user);
  useEffect(() => {
    if (!firebaseConfigured()) return;
    return onAuthStateChanged(auth(), setUser);
  }, []);
  /** When the handovers were last read, for the "Updated" line. */
  const [fetchedAt, setFetchedAt] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState("dispatch");
  const [genCrm, setGenCrm] = useState("");
  const [genName, setGenName] = useState("");
  const [genResult, setGenResult] = useState(null); // { link } | null
  const [genError, setGenError] = useState(null);
  const [genLoading, setGenLoading] = useState(false);
  const [pendingLinks, setPendingLinks] = useState([]);
  const [pendingLoaded, setPendingLoaded] = useState(false);
  const [awaiting, setAwaiting] = useState([]);
  const [unordered, setUnordered] = useState([]);
  const [handovers, setHandovers] = useState([]);
  // The days the factory is shut, so a lead across Christmas doesn't read as
  // three weeks of work nobody did. See lib/closedowns.
  const [closedowns, setClosedowns] = useState([]);

  // Load once on mount (localStorage isn't available during SSR).
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PENDING_LINKS_KEY) || "[]");
      if (Array.isArray(saved)) setPendingLinks(saved);
    } catch {
      // Corrupt/blocked storage — just start empty.
    }
    setPendingLoaded(true);
  }, []);

  // Save on every change, but not before the initial load above has run
  // (otherwise this would overwrite saved data with the empty initial state).
  useEffect(() => {
    if (!pendingLoaded) return;
    try {
      localStorage.setItem(PENDING_LINKS_KEY, JSON.stringify(pendingLinks));
    } catch {
      // Storage full/blocked — pending list just won't persist this time.
    }
  }, [pendingLinks, pendingLoaded]);

  /**
   * Everything on this page now comes from the handover records.
   *
   * It used to come from Jordan's spreadsheet in SharePoint, with the board
   * filling in only the jobs the sheet hadn't caught up with. The floor has
   * stopped using the sheet, so the one source left is the one people are
   * actually keeping — Duncan's board, which is where the dates are set.
   *
   * That also settles a bug the two sources made possible. A finished job was
   * dropped from the board's half and kept in the sheet's, and the sheet won
   * wherever both had the same CRM — so marking a job complete had no effect
   * here. 20506-1 went out on 20 October and sat on this page as overdue,
   * because its sheet row's dispatch date was in the past and nothing ever
   * removed a finished row.
   */
  const loadHandovers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/handovers?asana=1", { cache: "no-store" });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error);
      setError(null);
      setFetchedAt(json.fetchedAt || new Date().toISOString());
      setHandovers([...(json.awaiting || []), ...(json.scheduled || [])]);
      setClosedowns(json.closedowns || []);
      setAwaiting(json.awaiting || []);
      setUnordered(
        [...(json.awaiting || []), ...(json.scheduled || [])].filter(
          (h) => (h.materialOrder?.state || "not_ordered") === "not_ordered"
        )
      );
    } catch (e) {
      setError(String(e.message || e));
      setHandovers([]);
      setAwaiting([]);
      setUnordered([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHandovers();
    // Also refreshes when the window regains focus — opened each morning —
    // but not more than once every couple of minutes. See refreshLoop.
    return refreshLoop(loadHandovers, REFRESH_MS);
  }, [loadHandovers]);

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Every job Duncan has given a date and hasn't marked finished.
  //
  // This used to be two lists merged — the spreadsheet's rows plus whatever
  // the board had that the sheet hadn't caught up with, the sheet winning on
  // any CRM they shared. There is one list now, because there is one place
  // the dates are kept.
  const jobs = handovers
    /**
     * A job that goes out on more than one truck is more than one row.
     *
     * Duncan's board draws the loads and not the job, and this page is that
     * board's overview — so it has to draw the same things. It did not: a
     * split job's own committed date is the roll-up, blank until every load
     * has one, so 21027-1 and 21516-6 were on nobody's list here at all
     * while four and two of their loads sat dated on the board.
     */
    .flatMap((h) =>
      (h.despatch ?? []).length
        ? h.despatch.map((part) => ({
            ...h,
            jobId: part.jobId,
            partOf: h.jobId,
            jobSchedule: part.jobSchedule,
            /**
             * This load's own Asana check, not the job's.
             *
             * Spreading `h` carried the parent's down here, so every load of
             * 21027-1 showed the result of a question about 21027-1 — a CRM
             * Asana has no task for, because Asana splits the job into loads
             * exactly as the board does. See `checkOne` in /api/handovers.
             */
            asanaCheck: part.asanaCheck ?? null,
          }))
        : [h]
    )
    /**
     * Read through `jobSchedule`, which is the job's two lines resolved into
     * one — see effectiveSchedule in the handover app.
     *
     * `schedule` is not "the dates" and `fcSchedule` is not "the fibre
     * cement dates": `fcSchedule` is the SECOND line's, and only exists for
     * a job that runs on both. So reading `schedule` showed the MDF half of
     * a two-line job and said nothing about the other, and a job whose
     * fibre cement half was a fortnight behind read as being on one date.
     * The job is not out the door until both lines have gone.
     */
    .filter((h) => h.jobSchedule?.committedDate)
    .filter((h) => !h.jobSchedule?.completedAt)
    .map((h) => {
      const committed = h.jobSchedule.committedDate || null;
      const actual = h.jobSchedule.actualDate || null;
      const dispatch = actual || committed;
      return {
        crm: h.jobId,
        project: h.project || h.client || "",
        committed,
        actual,
        dispatch,
        /**
         * The same lead Duncan sees on his row.
         *
         * `leadFor` was used here instead, which ignores an approval date
         * inherited from the handover — kept strict so this page couldn't
         * disagree with the spreadsheet's own Lead Time column. There is no
         * column to disagree with any more, and most jobs carry their
         * approval date on the handover rather than typed onto the schedule,
         * so being strict now just means the figure is blank.
         */
        /**
         * Off the resolved schedule, like everything else on the row.
         *
         * `boardLeadFor` reads `row.schedule`, which on a load is the parent
         * job's roll-up — blank while any load is undated — and on a job
         * running on both lines is only the first line's. Handing it the
         * resolved one keeps the lead and the date on this row talking about
         * the same thing.
         */
        lead: boardLeadFor({ ...h, schedule: h.jobSchedule }, closedowns),
        priority: h.jobSchedule.priority || "",
        /**
         * Which of Duncan's two lines builds it.
         *
         * Hard-coded `false` since this page stopped reading the
         * spreadsheet, and read by nothing, so every fibre cement job on the
         * overview has been indistinguishable from an MDF one — a third of
         * the book. Read through `streamsOf`, never off the flags: a record
         * written before 5 November 2026 has `fibreCement` and no
         * `standardProduction`, and taking the missing one as false puts
         * forty jobs on the wrong line.
         */
        fc: streamsOf(h).includes("fc"),
        bothLines: streamsOf(h).length > 1,
        /** One load of a split job, so the row can say which. */
        partOf: h.partOf || null,
        /**
         * Past its date and not finished.
         *
         * Read off `completedAt` — the stamp Duncan sets when the job goes out
         * — rather than off a date in a column. The spreadsheet's rule was
         * `(actual || committed) < today`, which treated the "actual
         * completion" column as a revised promise and so called every
         * delivered job permanently late: 20506-1 shipped on 20 October and
         * was still flagged overdue ten days later, because 20 October never
         * stops being in the past. A finished job isn't in this list at all
         * now, so the question doesn't arise.
         */
        overdue: Boolean(
          committed && new Date((actual || committed) + "T00:00:00") < today
        ),
        fromBoard: true,
        // Both built server-side in /api/handovers, where LINK_SECRET and the
        // Asana token live.
        clientLink: h.clientLink || null,
        asanaCheck: h.asanaCheck || null,
      };
    });

  /**
   * Average lead, in weeks, across the jobs that have one.
   *
   * Came off the spreadsheet's own Lead Time column until the sheet went. Now
   * it is the mean of what the board holds — `leadFor` reads Duncan's typed
   * override where he has set one and works it out from approval to committed
   * where he hasn't, so this is the same figure he sees on the row.
   *
   * One decimal, because the old column had one and the number is a rough
   * indication rather than a measurement.
   */
  const leadValues = jobs.map((j) => j.lead).filter((n) => typeof n === "number" && n > 0);
  const avgLead = leadValues.length
    ? Math.round((leadValues.reduce((a, b) => a + b, 0) / leadValues.length) * 10) / 10
    : null;

  // Checked against the schedule already loaded above — no extra fetch.
  const knownBaseCrms = new Set(jobs.map((j) => baseCrm(j.crm)));
  const genNotScheduled = genResult != null && !knownBaseCrms.has(baseCrm(genResult.crm));
  const genFormatInvalid = genCrm.trim().length > 0 && !crmLooksValid(genCrm);

  const generateLink = useCallback(async () => {
    const crm = genCrm.trim();
    if (!crm) return;
    setGenLoading(true);
    setGenError(null);
    setGenResult(null);
    try {
      const res = await fetch(`/api/genlink?crm=${encodeURIComponent(crm)}`, { cache: "no-store" });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Couldn't generate a link.");
      const name = genName.trim();
      // Placeholder name travels in the link itself (no server storage) — the
      // client-tracker shows it as "coming soon" until the CRM hits the real
      // schedule, at which point it always uses the real name instead.
      const link = name ? `${json.link}?name=${encodeURIComponent(name)}` : json.link;
      setGenResult({ link, crm });
      setPendingLinks((prev) => [
        { crm, name, link, createdAt: Date.now() },
        ...prev.filter((p) => baseCrm(p.crm) !== baseCrm(crm)),
      ]);
    } catch (e) {
      setGenError(String(e.message || e));
    } finally {
      setGenLoading(false);
    }
  }, [genCrm, genName]);

  const removePendingLink = useCallback((crm) => {
    setPendingLinks((prev) => prev.filter((p) => p.crm !== crm));
  }, []);

  // Remaining this week: today 00:00 through Sunday 23:59 of the current week.
  const dow = today.getDay(); // 0=Sun, 1=Mon, ... 6=Sat
  const daysUntilSunday = (7 - dow) % 7; // Sun->0, Mon->6, Sat->1
  const weekEnd = new Date(today);
  weekEnd.setDate(today.getDate() + daysUntilSunday);

  const dueWeek = jobs.filter((j) => {
    if (!j.dispatch) return false;
    const d = new Date(j.dispatch + "T00:00:00");
    return d >= today && d <= weekEnd;
  }).length;
  const overdue = jobs.filter((j) => j.overdue).length;

  // Overdue = a job we're not delivering as promised. Either:
  //  (a) it has slipped — the effective dispatch date is later than the
  //      committed/promised date, or
  //  (b) its promised (committed) date is already in the past.
  const behindPromise = jobs.filter((j) => {
    if (!j.committed) return false;
    const committedD = new Date(j.committed + "T00:00:00");
    const slipped =
      j.dispatch && new Date(j.dispatch + "T00:00:00") > committedD;
    const promisePast = committedD < today;
    return slipped || promisePast;
  }).length;

  let list = jobs.filter(
    (j) =>
      j.crm.toLowerCase().includes(query.toLowerCase()) ||
      j.project.toLowerCase().includes(query.toLowerCase())
  );
  if (sortMode === "dispatch") {
    list = [...list].sort((a, b) => {
      if (!a.dispatch) return 1;
      if (!b.dispatch) return -1;
      return new Date(a.dispatch) - new Date(b.dispatch);
    });
  } else {
    list = [...list].sort((a, b) => (b.lead || 0) - (a.lead || 0));
  }

  return (
    <main
      style={{
        fontFamily: "Inter, system-ui, sans-serif",
        background: BRAND.bg,
        color: BRAND.ink,
        minHeight: "100vh",
        padding: "24px",
        boxSizing: "border-box",
      }}
    >
      {/* 1500, the width the boards use, and for the navigation rather than
          for this page's own content. At 900 the tab strip could not fit on
          one row, so it wrapped — and because the quiet links are pushed along
          with margin-left:auto, they ended up beside MONEY on the second row
          instead of out at the right. The same strip then read differently
          here than on every board it links to. */}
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
          {/* Logo beside the title rather than above it.

              Stacked, it made this header forty-six pixels taller than every
              other board's, so the tab strip and everything under it sat
              lower here than anywhere else — and this is the page people
              land on, so every other board looked like it had jumped. Beside
              it, the brand is still the first thing on the page and the
              header is the same height as the rest. */}
          {/* Out of the header's baseline alignment: with the logo first in
              the row it becomes what the baseline is measured from, which
              put this header a pixel taller than every other one. */}
          <div style={{ display: "flex", alignItems: "center", alignSelf: "center", gap: 14 }}>
            <img
              src="/decor-logo-white.png"
              alt="Decor Systems"
              style={{
                height: 34,
                width: "auto",
                display: "block",
                // Logo asset is white; this page's background is always pale, so render it black.
                filter: "brightness(0)",
              }}
            />
            <div>
              <h1 style={{ fontSize: 20, fontWeight: 600, margin: 0, letterSpacing: "-0.01em" }}>
                Production Schedule
              </h1>
              <p style={{ fontSize: 13, color: BRAND.sub, margin: "2px 0 0" }}>
                Decor Systems factory · live from the schedule board
              </p>
            </div>
          </div>
          <div style={{ textAlign: "right", fontSize: 12, color: BRAND.sub }}>
            <SignIn user={user} brand={BRAND} />
            <button
              onClick={loadHandovers}
              style={{
                border: `1px solid ${BRAND.line}`,
                background: BRAND.card,
                color: BRAND.ink,
                borderRadius: 8,
                padding: "6px 12px",
                fontSize: 13,
                cursor: "pointer",
                fontFamily: "inherit",
              }}
            >
              {loading ? "Refreshing…" : "Refresh"}
            </button>
            <div style={{ marginTop: 6 }}>
              {fetchedAt ? `Updated ${fmtTime(fetchedAt)}` : ""}
            </div>
          </div>
        </header>

        <Tabs
          current="schedule"
          tabs={caps.tabs}
          counts={{
            board: awaiting.length,
            materials: unordered.length,
            invoicing: handovers.filter((h) => (h.invoice?.state || "to_charge") !== "charged").length,
          }}
        />
        {error && (
          <div
            style={{
              background: "#fbeceb",
              border: `1px solid ${BRAND.red}`,
              color: BRAND.red,
              borderRadius: 8,
              padding: "10px 14px",
              fontSize: 13,
              marginBottom: 16,
            }}
          >
            Couldn't load the schedule. {error}
          </div>
        )}

        <HandoverNote awaiting={awaiting} unordered={unordered} />

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
            gap: 12,
            marginBottom: 20,
          }}
        >
          <Stat label="Active jobs" value={jobs.length} />
          <Stat label="Avg lead time" value={avgLead ?? "—"} suffix=" wks" />
          <Stat label="Remaining this week" value={dueWeek} />
          <Stat label="Overdue" value={behindPromise} tone={behindPromise ? BRAND.red : BRAND.ink} />
        </div>

        <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by CRM or project"
            style={{
              flex: 1,
              border: `1px solid ${BRAND.line}`,
              background: BRAND.card,
              borderRadius: 8,
              padding: "9px 12px",
              fontSize: 14,
              fontFamily: "inherit",
              color: BRAND.ink,
              outline: "none",
            }}
          />
          <button
            onClick={() => setSortMode(sortMode === "dispatch" ? "lead" : "dispatch")}
            style={{
              border: `1px solid ${BRAND.line}`,
              background: BRAND.card,
              color: BRAND.ink,
              borderRadius: 8,
              padding: "9px 14px",
              fontSize: 13,
              cursor: "pointer",
              fontFamily: "inherit",
              whiteSpace: "nowrap",
            }}
          >
            Sort: {sortMode === "dispatch" ? "Dispatch" : "Lead time"}
          </button>
        </div>

        <div
          style={{
            border: `1px solid ${BRAND.line}`,
            borderRadius: 12,
            overflow: "hidden",
            background: BRAND.card,
          }}
        >
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
            <thead>
              <tr style={{ background: BRAND.bg, textAlign: "left" }}>
                <Th w={90}>CRM</Th>
                <Th>Project</Th>
                <Th w={76}>Promised</Th>
                <Th w={76}>Dispatch</Th>
                <Th w={28}></Th>
                <Th w={54} right>
                  Lead
                </Th>
                <Th w={104}>Link</Th>
              </tr>
            </thead>
            <tbody>
              {list.map((j, i) => (
                <tr key={j.crm + j.project} style={{ borderTop: `1px solid ${BRAND.line}` }}>
                  <td
                    style={{
                      padding: "10px 14px",
                      fontFamily: "'SF Mono', ui-monospace, monospace",
                      fontSize: 13,
                      color: BRAND.sub,
                    }}
                  >
                    {j.crm}
                  </td>
                  <td style={{ padding: "10px 14px" }}>
                    {j.project}
                    {/*
                      Which line builds it, which this page never said.

                      A third of the book is fibre cement and every one of
                      them read here as an MDF job. "FC + std" rather than
                      "FC" where it runs on both, because the two are
                      different facts: one line's dates are not the job's,
                      and the job is not out until both have gone.
                    */}
                    {j.fc && (
                      <span
                        title={
                          j.bothLines
                            ? "Runs on both of Duncan's lines — the job is out when both halves have gone"
                            : "Fibre cement"
                        }
                        style={{
                          marginLeft: 8,
                          fontSize: 11,
                          color: BRAND.sub,
                          border: `1px solid ${BRAND.line}`,
                          borderRadius: 4,
                          padding: "1px 6px",
                        }}
                      >
                        {j.bothLines ? "FC + std" : "FC"}
                      </span>
                    )}
                    {/* One truck of several. The job itself is on no board
                        once it is split — the loads replace it. */}
                    {j.partOf && (
                      <span
                        title={`One load of ${j.partOf}, which goes out on more than one truck`}
                        style={{
                          marginLeft: 8,
                          fontSize: 11,
                          color: BRAND.sub,
                          border: `1px solid ${BRAND.line}`,
                          borderRadius: 4,
                          padding: "1px 6px",
                        }}
                      >
                        load of {j.partOf}
                      </span>
                    )}
                    {j.fromBoard && (
                      <span
                        title="Dated on the schedule board"
                        style={{
                          marginLeft: 8,
                          fontSize: 11,
                          color: BRAND.green,
                          border: `1px solid ${BRAND.green}`,
                          borderRadius: 4,
                          padding: "1px 6px",
                        }}
                      >
                        board
                      </span>
                    )}
                    {j.overdue && (
                      <span
                        style={{
                          marginLeft: 8,
                          fontSize: 11,
                          color: BRAND.red,
                          border: `1px solid ${BRAND.red}`,
                          borderRadius: 4,
                          padding: "1px 6px",
                        }}
                      >
                        overdue
                      </span>
                    )}
                  </td>
                  <td style={{ padding: "10px 14px", color: BRAND.sub }}>
                    {fmtDate(j.committed)}
                  </td>
                  <td
                    style={{
                      padding: "10px 14px",
                      color: j.committed && j.actual && j.committed !== j.actual ? BRAND.red : BRAND.sub,
                      fontWeight: j.committed && j.actual && j.committed !== j.actual ? 500 : 400,
                    }}
                  >
                    {fmtDate(j.dispatch)}
                  </td>
                  <td style={{ padding: "10px 6px", textAlign: "center" }}>
                    <AsanaFlag check={j.asanaCheck} />
                  </td>
                  <td
                    style={{
                      padding: "10px 14px",
                      textAlign: "right",
                      color: leadColor(j.lead),
                      fontWeight: 500,
                    }}
                  >
                    {j.lead != null ? j.lead : "—"}
                  </td>
                  <td style={{ padding: "10px 14px" }}>
                    <CopyLink link={j.clientLink} />
                  </td>
                </tr>
              ))}
              {list.length === 0 && !loading && (
                <tr>
                  <td colSpan={7} style={{ padding: "24px 14px", textAlign: "center", color: BRAND.sub }}>
                    No jobs match that filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <p style={{ fontSize: 11, color: BRAND.sub, marginTop: 14, textAlign: "center" }}>
          Lead time colour: green under 4.5 wks · amber 4.5–6 · red 6+.
        </p>

        <div
          style={{
            marginTop: 20,
            border: `1px solid ${BRAND.line}`,
            borderRadius: 12,
            background: BRAND.card,
            padding: 16,
          }}
        >
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>Generate client link</div>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              value={genCrm}
              onChange={(e) => {
                setGenCrm(e.target.value);
                setGenResult(null);
                setGenError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !genFormatInvalid) generateLink();
              }}
              placeholder="CRM number, e.g. 21811 or 21811-1"
              style={{
                flex: 1,
                border: `1px solid ${BRAND.line}`,
                background: BRAND.bg,
                borderRadius: 8,
                padding: "9px 12px",
                fontSize: 14,
                fontFamily: "inherit",
                color: BRAND.ink,
                outline: "none",
              }}
            />
            <button
              onClick={generateLink}
              disabled={!genCrm.trim() || genFormatInvalid || genLoading}
              style={{
                border: `1px solid ${BRAND.line}`,
                background: BRAND.card,
                color: BRAND.ink,
                borderRadius: 8,
                padding: "9px 16px",
                fontSize: 13,
                cursor: !genCrm.trim() || genFormatInvalid || genLoading ? "default" : "pointer",
                opacity: !genCrm.trim() || genFormatInvalid || genLoading ? 0.6 : 1,
                fontFamily: "inherit",
                whiteSpace: "nowrap",
              }}
            >
              {genLoading ? "Generating…" : "Generate"}
            </button>
          </div>

          <input
            value={genName}
            onChange={(e) => setGenName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !genFormatInvalid) generateLink();
            }}
            placeholder="Project name (optional — shown as a placeholder until it's in the schedule)"
            style={{
              width: "100%",
              boxSizing: "border-box",
              marginTop: 8,
              border: `1px solid ${BRAND.line}`,
              background: BRAND.bg,
              borderRadius: 8,
              padding: "9px 12px",
              fontSize: 13,
              fontFamily: "inherit",
              color: BRAND.ink,
              outline: "none",
            }}
          />

          {genFormatInvalid && !genError && (
            <div style={{ marginTop: 10, fontSize: 12, color: BRAND.sub }}>
              Doesn't look like a CRM number yet — e.g. 21811 or 21811-1.
            </div>
          )}

          {genError && (
            <div style={{ marginTop: 10, fontSize: 13, color: BRAND.red }}>{genError}</div>
          )}

          {genResult && (
            <div style={{ marginTop: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <span
                  style={{
                    fontSize: 13,
                    color: BRAND.sub,
                    fontFamily: "'SF Mono', ui-monospace, monospace",
                    wordBreak: "break-all",
                  }}
                >
                  {genResult.link}
                </span>
                <CopyLink link={genResult.link} />
              </div>
              {genNotScheduled && (
                <div style={{ marginTop: 8, fontSize: 12, color: BRAND.sub }}>
                  This CRM isn't in the current schedule yet — the link is still valid and will
                  start working as soon as the job appears.
                </div>
              )}
            </div>
          )}

          {pendingLinks.length > 0 && (
            <div style={{ marginTop: 16, paddingTop: 14, borderTop: `1px solid ${BRAND.line}` }}>
              <div style={{ fontSize: 12, color: BRAND.sub, marginBottom: 8 }}>
                Pending links (saved in this browser only)
              </div>
              {pendingLinks.map((p) => {
                const scheduled = knownBaseCrms.has(baseCrm(p.crm));
                return (
                  <div
                    key={p.crm}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      flexWrap: "wrap",
                      padding: "8px 0",
                      borderTop: `1px solid ${BRAND.line}`,
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 160 }}>
                      <div style={{ fontSize: 13 }}>{p.name || p.crm}</div>
                      <div style={{ fontSize: 11, color: BRAND.sub }}>
                        {p.crm}
                        {" · "}
                        <span style={{ color: scheduled ? BRAND.green : BRAND.amber }}>
                          {scheduled ? "Now in schedule" : "Not scheduled yet"}
                        </span>
                      </div>
                    </div>
                    <CopyLink link={p.link} />
                    <button
                      onClick={() => removePendingLink(p.crm)}
                      title="Remove from this list"
                      style={{
                        border: `1px solid ${BRAND.line}`,
                        background: BRAND.bg,
                        color: BRAND.sub,
                        borderRadius: 6,
                        padding: "4px 8px",
                        fontSize: 12,
                        cursor: "pointer",
                        fontFamily: "inherit",
                      }}
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div
          style={{
            marginTop: 28,
            paddingTop: 16,
            borderTop: `1px solid ${BRAND.line}`,
            textAlign: "center",
            fontSize: 11,
            fontWeight: 600,
            letterSpacing: "0.12em",
            color: BRAND.blue,
          }}
        >
          BY LYPHEX
        </div>
      </div>
    </main>
  );
}

// Cross-check against the "3. Production" Asana board: red "!" when the
// dispatch date doesn't line up with Asana's Due date (or the job couldn't be
// matched/verified there); green tick when it's confirmed aligned.
// One line above the schedule, not a section: the schedule is what the company
// reads this page for, and handover queues live on their own tabs.
function HandoverNote({ awaiting, unordered }) {
  if (!awaiting?.length && !unordered?.length) return null;

  return (
    <p
      style={{
        fontSize: 13,
        color: BRAND.sub,
        margin: "0 0 16px",
        display: "flex",
        gap: 14,
        flexWrap: "wrap",
      }}
    >
      {awaiting.length > 0 && (
        <span>
          <strong style={{ color: BRAND.ink }}>{awaiting.length}</strong>{" "}
          {awaiting.length === 1 ? "project" : "projects"} awaiting a date ·{" "}
          <a href="/board" style={{ color: BRAND.blue }}>
            view
          </a>
        </span>
      )}
      {unordered.length > 0 && (
        <span>
          <strong style={{ color: BRAND.ink }}>{unordered.length}</strong> material{" "}
          {unordered.length === 1 ? "order" : "orders"} not yet placed ·{" "}
          <a href="/materials" style={{ color: BRAND.blue }}>
            view
          </a>
        </span>
      )}
    </p>
  );
}

function AsanaFlag({ check }) {
  if (!check) return null;
  const warn = check.status === "warn";
  let title = "";
  if (check.reason === "match") title = `Matches Asana — ${check.taskName} (due ${fmtDate(check.asanaDue)})`;
  else if (check.reason === "date_mismatch")
    title = `Dispatch date doesn't match Asana — ${check.taskName}: due ${fmtDate(check.asanaDue)}`;
  else if (check.reason === "no_match") title = "No matching Asana task found for this CRM/handover";
  else if (check.reason === "ambiguous")
    title = `Multiple Asana tasks match this CRM/handover — can't verify:\n${check.candidates
      .map((c) => `${c.name} (due ${fmtDate(c.due)})`)
      .join("\n")}`;
  else if (check.reason === "asana_unavailable") title = `Asana check unavailable: ${check.error || "unknown error"}`;

  return (
    <span
      title={title}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: 18,
        height: 18,
        borderRadius: 4,
        background: warn ? BRAND.red : "transparent",
        color: warn ? "#ffffff" : BRAND.green,
        fontSize: 12,
        fontWeight: 700,
        lineHeight: 1,
      }}
    >
      {warn ? "!" : "✓"}
    </span>
  );
}

function Stat({ label, value, suffix = "", tone }) {
  return (
    <div style={{ background: "#ffffff", border: "1px solid #e5e1d8", borderRadius: 10, padding: "14px 16px" }}>
      <div style={{ fontSize: 12, color: "#6b6862", marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 600, color: tone || "#1c1b19" }}>
        {value}
        {suffix && <span style={{ fontSize: 13, color: "#6b6862", fontWeight: 400 }}>{suffix}</span>}
      </div>
    </div>
  );
}

function CopyLink({ link }) {
  const [copied, setCopied] = useState(false);
  if (!link) return <span style={{ color: "#c9c5bc", fontSize: 12 }}>—</span>;
  const view = () => {
    window.open(link, "_blank", "noopener,noreferrer");
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      window.prompt("Copy this client link:", link);
    }
  };
  const btnStyle = {
    border: "1px solid #e5e1d8",
    background: "#ffffff",
    color: "#004CFB",
    borderRadius: 6,
    padding: "4px 10px",
    fontSize: 12,
    cursor: "pointer",
    fontFamily: "inherit",
    whiteSpace: "nowrap",
  };
  return (
    <div style={{ display: "flex", gap: 6 }}>
      <button onClick={view} title={link} style={btnStyle}>
        View
      </button>
      <button
        onClick={copy}
        title={link}
        style={{
          ...btnStyle,
          background: copied ? "#e2efda" : "#ffffff",
          color: copied ? "#3B6D11" : "#004CFB",
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function Th({ children, w, right }) {
  return (
    <th
      style={{
        padding: "10px 14px",
        fontWeight: 500,
        color: "#6b6862",
        fontSize: 13,
        width: w,
        textAlign: right ? "right" : "left",
      }}
    >
      {children}
    </th>
  );
}
