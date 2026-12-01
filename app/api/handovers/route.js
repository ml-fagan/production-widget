import { fetchLoggedHandovers, splitByScheduled, closedownsSeen } from "../../../lib/handovers.js";
import { tokenForCrm } from "../../../lib/token.js";
import {
  fetchProductionTasks,
  buildAsanaLookup,
  checkAgainstAsana,
} from "../../../lib/asana.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// Handovers Mitch has logged, split by whether the schedule has caught up yet.
// "awaiting" is Duncan's queue: jobs that exist and need a date. Nothing here
// is a to-do list anyone has to tick off — a job leaves the queue the moment a
// row for it appears in the spreadsheet.
//
// Behind the staff password like the rest of the feed: this is internal data,
// and the browser calling it is already unlocked.

const TRACKER_BASE = process.env.TRACKER_BASE_URL || "";

export async function GET(req) {
  // The Asana cross-check is only worth its round trip on the page that shows
  // it, and this route feeds five. The production schedule asks for it; the
  // ordering and stock boards don't, and shouldn't wait on Asana to load.
  const wantsAsana = new URL(req.url).searchParams.get("asana") === "1";
  try {
    const handovers = await fetchLoggedHandovers();

    // Jobs dated on the board never had this: the check lived in the schedule
    // route, which only ever sees the spreadsheet, so a board job showed a
    // blank where every other row showed a tick. Same lookup, same rule —
    // Asana's due date against the date the job is committed to.
    const asana = wantsAsana
      ? await fetchProductionTasks()
          .then((tasks) => ({ lookup: buildAsanaLookup(tasks) }))
          // A cross-check, not the source of truth: the queue still answers if
          // Asana is unreachable or ASANA_TOKEN isn't set.
          .catch((err) => ({ lookup: null, error: String(err.message || err) }))
      : null;

    /**
     * One job's row against one Asana task.
     *
     * `schedule` is deliberately the RESOLVED one — `jobSchedule`, the two
     * production lines reconciled into a single pair of dates. It used to be
     * the raw `h.schedule`, which is only the first line's, so on a job
     * running on both the flag was comparing a date the row wasn't showing.
     */
    const checkOne = (crm, schedule) => {
      if (!asana) return null;
      if (!asana.lookup) return { status: "warn", reason: "asana_unavailable", error: asana.error };
      return checkAgainstAsana(
        {
          crm,
          // What the row shows as Dispatch: the date it actually went, or the
          // date it's committed to until then.
          dispatch: schedule?.actualDate || schedule?.committedDate || null,
        },
        asana.lookup
      );
    };

    // The client link is built here, not in the browser: the token is an HMAC
    // and LINK_SECRET must stay server-side. The token is derived from the CRM
    // alone, so a link already given to a client keeps working — including the
    // ones issued while the schedule came off the spreadsheet.
    const withLinks = handovers.map((h) => ({
      ...h,
      clientLink: TRACKER_BASE
        ? `${TRACKER_BASE.replace(/\/$/, "")}/p/${tokenForCrm(h.jobId)}`
        : null,
      asanaCheck: checkOne(h.jobId, h.jobSchedule),
      /**
       * A split job is checked LOAD BY LOAD, on each load's own CRM and each
       * load's own date.
       *
       * Duncan splits a handover when it won't go on one truck, and both
       * systems then carry the loads rather than the job: the board holds
       * 21027-1-1, -1-2 and -1-3, and so does Asana. The parent 21027-1 is
       * not a task anywhere and never will be.
       *
       * This checked the parent and stamped that one answer on every load, so
       * all three rows wore a miss for a job nobody had made a task for —
       * while each load's own date matched Asana to the day. Mick, 1 December:
       * "when Duncan has to split a handover into multiple parts, the new CRM
       * on the schedule board searches the new CRM in Asana, and that date."
       */
      despatch: (h.despatch ?? []).map((part) => ({
        ...part,
        asanaCheck: checkOne(part.jobId, part.jobSchedule),
      })),
    }));

    const { awaiting, scheduled } = splitByScheduled(withLinks);
    return Response.json(
      {
        ok: true,
        awaiting,
        scheduled,
        // The days the factory is shut, so every lead on the board is measured
        // across the days somebody was actually here. See lib/closedowns.
        closedowns: closedownsSeen(),
        fetchedAt: new Date().toISOString(),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return Response.json(
      { ok: false, error: String(err.message || err) },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
