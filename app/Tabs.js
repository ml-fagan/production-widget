"use client";

import "./shared.css";

// Shared tab strip, in four groups.
//
// The boards clustered by themselves as they were built — two about the day's
// production, two about material, two about the warehouse — and by nine of
// them the row had no order to it at all. Grouping them puts each person's
// working set together and everything else out of the way.
//
// Deliberately still ONE row of tabs rather than categories with a second row
// under them. Two of these boards already carry their own sub-tabs: Stock has
// On hand / Tracking / Factory layout, Material orders has five. A category
// row above those would be three rows of navigation before the first number on
// the page, and the middle one would be doing the least work of the three.
//
// The production schedule isn't on the strip at all. Nobody acts on it — it is
// every dated job in one list, assembled from the records the boards already
// keep — and it sat first in a row of things people do act on. It's the company
// overview, so it reads as one: a quiet link, beside the other things that
// aren't the work.

const GROUPS = [
  { key: "production", label: "Production" },
  { key: "material", label: "Material" },
  { key: "warehouse", label: "Warehouse" },
  { key: "money", label: "Money" },
  // Last, at the far end of the strip. It sat first for a while on the
  // argument that a job starts with a client signing — true, and the wrong
  // reason to put it there. The first four groups are the factory's day and
  // most people on this app live in one of them; a group almost nobody holds
  // belongs at the edge rather than in front of everybody's working set.
  { key: "projects", label: "Projects" },
];

const TABS = [
  {
    key: "board",
    label: "Schedule board",
    href: "/board",
    group: "production",
    title: "Dates, priority and where each job is up to",
  },
  {
    key: "allocation",
    label: "Allocation",
    href: "/allocation",
    group: "production",
    title: "Who's on which step today",
  },
  {
    // Anything sitting with a client and going quiet: drawings issued, and
    // accounts nobody has spoken to. Called "Tasks" rather than "Drafting"
    // since the accounts came in — they are Veronica's, not the drafters'.
    // The key and the route stay `drafting`: they are what the access model
    // and the Firestore collection are named, and bookmarks point at them.
    key: "drafting",
    /*
     * "Drafting", not "Tasks".
     *
     * The brief's naming section: the nav label and the page heading must
     * read the same, because staff navigate by the label and then look for
     * it as a heading — and when the two disagree nobody is certain they
     * are on the right board. The route is already /drafting and the page
     * already says Drafting; this was the odd one out.
     */
    label: "Drafting",
    href: "/drafting",
    group: "production",
    title: "Drawings out with clients and accounts going quiet — how long since anybody touched each",
  },
  {
    key: "materials",
    // Short inside a group: "Material orders" under a heading that already
    // says Material is the same word twice.
    label: "Orders",
    href: "/materials",
    group: "material",
    title: "What to order, from whom, and what's still coming",
  },
  {
    key: "materiallist",
    label: "List",
    href: "/material-list",
    group: "material",
    title: "Every finish we buy, and who supplies it — what everything else picks from",
  },
  {
    key: "warehouse",
    label: "Deliveries",
    href: "/warehouse",
    group: "warehouse",
    title: "Deliveries expected — tick one off as it comes through the door",
  },
  {
    // Alice keeps it, but most of what happens to it happens on the floor:
    // counting bays, putting material on racks, adding stock where it sits.
    key: "stock",
    label: "Stock",
    href: "/material-stock",
    group: "warehouse",
    title: "What's on the racks, where it is, and what's spoken for",
  },
  { key: "invoicing", label: "Invoicing", href: "/invoicing", group: "money" },
  {
    // A client buying stock we already hold: no handover, no schedule, no job
    // number. It only touches this system when it's time to invoice.
    key: "shelforders",
    label: "Off the shelf",
    href: "/shelf-orders",
    group: "money",
    title: "Stock orders with no job behind them — take one, and chase it",
  },
  {
    // The sales templates as one calculator. Money's because what it produces
    // is a price, and it rides on the same grant as the other two.
    key: "costing",
    label: "Costing",
    href: "/costing",
    group: "money",
    title: "Cost and sell price for DecorZen, flat panel, slat, baffle and metal ceiling jobs",
  },
  {
    // What happened to every project, and when — assembled from the stamps
    // the other boards already keep. It replaced the projects board that sat
    // here: that was a tile per project with five circles on it, and the
    // project managers' real board lives in the handover app.
    //
    // Only rendered for whoever has been granted Timeline by name. It crosses
    // every area at once — the quote, the orders, the dates, the invoice — so
    // it is not implied by holding any one of them. See `timeline` on Access.
    key: "timeline",
    label: "Timeline",
    href: "/timeline",
    group: "projects",
    title: "What happened to every project, and when — read-only",
  },

  // Below the line, off to the side: the things that aren't the day's work. A
  // folder tab says "a place your job takes you"; these aren't that.
  {
    key: "schedule",
    label: "Overview",
    href: "/",
    quiet: true,
    title: "The whole factory's schedule, from the dates on the board — read-only",
  },
  {
    key: "handover",
    label: "Handover",
    href: "https://decorhandover.lyphex.com",
    external: true,
    quiet: true,
    title: "Create or edit a handover — opens the handover app",
  },
  {
    /**
     * The project managers' boards, which live in the handover app.
     *
     * Straight to /projects rather than to the app's front door, because
     * going via Handover and then finding it is the whole thing this is
     * here to stop — Mick, 1 December: "so I don't have to go to handover
     * to get to it".
     *
     * The key is `projectboards`, not `projects`: the GROUPS list above
     * already uses `projects` for the folder that holds the Timeline, and
     * two different things under one name in one file is a trap for whoever
     * reads it next.
     *
     * Gated on the Projects area, granted in the handover app's access.ts.
     * Deliberately NOT in the optimistic tab list in lib/useCapabilities:
     * four people hold Projects, so showing it to everybody for the second
     * before the server answers would be a tab that appears and vanishes on
     * most people's screens — the same reason Access is left out of it.
     */
    key: "projectboards",
    label: "Projects",
    href: "https://decorhandover.lyphex.com/projects",
    external: true,
    quiet: true,
    title: "Project manager boards — what is late, what is waiting on a client",
  },
  {
    // Only rendered for whoever holds Admin — see `tabs` on the capabilities.
    key: "access",
    label: "Access",
    href: "/access",
    quiet: true,
    title: "Who can see and change what",
  },
  {
    // Quiet, because it is a thing you go and check rather than a board you
    // work from — the same reason Access and the overview sit here.
    key: "activity",
    label: "Activity",
    href: "/activity",
    quiet: true,
    title: "Who changed what, and when",
  },
  {
    key: "requests",
    label: "Request a change",
    href: "/requests",
    quiet: true,
    title: "Ask for something these screens don't do yet",
  },
  // Reference tool, not part of this app — opens in a new tab so nobody loses
  // their place. Never renders active, since no page passes this key.
  //
  // `always` because it isn't ours to gate: published acoustic data anyone can
  // read, and the only link that bypasses the role list.
  {
    key: "acoustics",
    label: "Acoustic data",
    href: "https://acoustics.lyphex.com",
    external: true,
    always: true,
    quiet: true,
    title: "Tested NRC and absorption coefficients — opens in a new tab",
  },
];

