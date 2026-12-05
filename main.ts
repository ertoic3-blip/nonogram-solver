// Nonogram solver — original work, written from scratch for this competition.
//
// Strategy: DP-based line solver (forward/backward feasibility over block
// placements, no placement enumeration) iterated to a fixed point over all
// rows and columns, plus deterministic depth-first search when propagation
// stalls. Branching picks the most constrained unknown cell (smallest
// row-unknowns + column-unknowns), tries filled first, then empty.
// Work budgets are node counters only — the program never reads the clock,
// uses no randomness, and iterates lines/cells in fixed order, so two runs
// produce byte-identical output.
//
// Input:  $MAKEFUN_INPUT_DIR (default /input), instances i001..i010,
//         each <id>/puzzle.txt: "<width> <height>", then <height> row clues,
//         then <width> column clues; a clue of "0" means an empty line.
// Output: $MAKEFUN_OUTPUT_DIR (default /output), <id>/solution.txt with one
//         line per row of '#' / '.', exactly <width> chars per line.
// Runs as `node main.ts` (Node 22 type-stripping): erasable TypeScript only,
// no dependencies beyond node: builtins.

import * as fs from "node:fs";
import * as path from "node:path";

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

interface Puzzle {
  w: number;
  h: number;
  rows: number[][];
  cols: number[][];
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.split("\n");
  const head = lines[0].trim().split(/\s+/);
  const w = Number(head[0]);
  const h = Number(head[1]);
  const rows: number[][] = [];
  const cols: number[][] = [];
  let p = 1;
  const clue = (s: string | undefined): number[] => {
    const t = (s ?? "").trim();
    if (t === "" || t === "0") return [];
    return t.split(/\s+/).map((x) => Number(x));
  };
  for (let r = 0; r < h; r++) rows.push(clue(lines[p++]));
  for (let c = 0; c < w; c++) cols.push(clue(lines[p++]));
  return { w, h, rows, cols };
}

// ---------------------------------------------------------------------------
// Line solver.
//
// Given a line of length n, block clues, and the known cell states, deduce
// every cell forced filled or forced empty. Uses forward/backward DP over
// block placements (O(k*n), no enumeration):
//   fp[j][i] = first j blocks fit in cells [0..i), trailing cells empty-ok
//   fs[j][i] = blocks j..k-1 fit in cells [i..n), leading cells empty-ok
// A cell can be empty iff some split (j blocks before, rest after) works;
// a cell can be filled iff some block has a valid start covering it.
// Mutates `known` in place. Returns 0 = no change, 1 = contradiction,
// 2 = at least one cell newly determined.
// ---------------------------------------------------------------------------
class LineSolver {
  private fp: Uint8Array;
  private fs: Uint8Array;
  private compatEmpty: Uint8Array;
  private compatFill: Uint8Array;
  private badFill: Int32Array;
  private mayEmpty: Uint8Array;
  private mayFill: Uint8Array;
  private cnt: Float64Array;
  private cntB: Float64Array;
  private filledCnt: Float64Array;
  private diffArr: Float64Array;

  constructor(maxN: number, maxK: number) {
    const size = (maxK + 1) * (maxN + 1);
    this.fp = new Uint8Array(size);
    this.fs = new Uint8Array(size);
    this.compatEmpty = new Uint8Array(maxN);
    this.compatFill = new Uint8Array(maxN);
    this.badFill = new Int32Array(maxN + 1);
    this.mayEmpty = new Uint8Array(maxN);
    this.mayFill = new Uint8Array(maxN);
    this.cnt = new Float64Array(size);
    this.cntB = new Float64Array(size);
    this.filledCnt = new Float64Array(maxN);
    this.diffArr = new Float64Array(maxN + 1);
  }

  // Number of valid placements of this line consistent with known cells,
  // capped at cap + 1 (so a return of cap + 1 means "more than cap").
  // Same DP shape as solve(), but counting instead of intersecting.
  countPlacements(n: number, clues: number[], known: Int8Array, cap: number): number {
    const k = clues.length;
    const W = n + 1;
    const C = this.cnt;
    const compatEmpty = this.compatEmpty;
    const compatFill = this.compatFill;
    const badFill = this.badFill;
    for (let i = 0; i < n; i++) {
      compatEmpty[i] = known[i] === FILLED ? 0 : 1;
      compatFill[i] = known[i] === EMPTY ? 0 : 1;
      badFill[i + 1] = badFill[i] + (compatFill[i] ? 0 : 1);
    }
    const fillOk = (a: number, b: number): boolean =>
      badFill[b] - badFill[a] === 0;
    const add = (a: number, b: number): number =>
      a + b > cap ? cap + 1 : a + b;
    C[0] = 1;
    for (let i = 1; i <= n; i++) {
      C[i] = compatEmpty[i - 1] ? C[i - 1] : 0;
    }
    for (let j = 1; j <= k; j++) {
      const b = clues[j - 1];
      const base = j * W;
      const prev = (j - 1) * W;
      C[base] = 0;
      for (let i = 1; i <= n; i++) {
        let v = 0;
        if (compatEmpty[i - 1]) v = add(v, C[base + i - 1]);
        const s = i - b;
        if (s >= 0 && fillOk(s, i)) {
          if (s === 0) {
            if (j === 1) v = add(v, 1);
          } else if (compatEmpty[s - 1]) {
            v = add(v, C[prev + s - 1]);
          }
        }
        C[base + i] = v;
      }
    }
    return C[k * W + n];
  }

