# Nonogram solver

A deterministic nonogram solver for the make.fun bounty
`nonogram-solver-01-run-20261202`. Node 22, no dependencies (only
`node:` builtins), single file `main.ts`.

## How it runs

```
node main.ts
```

- Input: `$MAKEFUN_INPUT_DIR` (default `/input`); instances `i001`–`i010`,
  each `<id>/puzzle.txt`.
- Output: `$MAKEFUN_OUTPUT_DIR` (default `/output`); writes
  `<id>/solution.txt` (UTF-8, one line per row, `#` filled / `.` empty,
  newline after each line), creating the directory.
- `puzzle.txt`: line 1 is `<width> <height>`; then `<height>` row-clue
  lines, then `<width>` column-clue lines; block lengths separated by
  single spaces; an empty line's clue is `0`.

## Algorithm (original work, written from scratch)

1. **DP line solver.** For each row/column, forward/backward dynamic
   programming over block placements (never enumerating placements)
   computes which cells may be filled / may be empty; the intersection
   fixes cells. Rows and columns are iterated to a fixed point with a
   worklist (only lines whose crossing cells changed are re-solved).
2. **Search.** When propagation stalls, DFS with propagation at each
   node. Branch cells are chosen by *probing*: trial-propagate a short
   list of candidate cells both ways; a value that contradicts forces
   the other value, otherwise the candidate whose two trials together
   determine the most cells is branched on, likelier value first.
   Deterministic ordering throughout; node budgets are work-based
   (never the clock), so two runs write identical bytes.
3. **Local-search fallback.** If DFS runs out of nodes, a deterministic
   coordinate-descent pass re-places rows (each row stays a valid
   placement, chosen by a DP that maximises agreement with the
   columns' closest valid placements) from several deterministic
   starting placements. It is a fallback only; it does not replace DFS.
4. **Always answers.** Every instance gets a complete, valid-format
   grid (unknowns written as `.`), even if unsolved, so no instance
   is left unanswered.

## Practice-set results (kit `practice/input`, this VM)

Checker: independent clue recomputation from each `solution.txt`.

| puzzle | size | solved | nodes | time |
| ------ | ---- | ------ | ----- | ---- |
| i001 | 22x17 | yes | 6 | ~5 ms |
| i002 | 23x20 | yes | 16 | ~3 ms |
| i003 | 30x24 | yes | 6 | ~4 ms |
| i004 | 26x21 | yes | 11 | ~3 ms |
| i005 | 44x43 | no | 20,001 (cap) | ~3.7 s |
| i006 | 49x40 | yes | 393 | ~0.3 s |
| i007 | 61x66 | no | 12,001 (cap) | ~7.5 s |
| i008 | 60x67 | no | 12,001 (cap) | ~5.6 s |
| i009 | 65x69 | no | 12,001 (cap) | ~8.7 s |
| i010 | 65x68 | no | 12,001 (cap) | ~6.3 s |

Total for all 10: ~32 s on this VM (limit is 60 s). Determinism verified:
two runs produce byte-identical `solution.txt` files for all 10.

The five unsolved puzzles are the ones whose line propagation
determines almost nothing at the start (e.g. i005: only 18 of 1892
cells after full propagation; even testing every placement of the
most-constrained line against the whole grid forces one extra cell),
so DFS needs far more nodes than the budget allows; the local-search
fallback also stalls on them. They are reported honestly here rather
than shipped as successes.

## Files

- `main.ts` — the solver (plus a few experimental helpers left in the
  file: placement counting / enumeration, marginals, line shaving;
  they are not on the solving path).
- `LICENSE` — MIT.
