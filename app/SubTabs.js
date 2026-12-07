"use client";

import "./shared.css";

// The second and third levels of navigation, in one place.
//
// The first level is Tabs.js: folder tabs in four groups, which is "where in
// the company am I". Below that, most boards split again — Stock into On hand
// / Tracking / Factory layout, Material orders into five, Invoicing into
// three — and every one of those had been written out by hand where it was
// needed. Six pages, four different appearances: a grey capsule on two, an
// underline rule on two, solid ink pills on one, and bold-vs-grey text on
// another. Nothing was wrong with any of them on its own; together they meant
// the same click looked like four different kinds of thing depending on which
// board you'd opened.
//
// So there are exactly two levels under the tabs, and they are not
// interchangeable:
//
//   level 2 — a segmented capsule. One board, several views of it. The
//             capsule is a single object with a piece of it lit, which is
//             what switching views is.
//   level 3 — an underline rule. A cut within the view you're already in,
//             like Tracking's by-project or by-material. Lighter than the
//             capsule, because it is a smaller decision.
//
// Depth reads the same on every board now: capsule then rule, never rule then
// capsule, and never a rule at level 2 on one page and a capsule at level 2 on
// the next.

/**
 * A count beside a label.
 *
 * Plain and muted by default: on most of these the number is context, not a
 * summons. `tone: "warn"` is for the ones that are — orders going past their
 * chase date, and nothing else — and gets the red chip, so that red keeps
 * meaning one thing across the whole app.
 */
function Count({ value, tone, active }) {
  if (!value) return null;
  if (tone === "warn") return <span className="sub-count-warn">{value}</span>;
  return <span className={`sub-count${active ? " sub-count-on" : ""}`}>{value}</span>;
}

export default function SubTabs({ items, current, onChange, level = 2 }) {
  const shown = items.filter(Boolean);
  if (shown.length < 2) return null;

  if (level === 3) {
    return (
      <div className="sub-rule">
        {shown.map((item) => {
          const active = item.key === current;
          return (
            <button
              key={item.key}
              onClick={() => onChange(item.key)}
              title={item.title}
              className={`sub-underline${active ? " sub-underline-on" : ""}`}
            >
              {item.label}
              <Count value={item.count} tone={item.tone} active={active} />
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="sub-tray">
      {shown.map((item) => {
        const active = item.key === current;
        return (
          <button
            key={item.key}
            onClick={() => onChange(item.key)}
            title={item.title}
            className={`sub-pill${active ? " sub-pill-on" : ""}`}
          >
            {item.label}
            <Count value={item.count} tone={item.tone} active={active} />
          </button>
        );
      })}
    </div>
  );
}
