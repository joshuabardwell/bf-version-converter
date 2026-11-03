import { test } from "node:test";
import assert from "node:assert/strict";
import { clampSplit, counts, fitSplit, hasNote, items, lines, tone, withInput } from "./display.ts";
import type { Item, Line, NotesMode } from "./display.ts";
import type { Row } from "../engine/protocol.ts";

test("both fit: spare space split evenly", () => {
  assert.equal(fitSplit(1000, 300, 500, 150), 400 / 1000);
});
test("too narrow: converted column gets what it needs", () => {
  assert.equal(fitSplit(1000, 600, 700, 150), 300 / 1000);
});
test("too narrow: left column stops at the floor", () => {
  assert.equal(fitSplit(1000, 600, 950, 150), 150 / 1000);
});
test("tiny width: even split", () => {
  assert.equal(fitSplit(200, 600, 950, 150), 0.5);
  assert.equal(fitSplit(0, 10, 10, 150), 0.5);
});

const row = (kind: string, outcome: Row["outcome"], text: string, n: number): Row => ({
  src_line: n, original: text, kind, entity: null, outcome, attention: false, lines: [text],
  group: null, suggest: [], notes: [], prs: [] });
const folds = (rows: Row[]) => {
  const input = rows.map((r) => r.original).join("\n");
  return items(rows, lines(rows, input), { showUnchanged: false, toggled: new Set(), notes: "attention" })
    .filter((it) => it.type === "fold").length;
};
const plain = (from: number) => Array.from({ length: 8 }, (_, i) => row("set", "unchanged", `set a${i} = 1`, from + i));

test("every pasted line shows on the left, even one no row claims", () => {
  const input = "set a = 1\nset gone = 2\nset c = 3\n";
  const merged = { ...row("successor", "merged", "set b = 2", 0), src_line: null, original: null };
  const rows = withInput([row("set", "unchanged", "set a = 1", 1), merged, row("set", "unchanged", "set c = 3", 3)], input);
  assert.deepEqual(rows.map((r) => [r.kind, r.src_line]), [["set", 1], ["successor", null], ["input", 2], ["set", 3]]);
  assert.deepEqual(lines(rows, input).filter((l) => l.left).map((l) => l.left!.n), [1, 2, 3]);
  const all = [row("set", "unchanged", "set a = 1", 1)];
  assert.equal(withInput(all, "set a = 1\n"), all);  // nothing missing: the same rows
  assert.deepEqual(withInput([], "x\ny").map((r) => r.src_line), [1, 2]);
});

test("only headers and unchanged lines: nothing folds", () => {
  assert.equal(folds([row("header", "unchanged", "# version", 1), ...plain(2)]), 0);
});
test("a changed line: the unchanged run folds", () => {
  assert.equal(folds([row("header", "unchanged", "# version", 1), ...plain(2),
                      row("set", "renamed", "set b = 1", 10)]), 1);
});

test("a kept line's note: shown in all changes, and in attention only when it asks for attention", () => {
  const kept = { ...row("set", "unchanged", "set gps_auto_baud = ON", 1), notes: [{ note: "No effect in 4.5.5." }] };
  assert.equal(hasNote(kept, "all"), true);
  assert.equal(hasNote(kept, "attention"), false);
  assert.equal(hasNote({ ...kept, attention: true }, "attention"), true);
  assert.equal(hasNote(kept, "off"), false);
  assert.equal(hasNote(row("set", "unchanged", "set a = 1", 2), "all"), false);  // no note, nothing shown
});

test("tone: header and new rows first, then attention, then the outcome", () => {
  const r = (kind: string, outcome: Row["outcome"], attention = false) => tone({ ...row(kind, outcome, "x", 1), attention });
  assert.equal(r("header", "unchanged"), "header");
  assert.equal(r("new", "transformed", true), "header");  // a header is never painted as attention
  assert.equal(r("set", "renamed", true), "attention");
  assert.equal(r("set", "renamed"), "changed");
  assert.equal(r("cmd", "transformed"), "changed");
  assert.equal(r("set", "merged"), "changed");
  assert.equal(r("set", "removed"), "muted");
  assert.equal(r("set", "dropped"), "muted");
  assert.equal(r("set", "unchanged"), "plain");
  assert.equal(r("set", "unrecognized"), "plain");
});

test("counts: real rows only, lines by source line, carried and converted by row", () => {
  const rows: Row[] = [
    row("set", "unchanged", "set a = 1", 1),
    row("set", "transformed", "set b = 2", 2),
    row("cmd", "merged", "feature X", 3),
    row("section", "unchanged", "profile 0", 4),
    row("set", "dropped", "set gone = 1", 5),
    row("header", "unchanged", "# version", 6),            // not a real row
    row("input", "unchanged", "unclaimed", 7),             // not a real row
    { ...row("successor", "merged", "set m = 3", 0), src_line: null },  // no source line
    row("set", "unchanged", "set two = 1", 8),             // two rows from one source line
    row("set", "unchanged", "set two = 1", 8),
  ];
  assert.deepEqual(counts(rows, 3), { lines: 6, carried: 4, converted: 2, attention: 3 });
  assert.deepEqual(counts([], 0), { lines: 0, carried: 0, converted: 0, attention: 0 });
});

test("clampSplit: the left column stays min px from either edge, or splits evenly when there is no room", () => {
  assert.equal(clampSplit(400, 1000, 150), 0.4);
  assert.equal(clampSplit(50, 1000, 150), 150 / 1000);
  assert.equal(clampSplit(950, 1000, 150), 850 / 1000);
  assert.equal(clampSplit(100, 300, 150), 0.5);      // exactly 2*min: nothing to clamp within
  assert.equal(clampSplit(100, 301, 150), 150 / 301);
});

