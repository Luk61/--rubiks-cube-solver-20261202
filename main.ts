// Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, implemented from
// the public algorithm description. Plain JavaScript in a .ts file (Node strips
// types natively; this file uses no TypeScript syntax at all).
//
// How it works, in brief: a cube is stored as corner/edge permutations plus
// orientations. Phase 1 searches for a short sequence that orients all cubies
// and puts the four middle-slice edges into the middle slice (the G1 subgroup).
// Phase 2 then solves inside G1 using only U/D quarter turns and half turns
// of R, F, L, B. Both phases are iterative-deepening A* guided by pruning
// tables built by breadth-first search at startup. The search is cut off by
// a fixed node budget, never by the clock, so two runs give the same bytes.
//
// Entry point: Node runs `node /bot/main.ts`. It reads /input/<id>/cube.txt
// (or $MAKEFUN_INPUT_DIR) for i001..i010 and writes
// /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR) for each.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// Corner and edge numbering: corners URF UFL ULB UBR DFR DLF DBL DRB (0..7),
// edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
// A basic move is the quarter turn of one face: the cubie that moves into
// each position, and the orientation change it gets there.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function freshCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// Apply one quarter turn of face f (0..5) to cube c, in place.
function quarterTurn(c, f) {
  const m = BASIC[f];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const s = m.cp[i];
    cp[i] = c.cp[s];
    co[i] = (c.co[s] + m.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const s = m.ep[i];
    ep[i] = c.ep[s];
    eo[i] = (c.eo[s] + m.eo[i]) % 2;
  }
  c.cp = cp;
  c.co = co;
  c.ep = ep;
  c.eo = eo;
}