  // Backward placement counts: B[j*W + i] = number of ways to place blocks
  // j..k-1 in cells [i..n) with leading cells empty-compatible. Mirrors the
  // fs (fitSuffix) feasibility DP, but counting. Requires the compat arrays
  // to be set (call countPlacements first, or set them the same way).
  // Counts are uncapped when cap is Infinity (Float64 holds them; the
  // largest possible count for a line is below 2^n).
  private backwardCount(n: number, clues: number[], cap: number): void {
    const k = clues.length;
    const W = n + 1;
    const B = this.cntB;
    const compatEmpty = this.compatEmpty;
    const badFill = this.badFill;
    const fillOk = (a: number, b: number): boolean =>
      badFill[b] - badFill[a] === 0;
    const add = (a: number, b: number): number =>
      a + b > cap ? cap + 1 : a + b;
    const kBase = k * W;
    B[kBase + n] = 1;
    for (let i = n - 1; i >= 0; i--) {
      B[kBase + i] = compatEmpty[i] ? B[kBase + i + 1] : 0;
    }
    for (let j = k - 1; j >= 0; j--) {
      const b = clues[j];
      const base = j * W;
      const next = (j + 1) * W;
      B[base + n] = 0;
      for (let i = n - 1; i >= 0; i--) {
        let v = 0;
        if (compatEmpty[i]) v = add(v, B[base + i + 1]);
        const e = i + b;
        if (e <= n && fillOk(i, e)) {
          if (e === n) {
            if (j === k - 1) v = add(v, 1);
          } else if (compatEmpty[e]) {
            v = add(v, B[next + e + 1]);
          }
        }
        B[base + i] = v;
      }
    }
  }

  // Marginal fill counts for one line: filled[c] = number of valid
  // placements (consistent with known cells) in which cell c is filled.
  // Returns { total, filled } (total = number of valid placements).
  // filled[c] / total is the fraction of placements filling cell c — the
  // principled guide for which cell to branch on and which value to try.
  // Counts are uncapped (cap = Infinity) so the ratios stay accurate.
  marginals(
    n: number,
    clues: number[],
    known: Int8Array
  ): { total: number; filled: Float64Array } {
    const cap = Infinity;
    const total = this.countPlacements(n, clues, known, cap);
    const k = clues.length;
    const W = n + 1;
    const F = this.cnt;
    this.backwardCount(n, clues, cap);
    const B = this.cntB;
    const compatEmpty = this.compatEmpty;
    const badFill = this.badFill;
    const fillOk = (a: number, b: number): boolean =>
      badFill[b] - badFill[a] === 0;
    const filled = this.filledCnt;
    const diff = this.diffArr;
    filled.fill(0);
    diff.fill(0);
    for (let j = 0; j < k; j++) {
      const b = clues[j];
      for (let s = 0; s + b <= n; s++) {
        const e = s + b;
        if (!fillOk(s, e)) continue;
        let pre: number;
        if (s === 0) pre = j === 0 ? 1 : 0;
        else pre = compatEmpty[s - 1] ? F[j * W + s - 1] : 0;
        if (pre === 0) continue;
        let post: number;
        if (e === n) post = j === k - 1 ? 1 : 0;
        else post = compatEmpty[e] ? B[(j + 1) * W + e + 1] : 0;
        if (post === 0) continue;
        const w = pre * post;
        diff[s] += w;
        diff[e] -= w;
      }
    }
    let acc = 0;
    for (let c = 0; c < n; c++) {
      acc += diff[c];
      filled[c] = acc;
    }
    return { total, filled };
  }

  // Best-scoring valid placement of a line for the given per-cell reward
  // (score[c] is the reward for filling cell c; empty cells score 0).
  // Maximises the total reward subject to the clue, by DP over blocks.
  // Returns the placement as an Int8Array of FILLED/EMPTY.
  bestPlacement(n: number, clues: number[], score: Float64Array): Int8Array {
    const k = clues.length;
    const W = n + 1;
    // Reuse cnt as the DP table (Float64) and cntB as backpointers.
    const dp = this.cnt;
    const choice = this.cntB;
    const NEG = -1e18;
    const prefix = this.diffArr;
    prefix[0] = 0;
    for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + score[i];
    for (let i = 0; i <= n; i++) {
      dp[i] = 0;
      choice[i] = 0;
    }
    for (let j = 1; j <= k; j++) {
      const b = clues[j - 1];
      const base = j * W;
      const prev = (j - 1) * W;
      dp[base] = NEG;
      choice[base] = 0;
      for (let i = 1; i <= n; i++) {
        // Cell i-1 empty.
        let best = dp[base + i - 1];
        let ch = 0;
        // Block j-1 ends at i-1 (occupies [i-b, i)).
        if (i >= b) {
          const s = i - b;
          let cand = NEG;
          if (s === 0) {
            if (j === 1) cand = prefix[i] - prefix[0];
          } else {
            const pre = dp[prev + s - 1];
            if (pre > NEG / 2) cand = pre + (prefix[i] - prefix[s]);
          }
          if (cand > best) {
            best = cand;
            ch = 1;
          }
        }
        dp[base + i] = best;
        choice[base + i] = ch;
      }
    }
    // Reconstruct.
    const out = new Int8Array(n);
    out.fill(EMPTY);
    let j = k;
    let i = n;
    while (j > 0 && i > 0) {
      if (choice[j * W + i] === 1) {
        const b = clues[j - 1];
        for (let c = i - b; c < i; c++) out[c] = FILLED;
        i = i - b - 1;
        j--;
      } else {
        i--;
      }
    }
    return out;
  }

