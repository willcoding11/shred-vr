// "Lean" controls: the default way to ride.
//
// The classic scheme (controls.js) treats the two controllers as your two feet, which is honest but
// asks a lot of a first ride. Lean mode keeps the same force model -- physics.js still reads a board
// pose and works out every force from the contact patch -- but builds that pose from three simple,
// comfortable inputs instead of from where your hands are:
//
//   STEER  tilt both controllers like handlebars, or lean your head/body sideways, or push the left
//          stick. They add up. The board rolls onto that edge and swings a little into the turn,
//          and the physics carves it.
//   SPEED  trigger pushes you along (skating on the flat, more drive on the slope), grip brakes,
//          crouching tucks you for less air drag. Left stick up/down does push/brake too.
//   TURN   right stick snaps your VIEW 30 degrees. The camera never rotates on its own.
//
// Everything here is in WORLD orientation. The rig may be snap-turned, so callers convert with
// rigYaw: the pose this returns is offset from the rig origin but already rotated into the world.
import * as THREE from 'three';

const Y = new THREE.Vector3(0, 1, 0);
const _n = new THREE.Vector3(), _r = new THREE.Vector3(), _x = new THREE.Vector3(), _h = new THREE.Vector3();
const DEG = Math.PI / 180;

export const LEAN = {
  tiltFull: 32 * DEG,     // controller roll that gives full steer
  tiltDead: 4 * DEG,
  leanFull: 0.13,         // m of sideways head lean that gives full steer
  leanDead: 0.025,
  leanRecentre: 8,        // s: the "neutral" head position drifts to follow you round the room
  steerSmooth: 0.09,      // s
  maxEdge: 38 * DEG,      // board roll at full steer
  maxSwing: 8 * DEG,      // how far the nose leads the travel direction at full steer
  pivotRate: 1.6,         // rad/s the board turns under you when you are nearly stopped
  pushAccel: 3.4,         // m/s^2 at full trigger
  pushTop: 13,            // m/s; above this pushing does nothing (gravity is your engine)
  brakeDecel: 7.0,        // m/s^2 at full grip
  jump: 4.2,              // m/s up
  boardBelowHead: 1.0,    // m from your standing head height down to the board
  snapAngle: 30 * DEG,
};

export class LeanRider {
  constructor() {
    this.steer = 0;            // -1 (left) .. +1 (right), smoothed
    this.rawSteer = 0;
    this.push = 0; this.brake = 0;
    this.heading = new THREE.Vector3(0, 0, 1);   // world, horizontal: where the board points
    this.pose = { valid: true, center: new THREE.Vector3(0, 0.6, 0), nose: new THREE.Vector3(0, 0, 1), up: new THREE.Vector3(0, 1, 0) };
    this.head = new THREE.Vector3();            // head offset from rig origin, world orientation
    this.calibrated = false;
    this.refHeadY = 1.6;
    this.tiltZero = [0, 0];
    this.neutral = new THREE.Vector3();         // rig-space head x/z that counts as "not leaning"
    this.snapArmed = true;
    this.parts = { tilt: 0, lean: 0, stick: 0 };
  }

  // Take whatever you are doing now as neutral: standing height, controller roll, head position.
  calibrate(controls) {
    this.refHeadY = Math.max(0.9, controls.head.pos.y);
    for (let i = 0; i < 2; i++) this.tiltZero[i] = controls.hands[i] ? handRoll(controls.hands[i]) : 0;
    this.neutral.copy(controls.head.pos);
    this.calibrated = true;
  }

  setHeading(x, z) { this.heading.set(x, 0, z); if (this.heading.lengthSq() < 1e-8) this.heading.set(0, 0, 1); this.heading.normalize(); }