// Apply move number m (face * 3 + power: 0 quarter, 1 half, 2 counter-quarter).
function applyMove(c, m) {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(c, f);
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// --- facelet string -------------------------------------------------------
// Kociemba order: faces U, R, F, D, L, B, nine facelets each, read row by row
// as seen from outside. Facelet indices below are 0-based over the 54 letters.
const CORNER_FACE = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const CORNER_COL = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_FACE = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const EDGE_COL = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = freshCube();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACE[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const key = s[fl[ori]] + s[fl[(ori + 1) % 3]] + s[fl[(ori + 2) % 3]];
    const j = CORNER_COL.indexOf(key);
    if (j < 0) return null;
    c.cp[i] = j;
    c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACE[i];
    const a = s[fl[0]];
    const b = s[fl[1]];
    let j = EDGE_COL.indexOf(a + b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COL.indexOf(b + a);
      o = 1;
    }
    if (j < 0) return null;
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// --- combinatorics --------------------------------------------------------
// Binomial coefficient, exact for the small numbers used here.
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
function fact(n) {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

// Index of a subset of cubies: combination rank times factorial(m) plus the
// Lehmer-code rank of their order. `fromEnd` scans positions from the back,
// which makes the middle-slice combination rank 0 once the cube is in G1.
// get/set are exact inverses; move tables are built from them, so the exact
// numbering only has to be consistent, not any particular convention.
function permIndex(corners, start, end, fromEnd) {
  const n = corners ? 8 : 12;
  const m = end - start + 1;
  const mf = fact(m);
  const name = corners ? 'cp' : 'ep';
  return {
    size: cnk(n, m) * mf,
    get(cube) {
      const perm = cube[name];
      const vals = [];
      const pos = [];
      for (let j = 0; j < n; j++) {
        if (perm[j] >= start && perm[j] <= end) {
          vals.push(perm[j] - start);
          pos.push(j);
        }
      }
      // Combination rank: sum of C(p, i) over the occupied positions.
      let comb = 0;
      if (!fromEnd) {
        for (let i = 0; i < m; i++) comb += cnk(pos[i], i + 1);
      } else {
        for (let i = 0; i < m; i++) comb += cnk(n - 1 - pos[m - 1 - i], i + 1);
      }
      // Permutation rank: Lehmer code of the values in ascending position
      // order. Only the combination rank differs between the two variants;
      // the solved cube must rank 0 here, or the pruning tables' zero
      // would not be the solved state and phase 2 could never finish.
      const seq = vals;
      let pr = 0;
      for (let i = 0; i < m; i++) {
        let smaller = 0;
        for (let j = i + 1; j < m; j++) if (seq[j] < seq[i]) smaller++;
        pr = pr * (m - i) + smaller;
      }
      return comb * mf + pr;
    },
    set(cube, index) {
      const pr = index % mf;
      let comb = (index / mf) | 0;
      // Unrank the permutation: factorial number system over 0..m-1.
      const pool = [];
      for (let i = 0; i < m; i++) pool.push(i);
      const seq = new Array(m);
      let rem = pr;
      for (let i = 0; i < m; i++) {
        const f = fact(m - 1 - i);
        const k = (rem / f) | 0;
        rem -= k * f;
        seq[i] = pool.splice(k, 1)[0];
      }
      // Unrank the combination: greedy, largest position first.
      const pos = new Array(m);
      for (let i = m; i >= 1; i--) {
        let p = i - 1;
        while (cnk(p + 1, i) <= comb) p++;
        pos[i - 1] = p;
        comb -= cnk(p, i);
      }
      const perm = cube[name];
      for (let j = 0; j < n; j++) perm[j] = -1;
      if (!fromEnd) {
        for (let i = 0; i < m; i++) perm[pos[i]] = start + seq[i];
      } else {
        // Here pos[] holds the ascending Q values (Q = n - 1 - position).
        // The i-th occupied position in ascending order is n - 1 - pos[m - 1 - i].
        for (let i = 0; i < m; i++) perm[n - 1 - pos[m - 1 - i]] = start + seq[i];
      }
      return cube;
    },
  };
}

// Twist: base-3 number of the first seven corner orientations (the eighth
// follows from the orientation sum). Flip: base-2 number of the first
// eleven edge orientations (the twelfth follows from the parity).
const twistCoord = {
  get(c) {
    let v = 0;
    for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
    return v;
  },
  set(c, v) {
    let parity = 0;
    for (let i = 6; i >= 0; i--) {
      c.co[i] = v % 3;
      parity += c.co[i];
      v = (v / 3) | 0;
    }
    c.co[7] = (3 - (parity % 3)) % 3;
    return c;
  },
};
const flipCoord = {
  get(c) {
    let v = 0;
    for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
    return v;
  },
  set(c, v) {
    let parity = 0;
    for (let i = 10; i >= 0; i--) {
      c.eo[i] = v % 2;
      parity += c.eo[i];
      v = (v / 2) | 0;
    }
    c.eo[11] = (2 - (parity % 2)) % 2;
    return c;
  },
};

const COORD = {
  twist: twistCoord,
  flip: flipCoord,
  frToBr: permIndex(false, 8, 11, true),
  urfToDlf: permIndex(true, 0, 5, false),
  urToDf: permIndex(false, 0, 5, false),
  urToUl: permIndex(false, 0, 2, false),
  ubToDf: permIndex(false, 3, 5, false),
};

function cornerParity(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// --- move tables and pruning tables ---------------------------------------
// A move table maps (coordinate, move) to the coordinate after the move.
// It is built by setting a cube to the coordinate, turning it, and reading
// the coordinate back. A pruning table maps a pair of coordinates to the
// fewest moves that can bring both to zero, by breadth-first search from 0.

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE1 = 495; // combinations of 4 slice edges among 12
const N_SLICE2 = 24; // permutations of the 4 slice edges
const N_FRTOBR = 11880;
const N_URFTODLF = 20160;
const N_URTODF = 20160;
const N_URTOUL = 1320;
const N_UBTODF = 1320;

const T = {};

function buildMoveTable(coord, size, corners) {
  const table = new Int32Array(size * 18);
  const cube = freshCube();
  for (let i = 0; i < size; i++) {
    coord.set(cube, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        quarterTurn(cube, f);
        table[i * 18 + f * 3 + p] = coord.get(cube);
      }
      quarterTurn(cube, f); // fourth turn restores the cube
    }
  }
  return table;
}

function buildPruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (let k = 0; k < moves.length; k++) {
        const j = next(i, moves[k]);
        if (table[j] === 255) {
          table[j] = depth + 1;
          done++;
        }
      }
    }
  }
  return table;
}