  // Generate up to `limit` valid placements of this line consistent with
  // known cells, in deterministic (leftmost-first) order. Each placement is
  // an Int8Array of length n with FILLED/EMPTY. Only call when the count
  // (see countPlacements) is small, so the list stays short.
  enumeratePlacements(
    n: number,
    clues: number[],
    known: Int8Array,
    limit: number
  ): Int8Array[] {
    const out: Int8Array[] = [];
    const cur = new Int8Array(n);
    const k = clues.length;
    const rec = (bi: number, pos: number): void => {
      if (out.length >= limit) return;
      if (bi === k) {
        for (let i = pos; i < n; i++) {
          if (known[i] === FILLED) return;
          cur[i] = EMPTY;
        }
        out.push(cur.slice());
        return;
      }
      const b = clues[bi];
      for (let s = pos; s + b <= n; s++) {
        let ok = true;
        for (let i = pos; i < s; i++) {
          if (known[i] === FILLED) {
            ok = false;
            break;
          }
        }
        if (!ok) break;
        for (let i = s; i < s + b; i++) {
          if (known[i] === EMPTY) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        for (let i = pos; i < s; i++) cur[i] = EMPTY;
        for (let i = s; i < s + b; i++) cur[i] = FILLED;
        if (bi === k - 1) {
          let ok2 = true;
          for (let i = s + b; i < n; i++) {
            if (known[i] === FILLED) {
              ok2 = false;
              break;
            }
          }
          if (ok2) {
            for (let i = s + b; i < n; i++) cur[i] = EMPTY;
            out.push(cur.slice());
            if (out.length >= limit) return;
          }
        } else {
          const gap = s + b;
          if (gap >= n || known[gap] !== FILLED) {
            if (gap < n) cur[gap] = EMPTY;
            rec(bi + 1, gap + 1);
            if (out.length >= limit) return;
          }
        }
      }
    };
    rec(0, 0);
    return out;
  }

  solve(n: number, clues: number[], known: Int8Array): number {
    const k = clues.length;
    const W = n + 1;
    const fp = this.fp;
    const fs = this.fs;
    const compatEmpty = this.compatEmpty;
    const compatFill = this.compatFill;
    const badFill = this.badFill;
    const mayEmpty = this.mayEmpty;
    const mayFill = this.mayFill;

    for (let i = 0; i < n; i++) {
      compatEmpty[i] = known[i] === FILLED ? 0 : 1;
      compatFill[i] = known[i] === EMPTY ? 0 : 1;
      badFill[i + 1] = badFill[i] + (compatFill[i] ? 0 : 1);
    }
    const fillOk = (a: number, b: number): boolean =>
      badFill[b] - badFill[a] === 0;

    // fitPrefix: fp[j*W + i]
    fp[0] = 1;
    for (let i = 1; i <= n; i++) {
      fp[i] = fp[i - 1] && compatEmpty[i - 1] ? 1 : 0;
    }
    for (let j = 1; j <= k; j++) {
      const b = clues[j - 1];
      const base = j * W;
      const prev = (j - 1) * W;
      fp[base] = 0;
      for (let i = 1; i <= n; i++) {
        let v = 0;
        if (fp[base + i - 1] && compatEmpty[i - 1]) v = 1;
        if (!v) {
          const s = i - b;
          if (s >= 0 && fillOk(s, i)) {
            if (s === 0) {
              if (j === 1) v = 1;
            } else if (fp[prev + s - 1] && compatEmpty[s - 1]) {
              v = 1;
            }
          }
        }
        fp[base + i] = v;
      }
    }

    // fitSuffix: fs[j*W + i]
    const kBase = k * W;
    fs[kBase + n] = 1;
    for (let i = n - 1; i >= 0; i--) {
      fs[kBase + i] = fs[kBase + i + 1] && compatEmpty[i] ? 1 : 0;
    }
    for (let j = k - 1; j >= 0; j--) {
      const b = clues[j];
      const base = j * W;
      const next = (j + 1) * W;
      fs[base + n] = 0;
      for (let i = n - 1; i >= 0; i--) {
        let v = 0;
        if (fs[base + i + 1] && compatEmpty[i]) v = 1;
        if (!v) {
          const e = i + b;
          if (e <= n && fillOk(i, e)) {
            if (e === n) {
              if (j === k - 1) v = 1;
            } else if (compatEmpty[e] && fs[next + e + 1]) {
              v = 1;
            }
          }
        }
        fs[base + i] = v;
      }
    }

    if (!fp[k * W + n]) return 1; // no placement consistent with known cells

    // mayEmpty[c]: some split with j blocks before c, rest after c.
    for (let c = 0; c < n; c++) {
      let ce = 0;
      for (let j = 0; j <= k; j++) {
        if (fp[j * W + c] && fs[j * W + c + 1]) {
          ce = 1;
          break;
        }
      }
      mayEmpty[c] = ce;
    }

    // mayFill[c]: some block j has a valid start s covering c.
    for (let c = 0; c < n; c++) mayFill[c] = 0;
    for (let j = 0; j < k; j++) {
      const b = clues[j];
      for (let s = 0; s + b <= n; s++) {
        const e = s + b;
        if (!fillOk(s, e)) continue;
        let pre = 0;
        if (s === 0) {
          pre = j === 0 ? 1 : 0;
        } else if (fp[j * W + s - 1] && compatEmpty[s - 1]) {
          pre = 1;
        }
        if (!pre) continue;
        let post = 0;
        if (e === n) {
          post = j === k - 1 ? 1 : 0;
        } else if (compatEmpty[e] && fs[(j + 1) * W + e + 1]) {
          post = 1;
        }
        if (!post) continue;
        for (let c = s; c < e; c++) mayFill[c] = 1;
      }
    }

    let changed = 0;
    for (let c = 0; c < n; c++) {
      if (known[c] !== UNKNOWN) continue;
      if (mayFill[c] && !mayEmpty[c]) {
        known[c] = FILLED;
        changed = 1;
      } else if (mayEmpty[c] && !mayFill[c]) {
        known[c] = EMPTY;
        changed = 1;
      } else if (!mayFill[c] && !mayEmpty[c]) {
        return 1; // cell has no possible state: contradiction
      }
    }
    return changed ? 2 : 0;
  }
}

// Line branching: branch on a whole line only when its placement count is
// at most BRANCH_LIMIT (counted by DP, never by enumerating a huge list).
// At most LINE_CHECK_MAX lines are count-checked per DFS node.
const BRANCH_LIMIT = 4096;
const LINE_CHECK_MAX = 12;
const SHAVE_LIMIT = 4096; // shave a line only if it has <= this many placements

// ---------------------------------------------------------------------------
// Whole-puzzle solver: worklist propagation + DFS search.
// ---------------------------------------------------------------------------
class PuzzleSolver {
  private w: number;
  private h: number;
  private rows: number[][];
  private cols: number[][];
  private line: LineSolver;
  private nodes: number;
  private nodeCap: number;
  private aborted: boolean;
  // Reused scratch buffers (no per-node allocation in the hot path).
  private queue: Int32Array;
  private inQ: Uint8Array;
  private scratch: Int8Array;
  private rowU: Int32Array;
  private colU: Int32Array;
  private lineBuf: Int8Array;

