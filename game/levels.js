// "My Levels": player-made levels, kept in localStorage.
//
// A level is a sculpted heightmap plus a list of things placed on it. The heightmap is stored as
// Int16 centimetres in base64 (about 40 KB for the default 96 x 160 grid), everything else as
// plain JSON. Kickers are objects rather than paint: the ground you ride is the sculpted height
// plus every kicker stamped on top, so a kicker can be moved or deleted after the fact.
import { createMap, applyBrush, heightAt, normalAt, fbm, baseHeight } from '../shared/mapformat.js';

const INDEX_KEY = 'shred.levels';
const LEVEL_KEY = (id) => 'shred.level.' + id;
export const LEVEL_PREFIX = 'my-';
export const isCustomId = (id) => typeof id === 'string' && id.startsWith(LEVEL_PREFIX);

const KICK = { radius: 9, height: 3 };      // the take-off the map generator uses on real maps

function b64FromBytes(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function bytesFromB64(b64) {
  const s = atob(b64), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
function encodeCm(f32) {
  const q = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) q[i] = Math.max(-32768, Math.min(32767, Math.round(f32[i] * 100)));
  return b64FromBytes(new Uint8Array(q.buffer));
}
function decodeCm(b64, n) {
  const bytes = bytesFromB64(b64);
  const q = new Int16Array(bytes.buffer, 0, Math.min(n, bytes.byteLength >> 1));
  const out = new Float32Array(n);
  for (let i = 0; i < q.length; i++) out[i] = q[i] / 100;
  return out;
}

export function listLevels() {
  try { return JSON.parse(localStorage.getItem(INDEX_KEY) || '[]'); } catch { return []; }
}
function writeIndex(list) { localStorage.setItem(INDEX_KEY, JSON.stringify(list)); }

export function loadLevel(id) {
  try {
    const raw = localStorage.getItem(LEVEL_KEY(id));
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

export function deleteLevel(id) {
  localStorage.removeItem(LEVEL_KEY(id));
  writeIndex(listLevels().filter((l) => l.id !== id));
}

// New-level presets. Footprints are kept Quest-friendly: at most ~24k height samples.
export const SIZES = {
  small:  { label: 'Small',  w: 51,  h: 81,  sp: 2 },     // ~100 x 160 m
  medium: { label: 'Medium', w: 96,  h: 160, sp: 2 },     // ~190 x 320 m
  big:    { label: 'Big',    w: 121, h: 201, sp: 2.5 },   // ~300 x 500 m
};
export const SHAPES = {
  gentle: 'Gentle', bowl: 'Bowl', flat: 'Flat', hills: 'Hills', jumps: 'Jump line',
};
export const SLOPE_MIN = 5, SLOPE_MAX = 35;
export const TREES = { none: { label: 'None', perHa: 0 }, few: { label: 'Few', perHa: 6 }, some: { label: 'Some', perHa: 18 }, forest: { label: 'Forest', perHa: 45 } };

// A new level from the setup screen: size, starting shape and steepness (degrees). The choices
// are kept on the level as `setup`. Flat ignores the steepness.
export function newLevel({ size = 'medium', shape = 'gentle', slope = 15, trees = 'none' } = {}) {
  const list = listLevels();
  let n = list.length + 1;
  const names = new Set(list.map((l) => l.name));
  while (names.has('My Level ' + n)) n++;
  const id = LEVEL_PREFIX + Date.now().toString(36);
  const Z = SIZES[size] || SIZES.medium;
  slope = Math.max(SLOPE_MIN, Math.min(SLOPE_MAX, slope));
  const deg = shape === 'flat' ? 0 : slope;
  const m = createMap({ id, name: 'My Level ' + n, w: Z.w, h: Z.h, spacing: Z.sp, slopeDeg: deg });
  const len = (Z.h - 1) * Z.sp, half = ((Z.w - 1) * Z.sp) / 2;
  m.start = { x: 0, z: Math.min(14, len * 0.06), yaw: 0 };
  m.finish = { x: 0, z: len - Math.min(20, len * 0.06), w: Math.min(40, half * 1.6) };
  m.kickers = [];
  m.setup = { size, shape, slope, trees };
  const H = m.heights, w = Z.w;
  const sm = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  for (let gz = 0; gz < Z.h; gz++) for (let gx = 0; gx < w; gx++) {
    const x = (gx - (w - 1) / 2) * Z.sp, z = gz * Z.sp, i = gz * w + gx;
    if (shape === 'bowl') {
      // a halfpipe down the fall line, with a curved end at the bottom to turn round in
      const u = Math.abs(x) / half, wall = Math.min(9, half * 0.2);
      const t = Math.max(0, (u - 0.3) / 0.7);
      H[i] += wall * t * t;
      const e = Math.max(0, (z / len - 0.85) / 0.15);
      H[i] += wall * 0.8 * e * e;
    } else if (shape === 'hills') {
      H[i] += fbm(x / 38, z / 38, 4) * 5 + fbm(x / 12 + 7, z / 12, 2) * 0.8;
    }
  }
  if (shape === 'hills') {   // keep the start and finish rideable: flatten the noise near them
    for (const p of [m.start, m.finish]) for (let gz = 0; gz < Z.h; gz++) for (let gx = 0; gx < w; gx++) {
      const x = (gx - (w - 1) / 2) * Z.sp, z = gz * Z.sp, d = Math.hypot(x - p.x, z - p.z);
      const k = 1 - sm((d - 6) / 10);
      if (k > 0) H[gz * w + gx] += (baseHeight(m, z) - H[gz * w + gx]) * k;
    }
  }
  if (shape === 'jumps') {
    for (const t of [0.3, 0.5, 0.7]) m.kickers.push({ x: 0, z: len * t, yaw: 0, radius: KICK.radius, height: KICK.height });
  }
  // Trees, scattered at random but kept off the start, the finish and the line between them.
  const per = (TREES[trees] || TREES.none).perHa;
  if (per > 0) {
    const want = Math.round(per * (2 * half * len) / 10000), placed = [];
    const cell = 4, grid = new Map(), key = (x, z) => `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
    const tooClose = (x, z) => { const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const p of grid.get(`${cx + a},${cz + b}`) || []) if (Math.hypot(p.x - x, p.z - z) < 3.2) return true; return false; };
    for (let tries = 0; tries < want * 6 && placed.length < want; tries++) {
      const x = (Math.random() * 2 - 1) * (half - 3), z = 3 + Math.random() * (len - 6);
      if (Math.hypot(x - m.start.x, z - m.start.z) < 22 || Math.hypot(x - m.finish.x, z - m.finish.z) < 24) continue;
      if (Math.abs(x) < Math.min(14, half * 0.25) && z > m.start.z - 5 && z < m.finish.z + 5) continue;   // the run itself
      if (m.kickers.some((k) => Math.hypot(k.x - x, k.z - z) < 16)) continue;
      if (tooClose(x, z)) continue;
      const p = { t: Math.random() < 0.65 ? 'pine' : 'fir', x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100, s: Math.round((0.75 + Math.random() * 0.6) * 100) / 100, r: Math.round(Math.random() * 628) / 100 };
      placed.push(p); const k = key(x, z); (grid.get(k) || grid.set(k, []).get(k)).push(p);
    }
    m.props.push(...placed);
  }
  m._sculpt = m.heights;
  m.heights = new Float32Array(m._sculpt);
  saveLevel(m);
  return m;
}

// Re-tilt the whole level to a new base slope, keeping every sculpted bump: only the plane under
// the sculpt changes. Returns false if nothing changed.
export function retilt(map, slopeDeg) {
  slopeDeg = Math.max(0, Math.min(40, slopeDeg));
  const d = Math.tan(slopeDeg * Math.PI / 180) - Math.tan((map.base.slopeDeg || 0) * Math.PI / 180);
  if (Math.abs(d) < 1e-6) return false;
  const { w, h } = map.size, S = map._sculpt;
  for (let gz = 0; gz < h; gz++) { const dz = d * gz * map.spacing; for (let gx = 0; gx < w; gx++) S[gz * w + gx] -= dz; }
  map.base.slopeDeg = slopeDeg;
  if (map.setup) map.setup.slope = slopeDeg;
  return true;
}

// The ground you ride: sculpt + kickers. `kick` is cached on the map so a moved kicker only costs
// re-stamping the kickers, not re-reading the sculpt.
export function composeKick(map) {
  const n = map.size.w * map.size.h;
  const kick = map._kick && map._kick.length === n ? map._kick.fill(0) : new Float32Array(n);
  const tmp = { size: map.size, spacing: map.spacing, base: map.base, heights: kick };
  for (const k of map.kickers || []) {
    applyBrush(tmp, { tool: 'kicker', x: k.x, z: k.z, radius: k.radius || KICK.radius, height: k.height || KICK.height, yaw: k.yaw || 0 });
  }
  map._kick = kick;
  return kick;
}
// Recompute the composed heights inside a grid rect (or everywhere).
export function composeRegion(map, r) {
  const { w, h } = map.size, S = map._sculpt, K = map._kick, H = map.heights;
  const x0 = r ? Math.max(0, r.x0) : 0, z0 = r ? Math.max(0, r.z0) : 0;
  const x1 = r ? Math.min(w - 1, r.x1) : w - 1, z1 = r ? Math.min(h - 1, r.z1) : h - 1;
  for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) { const i = z * w + x; H[i] = S[i] + (K ? K[i] : 0); }
}
// Grid rect a kicker writes into, so moving one only refreshes the ground it touched.
export function kickerRect(map, k) {
  const reach = (k.radius || KICK.radius) * 1.35 / map.spacing + 2;
  const gx = k.x / map.spacing + (map.size.w - 1) / 2, gz = k.z / map.spacing;
  return { x0: Math.floor(gx - reach), z0: Math.floor(gz - reach), x1: Math.ceil(gx + reach), z1: Math.ceil(gz + reach) };
}
export const KICKER = KICK;

// Stored level -> the map object the game renders and rides.
export function levelToMap(lv) {
  const m = createMap({ id: lv.id, name: lv.name, w: lv.w, h: lv.h, spacing: lv.sp, slopeDeg: lv.slope ?? 11 });
  m._sculpt = lv.hq ? decodeCm(lv.hq, lv.w * lv.h) : new Float32Array(m.heights);
  m.heights = new Float32Array(m._sculpt);
  m.props = lv.props || [];
  m.kickers = lv.kickers || [];
  m.lifts = lv.lifts || [];
  m.start = lv.start || m.start;
  m.finish = lv.finish || m.finish;
  m.setup = lv.setup || null;
  m.custom = true;
  composeKick(m); composeRegion(m);
  return m;
}

export function saveLevel(m) {
  const r2 = (v) => Math.round(v * 100) / 100;
  const lv = {
    v: 1, id: m.id, name: m.name, w: m.size.w, h: m.size.h, sp: m.spacing, slope: m.base.slopeDeg,
    hq: encodeCm(m._sculpt),
    props: m.props.map((p) => ({ t: p.t, x: r2(p.x), z: r2(p.z), s: r2(p.s || 1), r: r2(p.r || 0) })),
    kickers: (m.kickers || []).map((k) => ({ x: r2(k.x), z: r2(k.z), yaw: r2(k.yaw || 0), radius: k.radius, height: k.height })),
    lifts: m.lifts, start: m.start, finish: m.finish, setup: m.setup || null, updated: Date.now(),
  };
  localStorage.setItem(LEVEL_KEY(m.id), JSON.stringify(lv));
  const list = listLevels().filter((l) => l.id !== m.id);
  list.unshift({ id: m.id, name: m.name, updated: lv.updated });
  writeIndex(list);
}

// Downhill as a yaw (atan2(x, z)), for pointing rails and kickers down the fall line.
export function fallYaw(map, x, z) {
  const n = normalAt(map, x, z);
  const h = Math.hypot(n[0], n[2]);
  return h > 0.03 ? Math.atan2(n[0], n[2]) : 0;
}
export { heightAt };
