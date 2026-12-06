// Rubik's Cube solver — a from-scratch Kociemba two-phase solver.
//
// Written fresh for the make.fun rubiks-cube-solver-01-run-20261206 bounty.
// One program, one run: reads /input/<id>/cube.txt (a 54-letter facelet
// string, Kociemba order, faces U R F D L B) for the ten instances i001..i010
// and writes /output/<id>/solution.txt with a move string in the half-turn
// metric (U, U2, U' each count one move).
//
// Method: the cube is carried as cubies (corner permutation + orientation,
// edge permutation + orientation).  Phase 1 drives the cube into the subgroup
// H (all edges oriented, all corners oriented, the four middle-layer edges in
// the middle layer) using the coordinates twist (3^7), flip (2^11) and slice
// (choose 4 of 12), guided by two pruning tables built by breadth-first
// search at startup.  Phase 2 finishes inside H with the ten moves
// U, U2, U', D, D2, D', R2, L2, F2, B2, using the coordinates corner
// permutation (8!), U/D-edge permutation (8!) and slice permutation (4!),
// guided by two more pruning tables.  The search deepens the phase-1 depth
// limit from its lower bound upward and keeps the shortest complete
// solution found (branch and bound); phase 2 itself deepens from its own
// lower bound, so each phase-1 state contributes its shortest finish.
//
// Determinism: every budget is a count of search nodes, never the wall
// clock.  No randomness, no clock reads, no environment reads except the
// harness's input/output directory variables.  Two runs therefore write the
// same bytes.
//
// The six face turns below are the problem's own move definitions: a face
// turn as a permutation of the eight corner cubies and twelve edge cubies
// plus the orientation change it causes.  Everything else — coordinates,
// move tables, pruning tables, search — is derived from them here at
// runtime, so the program ships no lookup data at all.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------------------
// The cube: cubies and the six face turns
// ---------------------------------------------------------------------------

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR,
// DF, DL, DB, FR, FL, BL, BR.
const FACE = 'URFDLB';

// A face turn: where each cubie goes (cp / ep) and how its orientation
// changes (co / eo).  Faces in order U, R, F, D, L, B; a clockwise quarter
// turn as seen looking at the face.
const TURNS = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Move numbers: face * 3 + power, power 0 a quarter turn, 1 a half turn,
// 2 a counter-clockwise quarter turn.  There are 18 of them.
const MOVE_NAME = (m) => FACE[(m / 3) | 0] + ['', '2', "'"][m % 3];
const FACE_OF = (m) => (m / 3) | 0;
const INVERSE = (m) => (m % 3 === 1 ? m : (m / 3 | 0) * 3 + (2 - (m % 3)));

// The ten moves that stay inside the phase-2 subgroup H.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------------------
// Facelets: the 54-letter string in Kociemba order
// ---------------------------------------------------------------------------

// Facelet index of face `f`, square `n` (1..9, row by row as the face is
// seen from outside, U up for the side faces).
const F = (f, n) => 9 * FACE.indexOf(f) + n - 1;