function Tab({ tab, active, count }) {
  return (
    <a
      href={tab.href}
      target={tab.external ? "_blank" : undefined}
      rel={tab.external ? "noreferrer" : undefined}
      title={tab.title}
      className={`nav-tab${active ? " nav-tab-on" : ""}`}
    >
      {tab.label}
      {count > 0 && <span className="nav-count">{count}</span>}
    </a>
  );
}

export default function Tabs({ current, counts = {}, tabs = null }) {
  // A board this person can't use is a board in the way. The floor gets the
  // two schedules; everyone else gets the lot.
  // Filtered on the role's own list. `external` is about where a link opens,
  // not about who may see it — the two were the same test until the handover
  // app moved to this line, which quietly showed it to the floor. Only the
  // acoustic reference is exempt, and it says so.
  const visible = tabs ? TABS.filter((t) => tabs.includes(t.key) || t.always) : TABS;
  const quiet = visible.filter((t) => t.quiet);
  const groups = GROUPS.map((g) => ({
    ...g,
    tabs: visible.filter((t) => t.group === g.key),
  })).filter((g) => g.tabs.length > 0);

  return (
    <nav className="nav">
      {groups.map((group) => (
        <div key={group.key} className="nav-group">
          <span className="nav-label">{group.label}</span>
          <div className="nav-row">
            {group.tabs.map((tab) => (
              <Tab
                key={tab.key}
                tab={tab}
                active={tab.key === current}
                count={counts[tab.key]}
              />
            ))}
          </div>
        </div>
      ))}

      {/* Pushed to the far end and wrapping under on a narrow screen. Plain
          links, because none of them is a place the day's work happens. */}
      <div className="nav-quiet">
        {quiet.map((tab) => {
          const active = tab.key === current;
          return (
            <a
              key={tab.key}
              href={tab.href}
              target={tab.external ? "_blank" : undefined}
              rel={tab.external ? "noreferrer" : undefined}
              title={tab.title}
              className={`nav-link${active ? " nav-link-on" : ""}`}
            >
              {tab.label}
              {tab.external && (
                <span aria-hidden="true" className="nav-out">
                  ↗
                </span>
              )}
            </a>
          );
        })}
      </div>
    </nav>
  );
}
