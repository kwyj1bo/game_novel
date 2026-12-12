import * as THREE from "three";
import type { ActorSpec, AnimClip } from "../story/schema";
import { angleDelta, clamp, damp, dampAngle } from "../core/math";

interface ActiveClip {
  name: AnimClip;
  t: number;
  duration: number;
  hold: boolean;
  resolve: () => void;
}

interface Move {
  to: THREE.Vector3;
  // Corners still to walk through after `to`, ending at the destination.
  rest: THREE.Vector3[];
  speed: number;
  resolve: () => void;
  // A step back, still facing the same way (no walk cycle).
  back?: boolean;
  // Closest yet to `to`, and seconds since it last got closer.
  best?: number;
  stalled?: number;
}

const TMP = new THREE.Vector3();
// Speed of a step back onto a seat, in metres per second.
const BACK_STEP = 0.5;
// Seconds a walker may get no closer to its next point before giving it up.
const STALL = 1.5;

// Shared behaviour for every actor: placement, walking to a point, turning,
// head look-at and a clip player. Subclasses build the mesh and turn the
// state below into a pose each frame.
export abstract class Actor {
  readonly root = new THREE.Group();
  yaw = 0;
  protected targetYaw = 0;
  protected move: Move | null = null;
  // Locomotion speed in m/s, smoothed; drives walk cycles.
  protected speed = 0;
  protected gait = 0;
  protected lookTarget: THREE.Vector3 | null = null;
  protected clip: ActiveClip | null = null;
  // A clip played with hold=true stays applied at its final frame.
  protected held: AnimClip | null = null;
  speaking = false;
  protected time = 0;

  constructor(
    readonly id: string,
    readonly spec: ActorSpec,
  ) {
    this.root.name = id;
  }

  abstract get height(): number;
  protected abstract clipDuration(clip: AnimClip): number;
  protected abstract pose(dt: number): void;
  abstract headPosition(out: THREE.Vector3): THREE.Vector3;
  // Where spells come from.
  abstract castPoint(out: THREE.Vector3): THREE.Vector3;

  // Named attachment points (e.g. "hand_r", "hips"); falls back to the root.
  socket(_name: string): THREE.Object3D {
    return this.root;
  }

  get position(): THREE.Vector3 {
    return this.root.position;
  }

  place(p: THREE.Vector3): void {
    this.cancelMove();
    this.root.position.copy(p);
  }

  face(p: THREE.Vector3, instant: boolean): void {
    const dx = p.x - this.root.position.x;
    const dz = p.z - this.root.position.z;
    if (dx * dx + dz * dz < 1e-4) return;
    this.targetYaw = Math.atan2(dx, dz);
    if (instant) this.yaw = this.targetYaw;
  }

  // Where the actor is turning to face (the camera frames this, not the
  // half-finished turn).
  get facing(): number {
    return this.targetYaw;
  }

  setYaw(yaw: number): void {
    this.yaw = this.targetYaw = yaw;
  }

  lookAt(p: THREE.Vector3 | null): void {
    this.lookTarget = p ? p.clone() : null;
  }

  // Set by the stage each frame: below 1 when giving way to someone crossing.
  pace = 1;

  get isMoving(): boolean {
    return this.move !== null;
  }

  // Stepping back without turning: the legs stay in the standing pose.
  get steppingBack(): boolean {
    return !!this.move?.back;
  }

  // Where this actor will stand: the end of its walk, or where it is.
  get destination(): THREE.Vector3 {
    const m = this.move;
    if (!m) return this.root.position;
    return m.rest.length ? m.rest[m.rest.length - 1] : m.to;
  }

  // Walks to p, through the corners in `via` first (a path around furniture).
  // With `back`, a short step back without turning round (onto a seat behind).
  moveTo(p: THREE.Vector3, run: boolean, instant: boolean, via: THREE.Vector3[] = [], back = false): Promise<void> {
    this.cancelMove();
    if (instant) {
      if (!this.posed) this.face(p, true);
      this.root.position.copy(p);
      return Promise.resolve();
    }
    const [first, ...rest] = [...via.map((v) => v.clone()), p.clone()];
    // Someone lying down or frozen in a pose is being carried or dragged:
    // they keep their orientation and move at a dragging pace.
    const dragged = this.posed;
    if (!dragged && !back) this.face(first, false);
    return new Promise((resolve) => {
      this.move = { to: first, rest, speed: dragged ? 0.55 : back ? BACK_STEP : run ? this.runSpeed() : this.walkSpeed(), resolve, back };
    });
  }

