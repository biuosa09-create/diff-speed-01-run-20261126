// solve.js — a fast line diff that returns exactly what make.fun's makefun-diff 1.0.0
// (vendor/makefun-diff, derived from jsdiff 9.0.0) returns for the same input.
//
// Method, written from the header rule in the kit (RULES.txt) and verified against the
// reference on the practice cases and a fuzzer, not copied from the reference source:
//   * Lines: a text is cut after every "\n"; a last line with no "\n" is a line too; the
//     empty text has no lines. Two lines are equal when they are the same code units.
//   * The longest common prefix is kept, then the longest common suffix of what is left.
//   * Between them, Myers's greedy search: for d = 0, 1, 2, ... and each diagonal
//     k = x - y from -d to d in steps of 2, the furthest point a path of d edits reaches
//     on k is one old line past the furthest (d-1)-point on k - 1 (a deletion) or one new
//     line past the furthest (d-1)-point on k + 1 (an insertion), whichever lies further
//     into the old text, the deletion on a tie; a move past the end of either text is no
//     candidate; from that point the path keeps every line equal in both as far as it can.
//     The first path to reach the ends of both texts is the edit script.
//   * The patch: "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then hunks
//     with "@ os ol ns nl" headers, "=" / "-" / "+" lines, up to 3 kept lines before and
//     after each change run, runs at most 6 kept lines apart sharing a hunk, and a "%"
//     line after a line that ends its file without a newline.
//
// Speed: the search runs on integer line ids (one Map pass over the two texts) instead
// of string compares, and it records every round's V array in a trace of Int32Arrays so
// the script is recovered by one backtrack instead of rebuilding paths. The inner loop
// indexes the previous round by a running pointer (no per-cell index arithmetic), and
// the trace is what the backtrack reads, so no second V array is kept.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(parts[i] + '\n');
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

/** Integer ids for lines, shared across both texts so equal lines share an id. */
function toIds(lines, map) {
  const ids = new Int32Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    let id = map.get(s);
    if (id === undefined) {
      id = map.size;
      map.set(s, id);
    }
    ids[i] = id;
  }
  return ids;
}

/**
 * Myers's greedy search on the id arrays A (old) and B (new), keeping every round's
 * V array in a trace. Returns { D, trace }: trace[d] is an Int32Array of length 2d+1
 * holding, for diagonal k (index k + d), the furthest old-lines-consumed count X of a
 * path of d edits on k (DEAD when no such path reaches k). D is the edit distance.
 *
 * The trace values are old-lines-consumed counts, at most n, so when n fits in 16
 * bits the trace is a Uint16Array (half the memory of an Int32Array); otherwise it is
 * an Int32Array. DEAD is the array type's top value, above every valid count.
 */
function myersTrace(A, B) {
  const n = A.length;
  const m = B.length;
  const use16 = n < 65535;
  const Arr = use16 ? Uint16Array : Int32Array;
  const DEAD = use16 ? 0xffff : 0x7fffffff;
  const trace = [];
  // d = 0: the common prefix snake from (0, 0).
  let cur = new Arr(1);
  let x = 0;
  while (x < n && x < m && A[x] === B[x]) x++;
  cur[0] = x;
  trace.push(cur);
  if (x >= n && x >= m) return { D: 0, trace, DEAD };
  for (let d = 1; ; d++) {
    const prev = trace[d - 1];
    cur = new Arr(2 * d + 1);
    // prev index of the deletion parent (diagonal k - 1) at the current k; it starts
    // at -2 for k = -d (no deletion parent there) and grows by 2 per diagonal.
    let pi = -2;
    // cur index of the current diagonal k; it starts at 0 for k = -d.
    let ci = 0;
    for (let k = -d; k <= d; k += 2, pi += 2, ci += 2) {
      let xx;
      if (k === -d) {
        // Insertion only: parent diagonal k + 1, prev index pi + 2 = 0.
        const xp = prev[pi + 2];
        xx = xp - k - 1 < m ? xp : DEAD;
      } else if (k === d) {
        // Deletion only: parent diagonal k - 1, prev index pi.
        const xm = prev[pi];
        xx = xm < n ? xm + 1 : DEAD;
      } else {
        const xm = prev[pi];
        const xp = prev[pi + 2];
        // The deletion's result (xm + 1) against the insertion's (xp); deletion wins
        // a tie. A move past the end of either text is no candidate (-2).
        const byDel = xm < n ? xm + 1 : -2;
        const byIns = xp - k - 1 < m ? xp : -2;
        xx = byDel >= byIns ? byDel : byIns;
        if (xx === -2) xx = DEAD;
      }
      if (xx !== DEAD) {
        let yy = xx - k;
        while (xx < n && yy < m && A[xx] === B[yy]) {
          xx++;
          yy++;
        }
        cur[ci] = xx;
        if (xx >= n && yy >= m) {
          trace.push(cur);
          return { D: d, trace, DEAD };
        }
      } else {
        cur[ci] = DEAD;
      }
    }
    trace.push(cur);
  }
}

/**
 * The edit script's runs [{ kind, count }] for the id arrays A (old) and B (new),
 * recovered by backtracking the trace from the finishing cell (D, n - m).
 */
function editRuns(A, B) {
  const n = A.length;
  const m = B.length;
  const { D, trace, DEAD } = myersTrace(A, B);
  if (D === 0) return [];
  // Parts in reverse order: for each d (D down to 1) the snake then the move, then
  // the d = 0 snake. Reversed, that is KEEP, move, KEEP, move, ..., KEEP.
  const parts = [];
  let k = n - m;
  let x = trace[D][k + D];
  for (let d = D; d >= 1; d--) {
    const prev = trace[d - 1];
    const xd = x;
    let moveKind;
    let xPrev;
    if (k === -d) {
      // Insertion only: parent diagonal k + 1, prev index k + d.
      xPrev = prev[k + d];
      moveKind = INSERT;
    } else if (k === d) {
      // Deletion only: parent diagonal k - 1, prev index k + d - 2.
      xPrev = prev[k + d - 2];
      moveKind = DELETE;
    } else {
      const xm = prev[k + d - 2];
      const xp = prev[k + d];
      const byDel = xm < n ? xm + 1 : -2;
      const byIns = xp - k - 1 < m ? xp : -2;
      if (byDel >= byIns) {
        moveKind = DELETE;
        xPrev = xm;
      } else {
        moveKind = INSERT;
        xPrev = xp;
      }
    }
    // The move lands at (xMove, xMove - k); the snake runs from there to (xd, xd - k).
    const xMove = moveKind === DELETE ? xPrev + 1 : xPrev;
    parts.push([KEEP, xd - xMove]);
    parts.push([moveKind, 1]);
    x = xPrev;
    k = moveKind === DELETE ? k - 1 : k + 1;
  }
  parts.push([KEEP, x]); // the d = 0 snake, from (0, 0) to (x, x)
  // Forward order, merging runs of one kind (a zero-length kept run drops out).
  const runs = [];
  for (let i = parts.length - 1; i >= 0; i--) {
    const [kind, count] = parts[i];
    if (count === 0) continue;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;
  const map = new Map();
  const ai = toIds(a, map);
  const bi = toIds(b, map);
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && ai[prefix] === bi[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && ai[n - 1 - suffix] === bi[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of editRuns(ai.subarray(prefix, n - suffix), bi.subarray(prefix, m - suffix))) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push(r);
  }
  if (suffix > 0) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === KEEP) last.count += suffix;
    else runs.push({ kind: KEEP, count: suffix });
  }

  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', a[at]));
  }
  return out.join('');
}