  constructor(p: Puzzle, nodeCap: number) {
    this.w = p.w;
    this.h = p.h;
    this.rows = p.rows;
    this.cols = p.cols;
    let maxK = 0;
    for (const cl of p.rows) maxK = Math.max(maxK, cl.length);
    for (const cl of p.cols) maxK = Math.max(maxK, cl.length);
    this.line = new LineSolver(Math.max(p.w, p.h), maxK);
    this.nodes = 0;
    this.nodeCap = nodeCap;
    this.aborted = false;
    const total = p.w + p.h;
    this.queue = new Int32Array(2 * p.w * p.h + total + 16);
    this.inQ = new Uint8Array(total);
    this.scratch = new Int8Array(Math.max(p.w, p.h));
    this.rowU = new Int32Array(p.h);
    this.colU = new Int32Array(p.w);
    this.lineBuf = new Int8Array(Math.max(p.w, p.h));
  }

  get nodeCount(): number {
    return this.nodes;
  }

  get wasAborted(): boolean {
    return this.aborted;
  }

  // Propagate to a fixed point. seeds: line ids to start from
  // (0..h-1 rows, h..h+w-1 columns); null means all lines.
  // Returns false on contradiction.
  private propagate(grid: Int8Array, seeds: number[] | null): boolean {
    const total = this.w + this.h;
    const queue = this.queue;
    const inQ = this.inQ;
    inQ.fill(0);
    let head = 0;
    let tail = 0;
    const enqueue = (id: number): void => {
      if (!inQ[id]) {
        inQ[id] = 1;
        queue[tail++] = id;
      }
    };
    if (seeds) {
      for (const id of seeds) enqueue(id);
    } else {
      for (let id = 0; id < total; id++) enqueue(id);
    }
    const scratch = this.scratch;
    while (head < tail) {
      const id = queue[head++];
      inQ[id] = 0;
      if (id < this.h) {
        const r = id;
        for (let c = 0; c < this.w; c++) scratch[c] = grid[r * this.w + c];
        const st = this.line.solve(this.w, this.rows[r], scratch);
        if (st === 1) return false;
        if (st === 2) {
          for (let c = 0; c < this.w; c++) {
            if (scratch[c] !== grid[r * this.w + c]) {
              grid[r * this.w + c] = scratch[c];
              enqueue(this.h + c);
            }
          }
        }
      } else {
        const c = id - this.h;
        for (let r = 0; r < this.h; r++) scratch[r] = grid[r * this.w + c];
        const st = this.line.solve(this.h, this.cols[c], scratch);
        if (st === 1) return false;
        if (st === 2) {
          for (let r = 0; r < this.h; r++) {
            if (scratch[r] !== grid[r * this.w + c]) {
              grid[r * this.w + c] = scratch[r];
              enqueue(r);
            }
          }
        }
      }
    }
    return true;
  }