const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);
// Phase 2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

function initTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(COORD.twist, N_TWIST, true);
  T.flip = buildMoveTable(COORD.flip, N_FLIP, false);
  T.frToBr = buildMoveTable(COORD.frToBr, N_FRTOBR, false);
  T.urfToDlf = buildMoveTable(COORD.urfToDlf, N_URFTODLF, true);
  T.urToDf = buildMoveTable(COORD.urToDf, N_URTODF, false);
  T.urToUl = buildMoveTable(COORD.urToUl, N_URTOUL, false);
  T.ubToDf = buildMoveTable(COORD.ubToDf, N_UBTODF, false);

  // Merge: the UR..DF coordinate (20160) from the UR..UL and UB..DF parts.
  // Only the phase-1-restricted parts are needed: after phase 1 the six
  // non-slice edges sit in the eight U/D positions, so each part is < 336.
  T.merge = new Int32Array(336 * 336);
  const a = freshCube();
  const b = freshCube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.urToUl.set(a, x);
      COORD.ubToDf.set(b, y);
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            bad = true;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = bad ? -1 : COORD.urToDf.get(b);
    }
  }

  // Phase 1 pruning: (slice, twist) and (slice, flip). The slice part of
  // an FRtoBR index is its combination rank, index / 24.
  T.sliceTwist = buildPruningTable(N_SLICE1 * N_TWIST, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE1;
    const twist = (i / N_SLICE1) | 0;
    return T.twist[twist * 18 + m] * N_SLICE1 + ((T.frToBr[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = buildPruningTable(N_SLICE1 * N_FLIP, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE1;
    const flip = (i / N_SLICE1) | 0;
    return T.flip[flip * 18 + m] * N_SLICE1 + ((T.frToBr[slice * 24 * 18 + m] / 24) | 0);
  });

  // A quarter turn of any face is an odd permutation of the corners, a half
  // turn is even; the parity after a move follows from that alone.
  const parityAfter = (parity, m) => ((m % 3) === 1 ? parity : 1 - parity);

  // Phase 2 pruning: (slice permutation, corner perm, parity) and
  // (slice permutation, edge perm, parity). In G1 the FRtoBR index is just
  // its permutation part (< 24), so it doubles as the slice permutation.
  T.sliceUrfToDlfParity = buildPruningTable(N_SLICE2 * N_URFTODLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.urfToDlf[c * 18 + m] * N_SLICE2 + T.frToBr[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T.sliceUrToDfParity = buildPruningTable(N_SLICE2 * N_URTODF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.urToDf[c * 18 + m] * N_SLICE2 + T.frToBr[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T.ready = true;
}

// --- the search -----------------------------------------------------------
// Allowed moves after a move of face `last` (6 = start): never the same face
// twice running, and an opposite pair only in the order U-then-D, R-then-L,
// F-then-B. This drops sequences that repeat the same cube state.
function nextMoves(moves, last) {
  const out = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    if (last !== 6 && (f === last || (last >= 3 && f === last - 3))) continue;
    out.push(m);
  }
  return out;
}
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last <= 6; last++) {
  NEXT1.push(nextMoves(ALL_MOVES, last));
  NEXT2.push(nextMoves(MOVES2, last));
}
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Search nodes spent on one cube. 20M nodes is about a second a cube here.
const NODES_AXIS1 = 20000000;
const NODES_AXIS2 = 15000000;
const NODES_AXIS3 = 15000000;
const MAX_LENGTH = 22;

function solveCube(cube, budget) {
  initTables();
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frToBr0 = COORD.frToBr.get(cube);
  const slice0 = (frToBr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urfToDlf0 = COORD.urfToDlf.get(cube);
  const urToUl0 = COORD.urToUl.get(cube);
  const ubToDf0 = COORD.ubToDf.get(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = MAX_LENGTH + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip, twist, slice) =>
    Math.max(T.sliceFlip[N_SLICE1 * flip + slice], T.sliceTwist[N_SLICE1 * twist + slice]);
  const dist2 = (urToDf, urfToDlf, slicePerm, parity) =>
    Math.max(
      T.sliceUrToDfParity[(N_SLICE2 * urToDf + slicePerm) * 2 + parity],
      T.sliceUrfToDlfParity[(N_SLICE2 * urfToDlf + slicePerm) * 2 + parity],
    );

  function phase2(depth, togo, urToDf, urfToDlf, slicePerm, parity, last) {
    if (++spent > budget) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(urToDf, urfToDlf, slicePerm, parity) === 0;
    if (dist2(urToDf, urfToDlf, slicePerm, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase2(
          depth + 1,
          togo - 1,
          T.urToDf[urToDf * 18 + m],
          T.urfToDlf[urfToDlf * 18 + m],
          T.frToBr[slicePerm * 18 + m],
          (m % 3) === 1 ? parity : 1 - parity,
          (m / 3) | 0,
        )
      ) {
        return true;
      }
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urfToDlf = urfToDlf0;
    let frToBr = frToBr0;
    let parity = parity0;
    let urToUl = urToUl0;
    let ubToDf = ubToDf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urfToDlf = T.urfToDlf[urfToDlf * 18 + m];
      frToBr = T.frToBr[frToBr * 18 + m];
      parity = (m % 3) === 1 ? parity : 1 - parity;
      urToUl = T.urToUl[urToUl * 18 + m];
      ubToDf = T.ubToDf[ubToDf * 18 + m];
    }
    const urToDf = T.merge[urToUl * 336 + ubToDf];
    if (urToDf < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urToDf, urfToDlf, frToBr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urToDf, urfToDlf, frToBr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > budget) {
      stop = true;
      return;
    }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) {
        startPhase2(depth);
      }
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        T.flip[flip * 18 + m],
        T.twist[twist * 18 + m],
        (T.frToBr[slice * 24 * 18 + m] / 24) | 0,
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return best;
}

// --- whole-cube rotation (second axis) -----------------------------------
// Rotate the whole cube +90 deg about the x (R-L) axis, right-hand rule:
// (x,y,z) -> (x,-z,y). The face now on top is the old B face, so a move
// written in rotated labels maps back by face: U->B, R->R, F->U, D->F,
// L->L, B->D, with the same power. Facelet positions follow the Kociemba
// facelet order used by fromFacelets (verified by the round-trip and
// solved-stays-solved checks in the test run, and every rotated solution
// is replayed on the original cube before it is accepted).
const FACE_POS = [
  (r, c) => [c - 1, 1, r - 1], // U
  (r, c) => [1, 1 - r, 1 - c], // R
  (r, c) => [c - 1, 1 - r, 1], // F
  (r, c) => [c - 1, -1, 1 - r], // D
  (r, c) => [-1, 1 - r, c - 1], // L
  (r, c) => [1 - c, 1 - r, -1], // B
];
const FACE_NORM = [
  [0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1],
];
const FACELET_KEY = new Map();
for (let f = 0; f < 6; f++) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const p = FACE_POS[f](r, c);
      const n = FACE_NORM[f];
      FACELET_KEY.set(p.join(',') + '|' + n.join(','), f * 9 + r * 3 + c);
    }
  }
}
// dir=+1: the cube was rotated +90 deg about x, so a sticker now at
// (x,y,z) came from the inverse-rotated position (x,z,-y); dir=-1 is
// the opposite rotation.
function rotateFacelets(s, dir) {
  const inv =
    dir === 1
      ? (x, y, z) => [x, z, -y]
      : (x, y, z) => [x, -z, y];
  const out = new Array(54);
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const p = FACE_POS[f](r, c);
        const n = FACE_NORM[f];
        const sp = inv(p[0], p[1], p[2]);
        const sn = inv(n[0], n[1], n[2]);
        out[f * 9 + r * 3 + c] = s[FACELET_KEY.get(sp.join(',') + '|' + sn.join(','))];
      }
    }
  }
  return out.join('');
}
const ROTATE_MOVE_FACE = { U: 'B', R: 'R', F: 'U', D: 'F', L: 'L', B: 'D' };
// The rotated string has permuted centres (its U centre is 'B'), which
// fromFacelets rejects. Relabel colours so centres are standard again:
// the colour that the rotation moved onto each face takes that face's
// letter. Relabelling commutes with face turns, so a solution of the
// relabelled cube maps back through ROTATE_MOVE_FACE above.
const ROTATE_RELABEL = { U: 'F', R: 'R', F: 'D', D: 'B', L: 'L', B: 'U' };
const rotateRelabel = (s) => [...rotateFacelets(s, 1)].map((ch) => ROTATE_RELABEL[ch]).join('');

