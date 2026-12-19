// The in-VR level editor.
//
//   right controller   a ray onto the terrain; trigger uses the current tool
//   left wrist         the tool palette: point at it with the right ray and pull the trigger
//   right stick        up/down = brush size, left/right = tree density (tree tool)
//   grip (one hand)    on an object: grab and move it; on open ground: drag the level around
//   both grips         move / turn / scale the level like a tabletop
//   X                  undo
//
// The level is edited in place: the terrain, props and lifts on screen are the real game
// renderers drawing the real map, so "Play" only has to put you on the board.
import * as THREE from 'three';
import { CanvasPanel } from './hud.js?v=6';
import { applyBrush, bounds, PROP_TYPES } from '../shared/mapformat.js';
import { composeKick, composeRegion, kickerRect, fallYaw, heightAt, KICKER, retilt } from './levels.js?v=6';

const TOOLS = {
  raise:   { label: 'Raise',   color: '#38bdf8', brush: true },
  lower:   { label: 'Lower',   color: '#f472b6', brush: true },
  smooth:  { label: 'Smooth',  color: '#a78bfa', brush: true },
  flatten: { label: 'Flatten', color: '#fbbf24', brush: true },
  trees:   { label: 'Trees',   color: '#4ade80', brush: true },
  kicker:  { label: 'Kicker',  color: '#fb923c' },
  rail:    { label: 'Rail',    color: '#cbd5e1' },
  rock:    { label: 'Rock',    color: '#94a3b8' },
  lift:    { label: 'Lift',    color: '#facc15' },
  start:   { label: 'Start',   color: '#22c55e' },
  finish:  { label: 'Finish',  color: '#ef4444' },
  erase:   { label: 'Erase',   color: '#f87171' },
};
const GRID = [
  ['raise', 'lower', 'smooth', 'flatten'],
  ['trees', 'kicker', 'rail', 'rock'],
  ['lift', 'start', 'finish', 'erase'],
  ['size-', 'size+', 'opt-', 'opt+'],          // opt = tree density (Trees tool) or tilt
  ['undo', 'view', 'treemode', 'treemode'],
  ['play', 'play', 'play', 'play'],
];
const PW = 512, PH = 740;
const DENSITY_MAX = 5, TILT_STEP = 2;
const Y_UP = new THREE.Vector3(0, 1, 0);
const TREE_TYPES = ['pine', 'pine', 'fir'];
const isTree = (t) => t === 'pine' || t === 'fir' || t === 'birch';

function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

// Small vector icons, so nothing depends on the headset browser having an emoji font.
function icon(g, id, cx, cy, s, col) {
  g.save(); g.translate(cx, cy); g.fillStyle = col; g.strokeStyle = col; g.lineWidth = s * 0.12; g.lineCap = 'round'; g.lineJoin = 'round';
  const tri = (up) => { g.beginPath(); g.moveTo(-s * 0.5, up ? s * 0.35 : -s * 0.35); g.lineTo(s * 0.5, up ? s * 0.35 : -s * 0.35); g.lineTo(0, up ? -s * 0.45 : s * 0.45); g.closePath(); g.fill(); };
  switch (id) {
    case 'raise': tri(true); break;
    case 'lower': tri(false); break;
    case 'smooth': g.beginPath(); for (let i = 0; i <= 20; i++) { const x = -s * 0.55 + i * s * 0.055, y = Math.sin(i / 20 * Math.PI * 2) * s * 0.2; i ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke(); break;
    case 'flatten': g.fillRect(-s * 0.55, -s * 0.1, s * 1.1, s * 0.2); break;
    case 'trees': g.beginPath(); g.moveTo(0, -s * 0.55); g.lineTo(s * 0.4, s * 0.25); g.lineTo(-s * 0.4, s * 0.25); g.closePath(); g.fill(); g.fillRect(-s * 0.08, s * 0.25, s * 0.16, s * 0.25); break;
    case 'kicker': g.beginPath(); g.moveTo(-s * 0.55, s * 0.35); g.quadraticCurveTo(s * 0.3, s * 0.35, s * 0.5, -s * 0.35); g.lineTo(s * 0.5, s * 0.35); g.closePath(); g.fill(); break;
    case 'rail': g.fillRect(-s * 0.6, -s * 0.15, s * 1.2, s * 0.16); g.fillRect(-s * 0.45, 0, s * 0.1, s * 0.35); g.fillRect(s * 0.35, 0, s * 0.1, s * 0.35); break;
    case 'rock': g.beginPath(); g.ellipse(0, s * 0.08, s * 0.5, s * 0.34, 0, 0, Math.PI * 2); g.fill(); break;
    case 'lift': g.beginPath(); g.moveTo(-s * 0.55, s * 0.4); g.lineTo(s * 0.55, -s * 0.4); g.stroke(); for (const t of [0.25, 0.6]) { g.beginPath(); g.arc(-s * 0.55 + t * s * 1.1, s * 0.4 - t * s * 0.8 + s * 0.15, s * 0.1, 0, Math.PI * 2); g.fill(); } break;
    case 'start': g.fillRect(-s * 0.35, -s * 0.5, s * 0.1, s * 1.0); g.beginPath(); g.moveTo(-s * 0.25, -s * 0.5); g.lineTo(s * 0.45, -s * 0.3); g.lineTo(-s * 0.25, -s * 0.1); g.closePath(); g.fill(); break;
    case 'finish': for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) if ((i + j) % 2 === 0) g.fillRect(-s * 0.5 + i * s * 0.25, -s * 0.38 + j * s * 0.25, s * 0.25, s * 0.25); g.strokeRect(-s * 0.5, -s * 0.38, s, s * 0.75); break;
    case 'erase': g.beginPath(); g.moveTo(-s * 0.4, -s * 0.4); g.lineTo(s * 0.4, s * 0.4); g.moveTo(s * 0.4, -s * 0.4); g.lineTo(-s * 0.4, s * 0.4); g.stroke(); break;
  }
  g.restore();
}