  // Most constrained unknown cell: minimize row-unknowns + col-unknowns,
  // ties broken by lowest flat index (deterministic). -1 when all known.
  private pickCell(grid: Int8Array): number {
    const rowU = this.rowU;
    const colU = this.colU;
    rowU.fill(0);
    colU.fill(0);
    for (let r = 0; r < this.h; r++) {
      for (let c = 0; c < this.w; c++) {
        if (grid[r * this.w + c] === UNKNOWN) {
          rowU[r]++;
          colU[c]++;
        }
      }
    }
    let best = -1;
    let bestScore = Infinity;
    for (let r = 0; r < this.h; r++) {
      for (let c = 0; c < this.w; c++) {
        if (grid[r * this.w + c] === UNKNOWN) {
          const s = rowU[r] + colU[c];
          if (s < bestScore) {
            bestScore = s;
            best = r * this.w + c;
          }
        }
      }
    }
    return best;
  }

  private verify(grid: Int8Array): boolean {
    for (let r = 0; r < this.h; r++) {
      if (!this.lineMatches(grid, r, true)) return false;
    }
    for (let c = 0; c < this.w; c++) {
      if (!this.lineMatches(grid, c, false)) return false;
    }
    return true;
  }

  private lineMatches(grid: Int8Array, idx: number, isRow: boolean): boolean {
    const clues = isRow ? this.rows[idx] : this.cols[idx];
    const n = isRow ? this.w : this.h;
    const get = (i: number): number =>
      isRow ? grid[idx * this.w + i] : grid[i * this.w + idx];
    let bi = 0;
    let run = 0;
    for (let i = 0; i < n; i++) {
      if (get(i) === FILLED) {
        run++;
      } else {
        if (run > 0) {
          if (bi >= clues.length || clues[bi] !== run) return false;
          bi++;
          run = 0;
        }
      }
    }
    if (run > 0) {
      if (bi >= clues.length || clues[bi] !== run) return false;
      bi++;
    }
    return bi === clues.length;
  }

  // Probing: when propagation stalls, test candidate cells with a trial
  // propagation each way. A value that contradicts forces the other value.
  // Candidates are the unknown cells of the most-constrained line (fewest
  // unknowns), capped, in fixed order. Also picks the branch cell: the
  // candidate whose two trials together determine the most cells.
  // Returns status 0 = no forced cell (best branch cell/first in result),
  // 1 = aborted, 2 = a forced cell was applied to grid.
  private probe(grid: Int8Array): { status: number; cell: number; first: number } {
    const PROBE_MAX = 12;
    // Most-constrained line: rowU/colU were filled by the preceding pickCell.
    let bestLine = -1;
    let bestU = Infinity;
    for (let r = 0; r < this.h; r++) {
      const u = this.rowU[r];
      if (u > 0 && u < bestU) {
        bestU = u;
        bestLine = r;
      }
    }
    for (let c = 0; c < this.w; c++) {
      const u = this.colU[c];
      if (u > 0 && u < bestU) {
        bestU = u;
        bestLine = this.h + c;
      }
    }
    if (bestLine < 0) return { status: 0, cell: -1, first: FILLED };
    const cells: number[] = [];
    if (bestLine < this.h) {
      const r = bestLine;
      for (let c = 0; c < this.w && cells.length < PROBE_MAX; c++) {
        if (grid[r * this.w + c] === UNKNOWN) cells.push(r * this.w + c);
      }
    } else {
      const c = bestLine - this.h;
      for (let r = 0; r < this.h && cells.length < PROBE_MAX; r++) {
        if (grid[r * this.w + c] === UNKNOWN) cells.push(r * this.w + c);
      }
    }
    let bestCell = -1;
    let bestFirst = FILLED;
    let bestScore = -1;
    for (const cell of cells) {
      const r = Math.floor(cell / this.w);
      const c = cell % this.w;
      let resolvedFilled = -1;
      let resolvedEmpty = -1;
      for (const val of [FILLED, EMPTY]) {
        this.nodes++;
        if (this.nodes > this.nodeCap) {
          this.aborted = true;
          return { status: 1, cell: -1, first: FILLED };
        }
        const trial = grid.slice();
        trial[cell] = val;
        if (!this.propagate(trial, [r, this.h + c])) {
          // val contradicts: the other value is forced.
          grid[cell] = val === FILLED ? EMPTY : FILLED;
          return { status: 2, cell, first: FILLED };
        }
        let det = 0;
        for (let i = 0; i < trial.length; i++) {
          if (trial[i] !== UNKNOWN) det++;
        }
        if (val === FILLED) resolvedFilled = det;
        else resolvedEmpty = det;
      }
      const score = resolvedFilled + resolvedEmpty;
      if (score > bestScore) {
        bestScore = score;
        bestCell = cell;
        bestFirst = resolvedFilled >= resolvedEmpty ? FILLED : EMPTY;
      }
    }
    return { status: 0, cell: bestCell, first: bestFirst };
  }

