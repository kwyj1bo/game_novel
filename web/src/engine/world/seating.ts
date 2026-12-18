import * as THREE from "three";

// Fitting a seated body to the furniture it sits on.
//
// A sit clip is made for one chair, but seats differ: a bench is higher and
// deeper, a stool is lower, a couch has a back, a bed is long. Sitting the
// actor's origin on the seat's centre puts the hips, thighs or shins through
// the wood. Instead both sides are measured: the actor's own body (its
// lower-body skin, seated and while sitting down) and the furniture around the
// seat (solid layers, from rays). The fit is the deepest spot, and the height,
// where the thighs rest on the seat and no skin is inside anything.

// A body in the actor's own frame: x to the side, z forward, y up from the floor.
// Points are three numbers each: [x, z, y].
export interface SeatedBody {
  // The hips when seated: forward and height.
  pelvis: [number, number];
  // Lower-body skin, seated.
  points: Float32Array;
  // Lower-body skin while sitting down: seconds into the sit, and the skin then.
  sweep: { at: number; points: Float32Array }[];
  // Points have no lift in them. A seated body is raised by legLift (shorter
  // legs) plus the seat's lift, easing in at this rate (per second) from the start of the sit.
  legLift: number;
  liftRate: number;
}

// The furniture around a seat, sampled in columns: along the facing line
// (`from`, `step`) and across it (`lanes`, side offsets).
export interface SeatProfile {
  from: number;
  step: number;
  lanes: number[];
  // Per lane, per sample: solid layers as [bottom, top, bottom, top, ...].
  slabs: number[][][];
  // Height of the seat surface.
  height: number;
}

export interface SeatFit {
  // Distance along the facing line from the seat mark to the actor's origin.
  t: number;
  // How far to raise the body from where the clip has it.
  lift: number;
  // Seated skin points inside furniture, and the most at any moment while sitting down.
  inside: number;
  sweep: number;
}

const SEAT_TOLERANCE = 0.1; // a top within this of the seat height is the seat
const SKIN = 0.02; // points this close to a surface touch it; they are not inside
const CONTACT = 0.11; // skin this far below the hips rests on the seat
const MAX_LIFT = 0.45;
const MIN_LIFT = -0.03; // lower would put the feet through the floor
const LANES = [-0.3, -0.25, -0.2, -0.15, -0.1, -0.05, 0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3];
const FROM = -1.2;
const STEP = 0.02;
const SAMPLES = 131; // to +1.4: the far edge of a bed

// The seat top in one column (NaN if none at seat height).
function seatTop(slabs: number[], height: number): number {
  for (let k = 1; k < slabs.length; k += 2) if (Math.abs(slabs[k] - height) <= SEAT_TOLERANCE) return slabs[k];
  return NaN;
}

function solid(slabs: number[], y: number): boolean {
  for (let k = 0; k < slabs.length; k += 2) if (y > slabs[k] + SKIN && y < slabs[k + 1] - SKIN) return true;
  return false;
}

// The deepest fit with no skin inside anything once seated, and at most
// `graze` (a share of the leg skin) brushing furniture while sitting down.
// Without one: the cleanest fit found, for the caller to judge.
export function fitSeat(body: SeatedBody, prof: SeatProfile, graze = 0.05): SeatFit | null {
  const n = prof.slabs[0]?.length ?? 0;
  if (!n) return null;
  const centre = prof.lanes.reduce((best, x, i) => (Math.abs(x) < Math.abs(prof.lanes[best]) ? i : best), 0);
  const lane = (x: number) => prof.lanes.reduce((best, l, i) => (Math.abs(x - l) < Math.abs(x - prof.lanes[best]) ? i : best), 0);
  const index = (g: number) => {
    const i = Math.round((g - prof.from) / prof.step);
    return i < 0 || i >= n ? -1 : i;
  };
  // Lanes once per point.
  const lanesOf = (pts: Float32Array) => {
    const out = new Uint8Array(pts.length / 3);
    for (let k = 0; k < out.length; k++) out[k] = lane(pts[k * 3]);
    return out;
  };
  const seated = lanesOf(body.points);
  const frames = body.sweep.map((f) => ({ ...f, lanes: lanesOf(f.points), ease: 1 - Math.exp(-body.liftRate * f.at) }));
  const count = (pts: Float32Array, lanes: Uint8Array, t: number, raise: number) => {
    let inside = 0;
    for (let k = 0; k < lanes.length; k++) {
      const i = index(pts[k * 3 + 1] + t);
      if (i >= 0 && solid(prof.slabs[lanes[k]][i], pts[k * 3 + 2] + raise)) inside++;
    }
    return inside;
  };
  const [pf, py] = body.pelvis;
  const pts = body.points;

  let best: SeatFit | null = null;
  const last = prof.from + (n - 1) * prof.step;
  for (let t = prof.from - pf; pf + t <= last + 1e-9; t += 0.01) {
    // The hips must be over the seat.
    const ip = index(pf + t);
    if (ip < 0 || !Number.isFinite(seatTop(prof.slabs[centre][ip], prof.height))) continue;
    // Raise the body until the skin under the hips and thighs rests on the seat.
    let lift = -Infinity;
    for (let k = 0; k < seated.length; k++) {
      const y = pts[k * 3 + 2] + body.legLift;
      if (y < py + body.legLift - CONTACT) continue;
      const i = index(pts[k * 3 + 1] + t);
      if (i < 0) continue;
      const h = seatTop(prof.slabs[seated[k]][i], prof.height);
      if (Number.isFinite(h)) lift = Math.max(lift, h - y);
    }
    if (!Number.isFinite(lift)) continue;
    lift = Math.min(MAX_LIFT, Math.max(MIN_LIFT, lift));
    const inside = count(pts, seated, t, body.legLift + lift);
    let sweep = 0;
    if (inside === 0) for (const f of frames) sweep = Math.max(sweep, count(f.points, f.lanes, t, (body.legLift + lift) * f.ease));
    // Clean seated first, then least brushing while sitting down; the scan
    // runs from deep to shallow, so the first good enough fit is the deepest.
    if (!best || inside < best.inside || (inside === 0 && best.inside === 0 && sweep < best.sweep)) best = { t, lift, inside, sweep };
    if (best.inside === 0 && best.sweep <= graze * seated.length) break;
  }
  return best;
}

