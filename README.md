# Rubik's Cube solver — make.fun bounty

A Kociemba two-phase solver for the 3×3×3 cube, written from scratch in
TypeScript. Entry for the make.fun bounty "Build the best Rubik's Cube
solver, 29 November 2026" (`rubiks-cube-solver-01-run-20261129`).

## How it works

Each scrambled cube is a 54-letter facelet string (Kociemba order U, R, F,
D, L, B). The solver:

1. Parses the facelets into corner/edge permutation and orientation.
2. Builds move tables and pruning tables for the two-phase coordinates
   (corner twist, edge flip, slice-edge combination, corner/edge
   permutations, corner parity) — all generated at run time from the move
   definitions, no precomputed data in the repo.
3. Runs an iterative-deepening A* (IDA*) search: phase 1 reaches the
   subgroup where all edges are oriented and the four slice edges sit on
   the slice, phase 2 finishes the cube using only U, D, R2, L2, F2, B2
   moves. It keeps searching past the first solution and keeps the
   shortest one found within a fixed node budget.
4. It solves each cube three times, once per choice of which pair of
   opposite faces is the U/D axis: the original orientation, the cube
   rotated +90° about the R–L axis (B/F faces on top), and the cube
   rotated +90° about the F–B axis (R/L faces on top). Rotations are
   computed from 3D facelet coordinates and the colours are relabelled so
   the centres are standard again; every rotated solution is replayed on
   the original cube and kept only if it solves it and is shorter.
   The three searches share one 50,000,000-node total budget per cube
   (20M / 15M / 15M). A different axis can give a shorter phase-2 suffix,
   which is where the extra points come from.
5. All budgets are fixed node counts, never wall-clock, so two runs write
   the same bytes.

## Run

```
MAKEFUN_INPUT_DIR=<dir with i001..i010/cube.txt> \
MAKEFUN_OUTPUT_DIR=<dir> \
node main.ts
```

On the make.fun grader it runs as `node /bot/main.ts` with `/input` and
`/output` as defaults.

## Results on the practice set

- Score **684,838 / 1,000,000** (official scorer), all 10 cubes solved.
- Solution lengths: 16, 19, 20, 20, 17, 20, 20, 19, 20, 20 moves.
- Whole set: ~23 s on this machine (limit 60 s).
- House baseline (make.fun two-phase 1.0.0) scores 564,967 on the same set.
- The single-axis version of this solver scored 658,015; the three-axis
  portfolio adds 26,823 points for the same total node budget.

## Limits

- The search is node-budgeted, so on a slower grader it still finishes in
  time but may return slightly longer solutions.
- It does not do full optimal solving; solutions are 0–6 moves above par
  (par is scramble length − 2).
