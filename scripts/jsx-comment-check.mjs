/**
 * A comment in JSX children must be braced, or it is text on the screen.
 *
 *   node scripts/jsx-comment-check.mjs
 *
 * `{/* … *\/}` is a comment. A bare `/* … *\/` in the same position is a
 * STRING, and React renders it. There is no warning, no lint error and no
 * build failure — it just appears.
 *
 * It shipped on 1 December, in the committed/actual date cells of the
 * schedule board:
 *
 *     <td style={td} key={field}>
 *       /*
 *         On blur — see the approval above. These two are the dates the
 *         whole factory runs on…
 *       *\/
 *       <input type="date" … />
 *
 * Every row of Duncan's board printed that paragraph where his two date
 * boxes should have been — the dates the whole factory runs on, on the one
 * screen that sets them.
 *
 * The rule: a block comment whose preceding non-whitespace character is `>`
 * sits in JSX children position, and must be braced. That is exactly the
 * shape above, and it is cheap to be sure of.
 *
 * Reads source only. Writes nothing.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

let pass = 0;
let fail = 0;
function ok(name, cond, detail = "") {
  if (cond) {
    pass += 1;
    console.log(`  ok   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/**
 * Every unbraced block comment sitting in JSX children position.
 *
 * Walks the file rather than matching line by line, so that "the character
 * before it" means the character before it in the FILE — which is the whole
 * question — and so a `/*` inside a string or a comment can't trigger it.
 */
export function strayComments(source) {
  const out = [];
  let i = 0;
  let line = 1;
  const len = source.length;

  while (i < len) {
    const c = source[i];

    // Step over strings and template literals whole.
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      i += 1;
      while (i < len && source[i] !== quote) {
        if (source[i] === "\n") line += 1;
        i += source[i] === "\\" ? 2 : 1;
      }
      i += 1;
      continue;
    }

    if (c === "/" && source[i + 1] === "/") {
      while (i < len && source[i] !== "\n") i += 1;
      continue;
    }

    if (c === "/" && source[i + 1] === "*") {
      // The last non-whitespace character before this comment.
      let j = i - 1;
      while (j >= 0 && /\s/.test(source[j])) j -= 1;
      const before = j >= 0 ? source[j] : "";
      /**
       * `>` closes an opening JSX tag, so whatever follows is a child —
       * rendered. `{` would make it a proper JSX comment; anything else is
       * ordinary JavaScript, where a bare comment is correct.
       *
       * Except an ARROW, which also ends in `>`. A comment at the top of an
       * expression-bodied `(e) => /* … *\/ onSave(…)` is ordinary JavaScript
       * and is not rendered — this check flagged one in the handover app's
       * drawings control the first time it ran.
       */
      const arrow = before === ">" && source[j - 1] === "=";
      if (before === ">" && !arrow) {
        out.push({ line, text: source.slice(i, i + 60).replace(/\s+/g, " ") });
      }
      const start = line;
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") line += 1;
        i += 1;
      }
      i += 2;
      if (start !== line) continue;
      continue;
    }

    if (c === "\n") line += 1;
    i += 1;
  }
  return out;
}

/**
 * Does it catch the thing it was written for?
 *
 * A check that only passes on fixed code proves nothing. The first fixture
 * is the board as it shipped; the rest are the shapes that were always fine
 * and must not be flagged.
 */
console.log("\nThe sweep catches what it is for");
{
  const shipped = `
                      {["committedDate", "actualDate"].map((field) => (
                        <td style={td} key={field}>
                          /*
                            On blur — see the approval above.
                          */
                          <input type="date" />
                        </td>
                      ))}`;
  ok("the board's date cell, as it shipped", strayComments(shipped).length === 1);

  ok(
    "a braced one is a comment, not text",
    strayComments(`<td>\n  {/* perfectly fine */}\n  <input />\n</td>`).length === 0
  );
  ok(
    "and so is one in ordinary JavaScript",
    strayComments(`function f() {\n  /* explains the next line */\n  return 1;\n}`).length === 0
  );
  ok(
    "a comment after an arrow or a brace is left alone",
    strayComments(`const a = {\n  /* why */\n  b: 1,\n};\nconst f = () => {\n  /* why */\n};`).length === 0
  );
  ok(
    "a `/*` inside a string is not a comment at all",
    strayComments(`const s = "a >  /* not a comment */";`).length === 0,
    "the `>` inside the string would fool a line-by-line grep"
  );
  ok(
    "nor is one inside a template literal",
    strayComments("const t = `<td> /* also not */`;").length === 0
  );
  ok(
    "a self-closing tag followed by a comment still counts",
    strayComments(`<div>\n  <br />\n  /* rendered */\n</div>`).length === 1,
    "`/>` ends with `>` — it is children position all the same"
  );
  ok(
    "but an arrow body is not children position",
    strayComments(
      `onChange={(e) =>\n  /*\n    Moving them stamps TODAY.\n  */\n  onSave(e.target.value)\n}`
    ).length === 0,
    "`=>` ends with `>` too — this is the real shape in ProjectSheet's drawings control"
  );
}

const HERE = dirname(fileURLToPath(import.meta.url));
const FEED = join(HERE, "..");
const HANDOVER = process.env.HANDOVER_DIR || "C:/Users/itdec/OneDrive/Desktop/decorhandover/src";

function filesUnder(dir, exts) {
  const out = [];
  const walk = (at) => {
    for (const name of readdirSync(at)) {
      if (name === "node_modules" || name === ".next" || name.startsWith(".")) continue;
      const full = join(at, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (exts.some((e) => name.endsWith(e))) out.push(full);
    }
  };
  try {
    walk(dir);
  } catch {
    return [];
  }
  return out;
}

function sweep(label, dir, exts) {
  const files = filesUnder(dir, exts);
  if (!files.length) {
    console.log(`  skip — nothing at ${dir}`);
    return;
  }
  const offenders = [];
  let comments = 0;
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    comments += (source.match(/\/\*/g) || []).length;
    for (const hit of strayComments(source)) {
      offenders.push(`${file.replace(dir, "").replace(/^[\\/]/, "")}:${hit.line}  ${hit.text}`);
    }
  }
  ok(
    `${label} — ${files.length} files, ${comments} block comments, none rendering as text`,
    offenders.length === 0,
    offenders.join("\n        ")
  );
}

console.log("\nNo comment is on screen");
sweep("production-feed", join(FEED, "app"), [".js"]);
sweep("decorhandover", HANDOVER, [".tsx"]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