// Items for a header, `n` unchanged rows, and a renamed line, so the run can fold.
const shape = (it: Item) => it.type === "line" ? "line" : it.type === "note" ? "note"
  : `${it.type}:${it.id}:${it.rows}${it.type === "unfold" ? (it.end ? ":end" : ":start") : ""}`;
const foldable = (n: number) => {
  const rows = [row("header", "unchanged", "# version", 1),
                ...Array.from({ length: n }, (_, i) => row("set", "unchanged", `set a${i} = 1`, 2 + i)),
                row("set", "renamed", "set b = 1", 2 + n)];
  return { rows, all: lines(rows, rows.map((r) => r.original).join("\n")) };
};
const shapes = (n: number, opts: { showUnchanged?: boolean; toggled?: string[] } = {}) => {
  const { rows, all } = foldable(n);
  return items(rows, all, { showUnchanged: opts.showUnchanged ?? false, toggled: new Set(opts.toggled ?? []),
                            notes: "attention" }).map(shape);
};
const rep = (s: string, n: number) => Array.from({ length: n }, () => s);

test("a closed fold holds its lines; its id names the first row", () => {
  const { rows, all } = foldable(8);
  const out = items(rows, all, { showUnchanged: false, toggled: new Set(), notes: "attention" });
  assert.deepEqual(out.map(shape), ["line", "fold:fold-1:8", "line"]);
  const fold = out[1];
  assert.ok(fold.type === "fold");
  assert.deepEqual(fold.lines.map((l) => l.row), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal((out[0] as { line: Line }).line.row, 0);
  assert.equal((out[2] as { line: Line }).line.row, 9);
});

test("a fold opens when toggled or when all unchanged lines are shown, not both", () => {
  const open = ["line", "unfold:fold-1:8:start", ...rep("line", 8), "line"];
  assert.deepEqual(shapes(8, { toggled: ["fold-1"] }), open);
  assert.deepEqual(shapes(8, { showUnchanged: true }), open);
  assert.deepEqual(shapes(8, { showUnchanged: true, toggled: ["fold-1"] }), ["line", "fold:fold-1:8", "line"]);
  assert.deepEqual(shapes(8, { toggled: ["fold-99"] }), ["line", "fold:fold-1:8", "line"]);  // another fold's id
});

test("an open fold longer than 20 rows gets a hide bar at the bottom too", () => {
  assert.deepEqual(shapes(21, { showUnchanged: true }),
                   ["line", "unfold:fold-1:21:start", ...rep("line", 21), "unfold:fold-1:21:end", "line"]);
  assert.deepEqual(shapes(20, { showUnchanged: true }), ["line", "unfold:fold-1:20:start", ...rep("line", 20), "line"]);
});

test("runs shorter than 6 rows stay as lines; 6 fold", () => {
  assert.deepEqual(shapes(5), rep("line", 7));
  assert.deepEqual(shapes(6), ["line", "fold:fold-1:6", "line"]);
});

test("the fold threshold counts rows, not output lines", () => {
  const { rows, all: _ } = foldable(5);
  rows[1] = { ...rows[1], lines: ["set a0 = 1", "set a0_b = 1", "set a0_c = 1"] };  // 5 rows, 7 lines
  const all = lines(rows, rows.map((r) => r.original).join("\n"));
  assert.equal(all.length, 9);
  assert.deepEqual(items(rows, all, { showUnchanged: false, toggled: new Set(), notes: "attention" }).map(shape),
                   rep("line", 9));
});

test("a note row follows the last line of its row and splits the unchanged run", () => {
  const rows = [row("header", "unchanged", "# version", 1), ...plain(2),
                { ...row("set", "unchanged", "set n = 1", 10), notes: [{ note: "A map note." }],
                  lines: ["set n = 1", "set n_extra = 2"] },
                ...plain(11).map((r) => ({ ...r, src_line: r.src_line! + 9 })),
                row("set", "renamed", "set b = 1", 28)];
  const all = lines(rows, rows.map((r) => r.original).join("\n"));
  const under = (notes: NotesMode) => items(rows, all, { showUnchanged: false, toggled: new Set(), notes });
  const seen = under("all");
  assert.deepEqual(seen.map(shape), ["line", "fold:fold-1:8", "line", "line", "note", "fold:fold-10:8", "line"]);
  const note = seen[4];
  assert.ok(note.type === "note");
  assert.equal(note.row, 9);
  assert.equal((seen[3] as { line: Line }).line.right?.text, "set n_extra = 2");  // the note sits under the second line
  // not asking for attention: in "attention" mode the row has no note and the whole run folds as one
  assert.deepEqual(under("attention").map(shape), ["line", "fold:fold-1:17", "line"]);
  assert.deepEqual(under("off").map(shape), ["line", "fold:fold-1:17", "line"]);
});

test("an unrecognized line is noted in every mode but off", () => {
  const rows = [row("set", "unrecognized", "set what = 1", 1), row("set", "renamed", "set b = 1", 2)];
  const all = lines(rows, "set what = 1\nset b = 1");
  const run = (notes: NotesMode) => items(rows, all, { showUnchanged: false, toggled: new Set(), notes }).map(shape);
  assert.deepEqual(run("attention"), ["line", "note", "line"]);
  assert.deepEqual(run("all"), ["line", "note", "line"]);
  assert.deepEqual(run("off"), ["line", "line"]);
});