  // Read the inputs. `rigYaw` is the snap-turn angle; returns a snap request (-1, 0, +1).
  read(dt, controls, rigYaw) {
    const S = controls.sticks, A = controls.analog;
    // controller tilt, averaged over whichever hands are tracked
    let tilt = 0, nt = 0;
    for (let i = 0; i < 2; i++) {
      const h = controls.hands[i];
      if (!h) continue;
      let a = handRoll(h) - this.tiltZero[i];
      a = Math.atan2(Math.sin(a), Math.cos(a));
      tilt += a; nt++;
    }
    tilt = nt ? tilt / nt : 0;
    // rolling the controllers clockwise (right hand down) reads as a negative roll -> steer right
    const tiltS = shape(-tilt, LEAN.tiltDead, LEAN.tiltFull);

    // head lean, sideways relative to where you are looking
    const hp = controls.head.pos, f = controls.head.fwd;
    const k = Math.min(1, dt / LEAN.leanRecentre);
    this.neutral.x += (hp.x - this.neutral.x) * k; this.neutral.z += (hp.z - this.neutral.z) * k;
    const rightX = -f.z, rightZ = f.x;                       // head right, rig space
    const side = (hp.x - this.neutral.x) * rightX + (hp.z - this.neutral.z) * rightZ;
    const leanS = shape(side, LEAN.leanDead, LEAN.leanFull);

    const stick = shape(S[0].x, 0.12, 0.95);
    this.parts.tilt = tiltS; this.parts.lean = leanS; this.parts.stick = stick;
    this.rawSteer = clamp(tiltS + leanS + stick, -1, 1);
    this.steer += (this.rawSteer - this.steer) * Math.min(1, dt / LEAN.steerSmooth);

    const stickY = -S[0].y;                                  // stick forward is negative y
    this.push = clamp(Math.max(A.trigger[0], A.trigger[1], stickY > 0.2 ? stickY : 0), 0, 1);
    this.brake = clamp(Math.max(A.grip[0], A.grip[1], stickY < -0.2 ? -stickY : 0), 0, 1);

    // snap turn on the right stick, re-armed once the stick comes back to centre
    const sx = S[1].x;
    let snap = 0;
    if (this.snapArmed && Math.abs(sx) > 0.7) { snap = Math.sign(sx); this.snapArmed = false; }
    else if (Math.abs(sx) < 0.3) this.snapArmed = true;

    // head offset from the rig origin, rotated into the world
    this.head.copy(hp).applyAxisAngle(Y, rigYaw);
    return snap;
  }

  // Build the board pose the physics reads, and add push/brake. Call once per physics step.
  apply(dt, rider, terrain) {
    const v = rider.vel, sp = Math.hypot(v.x, v.z);
    // The board follows where you are going; when you are nearly stopped it pivots under you.
    if (sp > 1.5) {
      _h.set(v.x / sp, 0, v.z / sp);
      this.heading.lerp(_h, Math.min(1, dt * 10)).normalize();
    } else {
      this.heading.applyAxisAngle(Y, -this.steer * LEAN.pivotRate * dt);
    }
    // nose leads the travel direction into the turn (negative angle about Y turns right)
    _x.copy(this.heading).applyAxisAngle(Y, -this.steer * LEAN.maxSwing);
    const bp = rider.boardPos;
    const nArr = terrain.normalAt(bp.x, bp.z);
    _n.set(nArr[0], nArr[1], nArr[2]).normalize();
    const nose = this.pose.nose.copy(_x).addScaledVector(_n, -_x.dot(_n)).normalize();
    // flat on the snow, then rolled onto the edge on the inside of the turn
    this.pose.up.copy(_n).applyAxisAngle(nose, this.steer * LEAN.maxEdge);
    this.pose.center.set(this.head.x, this.refHeadY - LEAN.boardBelowHead, this.head.z);

    if (rider.grounded || rider.standing) {
      if (this.push > 0.02 && sp < LEAN.pushTop) {
        const a = LEAN.pushAccel * this.push * Math.min(1, (LEAN.pushTop - sp) / 3);
        _r.copy(nose); _r.y = 0; _r.normalize();
        v.addScaledVector(_r, a * dt);
      }
      if (this.brake > 0.02 && sp > 0.05) {
        const d = Math.min(sp, LEAN.brakeDecel * this.brake * dt);
        v.x -= (v.x / sp) * d; v.z -= (v.z / sp) * d;
      }
    }
    return this.pose;
  }

  jump(rider) {
    if (!(rider.grounded || rider.standing)) return false;
    rider.vel.y = Math.max(rider.vel.y, 0) + LEAN.jump;
    rider.pos.y += 0.05;
    rider.grounded = false;
    return true;
  }

  // How tucked you are, from how far below your standing height your head is.
  tuck(controls) {
    return clamp((this.refHeadY - controls.head.pos.y - 0.08) / 0.3, 0, 1);
  }
}

// Roll of a controller about the direction it points, from its local +X axis.
function handRoll(h) {
  _x.set(1, 0, 0).applyQuaternion(h.quat);
  return Math.asin(clamp(_x.y, -1, 1));
}
function shape(v, dead, full) {
  const a = Math.abs(v);
  if (a <= dead) return 0;
  return Math.sign(v) * Math.min(1, (a - dead) / (full - dead));
}
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