  // Line branching: find the line (row or column) with the fewest valid
  // placements (counted by DP, capped). Lines are considered in order of
  // increasing unknown count (rowU/colU, filled by the preceding pickCell),
  // at most LINE_CHECK_MAX of them. Returns the line id and its placements
  // when the smallest count is <= BRANCH_LIMIT, else null. Setting a whole
  // line constrains far more than a single cell, which matters when
  // propagation alone determines little.
  private findLineBranch(
    grid: Int8Array
  ): { lineId: number; placements: Int8Array[] } | null {
    const ids: number[] = [];
    for (let r = 0; r < this.h; r++) {
      if (this.rowU[r] > 0) ids.push(r);
    }
    for (let c = 0; c < this.w; c++) {
      if (this.colU[c] > 0) ids.push(this.h + c);
    }
    ids.sort((a, b) => {
      const ua = a < this.h ? this.rowU[a] : this.colU[a - this.h];
      const ub = b < this.h ? this.rowU[b] : this.colU[b - this.h];
      return ua - ub || a - b;
    });
    const known = this.scratch;
    const extract = (id: number): { n: number; clues: number[] } => {
      if (id < this.h) {
        const r = id;
        for (let c = 0; c < this.w; c++) known[c] = grid[r * this.w + c];
        return { n: this.w, clues: this.rows[r] };
      }
      const c = id - this.h;
      for (let r = 0; r < this.h; r++) known[r] = grid[r * this.w + c];
      return { n: this.h, clues: this.cols[c] };
    };
    let bestId = -1;
    let bestCount = Infinity;
    const checked = Math.min(LINE_CHECK_MAX, ids.length);
    for (let t = 0; t < checked; t++) {
      const id = ids[t];
      const { n, clues } = extract(id);
      const cnt = this.line.countPlacements(n, clues, known, BRANCH_LIMIT);
      if (cnt < bestCount) {
        bestCount = cnt;
        bestId = id;
        if (cnt <= 1) break;
      }
    }
    if (bestId < 0 || bestCount > BRANCH_LIMIT) return null;
    const { n, clues } = extract(bestId);
    const placements = this.line.enumeratePlacements(
      n,
      clues,
      known,
      BRANCH_LIMIT
    );
    if (placements.length === 0) return null;
    return { lineId: bestId, placements };
  }

  // Pick the branch cell by placement-count marginals: find the line with
  // the fewest valid placements (counted by DP), compute for each of its
  // unknown cells the fraction of placements filling it, and branch on the
  // cell whose fraction is closest to 1/2 (most uncertain — it splits the
  // search space most evenly), trying the likelier value first.
  // Returns { cell, first } or null.
  private pickMarginalCell(
    grid: Int8Array
  ): { cell: number; first: number } | null {
    const ids: number[] = [];
    for (let r = 0; r < this.h; r++) {
      if (this.rowU[r] > 0) ids.push(r);
    }
    for (let c = 0; c < this.w; c++) {
      if (this.colU[c] > 0) ids.push(this.h + c);
    }
    ids.sort((a, b) => {
      const ua = a < this.h ? this.rowU[a] : this.colU[a - this.h];
      const ub = b < this.h ? this.rowU[b] : this.colU[b - this.h];
      return ua - ub || a - b;
    });
    const known = this.scratch;
    const extract = (id: number): { n: number; clues: number[] } => {
      if (id < this.h) {
        const r = id;
        for (let c = 0; c < this.w; c++) known[c] = grid[r * this.w + c];
        return { n: this.w, clues: this.rows[r] };
      }
      const c = id - this.h;
      for (let r = 0; r < this.h; r++) known[r] = grid[r * this.w + c];
      return { n: this.h, clues: this.cols[c] };
    };
    let bestId = -1;
    let bestCount = Infinity;
    const checked = Math.min(LINE_CHECK_MAX, ids.length);
    for (let t = 0; t < checked; t++) {
      const id = ids[t];
      const { n, clues } = extract(id);
      const cnt = this.line.countPlacements(n, clues, known, BRANCH_LIMIT);
      if (cnt < bestCount) {
        bestCount = cnt;
        bestId = id;
        if (cnt <= 1) break;
      }
    }
    if (bestId < 0) return null;
    const { n, clues } = extract(bestId);
    const { total, filled } = this.line.marginals(n, clues, known);
    if (total <= 0) return null;
    let bestCell = -1;
    let bestFirst = FILLED;
    let bestScore = Infinity;
    for (let i = 0; i < n; i++) {
      if (known[i] !== UNKNOWN) continue;
      const ratio = filled[i] / total;
      const score = Math.abs(ratio - 0.5);
      if (score < bestScore) {
        bestScore = score;
        bestCell =
          bestId < this.h
            ? bestId * this.w + i
            : i * this.w + (bestId - this.h);
        bestFirst = ratio > 0.5 ? FILLED : EMPTY;
      }
    }
    if (bestCell < 0) return null;
    return { cell: bestCell, first: bestFirst };
  }

