"use client";

import { useCallback, useEffect, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import Tabs from "../Tabs.js";
import SubTabs from "../SubTabs.js";
import SignIn from "../SignIn.js";
import { auth, firebaseConfigured } from "../../lib/firebaseClient.js";
import { useCapabilities } from "../../lib/useCapabilities.js";
import { PAGE_WIDTH, HEADER_HEIGHT, HEADER_GAP } from "../../lib/layout.js";
import "./material-list.css";

// The material list — one register of what this company buys.
//
// It exists because the alternative was everybody typing. The picking list
// said "Blackbutt NTV", the rack card said "Blackbutt", the register held one
// product as two, and a job drew 28 sheets that as far as the numbers were
// concerned had never been bought. Six materials were in that state before
// this page existed.
//
// Keyed on the finish, because that's how the factory talks about material and
// how the racks are organised — substrate, thickness and size are how you
// narrow it down afterwards, not what it's called.
//
// Mitch keeps it. Everyone else picks from it: the picking list, Alice's stock
// and her pre-orders all offer these words and nothing else, so what's ordered,
// what's on the racks and what a job is waiting for are the same string.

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

function fmtStamp(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/**
 * How a face is textured — Laminex's surface finishes.
 *
 * Mick, 16 December: "on the handover, where you put in the finish. Can
 * this be added to the material list instead and not on the handover?"
 *
 * It was a dropdown on every material line of every handover for a day,
 * which asked the same question on every job and let two people answer it
 * differently. Elegant Oak is Chalk whoever is ordering it, so it is said
 * once, here, on the row Mitch already keeps.
 *
 * Blank is NA and means nobody has said — right for every row on this list
 * today, and for everything that is not a pressed decorative board.
 */
const SURFACES = ["Chalk", "Natural", "Absolute Grain"];

export default function MaterialListPage() {
  /**
   * Two lists, kept the same way by the same person.
   *
   * The finishes, and the boards they're pressed onto. Substrates used to be
   * a fixed set in the code on the reasoning that a board isn't a product —
   * true, and beside the point: the day a new board arrives it is still Mitch
   * who knows, and it was still a deploy.
   */
  const [kind, setKind] = useState("finish");
  const [finishes, setFinishes] = useState([]);
  const [substrates, setSubstrates] = useState([]);
  const materials = kind === "substrate" ? substrates : finishes;
  const setMaterials = kind === "substrate" ? setSubstrates : setFinishes;
  // What one of these is called on screen, so every label, placeholder and
  // empty state says the word the person is looking at.
  const noun = kind === "substrate" ? "substrate" : "finish";
  const Noun = kind === "substrate" ? "Substrate" : "Finish";
  const [error, setError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [user, setUser] = useState(null);
  const caps = useCapabilities(user);
  // Keeping the list is the same right as writing a handover: Mitch's, and the
  // managers'. Deliberately not Alice's — the moment ordering can add to the
  // list, ordering starts adding spellings.
  const canEdit = caps.handover;
  const [saving, setSaving] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [draft, setDraft] = useState({ finish: "", decor: "", surface: "", supplier: "", note: "" });
  const [editId, setEditId] = useState(null);
  const [edit, setEdit] = useState({ finish: "", decor: "", surface: "", supplier: "", note: "" });
  const [showRetired, setShowRetired] = useState(false);

  useEffect(() => {
    if (!firebaseConfigured()) return;
    return onAuthStateChanged(auth(), setUser);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/material-list", { cache: "no-store" });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Failed to load the material list");
      setFinishes(json.materials || []);
      setSubstrates(json.substrates || []);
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
      setActionError("Sign in first — every change to the list is recorded against a name.");
      return false;
    }
    setSaving(true);
    setActionError(null);
    try {
      const idToken = await current.getIdToken();
      const res = await fetch("/api/material-list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Which list this change belongs to travels with it; the answer comes
        // back as that list, so it lands where it came from.
        body: JSON.stringify({ kind, ...payload, idToken }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Save failed");
      setMaterials(json.materials || []);
      return true;
    } catch (e) {
      setActionError(String(e.message || e));
      return false;
    } finally {
      setSaving(false);
    }
    // Rebuilt when the list being edited changes: it carries the kind, and
    // puts the answer back into that list's own state.
  }, [kind, setMaterials]);

  const q = query.trim().toLowerCase();
  const shown = materials
    .filter((m) => (showRetired ? true : m.active))
    .filter(
      (m) => !q || [m.finish, m.decor, m.surface, m.supplier, m.note].join(" ").toLowerCase().includes(q)
    );
  const retiredCount = materials.filter((m) => !m.active).length;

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
    padding: "6px 10px",
    borderBottom: `1px solid ${BRAND.line}`,
    fontSize: 13,
  };
  const input = {
    border: `1px solid ${BRAND.line}`,
    borderRadius: 4,
    padding: "6px 8px",
    fontSize: 13,
    fontFamily: "inherit",
    width: "100%",
    boxSizing: "border-box",
  };

  return (
    <main className="ml">
      {/* 1500 for the header and the tab strip, the same as the boards: the
          strip needs about 1223px for one row, and 1100 wrapped it. The list
          itself keeps its own narrower column below. */}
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
              Material list
            </h1>
            <p style={{ fontSize: 13, color: BRAND.sub, margin: "2px 0 0" }}>
              {kind === "substrate"
                ? "Every board a finish gets pressed onto. The handover, the pre-order and the rack card all pick from here."
                : "Every finish this company buys, and who supplies it. Everything else picks from here."}
            </p>
          </div>
          <div style={{ textAlign: "right", fontSize: 12, color: BRAND.sub }}>
            <SignIn user={user} brand={BRAND} />
            <button onClick={load} className="ml-btn" style={{ padding: "6px 12px", fontSize: 13 }}>
              {loading ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </header>

        <Tabs tabs={caps.tabs} current="materiallist" />

        <div style={{ maxWidth: 1100 }}>
        <SubTabs
          items={[
            { key: "finish", label: "Finishes", count: finishes.filter((m) => m.active).length },
            {
              key: "substrate",
              label: "Substrates",
              count: substrates.filter((m) => m.active).length,
            },
          ]}
          current={kind}
          onChange={(next) => {
            setKind(next);
            // The row being edited and the half-typed new one belong to the
            // list they were started on.
            setEditId(null);
            setShowAdd(false);
            setDraft({ finish: "", decor: "", surface: "", supplier: "", note: "" });
          }}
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
              border: `1px solid ${BRAND.red}`,
              color: BRAND.red,
              borderRadius: 8,
              padding: "10px 14px",
              fontSize: 13,
              marginBottom: 16,
            }}
          >
            Couldn&apos;t load the material list. {error}
          </div>
        )}

        <div style={{ display: "flex", gap: 8, marginBottom: 16, alignItems: "center" }}>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Filter by ${noun}, supplier or note`}
            className="ml-field" style={{ flex: 1 }}
          />
          {retiredCount > 0 && (
            <button onClick={() => setShowRetired((v) => !v)} className="ml-btn">
              {showRetired ? "Hide retired" : `Show retired (${retiredCount})`}
            </button>
          )}
          {canEdit && kind === "finish" && finishes.some((m) => m.active && !m.decor) && (
            <button
              onClick={() => send({ action: "seed-decor" })}
              disabled={saving}
              title="Work out the timber behind each finish, for anything that hasn't got one. It's a guess you can correct."
              className="ml-btn" style={{ color: BRAND.green }}
            >
              {saving
                ? "Filling in…"
                : `Fill in Decor (${finishes.filter((m) => m.active && !m.decor).length})`}
            </button>
          )}
          {canEdit && (
            <button
              onClick={() => setShowAdd((v) => !v)}
              className="ml-btn" style={{ background: BRAND.green,
                borderColor: BRAND.green,
                color: "#fff",
                padding: "8px 16px",
                fontSize: 13 }}
            >
              + Add material
            </button>
          )}
        </div>

        {showAdd && canEdit && (
          <div
            style={{
              background: BRAND.card,
              border: `1px solid ${BRAND.line}`,
              borderRadius: 8,
              padding: 16,
              marginBottom: 16,
            }}
          >
            <div
              style={{
                display: "grid",
                gridTemplateColumns: kind === "finish" ? "2fr 1fr 1fr 2fr" : "2fr 1fr 2fr",
                gap: 8,
                marginBottom: 10,
              }}
            >
              <div>
                <label className="ml-hint">{Noun}</label>
                <input
                  className="ml-field"
                  autoFocus
                  value={draft.finish}
                  onChange={(e) => setDraft((d) => ({ ...d, finish: e.target.value }))}
                  placeholder="As everyone should say it — e.g. Blackbutt NTV"
                />
              </div>
              {kind === "finish" && (
                <div>
                  <label
                    className="ml-hint"
                    title="The timber, with the range taken off. Left blank it's worked out from the name, and you can change it after."
                  >
                    Decor
                  </label>
                  <input
                    className="ml-field"
                    value={draft.decor}
                    onChange={(e) => setDraft((d) => ({ ...d, decor: e.target.value }))}
                    placeholder="Tasmanian Oak"
                  />
                </div>
              )}
              {kind === "finish" && (
                <div>
                  <label
                    className="ml-hint"
                    title="Chalk, Natural or Absolute Grain. Part of what gets ordered — two surfaces of one finish are two products at the supplier."
                  >
                    Surface
                  </label>
                  <select
                    className="ml-field"
                    value={draft.surface}
                    onChange={(e) => setDraft((d) => ({ ...d, surface: e.target.value }))}
                  >
                    <option value="">NA</option>
                    {SURFACES.map((x) => (
                      <option key={x} value={x}>
                        {x}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="ml-hint">Supplier</label>
                <input
                  className="ml-field"
                  value={draft.supplier}
                  onChange={(e) => setDraft((d) => ({ ...d, supplier: e.target.value }))}
                />
              </div>
              <div>
                <label className="ml-hint">Note (optional)</label>
                <input
                  className="ml-field"
                  value={draft.note}
                  onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
                  placeholder="Lead time, minimum order, who to ring"
                />
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                disabled={saving || !draft.finish.trim()}
                onClick={async () => {
                  const ok = await send({ action: "add", ...draft });
                  if (ok) {
                    setDraft({ finish: "", decor: "", surface: "", supplier: "", note: "" });
                    setShowAdd(false);
                  }
                }}
                className="ml-btn" style={{ background: BRAND.green,
                  borderColor: BRAND.green,
                  color: "#fff",
                  padding: "6px 16px",
                  fontSize: 13,
                  opacity: saving || !draft.finish.trim() ? 0.6 : 1 }}
              >
                {saving ? "Saving…" : "Add to the list"}
              </button>
              <button onClick={() => setShowAdd(false)} className="ml-btn" style={{ padding: "6px 16px", fontSize: 13 }}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {!loading && materials.length === 0 && (
          <div
            style={{
              background: BRAND.card,
              border: `1px solid ${BRAND.line}`,
              borderRadius: 8,
              padding: "16px 18px",
              fontSize: 13,
            }}
          >
            <p style={{ margin: "0 0 10px" }}>
              Nothing on this list yet. Start it from the {noun}s the handover form already offers
              — they come across as they are, and you can edit, add to and retire them from here
              afterwards.
            </p>
            {canEdit && (
              <button
                onClick={() => send({ action: "seed" })}
                disabled={saving}
                className="ml-btn" style={{ background: BRAND.green,
                  borderColor: BRAND.green,
                  color: "#fff",
                  padding: "6px 16px",
                  fontSize: 13 }}
              >
                {saving ? "Starting…" : `Start the list from the current ${noun}s`}
              </button>
            )}
          </div>
        )}

        {shown.length > 0 && (
          <div
            style={{
              background: BRAND.card,
              border: `1px solid ${BRAND.line}`,
              borderRadius: 8,
              overflow: "hidden",
            }}
          >
            <table style={{ borderCollapse: "collapse", width: "100%" }}>
              <thead>
                <tr>
                  <th className="ml-th">{Noun}</th>
                  {kind === "finish" && (
                    <th
                      className="ml-th"
                      title="The timber, with the range taken off. Smartlook Tasmanian Oak and Tasmanian Oak G2S are one timber, and the stock register groups by it."
                    >
                      Decor
                    </th>
                  )}
                  {kind === "finish" && (
                    <th
                      className="ml-th"
                      title="Chalk, Natural or Absolute Grain. Said once here rather than on every handover."
                    >
                      Surface
                    </th>
                  )}
                  <th className="ml-th">Supplier</th>
                  <th className="ml-th">Note</th>
                  <th className="ml-th">Added</th>
                  <th className="ml-th">Last change</th>
                  <th className="ml-th"></th>
                </tr>
              </thead>
              <tbody>
                {shown.map((m) => {
                  const editing = editId === m.id;
                  return (
                    <tr key={m.id} style={m.active ? undefined : { background: "#faf9f6", color: BRAND.sub }}>
                      <td className="ml-td" style={{ fontWeight: 500 }}>
                        {editing ? (
                          <input
                            className="ml-field"
                            value={edit.finish}
                            onChange={(e) => setEdit((x) => ({ ...x, finish: e.target.value }))}
                          />
                        ) : (
                          <>
                            {m.finish}
                            {!m.active && (
                              <span style={{ marginLeft: 6, fontSize: 11, color: BRAND.sub }}>retired</span>
                            )}
                          </>
                        )}
                      </td>
                      {kind === "finish" && (
                        <td className="ml-td">
                          {editing ? (
                            <input
                              className="ml-field"
                              value={edit.decor}
                              placeholder="Tasmanian Oak"
                              onChange={(e) => setEdit((x) => ({ ...x, decor: e.target.value }))}
                            />
                          ) : (
                            m.decor || <span style={{ color: BRAND.sub }}>—</span>
                          )}
                        </td>
                      )}
                      {kind === "finish" && (
                        <td className="ml-td">
                          {editing ? (
                            <select
                              className="ml-field"
                              value={edit.surface}
                              onChange={(e) => setEdit((x) => ({ ...x, surface: e.target.value }))}
                            >
                              <option value="">NA</option>
                              {SURFACES.map((x) => (
                                <option key={x} value={x}>
                                  {x}
                                </option>
                              ))}
                            </select>
                          ) : (
                            /* NA rather than a dash: a surface nobody has
                               named is a real and common answer here, and
                               it reads the same way the pickers do. */
                            m.surface || <span style={{ color: BRAND.sub }}>NA</span>
                          )}
                        </td>
                      )}
                      <td className="ml-td">
                        {editing ? (
                          <input
                            className="ml-field"
                            value={edit.supplier}
                            onChange={(e) => setEdit((x) => ({ ...x, supplier: e.target.value }))}
                          />
                        ) : (
                          m.supplier || <span style={{ color: BRAND.sub }}>—</span>
                        )}
                      </td>
                      <td className="ml-td" style={{ color: BRAND.sub }}>
                        {editing ? (
                          <input
                            className="ml-field"
                            value={edit.note}
                            onChange={(e) => setEdit((x) => ({ ...x, note: e.target.value }))}
                          />
                        ) : (
                          m.note || "—"
                        )}
                      </td>
                      {/* Who put a word into everyone's mouth, and when. */}
                      <td className="ml-td" style={{ color: BRAND.sub, fontSize: 12, whiteSpace: "nowrap" }}>
                        {fmtStamp(m.addedAt)}
                        {m.addedBy ? ` · ${m.addedBy.split("@")[0]}` : ""}
                      </td>
                      <td className="ml-td" style={{ color: BRAND.sub, fontSize: 12, whiteSpace: "nowrap" }}>
                        {m.updatedAt
                          ? `${fmtStamp(m.updatedAt)}${m.updatedBy ? ` · ${m.updatedBy.split("@")[0]}` : ""}`
                          : "—"}
                      </td>
                      <td className="ml-td" style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        {canEdit &&
                          (editing ? (
                            <>
                              <button
                                disabled={saving}
                                onClick={async () => {
                                  const ok = await send({ action: "update", id: m.id, ...edit });
                                  if (ok) setEditId(null);
                                }}
                                className="ml-btn" style={{ background: BRAND.green,
                                  borderColor: BRAND.green,
                                  color: "#fff",
                                  marginRight: 6 }}
                              >
                                Save
                              </button>
                              <button onClick={() => setEditId(null)} className="ml-btn">
                                Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                onClick={() => {
                                  setEditId(m.id);
                                  setEdit({ finish: m.finish, decor: m.decor || "", surface: m.surface || "", supplier: m.supplier, note: m.note });
                                }}
                                className="ml-btn" style={{ marginRight: 6 }}
                              >
                                Edit
                              </button>
                              {/* Retired, not deleted: old records keep reading
                                  and nobody re-adds it next month by accident. */}
                              <button
                                onClick={() =>
                                  send({ action: m.active ? "retire" : "restore", id: m.id })
                                }
                                disabled={saving}
                                className="ml-btn" style={{ color: m.active ? BRAND.sub : BRAND.green }}
                                title={
                                  m.active
                                    ? "Stop offering this — it stays on old records"
                                    : "Offer this again"
                                }
                              >
                                {m.active ? "Retire" : "Restore"}
                              </button>
                            </>
                          ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <p style={{ fontSize: 12, color: BRAND.sub, marginTop: 16, maxWidth: 760 }}>
          {kind === "substrate" ? (
            <>
              These are the only boards the handover, the pre-order and the rack card offer, so the
              board a job is pressed onto is the same word wherever it&apos;s written down. They
              used to be fixed in the code, which meant a new board was a deploy — now it&apos;s a
              row.
            </>
          ) : (
            <>
              These are the only finishes the picking list, the stock register and the pre-order
              form offer, so what Mitch orders against, what Alice puts on the racks and what a job
              is waiting for are the same words. Substrate, thickness and sheet size are how you
              narrow it down afterwards — the finish is what it&apos;s called.
            </>
          )}
          {!canEdit && ` Changes to the list are Mitch's; ask him to add ${kind === "substrate" ? "a board" : "one"}.`}
        </p>
        </div>
      </div>
    </main>
  );
}