  // The corners still ahead, ending at the destination (empty when standing).
  get pathAhead(): THREE.Vector3[] {
    const m = this.move;
    return m ? [m.to, ...m.rest] : [];
  }

  // A new way to the same destination, without ending the walk (its promise
  // still resolves on arrival).
  reroute(via: THREE.Vector3[]): void {
    const m = this.move;
    if (!m || m.back) return;
    const dest = this.destination.clone();
    const [first, ...rest] = [...via.map((v) => v.clone()), dest];
    m.to = first;
    m.rest = rest;
    m.best = undefined;
    if (!this.posed) this.face(first, false);
  }

  // True while a held pose (lying, kneeling…) is on: such a body does not walk.
  get posed(): boolean {
    return this.held !== null;
  }

  protected walkSpeed(): number {
    return 1.35 * (this.height / 1.6) ** 0.5;
  }
  protected runSpeed(): number {
    return this.walkSpeed() * 2.6;
  }

  protected cancelMove(): void {
    if (this.move) {
      const r = this.move.resolve;
      this.move = null;
      r();
    }
  }

  play(name: AnimClip, hold: boolean, instant: boolean): Promise<void> {
    if (this.clip) {
      const r = this.clip.resolve;
      this.clip = null;
      r();
    }
    if (name === "idle") {
      this.held = null;
      return Promise.resolve();
    }
    if (instant) {
      if (hold) this.held = name;
      return Promise.resolve();
    }
    this.held = null;
    return new Promise((resolve) => {
      this.clip = { name, t: 0, duration: this.clipDuration(name), hold, resolve };
    });
  }

  // Normalized progress of the current clip, or 1 for a held clip.
  protected clipState(): { name: AnimClip; u: number; hold: boolean } | null {
    if (this.clip) return { name: this.clip.name, u: clamp(this.clip.t / this.clip.duration, 0, 1), hold: this.clip.hold };
    if (this.held) return { name: this.held, u: 1, hold: true };
    return null;
  }

  update(dt: number): void {
    this.time += dt;
    this.updateMove(dt);
    this.yaw = dampAngle(this.yaw, this.targetYaw, this.move ? 8 : 5, dt);
    this.root.rotation.y = this.yaw;

    if (this.clip) {
      this.clip.t += dt;
      if (this.clip.t >= this.clip.duration) {
        const c = this.clip;
        this.clip = null;
        if (c.hold) this.held = c.name;
        c.resolve();
      }
    }
    this.pose(dt);
  }

  private updateMove(dt: number): void {
    const m = this.move;
    if (!m) {
      this.speed = damp(this.speed, 0, 10, dt);
      return;
    }
    TMP.subVectors(m.to, this.root.position);
    const dist = TMP.length();
    // A walk always ends: held off a corner (stepping aside from someone
    // keeps pushing back), take the next one; held off the end, stop there.
    if (m.best === undefined || dist < m.best - 0.01) {
      m.best = dist;
      m.stalled = 0;
    } else if ((m.stalled = (m.stalled ?? 0) + dt) > STALL) {
      m.best = undefined;
      if (m.rest.length) m.to = m.rest.shift()!;
      else {
        this.move = null;
        m.resolve();
      }
      return;
    }
    // Slow down only for the last stretch, not at each corner.
    let remaining = dist;
    let prev = m.to;
    for (const r of m.rest) {
      remaining += r.distanceTo(prev);
      prev = r;
    }
    // Turn mostly in place before stepping off when the target is behind.
    const steady = this.posed || m.back;
    const facingError = steady ? 0 : Math.abs(angleDelta(this.yaw, this.targetYaw));
    const want = facingError > 1.2 ? m.speed * 0.15 : m.speed * Math.min(1, remaining / 0.6 + 0.25);
    this.speed = damp(this.speed, want, 6, dt);
    const step = this.speed * dt * this.pace;
    if (m.rest.length && dist <= Math.max(step, 0.12)) {
      // A corner: turn toward the next one without stopping.
      m.to = m.rest.shift()!;
      m.best = undefined;
      if (!steady) this.face(m.to, false);
      return;
    }
    if (dist <= Math.max(step, 0.02)) {
      this.root.position.copy(m.to);
      this.move = null;
      m.resolve();
      return;
    }
    this.root.position.addScaledVector(TMP.normalize(), step);
    if (steady) return;
    this.face(m.to, false);
    this.gait += step;
  }

  dispose(): void {
    this.cancelMove();
    this.play("idle", false, true);
    this.root.removeFromParent();
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => m.dispose());
      }
    });
  }
}