// Samples the furniture around `seat` (on the floor), along `forward`: rays
// down find the tops, rays up the undersides, and each column becomes solid
// layers. Works in chunks (it yields between lanes) so frames keep drawing.
export async function seatProfile(root: THREE.Object3D, seat: THREE.Vector3, forward: THREE.Vector3): Promise<SeatProfile | null> {
  const u = forward.clone().setY(0).normalize();
  const side = new THREE.Vector3(u.z, 0, -u.x);

  // Only meshes near the seat and off the floor (floors and rugs are not seats).
  const r = Math.max(Math.abs(FROM), FROM + (SAMPLES - 1) * STEP) + 0.5;
  const reach = new THREE.Box3(seat.clone().add(new THREE.Vector3(-r, -0.1, -r)), seat.clone().add(new THREE.Vector3(r, 50, r)));
  const meshes: { mesh: THREE.Object3D; box: THREE.Box3 }[] = [];
  let ceiling = 0;
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry) return;
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    const box = m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld);
    if (box.max.y > 0.08 && box.intersectsBox(reach)) {
      meshes.push({ mesh: m, box });
      ceiling = Math.max(ceiling, box.max.y);
    }
  });
  if (!meshes.length) return null;
  const startY = Math.min(ceiling, 12) + 0.1;

  const ray = new THREE.Raycaster();
  const down = new THREE.Vector3(0, -1, 0);
  const up = new THREE.Vector3(0, 1, 0);
  const p = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  const facing = (h: THREE.Intersection) => (h.face ? nrm.copy(h.face.normal).transformDirection(h.object.matrixWorld).y : 0);
  const slabs = LANES.map(() => [] as number[][]);
  let since = performance.now();
  for (let l = 0; l < LANES.length; l++) {
    for (let i = 0; i < SAMPLES; i++) {
      if (performance.now() - since > 6) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        since = performance.now();
      }
      p.copy(seat).addScaledVector(u, FROM + i * STEP).addScaledVector(side, LANES[l]);
      // Only the meshes over this spot.
      const here = meshes.filter((m) => p.x >= m.box.min.x - 0.01 && p.x <= m.box.max.x + 0.01 && p.z >= m.box.min.z - 0.01 && p.z <= m.box.max.z + 0.01).map((m) => m.mesh);
      const col: number[] = [];
      slabs[l].push(col);
      if (!here.length) continue;
      // Tops and undersides of each mesh on its own: where two meshes overlap,
      // the boundary between them is not open space.
      const events = new Map<THREE.Object3D, [number, 1 | -1][]>();
      const add = (h: THREE.Intersection, kind: 1 | -1) => {
        let e = events.get(h.object);
        if (!e) events.set(h.object, (e = []));
        e.push([h.point.y, kind]);
      };
      ray.set(p.setY(startY), down);
      ray.far = startY;
      for (const h of ray.intersectObjects(here, false)) if (h.point.y > 0.06 && facing(h) > 0.05) add(h, 1);
      ray.set(p.setY(0.005), up);
      ray.far = startY;
      for (const h of ray.intersectObjects(here, false)) if (h.point.y > 0.06 && facing(h) < -0.05) add(h, -1);
      const layers: [number, number][] = [];
      for (const e of events.values()) {
        e.sort((a, b) => a[0] - b[0]);
        // Upward from the floor: an underside starts a layer, a top ends one. A
        // top with no underside below it is solid down to the last boundary.
        let start = 0;
        let inside = false;
        let boundary = 0;
        for (const [y, kind] of e) {
          if (kind === -1) {
            if (!inside) start = y;
            inside = true;
          } else {
            layers.push([inside ? start : boundary, y]);
            inside = false;
            boundary = y;
          }
        }
        if (inside) layers.push([start, Infinity]);
      }
      // Merge layers that overlap or touch.
      layers.sort((a, b) => a[0] - b[0]);
      for (const [b, t] of layers) {
        if (col.length && b <= col[col.length - 1] + 0.005) col[col.length - 1] = Math.max(col[col.length - 1], t);
        else col.push(b, t);
      }
    }
  }

  // The seat height: the lowest sitting-height top with room above it, at the
  // seat mark or the nearest column to it.
  const c = LANES.indexOf(0);
  const at0 = Math.round(-FROM / STEP);
  const seatAt = (col: number[]) => {
    for (let k = 1; k < col.length; k += 2) {
      const top = col[k];
      const above = k + 1 < col.length ? col[k + 1] : Infinity;
      if (top >= 0.2 && top <= 0.95 && above - top >= 0.3) return top;
    }
    return NaN;
  };
  let height = NaN;
  for (let d = 0; d <= 15 && !Number.isFinite(height); d++) {
    for (const i of [at0 - d, at0 + d]) {
      const h = i >= 0 && i < SAMPLES ? seatAt(slabs[c][i]) : NaN;
      if (Number.isFinite(h)) {
        height = h;
        break;
      }
    }
  }
  if (!Number.isFinite(height)) return null;
  return { from: FROM, step: STEP, lanes: LANES, slabs, height };
}