export class Editor {
  constructor(ctx) {
    this.ctx = ctx;
    this.map = null;
    this.tool = 'raise';
    this.terrainR = 10;          // terrain brush radius, metres in the world
    this.treeR = 12;             // the tree brush keeps its own size
    this.density = 3;            // trees per dab, 1..DENSITY_MAX
    this.treeErase = false;
    this.undoStack = [];
    this.active = false;
    this.focus = new THREE.Vector3();
    this.hit = null;             // {x, y, z} on the terrain under the ray
    this.hover = null;           // the object under the ray (for erase / grab)
    this.grab = null;            // object being moved
    this.pan = null;             // one-hand drag of the level
    this.two = null;             // two-hand move / turn / scale
    this.stroke = null;
    this.liftBase = null;        // first click of the lift tool
    this.dirty = { props: false, kick: null, lifts: false, markers: false, save: false };
    this.syncT = 0; this.saveT = 0; this.stickT = 0;
    this.view = null;            // rig transform, remembered across Play
    this.flyV = new THREE.Vector3();   // current fly velocity, world m/s
    this.flyAmount = 0;          // 0..1, how hard you are flying (drives the comfort vignette)
    this._ray = new THREE.Raycaster();
    this._o = new THREE.Vector3(); this._d = new THREE.Vector3(); this._v = new THREE.Vector3(); this._v2 = new THREE.Vector3();

    // ---- palette, on the left wrist ----
    this.palette = new CanvasPanel(PW, PH, 0.22);
    this.palette.mesh.material.depthTest = true;
    this.palette.mesh.visible = false;
    this.palHover = null; this._drawn = '';

    // ---- the ray ----
    const beamGeo = new THREE.CylinderGeometry(0.0025, 0.0025, 1, 6);
    beamGeo.translate(0, -0.5, 0); beamGeo.rotateX(Math.PI / 2);
    this.beam = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: 0x9ae6ff, transparent: true, opacity: 0.75 }));
    this.beam.visible = false;

    // ---- the ring cursor, draped on the snow ----
    const SEG = 56;
    const pos = new Float32Array((SEG + 1) * 2 * 3), idx = [];
    for (let i = 0; i < SEG; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); rg.setIndex(idx);
    this.ring = new THREE.Mesh(rg, new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9, depthTest: false, side: THREE.DoubleSide }));
    this.ring.renderOrder = 45; this.ring.frustumCulled = false; this.ring.visible = false; this.ring.userData.seg = SEG;
    ctx.scene.add(this.ring);

    // ---- lift preview line ----
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.liftLine = new THREE.Line(lg, new THREE.LineBasicMaterial({ color: 0xfacc15, depthTest: false }));
    this.liftLine.renderOrder = 46; this.liftLine.frustumCulled = false; this.liftLine.visible = false;
    ctx.scene.add(this.liftLine);
  }

  get S() { return this.ctx.rig.scale.x; }
  // The brush size of whichever brush is in hand: trees and terrain are remembered separately.
  get radius() { return this.tool === 'trees' ? this.treeR : this.terrainR; }
  set radius(v) { if (this.tool === 'trees') this.treeR = v; else this.terrainR = v; }

  // three.js culls against a wrong frustum once the XR camera's parent is scaled (the tabletop),
  // and everything with culling on vanishes. A level is small, so while editing nothing is culled;
  // exit() puts every object's own setting back.
  uncull() {
    this.ctx.scene.traverse((o) => {
      if (o.userData.fc0 === undefined) o.userData.fc0 = o.frustumCulled;
      o.frustumCulled = false;
    });
  }
  recull() {
    this.ctx.scene.traverse((o) => { if (o.userData.fc0 !== undefined) { o.frustumCulled = o.userData.fc0; delete o.userData.fc0; } });
  }

  // ---------------- enter / leave ----------------
  enter(map, keepView = false) {
    const fresh = this.map !== map;
    this.map = map; this.active = true;
    if (fresh) { this.undoStack = []; this.liftBase = null; this.view = null; }
    if (!map._kick) composeKick(map);
    this.grab = this.pan = this.two = this.stroke = null;
    this.flyV.set(0, 0, 0); this.flyAmount = 0;
    if (keepView && this.view) this.restoreView();
    else this.tableView();
    this.ring.visible = false; this.beam.visible = false;
    this.palette.mesh.visible = true;
    this._drawn = ''; this.drawPalette();
  }
  exit() {
    if (!this.active) return;
    this.flush(true);
    this.saveView();
    this.active = false;
    this.palette.mesh.visible = false; this.beam.visible = false; this.ring.visible = false; this.liftLine.visible = false;
    const { rig } = this.ctx;
    rig.scale.setScalar(1);
    this.recull();
  }
  saveView() { const r = this.ctx.rig; this.view = { p: r.position.clone(), yaw: r.rotation.y, s: r.scale.x }; }
  restoreView() { const r = this.ctx.rig, v = this.view; r.position.copy(v.p); r.rotation.set(0, v.yaw, 0); r.scale.setScalar(v.s); r.updateMatrixWorld(true); }

  // The whole level as a model on a table in front of you, top of the hill nearest.
  tableView() {
    const { rig, controls } = this.ctx, m = this.map, b = bounds(m);
    const len = b.maxZ - b.minZ, S = len / 1.5;
    const f = controls.head.fwd.clone(); if (f.lengthSq() < 0.01) f.set(0, 0, -1);
    f.y = 0; f.normalize();
    const yaw = -Math.atan2(f.x, f.z) + Math.atan2(0, 1);
    const cz = (b.minZ + b.maxZ) / 2;
    const top = heightAt(m, 0, b.minZ + 10), mid = heightAt(m, 0, cz);
    // the near (top) end at about waist height, the far end lower, like a model on a table
    const local = controls.head.pos.clone().addScaledVector(f, 1.2);
    local.y = 0.95 - (top - mid) / S;
    this.setRig(new THREE.Vector3(0, mid, cz), local, yaw, S);
    this.isTable = true;
  }
  // Life size, standing where the ray is pointing (or at the start).
  lifeView() {
    const { controls } = this.ctx, m = this.map;
    const p = this.hit ? { x: this.hit.x, z: this.hit.z } : { x: m.start.x, z: m.start.z };
    const f = controls.head.fwd.clone(); f.y = 0; if (f.lengthSq() < 0.01) f.set(0, 0, -1); f.normalize();
    const yaw = -Math.atan2(f.x, f.z);
    const local = controls.head.pos.clone(); local.y = 0;
    this.setRig(new THREE.Vector3(p.x, heightAt(m, p.x, p.z), p.z), local, yaw, 1);
    this.isTable = false;
  }
  // Place the rig so rig-local point `local` lands on world point `world`.
  setRig(world, local, yaw, S) {
    const { rig } = this.ctx;
    rig.scale.setScalar(S); rig.rotation.set(0, yaw, 0);
    const off = local.clone().multiplyScalar(S).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    rig.position.copy(world).sub(off);
    rig.updateMatrixWorld(true);
  }

  // ---------------- hands ----------------
  handIndex(side) {
    const src = this.ctx.controls.sources;
    for (let i = 0; i < 2; i++) { const s = src[i].grip.userData.source; if (s && s.handedness === side) return i; }
    return side === 'left' ? 0 : 1;
  }

  // ---------------- per frame ----------------
  step(dt, menuOpen) {
    const { controls, xrControllers, rig } = this.ctx;
    const L = this.handIndex('left'), R = this.handIndex('right');
    // The palette floats just above the left hand and always faces you, so it reads the same
    // whatever the grip axes of a given controller are. The beam lives on the right controller.
    const pm = this.palette.mesh, lh = controls.hands[0];
    if (pm.parent !== rig) rig.add(pm);
    if (lh) {
      pm.position.copy(lh.pos); pm.position.y += 0.17;
      rig.updateMatrixWorld(true);
      this.ctx.camera.getWorldPosition(this._v2);
      pm.lookAt(this._v2);
    }
    const rc = xrControllers[R];
    if (this.beam.parent !== rc) rc.add(this.beam);
    this.palette.mesh.visible = !menuOpen && !!lh;
    this.uncull();
    this.ctx.menuDotScale(this.S);
    this.flush(false, dt);
    if (menuOpen) { this.beam.visible = false; this.ring.visible = false; this.endStroke(); return; }
    rig.updateMatrixWorld(true);

    const gripL = controls.buttons.grip[0], gripR = controls.buttons.grip[1];   // indexed by hand: 0 left, 1 right
    // ---- fly: left stick, along where the left controller points ----
    const flying = this.fly(dt, controls.buttons.trigger[0]);
    // ---- two hands: move / turn / scale the level (only with the stick idle) ----
    if (!flying && gripL && gripR && controls.hands[0] && controls.hands[1]) {
      this.endStroke(); this.dropGrab(); this.pan = null;
      this.twoHand();
      this.beam.visible = false; this.ring.visible = false;
      return;
    }
    this.two = null;

    // ---- the ray ----
    rc.getWorldPosition(this._o); rc.getWorldDirection(this._d).negate().normalize();
    // brush size / density on the right stick (works while pointing at the palette too)
    const sy = controls.sticks[1].y, sx = controls.sticks[1].x;
    if (Math.abs(sy) > 0.25) { this.radius = THREE.MathUtils.clamp(this.radius * Math.exp(-sy * dt * 1.6), 2, 60); this.drawPalette(); }
    if (this.tool === 'trees' && Math.abs(sx) > 0.7) {
      if (this.stickT <= 0) { this.density = THREE.MathUtils.clamp(this.density + Math.sign(sx), 1, DENSITY_MAX); this.stickT = 0.3; this.drawPalette(); }
    }
    this.stickT -= dt; if (Math.abs(sx) < 0.3) this.stickT = 0;

    let palHit = null;
    if (this.palette.mesh.visible) {
      this._ray.set(this._o, this._d);
      palHit = this._ray.intersectObject(this.palette.mesh, false)[0] || null;
    }
    const trig = controls.pressed.trigger[1], trigHeld = controls.buttons.trigger[1];
    if (palHit) {
      this.endStroke();
      const id = this.buttonAt(palHit.uv.x * PW, (1 - palHit.uv.y) * PH);
      if (id !== this.palHover) { this.palHover = id; this.drawPalette(); }
      this.beam.visible = true; this.beam.scale.set(1, 1, palHit.distance / this.S);
      this.ring.visible = false; this.liftLine.visible = false;
      if (trig && id) this.click(id);
      return;
    }
    if (this.palHover) { this.palHover = null; this.drawPalette(); }

    const hit = this.raycastTerrain(this._o, this._d);
    this.hit = hit;
    if (hit) this.focus.set(hit.x, hit.y, hit.z);
    this.beam.visible = true;
    this.beam.scale.set(1, 1, (hit ? hit.t : 60 * this.S) / this.S);

    // undo on X (a tap)
    if (controls.pressed.x) this.undo();

    // hover: what is under the ray
    this.hover = hit ? this.pick(hit, this.tool === 'erase' || (this.tool === 'trees' && this.treeErase)) : null;

    // ---- one grip: grab an object, or drag the level ----
    const gripPressR = controls.pressed.grip[1], gripPressL = controls.pressed.grip[0];
    if (this.grab) {
      if (!gripR) this.dropGrab();
      else if (hit) this.moveGrab(hit);
    } else if (gripPressR && this.hover && !this.hover.tree) {
      this.pushUndo(false);
      this.grab = this.hover;
    } else if (flying) {
      this.pan = null;                 // grip-drag only with the stick idle
    } else if (!this.pan && (gripPressR || gripPressL)) {
      const h = gripPressR ? 1 : 0;
      if (controls.hands[h]) this.pan = { h, w: rig.localToWorld(controls.hands[h].pos.clone()) };
    }
    if (this.pan) {
      const h = this.pan.h;
      if (!controls.buttons.grip[h] || !controls.hands[h]) this.pan = null;
      else {
        const now = rig.localToWorld(controls.hands[h].pos.clone());
        rig.position.add(this._v.subVectors(this.pan.w, now));
        rig.updateMatrixWorld(true);
      }
    }

    // ---- the tool ----
    if (!this.grab && !this.pan) {
      if (trigHeld && hit) this.useTool(hit, trig, dt);
      else this.endStroke();
    }
    this.drawCursor(hit);
  }

  // ---------------- flying ----------------
  // Left stick: forward/back along where your HEAD is looking, up and down included (look up and
  // push to rise); left/right strafes. Speed follows the view scale, ramps in and out, and holding
  // the left trigger triples it. You cannot go under the snow.
  fly(dt, boost) {
    const { controls, xrControllers, rig, camera } = this.ctx;
    const st = controls.sticks[0];
    const fx = Math.abs(st.x) > 0.15 ? st.x : 0, fy = Math.abs(st.y) > 0.15 ? st.y : 0;
    const active = !!(fx || fy) && !!controls.hands[0];
    const S = this.S;
    const target = this._v.set(0, 0, 0);
    if (active) {
      const dir = camera.getWorldDirection(this._v2).normalize();   // a camera's world direction is its gaze
      const right = new THREE.Vector3().crossVectors(dir, Y_UP);
      if (right.lengthSq() < 1e-4) right.set(1, 0, 0).applyAxisAngle(Y_UP, rig.rotation.y); else right.normalize();
      const speed = Math.max(6, 1.4 * S) * (boost ? 3 : 1);      // world m/s: ~1.4 m/s perceived at the table
      target.addScaledVector(dir, -fy * speed).addScaledVector(right, fx * speed);
    }
    // smooth ramp, quicker to stop than to start
    this.flyV.lerp(target, Math.min(1, dt * (active ? 3.5 : 6)));
    if (this.flyV.lengthSq() < 1e-6 * S * S) this.flyV.set(0, 0, 0);
    const vmax = Math.max(6, 1.4 * S);
    this.flyAmount = Math.min(1, this.flyV.length() / vmax);
    if (this.flyAmount > 0) {
      rig.position.addScaledVector(this.flyV, dt);
      rig.updateMatrixWorld(true);
      this.clampFloor();
    }
    return active;
  }
  // Keep the head above the snow: 1.2 m at life size, a few cm (perceived) at the table.
  clampFloor() {
    const { rig, camera } = this.ctx, m = this.map, b = bounds(m);
    camera.getWorldPosition(this._v2);
    const x = THREE.MathUtils.clamp(this._v2.x, b.minX, b.maxX), z = THREE.MathUtils.clamp(this._v2.z, b.minZ, b.maxZ);
    const floor = heightAt(m, x, z) + Math.max(1.2, 0.12 * this.S);
    if (this._v2.y < floor) { rig.position.y += floor - this._v2.y; rig.updateMatrixWorld(true); this.flyV.y = Math.max(0, this.flyV.y); }
  }
  headClearance() {
    const { camera } = this.ctx; this.ctx.rig.updateMatrixWorld(true);
    camera.getWorldPosition(this._v2);
    return this._v2.y - heightAt(this.map, this._v2.x, this._v2.z);
  }

  // ---------------- view manipulation ----------------
  twoHand() {
    const { rig, controls } = this.ctx;
    const l0 = controls.hands[0].pos, l1 = controls.hands[1].pos;
    if (!this.two) {
      this.two = { w0: rig.localToWorld(l0.clone()), w1: rig.localToWorld(l1.clone()) };
      this.isTable = false;
      return;
    }
    const { w0, w1 } = this.two;
    const dl = this._v.subVectors(l1, l0), dW = this._v2.subVectors(w1, w0);
    const lenL = dl.length(); if (lenL < 0.05) return;
    const s = THREE.MathUtils.clamp(dW.length() / lenL, 0.5, 600);
    const yaw = Math.atan2(dW.x, dW.z) - Math.atan2(dl.x, dl.z);
    const mid = l0.clone().add(l1).multiplyScalar(0.5);
    const wmid = w0.clone().add(w1).multiplyScalar(0.5);
    this.setRig(wmid, mid, yaw, s);
  }

  // ---------------- palette ----------------
  layout() {
    const out = [], x0 = 14, y0 = 92, bw = 114, bh = 98, gap = 8;
    GRID.forEach((row, r) => {
      for (let c = 0; c < row.length; c++) {
        const id = row[c];
        if (c > 0 && row[c - 1] === id) continue;
        let span = 1; while (row[c + span] === id) span++;
        out.push({ id, x: x0 + c * (bw + gap), y: y0 + r * (bh + gap), w: bw * span + gap * (span - 1), h: bh });
      }
    });
    return out;
  }
  buttonAt(px, py) {
    for (const b of this.layout()) if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) return b.id;
    return null;
  }
  // world-space centre of a palette button (used by the tests to aim at it)
  buttonWorld(id) {
    const b = this.layout().find((q) => q.id === id); if (!b) return null;
    const m = this.palette.mesh; m.updateMatrixWorld(true);
    const w = m.geometry.parameters.width, h = m.geometry.parameters.height;
    return m.localToWorld(new THREE.Vector3(((b.x + b.w / 2) / PW - 0.5) * w, (0.5 - (b.y + b.h / 2) / PH) * h, 0));
  }
  click(id) {
    const c = this.ctx.controls; c.rumble(0.05, 0.4);
    if (TOOLS[id]) { this.tool = id; this.liftBase = null; }
    else switch (id) {
      case 'size-': this.radius = Math.max(2, this.radius / 1.35); break;
      case 'size+': this.radius = Math.min(60, this.radius * 1.35); break;
      case 'treemode': this.tool = 'trees'; this.treeErase = !this.treeErase; break;
      case 'opt-': case 'opt+': {
        const d = id === 'opt+' ? 1 : -1;
        if (this.tool === 'trees') this.density = THREE.MathUtils.clamp(this.density + d, 1, DENSITY_MAX);
        else this.tilt(d * TILT_STEP);
        break;
      }
      case 'undo': this.undo(); break;
      case 'view': if (this.isTable) this.lifeView(); else this.tableView(); break;
      case 'play': this.ctx.play(); return;
    }
    this.drawPalette();
  }
  drawPalette() {
    const key = [this.tool, this.radius.toFixed(1), this.map?.base?.slopeDeg, this.density, this.treeErase, this.palHover, this.undoStack.length, this.isTable, this.liftBase ? 1 : 0, this.map?.name].join('|');
    if (key === this._drawn) return;
    this._drawn = key;
    const { g } = this.palette;
    this.palette.clear();
    g.fillStyle = 'rgba(10,16,30,0.94)'; roundRect(g, 0, 0, PW, PH, 28); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 3; roundRect(g, 2, 2, PW - 4, PH - 4, 26); g.stroke();
    const T = TOOLS[this.tool];
    g.textBaseline = 'alphabetic'; g.textAlign = 'left';
    g.fillStyle = T.color; g.font = '800 34px Inter, system-ui, sans-serif';
    g.fillText(T.label, 20, 44);
    g.fillStyle = 'rgba(255,255,255,0.75)'; g.font = '600 22px Inter, system-ui, sans-serif';
    let sub = '';
    if (T.brush) sub = `Size ${Math.round(this.radius)} m`;
    if (this.tool === 'trees') sub += this.treeErase ? ' · erasing' : ` · Density ${this.density}/${DENSITY_MAX}`;
    if (this.tool === 'lift') sub = this.liftBase ? 'now click the top' : 'click the bottom';
    if (this.tool === 'erase') sub = 'click an object';
    if (['kicker', 'rail', 'rock', 'start', 'finish'].includes(this.tool)) sub = 'click to place';
    g.fillText(sub, 20, 76);
    g.textAlign = 'right'; g.fillStyle = 'rgba(255,255,255,0.45)'; g.font = '600 18px Inter, system-ui, sans-serif';
    g.fillText((this.map?.name || '').slice(0, 18), PW - 20, 40);
    g.font = '600 15px Inter, system-ui, sans-serif';
    g.fillText('L stick: fly · X: undo', PW - 20, 72);
    for (const b of this.layout()) {
      const sel = b.id === this.tool || (b.id === 'treemode' && this.tool === 'trees' && this.treeErase);
      const hov = b.id === this.palHover;
      const play = b.id === 'play';
      g.fillStyle = play ? (hov ? '#4ade80' : '#16a34a') : sel ? 'rgba(56,189,248,0.95)' : hov ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.09)';
      roundRect(g, b.x, b.y, b.w, b.h, 16); g.fill();
      if (hov) { g.strokeStyle = '#fff'; g.lineWidth = 3; roundRect(g, b.x, b.y, b.w, b.h, 16); g.stroke(); }
      const ink = sel || play ? '#04121f' : '#fff';
      const cx = b.x + b.w / 2;
      g.textAlign = 'center';
      if (TOOLS[b.id]) {
        icon(g, b.id, cx, b.y + 38, 40, sel ? '#04121f' : TOOLS[b.id].color);
        g.fillStyle = ink; g.font = '700 20px Inter, system-ui, sans-serif'; g.fillText(TOOLS[b.id].label, cx, b.y + 86);
      } else {
        // a big word and a small caption under it
        const trees = this.tool === 'trees', slope = Math.round(this.map?.base?.slopeDeg ?? 0);
        const sz = `${trees ? 'tree size' : 'size'} ${Math.round(this.radius)} m`;
        const opt = trees ? `density ${this.density}/${DENSITY_MAX}` : `tilt ${slope}°`;
        const [big, cap] = { 'size-': ['−', sz], 'size+': ['+', sz], 'opt-': ['−', opt], 'opt+': ['+', opt], treemode: [this.treeErase ? 'Erasing trees' : 'Painting trees', 'tap to switch'], undo: ['↶', 'undo'], view: [this.isTable ? 'Life' : 'Table', 'view'], play: ['▶  PLAY', ''] }[b.id];
        g.fillStyle = ink;
        if (b.id === 'undo' && !this.undoStack.length) g.fillStyle = 'rgba(255,255,255,0.35)';
        if (play) { g.font = '800 40px Inter, system-ui, sans-serif'; g.fillText(big, cx, b.y + 63); }
        else {
          g.font = big.length > 2 ? '800 28px Inter, system-ui, sans-serif' : '800 46px Inter, system-ui, sans-serif';
          g.fillText(big, cx, b.y + 54);
          g.font = '600 16px Inter, system-ui, sans-serif'; g.fillStyle = sel ? '#04121f' : 'rgba(255,255,255,0.6)';
          g.fillText(cap, cx, b.y + 86);
        }
      }
    }
    this.palette.commit();
  }

  // ---------------- picking ----------------
  raycastTerrain(o, d) {
    const m = this.map, b = bounds(m);
    let t = 0, prevT = 0;
    let above = o.y - heightAt(m, o.x, o.z);
    if (above < 0) return null;
    const maxT = 6000;
    for (let i = 0; i < 500 && t < maxT; i++) {
      prevT = t;
      t += THREE.MathUtils.clamp(above * 0.5, 0.25, 60);
      const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
      above = y - heightAt(m, x, z);
      if (above < 0) {
        let lo = prevT, hi = t;
        for (let k = 0; k < 14; k++) {
          const mid = (lo + hi) / 2;
          if (o.y + d.y * mid - heightAt(m, o.x + d.x * mid, o.z + d.z * mid) < 0) hi = mid; else lo = mid;
        }
        const hx = o.x + d.x * hi, hz = o.z + d.z * hi;
        if (hx < b.minX || hx > b.maxX || hz < b.minZ || hz > b.maxZ) return null;
        return { x: hx, y: heightAt(m, hx, hz), z: hz, t: hi };
      }
    }
    return null;
  }

  things(trees) {
    const m = this.map, out = [];
    for (const p of m.props) {
      const tr = isTree(p.t);
      if (tr && !trees) continue;
      out.push({ kind: 'prop', ref: p, x: p.x, z: p.z, r: p.t === 'rail' ? 3 : (PROP_TYPES[p.t]?.r || 1), tree: tr });
    }
    for (const k of m.kickers || []) out.push({ kind: 'kicker', ref: k, x: k.x, z: k.z, r: 6 });
    for (const L of m.lifts || []) {
      out.push({ kind: 'liftBase', ref: L, x: L.base.x, z: L.base.z, r: 4 });
      out.push({ kind: 'liftTop', ref: L, x: L.top.x, z: L.top.z, r: 4 });
    }
    out.push({ kind: 'start', ref: m.start, x: m.start.x, z: m.start.z, r: 4, fixed: true });
    out.push({ kind: 'finish', ref: m.finish, x: m.finish.x, z: m.finish.z, r: 6, fixed: true });
    return out;
  }
  pick(hit, trees) {
    const reach = Math.max(2.5, 0.035 * this.S);
    let best = null, bd = Infinity;
    for (const t of this.things(trees)) {
      const d = Math.hypot(t.x - hit.x, t.z - hit.z) - t.r * 0.5;
      if (d < reach && d < bd) { bd = d; best = t; }
    }
    return best;
  }

  // ---------------- tools ----------------
  useTool(hit, pressed, dt) {
    const T = this.tool, m = this.map;
    if (T === 'trees') { this.paintTrees(hit, pressed, dt); return; }
    if (TOOLS[T].brush) { this.sculpt(hit, pressed, dt); return; }
    if (!pressed) return;
    const yaw = fallYaw(m, hit.x, hit.z);
    switch (T) {
      case 'kicker': {
        this.pushUndo(false);
        const k = { x: hit.x, z: hit.z, yaw, radius: KICKER.radius, height: KICKER.height };
        m.kickers.push(k); this.kickChanged(kickerRect(m, k));
        break;
      }
      case 'rail': this.pushUndo(false); m.props.push({ t: 'rail', x: hit.x, z: hit.z, s: 1, r: yaw }); this.dirty.props = 'rails'; break;
      case 'rock': this.pushUndo(false); m.props.push({ t: 'rock', x: hit.x, z: hit.z, s: 1.2 + Math.random() * 0.4, r: Math.random() * 6.28 }); this.dirty.props = true; break;
      case 'start': this.pushUndo(false); m.start = { x: hit.x, z: hit.z, yaw: 0 }; this.dirty.markers = true; break;
      case 'finish': this.pushUndo(false); m.finish = { x: hit.x, z: hit.z, w: m.finish.w || 40 }; this.dirty.markers = true; break;
      case 'lift': {
        if (!this.liftBase) { this.liftBase = { x: hit.x, z: hit.z }; break; }
        let a = this.liftBase, b = { x: hit.x, z: hit.z };
        this.liftBase = null;
        if (Math.hypot(a.x - b.x, a.z - b.z) < 30) { this.ctx.hud.message('Lift too short', 'Make it at least 30 m long', 2); break; }
        if (heightAt(m, a.x, a.z) > heightAt(m, b.x, b.z)) [a, b] = [b, a];   // the base is the low end
        this.pushUndo(false);
        const n = (m.lifts.length + 1);
        m.lifts.push({ id: 'lift' + Date.now().toString(36), name: 'Lift ' + n, base: a, top: b });
        this.dirty.lifts = true;
        break;
      }
      case 'erase': {
        const h = this.hover; if (!h || h.fixed) break;
        this.pushUndo(false);
        this.remove(h);
        this.hover = null;
        break;
      }
    }
    this.dirty.save = true;
    this.drawPalette();
  }

  remove(h) {
    const m = this.map;
    if (h.kind === 'prop') { m.props.splice(m.props.indexOf(h.ref), 1); this.dirty.props = h.ref.t === 'rail' ? 'rails' : true; }
    else if (h.kind === 'kicker') { const r = kickerRect(m, h.ref); m.kickers.splice(m.kickers.indexOf(h.ref), 1); this.kickChanged(r); }
    else if (h.kind === 'liftBase' || h.kind === 'liftTop') { m.lifts.splice(m.lifts.indexOf(h.ref), 1); this.dirty.lifts = true; }
  }

  moveGrab(hit) {
    const g = this.grab, m = this.map;
    switch (g.kind) {
      case 'prop': g.ref.x = hit.x; g.ref.z = hit.z; if (g.ref.t === 'rail') g.ref.r = fallYaw(m, hit.x, hit.z); this.dirty.props = g.ref.t === 'rail' ? 'rails' : true; break;
      case 'kicker': {
        const before = kickerRect(m, g.ref);
        g.ref.x = hit.x; g.ref.z = hit.z;
        // keep the original heading: a kicker someone has placed should not spin as it slides
        this.kickChanged(before, kickerRect(m, g.ref));
        break;
      }
      case 'liftBase': g.ref.base = { x: hit.x, z: hit.z }; this.dirty.lifts = 'drag'; break;
      case 'liftTop': g.ref.top = { x: hit.x, z: hit.z }; this.dirty.lifts = 'drag'; break;
      case 'start': m.start.x = hit.x; m.start.z = hit.z; this.dirty.markers = true; break;
      case 'finish': m.finish.x = hit.x; m.finish.z = hit.z; this.dirty.markers = true; break;
    }
    g.x = hit.x; g.z = hit.z;
    this.dirty.save = true;
  }
  dropGrab() {
    if (!this.grab) return;
    if (this.grab.kind === 'liftBase' || this.grab.kind === 'liftTop') this.dirty.lifts = true;
    this.grab = null;
    this.ctx.settleSoon();
  }

  kickChanged(...rects) {
    const m = this.map;
    composeKick(m);
    for (const r of rects) { composeRegion(m, r); this.ctx.terrain().updateRegion(r); }
    this.dirty.save = true;
    this.ctx.settleSoon();
  }

  sculpt(hit, pressed, dt) {
    const m = this.map;
    if (!this.stroke) { this.pushUndo(true); this.stroke = { scratch: {} }; }
    const sm = { size: m.size, spacing: m.spacing, base: m.base, heights: m._sculpt };
    const str = 0.3 + this.radius / 50;
    const r = applyBrush(sm, { tool: this.tool, x: hit.x, z: hit.z, radius: this.radius, strength: str, falloff: 0.25, dt }, this.stroke.scratch);
    if (r) { composeRegion(m, r); this.ctx.terrain().updateRegion(r); }
    this.dirty.save = true;
    this.ctx.settleSoon();
  }

  paintTrees(hit, pressed, dt) {
    const m = this.map;
    if (!this.stroke) { this.pushUndo(false); this.stroke = { t: 0 }; }
    this.stroke.t -= dt;
    if (this.stroke.t > 0 && !pressed) return;
    this.stroke.t = 0.09;
    const R = this.radius;
    if (this.treeErase) {
      const before = m.props.length;
      m.props = m.props.filter((p) => !(isTree(p.t) && Math.hypot(p.x - hit.x, p.z - hit.z) < R));
      if (m.props.length !== before) { this.dirty.props = true; this.dirty.save = true; }
      return;
    }
    const b = bounds(m);
    const near = m.props.filter((p) => isTree(p.t) && Math.abs(p.x - hit.x) < R + 4 && Math.abs(p.z - hit.z) < R + 4);
    for (let i = 0; i < this.density; i++) {
      const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * R;
      const x = hit.x + Math.cos(a) * d, z = hit.z + Math.sin(a) * d;
      if (x < b.minX + 3 || x > b.maxX - 3 || z < b.minZ + 3 || z > b.maxZ - 3) continue;
      if (near.some((p) => Math.hypot(p.x - x, p.z - z) < 3.2)) continue;
      const t = { t: TREE_TYPES[(Math.random() * TREE_TYPES.length) | 0], x, z, s: 0.75 + Math.random() * 0.6, r: Math.random() * 6.28 };
      m.props.push(t); near.push(t);
      this.dirty.props = true; this.dirty.save = true;
    }
  }

  endStroke() {
    if (!this.stroke) return;
    this.stroke = null;
    this.ctx.settleSoon();
    this.drawPalette();
  }

  // Re-tilt the whole level, keeping every sculpted bump (Tilt − / + on the palette).
  tilt(deg) {
    const m = this.map, to = THREE.MathUtils.clamp((m.base.slopeDeg || 0) + deg, 0, 40);
    if (to === m.base.slopeDeg) return;
    this.pushUndo(true);
    retilt(m, to);
    composeRegion(m);
    this.ctx.terrain().updateRegion({ x0: 0, z0: 0, x1: m.size.w - 1, z1: m.size.h - 1 });
    this.dirty.props = 'rails'; this.dirty.lifts = true; this.dirty.markers = true; this.dirty.save = true;
    this.ctx.settleSoon();
  }

  // ---------------- undo ----------------
  snapshot(withTerrain) {
    const m = this.map;
    return {
      slope: m.base.slopeDeg,
      objs: JSON.stringify({ props: m.props, kickers: m.kickers, lifts: m.lifts, start: m.start, finish: m.finish }),
      sculpt: withTerrain ? new Float32Array(m._sculpt) : null,
    };
  }
  pushUndo(withTerrain) {
    this.undoStack.push(this.snapshot(withTerrain));
    if (this.undoStack.length > 40) this.undoStack.shift();
  }
  undo() {
    const s = this.undoStack.pop();
    if (!s) { this.ctx.hud.message('Nothing to undo', '', 1); return; }
    const m = this.map, o = JSON.parse(s.objs);
    const kickBefore = JSON.stringify(m.kickers);
    m.props = o.props; m.kickers = o.kickers; m.lifts = o.lifts; m.start = o.start; m.finish = o.finish;
    if (s.sculpt || JSON.stringify(m.kickers) !== kickBefore) {
      if (s.sculpt) { m._sculpt.set(s.sculpt); m.base.slopeDeg = s.slope; if (m.setup) m.setup.slope = s.slope; }
      composeKick(m); composeRegion(m);
      this.ctx.terrain().updateRegion({ x0: 0, z0: 0, x1: m.size.w - 1, z1: m.size.h - 1 });
    }
    this.liftBase = null;
    this.dirty.props = 'rails'; this.dirty.lifts = true; this.dirty.markers = true; this.dirty.save = true;
    this.ctx.settleSoon();
    this.ctx.controls.rumble(0.08, 0.5);
    this.ctx.hud.message('Undo', '', 0.8);
    this.drawPalette();
  }

  // ---------------- pushing changes to the renderers ----------------
  flush(force, dt = 0) {
    const d = this.dirty, c = this.ctx;
    this.syncT -= dt; this.saveT -= dt;
    if (d.markers) { c.markersChanged(); d.markers = false; }
    if (d.props && (force || this.syncT <= 0)) { c.propsChanged(d.props === 'rails'); d.props = false; this.syncT = 0.12; }
    if (d.lifts && (force || (d.lifts !== 'drag') || this.syncT <= 0)) { c.liftsChanged(); d.lifts = false; this.syncT = 0.2; }
    if (d.save && (force || this.saveT <= 0) && !this.stroke && !this.grab) { c.save(); d.save = false; this.saveT = 1.5; }
  }

  drawCursor(hit) {
    const ring = this.ring;
    let cx, cz, r, col;
    const T = TOOLS[this.tool];
    if (this.grab) { cx = this.grab.x; cz = this.grab.z; r = Math.max(2, this.grab.r); col = 0xfacc15; }
    else if (!hit) { ring.visible = false; this.liftLine.visible = false; return; }
    else if (this.tool === 'erase' || (this.hover && !this.hover.tree && !T.brush)) {
      if (this.hover) { cx = this.hover.x; cz = this.hover.z; r = Math.max(2, this.hover.r); col = this.tool === 'erase' ? 0xef4444 : 0xfacc15; }
      else { cx = hit.x; cz = hit.z; r = Math.max(1.5, 0.02 * this.S); col = 0xef4444; }
    } else if (T.brush) { cx = hit.x; cz = hit.z; r = this.radius; col = this.tool === 'trees' && this.treeErase ? 0xef4444 : new THREE.Color(T.color).getHex(); }
    else { cx = hit.x; cz = hit.z; r = Math.max(2, 0.03 * this.S); col = new THREE.Color(T.color).getHex(); }
    ring.material.color.setHex(col);
    const SEG = ring.userData.seg, P = ring.geometry.attributes.position.array, m = this.map;
    const wdt = Math.max(0.25, Math.min(r * 0.18, 0.012 * this.S)), lift = 0.15 + 0.004 * this.S;
    for (let i = 0; i <= SEG; i++) {
      const a = (i / SEG) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      for (let k = 0; k < 2; k++) {
        const rr = k ? r : Math.max(0.05, r - wdt);
        const x = cx + ca * rr, z = cz + sa * rr;
        const j = (i * 2 + k) * 3;
        P[j] = x; P[j + 1] = heightAt(m, x, z) + lift; P[j + 2] = z;
      }
    }
    ring.geometry.attributes.position.needsUpdate = true;
    ring.visible = true;
    // the lift being laid out
    if (this.tool === 'lift' && this.liftBase && hit) {
      const A = this.liftLine.geometry.attributes.position.array;
      A[0] = this.liftBase.x; A[1] = heightAt(m, this.liftBase.x, this.liftBase.z) + 8; A[2] = this.liftBase.z;
      A[3] = hit.x; A[4] = hit.y + 8; A[5] = hit.z;
      this.liftLine.geometry.attributes.position.needsUpdate = true;
      this.liftLine.visible = true;
    } else this.liftLine.visible = false;
  }
}