  // Line id with the smallest placement count (counted by DP, capped),
  // considering lines in order of increasing unknown count. -1 if none.
  private bestLineByCount(grid: Int8Array): number {
    const ids: number[] = [];
    for (let r = 0; r < this.h; r++) {
      if (this.rowU[r] > 0) ids.push(r);
    }
    for (let c = 0; c < this.w; c++) {
      if (this.colU[c] > 0) ids.push(this.h + c);
    }
    ids.sort((a, b) => {
      const ua = a < this.h ? this.rowU[a] : this.colU[a - this.h];
      const ub = b < this.h ? this.rowU[b] : this.colU[b - this.h];
      return ua - ub || a - b;
    });
    const known = this.scratch;
    let bestId = -1;
    let bestCount = Infinity;
    const checked = Math.min(LINE_CHECK_MAX, ids.length);
    for (let t = 0; t < checked; t++) {
      const id = ids[t];
      let n: number;
      let clues: number[];
      if (id < this.h) {
        const r = id;
        n = this.w;
        clues = this.rows[r];
        for (let c = 0; c < this.w; c++) known[c] = grid[r * this.w + c];
      } else {
        const c = id - this.h;
        n = this.h;
        clues = this.cols[c];
        for (let r = 0; r < this.h; r++) known[r] = grid[r * this.w + c];
      }
      const cnt = this.line.countPlacements(n, clues, known, BRANCH_LIMIT);
      if (cnt < bestCount) {
        bestCount = cnt;
        bestId = id;
        if (cnt <= 1) break;
      }
    }
    return bestId;
  }

  // Line shaving: test every placement of one line against the WHOLE grid
  // (trial propagation). Placements that contradict are impossible; the
  // intersection of the surviving placements forces cells that the plain
  // line solver cannot see. Returns 0 = no change, 1 = contradiction,
  // 2 = forced cells were applied. Skips lines with too many placements.
  private shaveLine(grid: Int8Array, lineId: number): number {
    const known = this.lineBuf;
    let n: number;
    let clues: number[];
    if (lineId < this.h) {
      const r = lineId;
      n = this.w;
      clues = this.rows[r];
      for (let c = 0; c < this.w; c++) known[c] = grid[r * this.w + c];
    } else {
      const c = lineId - this.h;
      n = this.h;
      clues = this.cols[c];
      for (let r = 0; r < this.h; r++) known[r] = grid[r * this.w + c];
    }
    const count = this.line.countPlacements(n, clues, known, SHAVE_LIMIT);
    if (count > SHAVE_LIMIT || count <= 0) return 0;
    const placements = this.line.enumeratePlacements(
      n,
      clues,
      known,
      SHAVE_LIMIT
    );
    if (placements.length === 0) return 0;
    // Seeds for a trial: the shaved line plus every crossing line.
    const seeds: number[] = [lineId];
    if (lineId < this.h) {
      for (let c = 0; c < this.w; c++) seeds.push(this.h + c);
    } else {
      for (let r = 0; r < this.h; r++) seeds.push(r);
    }
    const survivors: Int8Array[] = [];
    for (const pl of placements) {
      const trial = grid.slice();
      if (lineId < this.h) {
        const r = lineId;
        for (let c = 0; c < this.w; c++) trial[r * this.w + c] = pl[c];
      } else {
        const c = lineId - this.h;
        for (let r = 0; r < this.h; r++) trial[r * this.w + c] = pl[r];
      }
      this.nodes++;
      if (this.nodes > this.nodeCap) {
        this.aborted = true;
        return 1;
      }
      if (!this.propagate(trial, seeds)) continue;
      survivors.push(pl);
    }
    if (survivors.length === 0) return 1;
    let changed = 0;
    for (let i = 0; i < n; i++) {
      if (known[i] !== UNKNOWN) continue;
      const v0 = survivors[0][i];
      let allSame = true;
      for (let s = 1; s < survivors.length; s++) {
        if (survivors[s][i] !== v0) {
          allSame = false;
          break;
        }
      }
      if (!allSame) continue;
      if (lineId < this.h) {
        grid[lineId * this.w + i] = v0;
      } else {
        grid[i * this.w + (lineId - this.h)] = v0;
      }
      changed = 1;
    }
    return changed ? 2 : 0;
  }

  // Shave loop: propagate, then shave the most-constrained line; repeat
  // while shaving forces new cells. Returns false on contradiction.
  private shaveLoop(grid: Int8Array): boolean {
    if (!this.propagate(grid, null)) return false;
    for (;;) {
      const pick = this.pickCell(grid);
      if (pick < 0) return true;
      const bestLine = this.bestLineByCount(grid);
      if (bestLine < 0) return true;
      const st = this.shaveLine(grid, bestLine);
      if (this.aborted) return false;
      if (st === 1) return false;
      if (st === 0) return true;
      if (!this.propagate(grid, null)) return false;
    }
  }