// Third axis: +90 deg about the z (F-B) axis, (x,y,z) -> (-y,x,z). The new
// U/D pair is the old R/L pair. Inverse rotation, to find a sticker's
// source: (x,y,z) -> (y,-x,z). Solver-face -> original-face map follows
// from the same conjugation as the x-axis case.
function rotateFaceletsZ(s, dir) {
  const inv =
    dir === 1
      ? (x, y, z) => [y, -x, z]
      : (x, y, z) => [-y, x, z];
  const out = new Array(54);
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const p = FACE_POS[f](r, c);
        const n = FACE_NORM[f];
        const sp = inv(p[0], p[1], p[2]);
        const sn = inv(n[0], n[1], n[2]);
        out[f * 9 + r * 3 + c] = s[FACELET_KEY.get(sp.join(',') + '|' + sn.join(','))];
      }
    }
  }
  return out.join('');
}
const ROTATE_MOVE_FACE_Z = { U: 'R', R: 'D', F: 'F', D: 'L', L: 'U', B: 'B' };
const ROTATE_RELABEL_Z = { U: 'L', R: 'U', F: 'F', D: 'R', L: 'D', B: 'B' };
const rotateRelabelZ = (s) => [...rotateFaceletsZ(s, 1)].map((ch) => ROTATE_RELABEL_Z[ch]).join('');