// The three facelets of each corner cubie position, in the order the
// cubie's own colours are listed (URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB).
const CORNER_FACELET = [
  [F('U', 9), F('R', 1), F('F', 3)], [F('U', 7), F('F', 1), F('L', 3)],
  [F('U', 1), F('L', 1), F('B', 3)], [F('U', 3), F('B', 1), F('R', 3)],
  [F('D', 3), F('F', 9), F('R', 7)], [F('D', 1), F('L', 9), F('F', 7)],
  [F('D', 7), F('B', 9), F('L', 7)], [F('D', 9), F('R', 9), F('B', 7)],
];
// The two facelets of each edge cubie position (UR, UF, UL, UB, DR, DF, DL,
// DB, FR, FL, BL, BR).
const EDGE_FACELET = [
  [F('U', 6), F('R', 2)], [F('U', 8), F('F', 2)], [F('U', 4), F('L', 2)], [F('U', 2), F('B', 2)],
  [F('D', 6), F('R', 8)], [F('D', 2), F('F', 8)], [F('D', 4), F('L', 8)], [F('D', 8), F('B', 8)],
  [F('F', 6), F('R', 4)], [F('F', 4), F('L', 6)], [F('B', 6), F('L', 4)], [F('B', 4), F('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parse a facelet string into cubies, or null when it names no cube.
function parseFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACE[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === c1 && cc[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const ep = new Array(12);
  const eo = new Array(12);
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Apply one quarter turn of a face to cubie arrays, in place.  New values
// are staged in scratch buffers first: a later position reads an orientation
// its own turn has already overwritten if the two loops are merged.
function applyTurn(cp, co, ep, eo, t, tmpC, tmpCo, tmpE, tmpEo) {
  for (let to = 0; to < 8; to++) {
    tmpC[to] = cp[t.cp[to]];
    tmpCo[to] = (co[t.cp[to]] + t.co[to]) % 3;
  }
  for (let to = 0; to < 8; to++) {
    cp[to] = tmpC[to];
    co[to] = tmpCo[to];
  }
  for (let to = 0; to < 12; to++) {
    tmpE[to] = ep[t.ep[to]];
    tmpEo[to] = (eo[t.ep[to]] + t.eo[to]) % 2;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = tmpE[to];
    eo[to] = tmpEo[to];
  }
}

// Apply move number m (a quarter, half or counter-quarter turn).
function applyMove(cp, co, ep, eo, m, tmpC, tmpCo, tmpE, tmpEo) {
  const t = TURNS[(m / 3) | 0];
  const n = (m % 3) + 1;
  for (let k = 0; k < n; k++) applyTurn(cp, co, ep, eo, t, tmpC, tmpCo, tmpE, tmpEo);
}

// ---------------------------------------------------------------------------
// Coordinates
// ---------------------------------------------------------------------------

// Binomial coefficients C(n, k) for n up to 12.
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) {
    if (k < 0 || k > n) CNK[n][k] = 0;
    else if (k === 0 || k === n) CNK[n][k] = 1;
    else CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// Corner orientation as a base-3 number over the first seven corners.
function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function twistToCo(t, co) {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
}

// Edge orientation as a binary number over the first eleven edges.
function flipOf(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f, eo) {
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f & 1;
    sum += eo[i];
    f >>= 1;
  }
  eo[11] = sum & 1;
}

// Slice: which four of the twelve edge slots hold the middle-layer edges
// (FR, FL, BL, BR, cubies 8..11).  Ranked as a combination: for sorted
// positions a < b < c < d, C(a,1) + C(b,2) + C(c,3) + C(d,4).  Solved = 494.
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return CNK[pos[0]][1] + CNK[pos[1]][2] + CNK[pos[2]][3] + CNK[pos[3]][4];
}
const SOLVED_SLICE = 494;
function sliceToPos(s, pos) {
  let rest = s;
  let hi = 11;
  for (let k = 4; k >= 1; k--) {
    let n = hi;
    while (CNK[n][k] > rest) n--;
    pos[k - 1] = n;
    rest -= CNK[n][k];
    hi = n - 1;
  }
}

// Permutation as a Lehmer code (factorial number system).
function permOf(p) {
  const n = p.length;
  let code = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    code += smaller * FACT[n - 1 - i];
  }
  return code;
}
function permTo(p, code, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (code / f) | 0;
    code -= d * f;
    p[i] = avail.splice(d, 1)[0];
  }
}

// The U/D-edge permutation: the eight non-slice edges in the order of the
// eight U/D slots, as a Lehmer code over their cubie numbers 0..7.
function edgePermOf(ep) {
  const p = [];
  for (let i = 0; i < 8; i++) p.push(ep[i]);
  return permOf(p);
}
// The slice permutation: the four slice edges in the order of the four
// middle slots (8..11), as a Lehmer code over 0..3.
function slicePermOf(ep) {
  const p = [];
  for (let i = 8; i < 12; i++) p.push(ep[i] - 8);
  return permOf(p);
}

// ---------------------------------------------------------------------------
// Move tables, built once from the six face turns
// ---------------------------------------------------------------------------

const NTWIST = 2187; // 3^7
const NFLIP = 2048; // 2^11
const NSLICE = 495; // C(12,4)
const NPERM8 = 40320; // 8!
const NPERM4 = 24; // 4!

let twistMove, flipMove, sliceMove; // phase 1, all 18 moves
let cornerMove2, edgeMove2, sliceMove2; // phase 2, the ten moves

function buildMoveTables() {
  twistMove = new Uint16Array(NTWIST * 18);
  flipMove = new Uint16Array(NFLIP * 18);
  sliceMove = new Uint16Array(NSLICE * 18);
  const co = new Array(8);
  const eo = new Array(12);
  const nco = new Array(8);
  const neo = new Array(12);
  const tmpC = new Array(8);
  const tmpE = new Array(12);
  // Corner orientation: a quarter turn permutes the corners and twists
  // them; the new orientation at each position depends only on the old
  // orientation of the cubie that moves there, so the twist coordinate
  // alone determines the next one.
  for (let t = 0; t < NTWIST; t++) {
    twistToCo(t, co);
    for (let m = 0; m < 18; m++) {
      const turn = TURNS[(m / 3) | 0];
      const n = (m % 3) + 1;
      for (let i = 0; i < 8; i++) nco[i] = co[i];
      for (let k = 0; k < n; k++) {
        for (let to = 0; to < 8; to++) tmpC[to] = nco[turn.cp[to]];
        for (let to = 0; to < 8; to++) nco[to] = (tmpC[to] + turn.co[to]) % 3;
      }
      twistMove[t * 18 + m] = twistOf(nco);
    }
  }
  // Edge orientation, the same idea in base 2.
  for (let f = 0; f < NFLIP; f++) {
    flipToEo(f, eo);
    for (let m = 0; m < 18; m++) {
      const turn = TURNS[(m / 3) | 0];
      const n = (m % 3) + 1;
      for (let i = 0; i < 12; i++) neo[i] = eo[i];
      for (let k = 0; k < n; k++) {
        for (let to = 0; to < 12; to++) tmpE[to] = neo[turn.ep[to]];
        for (let to = 0; to < 12; to++) neo[to] = (tmpE[to] + turn.eo[to]) % 2;
      }
      flipMove[f * 18 + m] = flipOf(neo);
    }
  }
  // Slice: track the four middle-layer edges as a 12-bit mask.
  const pos = new Array(4);
  for (let s = 0; s < NSLICE; s++) {
    sliceToPos(s, pos);
    let mask = 0;
    for (let i = 0; i < 4; i++) mask |= 1 << pos[i];
    for (let m = 0; m < 18; m++) {
      const turn = TURNS[(m / 3) | 0];
      const n = (m % 3) + 1;
      let mk = mask;
      for (let k = 0; k < n; k++) {
        let nm = 0;
        for (let to = 0; to < 12; to++) if (mk & (1 << turn.ep[to])) nm |= 1 << to;
        mk = nm;
      }
      const np = [];
      for (let i = 0; i < 12; i++) if (mk & (1 << i)) np.push(i);
      sliceMove[s * 18 + m] = CNK[np[0]][1] + CNK[np[1]][2] + CNK[np[2]][3] + CNK[np[3]][4];
    }
  }
  // Phase-2 permutation tables, for the ten moves only.
  cornerMove2 = new Uint16Array(NPERM8 * 10);
  edgeMove2 = new Uint16Array(NPERM8 * 10);
  sliceMove2 = new Uint16Array(NPERM4 * 10);
  const cp = new Array(8);
  const ncp = new Array(8);
  for (let c = 0; c < NPERM8; c++) {
    permTo(cp, c, 8);
    for (let mi = 0; mi < 10; mi++) {
      const turn = TURNS[(PHASE2_MOVES[mi] / 3) | 0];
      const n = (PHASE2_MOVES[mi] % 3) + 1;
      for (let i = 0; i < 8; i++) ncp[i] = cp[i];
      for (let k = 0; k < n; k++) {
        for (let to = 0; to < 8; to++) tmpC[to] = ncp[turn.cp[to]];
        for (let to = 0; to < 8; to++) ncp[to] = tmpC[to];
      }
      cornerMove2[c * 10 + mi] = permOf(ncp);
    }
  }
  // The U/D-edge permutation table: a quarter turn can move a U/D edge
  // into a middle slot, so the eight edges are not closed under quarter
  // turns — apply each whole move (one, two or three quarter turns) to the
  // full twelve-edge array, then read the eight U/D slots back off.
  const ep8 = new Array(8);
  const nep8 = new Array(8);
  const ep12 = new Array(12);
  const nep12 = new Array(12);
  for (let e = 0; e < NPERM8; e++) {
    permTo(ep8, e, 8);
    for (let mi = 0; mi < 10; mi++) {
      const m = PHASE2_MOVES[mi];
      const turn = TURNS[(m / 3) | 0];
      const n = (m % 3) + 1;
      for (let i = 0; i < 8; i++) ep12[i] = ep8[i];
      for (let i = 8; i < 12; i++) ep12[i] = i;
      for (let k = 0; k < n; k++) {
        for (let to = 0; to < 12; to++) nep12[to] = ep12[turn.ep[to]];
        for (let to = 0; to < 12; to++) ep12[to] = nep12[to];
      }
      for (let i = 0; i < 8; i++) nep8[i] = ep12[i];
      edgeMove2[e * 10 + mi] = permOf(nep8);
    }
  }
  // The slice permutation table, the same way: apply the whole move to
  // the full twelve-edge array, then read the four middle slots back off.
  const sp = new Array(4);
  const nsp = new Array(4);
  for (let s = 0; s < NPERM4; s++) {
    permTo(sp, s, 4);
    for (let mi = 0; mi < 10; mi++) {
      const m = PHASE2_MOVES[mi];
      const turn = TURNS[(m / 3) | 0];
      const n = (m % 3) + 1;
      for (let i = 0; i < 8; i++) ep12[i] = i;
      for (let i = 0; i < 4; i++) ep12[8 + i] = 8 + sp[i];
      for (let k = 0; k < n; k++) {
        for (let to = 0; to < 12; to++) nep12[to] = ep12[turn.ep[to]];
        for (let to = 0; to < 12; to++) ep12[to] = nep12[to];
      }
      for (let i = 0; i < 4; i++) nsp[i] = ep12[8 + i] - 8;
      sliceMove2[s * 10 + mi] = permOf(nsp);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables, built once by breadth-first search
// ---------------------------------------------------------------------------

let sliceTwistPrun, sliceFlipPrun, sliceCornerPrun, sliceEdgePrun;

// Breadth-first distances over (slice, twist): index slice * 2187 + twist.
function buildSliceTwistPrun() {
  const size = NSLICE * NTWIST;
  const prun = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  const start = SOLVED_SLICE * NTWIST;
  prun[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = prun[cur];
    const slice = (cur / NTWIST) | 0;
    const twist = cur - slice * NTWIST;
    const tRow = twist * 18;
    const sRow = slice * 18;
    for (let m = 0; m < 18; m++) {
      const nidx = sliceMove[sRow + m] * NTWIST + twistMove[tRow + m];
      if (prun[nidx] < 0) {
        prun[nidx] = d + 1;
        queue[tail++] = nidx;
      }
    }
  }
  return prun;
}

// Breadth-first distances over (slice, flip): index slice * 2048 + flip.
function buildSliceFlipPrun() {
  const size = NSLICE * NFLIP;
  const prun = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  const start = SOLVED_SLICE * NFLIP;
  prun[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = prun[cur];
    const slice = (cur / NFLIP) | 0;
    const flip = cur - slice * NFLIP;
    const fRow = flip * 18;
    const sRow = slice * 18;
    for (let m = 0; m < 18; m++) {
      const nidx = sliceMove[sRow + m] * NFLIP + flipMove[fRow + m];
      if (prun[nidx] < 0) {
        prun[nidx] = d + 1;
        queue[tail++] = nidx;
      }
    }
  }
  return prun;
}

// Breadth-first distances over (slicePerm, cornerPerm): index sp * 40320 + cp.
function buildSliceCornerPrun() {
  const size = NPERM4 * NPERM8;
  const prun = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  prun[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = prun[cur];
    const sp = (cur / NPERM8) | 0;
    const cp = cur - sp * NPERM8;
    const cRow = cp * 10;
    const sRow = sp * 10;
    for (let mi = 0; mi < 10; mi++) {
      const nidx = sliceMove2[sRow + mi] * NPERM8 + cornerMove2[cRow + mi];
      if (prun[nidx] < 0) {
        prun[nidx] = d + 1;
        queue[tail++] = nidx;
      }
    }
  }
  return prun;
}

// Breadth-first distances over (slicePerm, edgePerm): index sp * 40320 + ep.
function buildSliceEdgePrun() {
  const size = NPERM4 * NPERM8;
  const prun = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  prun[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = prun[cur];
    const sp = (cur / NPERM8) | 0;
    const ep = cur - sp * NPERM8;
    const eRow = ep * 10;
    const sRow = sp * 10;
    for (let mi = 0; mi < 10; mi++) {
      const nidx = sliceMove2[sRow + mi] * NPERM8 + edgeMove2[eRow + mi];
      if (prun[nidx] < 0) {
        prun[nidx] = d + 1;
        queue[tail++] = nidx;
      }
    }
  }
  return prun;
}

// ---------------------------------------------------------------------------
// Search.  Budgets are node counts, so the run is deterministic.
// ---------------------------------------------------------------------------

// Per-cube node budgets (tuned on the practice set; see README).
// The whole set has one 60-second wall; the node budget is the
// deterministic stand-in for it, sized so ten hard cubes still fit.
const NODES_PER_CUBE = 4500000;
// The last phase-1 depth (12) is a budget sink: its tree is several times
// the depth-11 one, yet it improves an already-solved cube only rarely.
// When a solution already exists, cap the depth-12 round at this many
// nodes; when none exists yet, it gets the cube's whole remaining budget,
// because an unsolved cube is worth far more than a shorter solution.
const NODES_ROUND12_IMPROVE = 500000;
// Stop searching a cube once a solution this short is found: shorter
// ones are worth little next to the time they cost.
let goodEnough = 18;
// The longest total a solution may have in the current pass (22 in the
// main pass; 30 in the fallback pass, where any solution beats none).
let totalCap = 22;
// Nodes the fallback pass may spend on a cube the main pass could not
// solve at all.  It only ever runs for unsolved cubes.
const NODES_FALLBACK_PASS = 1000000;

let nodeCount = 0;
let nodeLimit = 0;
let overBudget = false;

function tick() {
  nodeCount++;
  if (nodeCount > nodeLimit) {
    overBudget = true;
    return true;
  }
  return false;
}

// Phase 2: iterative deepening (IDA*) inside H from (cp, ep, sp), at most
// `maxDepth` moves.  A plain depth-first search would return the first
// solution it stumbles into, which can be far longer than the shortest one
// from the same state; deepening on the depth instead returns the shortest
// phase-2 solution for the state.  `path` collects move numbers.
function searchPhase2(cp, ep, sp, maxDepth, path) {
  const h1 = sliceCornerPrun[sp * NPERM8 + cp];
  const h2 = sliceEdgePrun[sp * NPERM8 + ep];
  const h = h1 > h2 ? h1 : h2;
  for (let d = h; d <= maxDepth; d++) {
    path.length = 0;
    if (searchPhase2Depth(cp, ep, sp, d, -1, path)) return true;
    if (overBudget) return false;
  }
  return false;
}

function searchPhase2Depth(cp, ep, sp, depth, prevFace, path) {
  if (cp === 0 && ep === 0 && sp === 0) return true;
  if (depth === 0) return false;
  const h1 = sliceCornerPrun[sp * NPERM8 + cp];
  const h2 = sliceEdgePrun[sp * NPERM8 + ep];
  const h = h1 > h2 ? h1 : h2;
  if (h > depth) return false;
  // Try the moves that leave the smallest lower bound first: the
  // depth-first search then walks toward solved states instead of
  // wandering, so a solution is found after far fewer nodes.  The order
  // is a fixed function of the state (bound, then move), so the run stays
  // deterministic.  The ordering scratch is per depth: a deeper call
  // must not overwrite the order its parent is still walking.
  const order = ORDER2.subarray(depth * 10, depth * 10 + 10);
  let n = 0;
  for (let mi = 0; mi < 10; mi++) {
    const m = PHASE2_MOVES[mi];
    const f = FACE_OF(m);
    // Same face twice is pointless; moves on opposite faces commute
    // (U with D, R with L, F with B), so doing the opposite face right
    // after a face reaches the same state as the reverse order — try only
    // one of the two orders and keep every reachable state.
    if (f === prevFace || f === (prevFace ^ 3)) continue;
    const ncp = cornerMove2[cp * 10 + mi];
    const nep = edgeMove2[ep * 10 + mi];
    const nsp = sliceMove2[sp * 10 + mi];
    const a = sliceCornerPrun[nsp * NPERM8 + ncp];
    const b = sliceEdgePrun[nsp * NPERM8 + nep];
    order[n++] = ((a > b ? a : b) << 5) | mi;
  }
  for (let i = 1; i < n; i++) {
    const k = order[i];
    let j = i - 1;
    while (j >= 0 && order[j] > k) { order[j + 1] = order[j]; j--; }
    order[j + 1] = k;
  }
  for (let oi = 0; oi < n; oi++) {
    const mi = order[oi] & 31;
    const m = PHASE2_MOVES[mi];
    if (tick()) return false;
    const ncp = cornerMove2[cp * 10 + mi];
    const nep = edgeMove2[ep * 10 + mi];
    const nsp = sliceMove2[sp * 10 + mi];
    path.push(m);
    if (searchPhase2Depth(ncp, nep, nsp, depth - 1, FACE_OF(m), path)) return true;
    path.pop();
    if (overBudget) return false;
  }
  return false;
}

// Per-depth scratch for the move ordering above (phase-2 depth at most 18).
const ORDER2 = new Int32Array(19 * 10);

// Phase 1: depth-first search from the cube's coordinates, at most
// `maxDepth` moves.  At every phase-1-solved state it runs phase 2, and
// keeps the shortest complete solution in `best` (branch and bound: a
// state whose depth plus its phase-2 lower bound cannot beat the best is
// skipped, and phase 2 only looks for strictly shorter solutions).  The
// cubie arrays are carried along so the phase-2 coordinates can be read
// off at a leaf.  Returns false when the search should stop (budget out
// or a good-enough solution found), true otherwise.
function searchPhase1(state, depth, maxDepth, prevFace, path, tmpC, tmpCo, tmpE, tmpEo, best) {
  const { twist, flip, slice } = state;
  const h1 = sliceTwistPrun[slice * NTWIST + twist];
  const h2 = sliceFlipPrun[slice * NFLIP + flip];
  const h = h1 > h2 ? h1 : h2;
  if (h > maxDepth - depth) return true;
  if (twist === 0 && flip === 0 && slice === SOLVED_SLICE) {
    const cp = permOf(state.cp);
    const ep = edgePermOf(state.ep);
    const sp = slicePermOf(state.ep);
    const h21 = sliceCornerPrun[sp * NPERM8 + cp];
    const h22 = sliceEdgePrun[sp * NPERM8 + ep];
    const h2 = h21 > h22 ? h21 : h22;
    if (depth + h2 < best.len) {
      const p2 = [];
      if (searchPhase2(cp, ep, sp, Math.min(totalCap - depth, best.len - 1 - depth), p2)) {
        const total = depth + p2.length;
        if (total < best.len) {
          best.len = total;
          best.moves = path.concat(p2);
          if (total <= goodEnough) return false;
        }
      }
      if (overBudget) return false;
    }
  }
  if (depth === maxDepth) return true;
  // Order the moves by the lower bound they leave behind (then by move),
  // as in phase 2: the search walks toward the subgroup instead of
  // wandering, which is what finds a phase-1 solution before the node
  // budget runs out.  Ordering scratch is per depth, as in phase 2.
  const order = ORDER1.subarray(depth * 18, depth * 18 + 18);
  let n = 0;
  for (let m = 0; m < 18; m++) {
    const f = FACE_OF(m);
    if (f === prevFace || f === (prevFace ^ 3)) continue;
    const a = sliceTwistPrun[sliceMove[slice * 18 + m] * NTWIST + twistMove[twist * 18 + m]];
    const b = sliceFlipPrun[sliceMove[slice * 18 + m] * NFLIP + flipMove[flip * 18 + m]];
    order[n++] = ((a > b ? a : b) << 5) | m;
  }
  for (let i = 1; i < n; i++) {
    const k = order[i];
    let j = i - 1;
    while (j >= 0 && order[j] > k) { order[j + 1] = order[j]; j--; }
    order[j + 1] = k;
  }
  for (let oi = 0; oi < n; oi++) {
    const m = order[oi] & 31;
    const f = FACE_OF(m);
    if (tick()) return false;
    const ntwist = twistMove[twist * 18 + m];
    const nflip = flipMove[flip * 18 + m];
    const nslice = sliceMove[slice * 18 + m];
    const ocp = state.cp.slice();
    const oco = state.co.slice();
    const oep = state.ep.slice();
    const oeo = state.eo.slice();
    applyMove(state.cp, state.co, state.ep, state.eo, m, tmpC, tmpCo, tmpE, tmpEo);
    state.twist = ntwist;
    state.flip = nflip;
    state.slice = nslice;
    path.push(m);
    const goOn = searchPhase1(state, depth + 1, maxDepth, f, path, tmpC, tmpCo, tmpE, tmpEo, best);
    path.pop();
    state.cp = ocp;
    state.co = oco;
    state.ep = oep;
    state.eo = oeo;
    state.twist = twist;
    state.flip = flip;
    state.slice = slice;
    if (!goOn) return false;
  }
  return true;
}

// Per-depth scratch for the move ordering above (phase-1 depth at most 12).
const ORDER1 = new Int32Array(13 * 18);

// Solve one cube: deepen the phase-1 depth limit from its lower bound
// upward, and keep the shortest complete solution found (branch and
// bound).  Each phase-1 depth is searched once — the earlier shape ran
// the same phase-1 tree again for every total length — and phase 2 only
// ever looks for a solution shorter than the best so far.  The search
// stops early on a good-enough solution or when the cube's node budget
// runs out, and returns the best found (or null when none was found).
function solveCube(cube) {
  const tmpC = new Array(8);
  const tmpCo = new Array(8);
  const tmpE = new Array(12);
  const tmpEo = new Array(12);
  const state = {
    cp: cube.cp.slice(),
    co: cube.co.slice(),
    ep: cube.ep.slice(),
    eo: cube.eo.slice(),
    twist: twistOf(cube.co),
    flip: flipOf(cube.eo),
    slice: sliceOf(cube.ep),
  };
  if (state.twist === 0 && state.flip === 0 && state.slice === SOLVED_SLICE
    && permOf(state.cp) === 0 && edgePermOf(state.ep) === 0 && slicePermOf(state.ep) === 0) {
    return [];
  }
  const cubeStart = nodeCount;
  nodeLimit = cubeStart + NODES_PER_CUBE;
  overBudget = false;
  const best = { len: 23, moves: null };
  const h1 = Math.max(
    sliceTwistPrun[state.slice * NTWIST + state.twist],
    sliceFlipPrun[state.slice * NFLIP + state.flip],
  );
  for (let maxD1 = h1; maxD1 <= 12; maxD1++) {
    if (maxD1 === 12 && best.moves !== null) {
      nodeLimit = Math.min(cubeStart + NODES_PER_CUBE, nodeCount + NODES_ROUND12_IMPROVE);
    }
    const goOn = searchPhase1(state, 0, maxD1, -1, [], tmpC, tmpCo, tmpE, tmpEo, best);
    if (!goOn) break;
  }
  if (best.moves !== null) return best.moves;
  // Fallback: a cube the main pass could not solve within 22 moves still
  // earns points for a longer solution, and one always exists within 30
  // (phase 1 in at most 12, phase 2 in at most 18 from any subgroup
  // state).  The phase-2 allowance is so generous here that the first
  // subgroup state found already finishes, so this pass is cheap.
  totalCap = 30;
  goodEnough = 24;
  nodeLimit = nodeCount + NODES_FALLBACK_PASS;
  overBudget = false;
  const best30 = { len: 31, moves: null };
  for (let maxD1 = h1; maxD1 <= 12; maxD1++) {
    const goOn = searchPhase1(state, 0, maxD1, -1, [], tmpC, tmpCo, tmpE, tmpEo, best30);
    if (!goOn) break;
  }
  totalCap = 22;
  goodEnough = 18;
  return best30.moves;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

buildMoveTables();
sliceTwistPrun = buildSliceTwistPrun();
sliceFlipPrun = buildSliceFlipPrun();
sliceCornerPrun = buildSliceCornerPrun();
sliceEdgePrun = buildSliceEdgePrun();

for (const id of readdirSync(INPUT_DIR).sort()) {
  const dir = join(INPUT_DIR, id);
  let moves = null;
  try {
    const text = readFileSync(join(dir, 'cube.txt'), 'utf8').trim();
    const cube = parseFacelets(text);
    if (cube !== null) moves = solveCube(cube);
  } catch {
    moves = null;
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), (moves ?? []).map(MOVE_NAME).join(' ') + '\n');
}