  // Coordinate-descent local search with deterministic restarts: keep
  // every row a valid placement and repeatedly re-place rows to match the
  // columns' closest valid placements, alternating until the grid satisfies
  // every clue. Tries several deterministic initial placements; returns
  // true when a full solution is found.
  private localSearch(grid: Int8Array): boolean {
    const w = this.w;
    const h = this.h;
    const score = new Float64Array(Math.max(w, h));
    const initScore = new Float64Array(w);
    const work = new Int8Array(w * h);
    const restarts = 4;
    for (let restart = 0; restart < restarts; restart++) {
      // Initialise rows to a valid placement (varies by restart).
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
          if (restart === 0) initScore[c] = -c;
          else if (restart === 1) initScore[c] = c;
          else if (restart === 2) initScore[c] = -Math.abs(c - w / 2);
          else initScore[c] = c % 2 === 0 ? 1 : -1;
        }
        const pl = this.line.bestPlacement(w, this.rows[r], initScore);
        for (let c = 0; c < w; c++) work[r * w + c] = pl[c];
      }
      if (this.localDescent(work)) {
        grid.set(work);
        return true;
      }
    }
    return false;
  }

  // One coordinate-descent run from the given grid (rows are valid
  // placements). Returns true when the grid satisfies every clue.
  private localDescent(grid: Int8Array): boolean {
    const w = this.w;
    const h = this.h;
    const score = new Float64Array(Math.max(w, h));
    const MAX_SWEEPS = 500;
    for (let sweep = 0; sweep < MAX_SWEEPS; sweep++) {
      let changed = 0;
      const targets: Int8Array[] = [];
      for (let c = 0; c < w; c++) {
        for (let r = 0; r < h; r++) {
          score[r] = grid[r * w + c] === FILLED ? 0 : -1;
        }
        targets.push(this.line.bestPlacement(h, this.cols[c], score));
      }
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
          score[c] = targets[c][r] === FILLED ? 1 : -1;
        }
        const pl = this.line.bestPlacement(w, this.rows[r], score);
        for (let c = 0; c < w; c++) {
          if (pl[c] !== grid[r * w + c]) {
            grid[r * w + c] = pl[c];
            changed = 1;
          }
        }
      }
      if (this.verify(grid)) return true;
      if (!changed) return false;
    }
    return this.verify(grid);
  }

  private dfs(grid: Int8Array, seeds: number[] | null): boolean {
    if (this.aborted) return false;
    this.nodes++;
    if (this.nodes > this.nodeCap) {
      this.aborted = true;
      return false;
    }
    if (!this.propagate(grid, seeds)) return false;
    for (;;) {
      const pick = this.pickCell(grid);
      if (pick < 0) return this.verify(grid);
      // Probe: find forced cells and the best branch cell, then branch.
      const pr = this.probe(grid);
      if (this.aborted) return false;
      if (pr.status === 1) return false;
      if (pr.status === 2) {
        // A forced cell was applied; re-propagate and probe again.
        this.nodes++;
        if (this.nodes > this.nodeCap) {
          this.aborted = true;
          return false;
        }
        if (!this.propagate(grid, null)) return false;
        continue;
      }
      const cell = pr.cell >= 0 ? pr.cell : pick;
      const r = Math.floor(cell / this.w);
      const c = cell % this.w;
      const order = pr.first === FILLED ? [FILLED, EMPTY] : [EMPTY, FILLED];
      for (const val of order) {
        const child = grid.slice();
        child[cell] = val;
        if (this.dfs(child, [r, this.h + c])) {
          grid.set(child);
          return true;
        }
        if (this.aborted) return false;
      }
      return false;
    }
  }

  solve(): { solved: boolean; grid: Int8Array } {
    const grid = new Int8Array(this.w * this.h);
    const ok = this.dfs(grid, null);
    if (ok && !this.aborted) return { solved: true, grid };
    // DFS ran out of nodes: fall back to coordinate-descent local search,
    // which handles under-constrained puzzles better than deep DFS.
    if (this.aborted) {
      this.aborted = false;
      const grid2 = new Int8Array(this.w * this.h);
      if (this.localSearch(grid2)) {
        return { solved: true, grid: grid2 };
      }
      // Local search did not solve it either: keep the DFS best-effort
      // grid (complete format, unknowns as empty) so the instance is
      // still answered.
      return { solved: false, grid };
    }
    return { solved: false, grid };
  }
}

// Node budget per puzzle, by size (work only — never the clock). One node is
// one propagation pass; probing trials count as nodes too. Caps are set so
// the whole 10-puzzle run fits comfortably inside the 60 s limit: the
// large puzzles are the slowest per node and need far more nodes than any
// cap here, so they are allowed a modest budget and fail fast rather than
// eating the whole limit.
function nodeCapFor(w: number, h: number): number {
  const cells = w * h;
  if (cells <= 1000) return 5000;
  if (cells <= 2500) return 20000;
  return 12000;
}

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  const ids = [
    "i001",
    "i002",
    "i003",
    "i004",
    "i005",
    "i006",
    "i007",
    "i008",
    "i009",
    "i010",
  ];
  for (const id of ids) {
    let text: string;
    try {
      text = fs.readFileSync(path.join(inputDir, id, "puzzle.txt"), "utf8");
    } catch {
      continue;
    }
    const p = parsePuzzle(text);
    const solver = new PuzzleSolver(p, nodeCapFor(p.w, p.h));
    const res = solver.solve();
    const outDir = path.join(outputDir, id);
    fs.mkdirSync(outDir, { recursive: true });
    const lines: string[] = [];
    for (let r = 0; r < p.h; r++) {
      let s = "";
      for (let c = 0; c < p.w; c++) {
        s += res.grid[r * p.w + c] === FILLED ? "#" : ".";
      }
      lines.push(s);
    }
    fs.writeFileSync(path.join(outDir, "solution.txt"), lines.join("\n") + "\n", "utf8");
  }
}

main();