// --- driver ---------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const s = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(s);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  let moves = solveCube(cube, NODES_AXIS1);
  // Second axis: the same cube with B on top (rotated +90 deg about x).
  // Solve it, map the moves back to original faces, and keep them only
  // if they replay to solved on the original cube and are shorter than
  // the first axis's answer. A wrong mapping can only fail this check,
  // never replace a good answer.
  const s2 = rotateRelabel(s);
  const cube2 = fromFacelets(s2);
  if (cube2 !== null) {
    const moves2 = solveCube(cube2, NODES_AXIS2);
    if (moves2 !== null && (moves === null || moves2.length < moves.length)) {
      const mapped = moves2.map((m) => {
        const name = moveName(m);
        const face = FACES.indexOf(ROTATE_MOVE_FACE[name[0]]);
        const power = name.length === 1 ? 0 : name[1] === '2' ? 1 : 2;
        return face * 3 + power;
      });
      const check = fromFacelets(s);
      for (const m of mapped) applyMove(check, m);
      if (isSolved(check)) moves = mapped;
    }
  }
  // Third axis: the same cube with R on top (rotated +90 deg about z).
  // Same rules: keep only if it replays to solved and is shorter.
  const s3 = rotateRelabelZ(s);
  const cube3 = fromFacelets(s3);
  if (cube3 !== null) {
    const moves3 = solveCube(cube3, NODES_AXIS3);
    if (moves3 !== null && (moves === null || moves3.length < moves.length)) {
      const mapped = moves3.map((m) => {
        const name = moveName(m);
        const face = FACES.indexOf(ROTATE_MOVE_FACE_Z[name[0]]);
        const power = name.length === 1 ? 0 : name[1] === '2' ? 1 : 2;
        return face * 3 + power;
      });
      const check = fromFacelets(s);
      for (const m of mapped) applyMove(check, m);
      if (isSolved(check)) moves = mapped;
    }
  }
  let text = '\n';
  if (moves !== null) {
    const check = fromFacelets(s);
    for (const m of moves) applyMove(check, m);
    if (isSolved(check)) text = moves.map(moveName).join(' ') + '\n';
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), text);
}
