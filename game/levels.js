// "My Levels": player-made levels, kept in localStorage.
//
// A level is a sculpted heightmap plus a list of things placed on it. The heightmap is stored as
// Int16 centimetres in base64 (about 40 KB for the default 96 x 160 grid), everything else as
// plain JSON. Kickers are objects rather than paint: the ground you ride is the sculpted height
// plus every kicker stamped on top, so a kicker can be moved or deleted after the fact.
import { createMap, applyBrush, heightAt, normalAt } from '../shared/mapformat.js';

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

// A gentle green slope with a start at the top and a finish at the bottom, and nothing else.
export function newLevel() {
  const list = listLevels();
  let n = list.length + 1;
  const names = new Set(list.map((l) => l.name));
  while (names.has('My Level ' + n)) n++;
  const id = LEVEL_PREFIX + Date.now().toString(36);
  const m = createMap({ id, name: 'My Level ' + n, w: 96, h: 160, spacing: 2, slopeDeg: 11 });
  m.start = { x: 0, z: 14, yaw: 0 };
  m.finish = { x: 0, z: (m.size.h - 10) * m.spacing, w: 40 };
  m.kickers = [];
  m._sculpt = m.heights;
  m.heights = new Float32Array(m._sculpt);
  saveLevel(m);
  return m;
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
    lifts: m.lifts, start: m.start, finish: m.finish, updated: Date.now(),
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
