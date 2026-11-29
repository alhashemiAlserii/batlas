// Highcrag — first-person hand model: one smooth, sculpted cartoon hand built at runtime.
// The palm, fingers, thumb and wrist are blended together as a signed distance field (like soft clay) and
// turned into a single mesh with naive surface nets, so there are no seams or gaps between the parts.
// Built as a right hand with its back facing +z and fingers pointing +y; mirror with scale.x = -1 for the left.
import * as THREE from '../../vendor/three.module.js';

const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
function capsule(px, py, pz, a, b, r) {
  const bax = b[0] - a[0], bay = b[1] - a[1], baz = b[2] - a[2];
  const pax = px - a[0], pay = py - a[1], paz = pz - a[2];
  const t = Math.max(0, Math.min(1, (pax * bax + pay * bay + paz * baz) / (bax * bax + bay * bay + baz * baz)));
  const dx = pax - bax * t, dy = pay - bay * t, dz = paz - baz * t;
  return Math.hypot(dx, dy, dz) - r;
}
function ellipsoid(px, py, pz, c, rr) {
  const x = (px - c[0]) / rr[0], y = (py - c[1]) / rr[1], z = (pz - c[2]) / rr[2];
  const k0 = Math.hypot(x, y, z), k1 = Math.hypot(x / rr[0], y / rr[1], z / rr[2]);
  return k1 > 0 ? (k0 * (k0 - 1)) / k1 : -Math.min(...rr);
}

/** The hand's parts for a given curl (0 = flat and open, 1 = curled into a grip); curl bends toward the palm (-z). */
function handParts(curl) {
  const caps = [];
  // Fingers: index, middle, ring, pinky (index next to the thumb, on the -x side). Two segments each.
  const xs = [-0.041, -0.0135, 0.0135, 0.04], lens = [0.092, 0.1, 0.094, 0.074], spread = [-0.12, -0.04, 0.04, 0.14];
  for (let i = 0; i < 4; i++) {
    const r = i === 3 ? 0.0145 : 0.0158;
    const base = [xs[i], 0.05, 0];
    const a1 = curl * 0.75, a2 = curl * 1.15; // bend at the knuckle, then again at the middle joint
    const half = lens[i] * 0.5;
    const d1 = [Math.sin(spread[i]) * Math.cos(a1), Math.cos(spread[i]) * Math.cos(a1), -Math.sin(a1)];
    const mid = [base[0] + d1[0] * half, base[1] + d1[1] * half, base[2] + d1[2] * half];
    const d2 = [Math.sin(spread[i]) * Math.cos(a1 + a2), Math.cos(spread[i]) * Math.cos(a1 + a2), -Math.sin(a1 + a2)];
    const tip = [mid[0] + d2[0] * half, mid[1] + d2[1] * half, mid[2] + d2[2] * half];
    caps.push([base, mid, r], [mid, tip, r * 0.97]);
  }
  // Thumb: out from the lower palm, angled up and slightly toward the palm side.
  const tb = [-0.055, -0.02, -0.006], tm = [-0.088, 0.012, -0.012 - curl * 0.01];
  const tt = [-0.098 + curl * 0.03, 0.045, -0.02 - curl * 0.035];
  caps.push([tb, tm, 0.021], [tm, tt, 0.018]);
  // Wrist.
  caps.push([[0, -0.05, 0], [0, -0.14, 0], 0.042]);
  return caps;
}

function sdfFor(curl) {
  const caps = handParts(curl);
  return (x, y, z) => {
    let d = ellipsoid(x, y, z, [0, 0.004, 0], [0.064, 0.066, 0.028]);
    for (let i = 0; i < caps.length; i++) {
      const c = caps[i];
      // Fingers blend softly into the palm but only lightly into each other, leaving small grooves.
      d = smin(d, capsule(x, y, z, c[0], c[1], c[2]), i < 8 ? 0.008 : 0.03);
    }
    return d;
  };
}

/** Naive surface nets over a regular grid; normals come from the field's gradient so the surface is smooth. */
function meshField(sdf, min, max, step) {
  const nx = Math.ceil((max[0] - min[0]) / step) + 1, ny = Math.ceil((max[1] - min[1]) / step) + 1, nz = Math.ceil((max[2] - min[2]) / step) + 1;
  const vals = new Float32Array(nx * ny * nz);
  const id = (i, j, k) => i + nx * (j + ny * k);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) vals[id(i, j, k)] = sdf(min[0] + i * step, min[1] + j * step, min[2] + k * step);
  const cellV = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const cid = (i, j, k) => i + (nx - 1) * (j + (ny - 1) * k);
  const pos = [];
  const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const cv = new Float32Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let neg = 0;
    for (let c = 0; c < 8; c++) { cv[c] = vals[id(i + corners[c][0], j + corners[c][1], k + corners[c][2])]; if (cv[c] < 0) neg++; }
    if (neg === 0 || neg === 8) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [a, b] of edges) {
      if ((cv[a] < 0) === (cv[b] < 0)) continue;
      const t = cv[a] / (cv[a] - cv[b]);
      sx += corners[a][0] + (corners[b][0] - corners[a][0]) * t;
      sy += corners[a][1] + (corners[b][1] - corners[a][1]) * t;
      sz += corners[a][2] + (corners[b][2] - corners[a][2]) * t;
      n++;
    }
    cellV[cid(i, j, k)] = pos.length / 3;
    pos.push(min[0] + (i + sx / n) * step, min[1] + (j + sy / n) * step, min[2] + (k + sz / n) * step);
  }
  const nrm = new Float32Array(pos.length);
  const e = step * 0.5;
  for (let v = 0; v < pos.length; v += 3) {
    const x = pos[v], y = pos[v + 1], z = pos[v + 2];
    const gx = sdf(x + e, y, z) - sdf(x - e, y, z), gy = sdf(x, y + e, z) - sdf(x, y - e, z), gz = sdf(x, y, z + e) - sdf(x, y, z - e);
    const l = Math.hypot(gx, gy, gz) || 1;
    nrm[v] = gx / l; nrm[v + 1] = gy / l; nrm[v + 2] = gz / l;
  }
  const idx = [];
  const tri = (a, b, c) => {
    // Wind each triangle so it faces along the field's outward normal.
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az;
    const wx = pos[c * 3] - ax, wy = pos[c * 3 + 1] - ay, wz = pos[c * 3 + 2] - az;
    const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
    const d = cx * (nrm[a * 3] + nrm[b * 3] + nrm[c * 3]) + cy * (nrm[a * 3 + 1] + nrm[b * 3 + 1] + nrm[c * 3 + 1]) + cz * (nrm[a * 3 + 2] + nrm[b * 3 + 2] + nrm[c * 3 + 2]);
    if (d >= 0) idx.push(a, b, c); else idx.push(a, c, b);
  };
  const quad = (a, b, c, d) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; tri(a, b, c); tri(a, c, d); };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    if ((vals[id(i, j, k)] < 0) !== (vals[id(i + 1, j, k)] < 0)) quad(cellV[cid(i, j - 1, k - 1)], cellV[cid(i, j, k - 1)], cellV[cid(i, j, k)], cellV[cid(i, j - 1, k)]);
  }
  for (let k = 1; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    if ((vals[id(i, j, k)] < 0) !== (vals[id(i, j + 1, k)] < 0)) quad(cellV[cid(i - 1, j, k - 1)], cellV[cid(i, j, k - 1)], cellV[cid(i, j, k)], cellV[cid(i - 1, j, k)]);
  }
  for (let k = 0; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    if ((vals[id(i, j, k)] < 0) !== (vals[id(i, j, k + 1)] < 0)) quad(cellV[cid(i - 1, j - 1, k)], cellV[cid(i, j - 1, k)], cellV[cid(i, j, k)], cellV[cid(i - 1, j, k)]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

const cache = new Map();
const key = (curl) => Math.round(Math.max(0, Math.min(1.2, curl)) * 10) / 10;
const build = (c) => meshField(sdfFor(c), [-0.14, -0.15, -0.11], [0.1, 0.2, 0.07], 0.0055);
/** A smooth right-hand geometry for a curl level (rounded to tenths and cached; built now if missing). */
export function handGeometry(curl) {
  const c = key(curl);
  if (!cache.has(c)) cache.set(c, build(c));
  return cache.get(c);
}
/** Is this curl level built yet? */
export const handReady = (curl) => cache.has(key(curl));
/** Build curl levels in the background, one per idle moment, so the game never stalls on them. */
export function prebuildHands(levels) {
  const todo = levels.map(key).filter((c) => !cache.has(c));
  const next = () => { const c = todo.shift(); if (c === undefined) return; if (!cache.has(c)) cache.set(c, build(c)); setTimeout(next, 250); };
  setTimeout(next, 1500);
}
