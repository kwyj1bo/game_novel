import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { fitSeat, seatProfile, type SeatedBody } from "../../src/engine/world/seating";

// Sitting on furniture of real shapes: the body ends up on the seat, never in it.

// A box of furniture: x and z ranges on the floor, y from bottom to top.
function box(root: THREE.Object3D, x: [number, number], z: [number, number], y: [number, number]): void {
  const m = new THREE.Mesh(new THREE.BoxGeometry(x[1] - x[0], y[1] - y[0], z[1] - z[0]), new THREE.MeshBasicMaterial());
  m.position.set((x[0] + x[1]) / 2, (y[0] + y[1]) / 2, (z[0] + z[1]) / 2);
  root.add(m);
}

// A seated body like the clip's: hips 0.26 m behind the feet and 0.5 m up,
// thighs forward to the knees, shins hanging to the floor. While sitting down
// it first stands over its feet, then lowers itself back.
function body(): SeatedBody {
  const pts: number[] = [];
  const add = (x: number, z: number, y: number) => pts.push(x, z, y);
  for (const x of [-0.18, -0.1, 0.1, 0.18]) {
    for (let z = -0.36; z <= 0.1; z += 0.02) for (const y of [0.4, 0.5, 0.58]) add(x, z, y); // buttocks and thighs
    for (let y = 0.02; y <= 0.44; y += 0.03) for (const z of [-0.02, 0.04, 0.1]) add(x, z, y); // shins
  }
  const standing: number[] = [];
  for (const x of [-0.12, 0.12]) for (let y = 0.02; y <= 0.9; y += 0.03) for (const z of [-0.06, 0, 0.06]) standing.push(x, z, y);
  return { pelvis: [-0.26, 0.5], points: new Float32Array(pts), sweep: [{ at: 0, points: new Float32Array(standing) }], legLift: 0, liftRate: 6 };
}

// Skin of the body (seated) inside any box, once placed at t with lift.
function insideBoxes(root: THREE.Object3D, b: SeatedBody, t: number, lift: number): number {
  const boxes = root.children.map((m) => new THREE.Box3().setFromObject(m).expandByScalar(-0.021));
  let n = 0;
  for (let k = 0; k < b.points.length / 3; k++) {
    const p = new THREE.Vector3(b.points[k * 3], b.points[k * 3 + 2] + lift, b.points[k * 3 + 1] + t);
    if (boxes.some((bx) => bx.containsPoint(p))) n++;
  }
  return n;
}

const SEAT = new THREE.Vector3(0, 0, 0);
const FORWARD = new THREE.Vector3(0, 0, 1);

describe("seat fitting", () => {
  it("sits on a high, deep bench with the knees past its front edge", async () => {
    const room = new THREE.Group();
    box(room, [-1.4, 1.4], [-0.27, 0.27], [0.43, 0.53]); // the plank
    box(room, [-1.3, -1.1], [-0.2, 0.2], [0, 0.43]); // its feet, at the ends
    box(room, [1.1, 1.3], [-0.2, 0.2], [0, 0.43]);
    const prof = (await seatProfile(room, SEAT, FORWARD))!;
    expect(prof.height).toBeCloseTo(0.53, 2);
    const b = body();
    // The old way, the body's origin on the seat's centre, puts the legs in the plank.
    expect(insideBoxes(room, b, 0, 0)).toBeGreaterThan(50);
    const fit = fitSeat(b, prof)!;
    expect(fit.inside).toBe(0);
    expect(insideBoxes(room, b, fit.t, fit.lift)).toBe(0);
    // Raised onto the plank (it is higher than the clip's chair) ...
    expect(fit.lift).toBeGreaterThan(0.1);
    // ... with the hips well on it, not perched on the edge.
    expect(b.pelvis[0] + fit.t).toBeLessThan(0.27 - 0.1);
    expect(b.pelvis[0] + fit.t).toBeGreaterThan(-0.27);
  });

  it("takes the stool under a table's edge as the seat, not the table top", async () => {
    const room = new THREE.Group();
    box(room, [-0.24, 0.24], [-0.24, 0.24], [0, 0.45]); // the stool
    box(room, [-1, 1], [-1.2, -0.1], [0.72, 0.78]); // a table top just behind it
    const prof = (await seatProfile(room, SEAT, FORWARD))!;
    expect(prof.height).toBeCloseTo(0.45, 2);
  });

  it("keeps the hips out of a chair's back", async () => {
    const room = new THREE.Group();
    box(room, [-0.25, 0.25], [-0.22, 0.25], [0.4, 0.45]); // the seat
    box(room, [-0.25, 0.25], [-0.25, -0.2], [0, 1.0]); // the back, solid to the floor
    const prof = (await seatProfile(room, SEAT, FORWARD))!;
    const b = body();
    const fit = fitSeat(b, prof)!;
    expect(fit.inside).toBe(0);
    expect(insideBoxes(room, b, fit.t, fit.lift)).toBe(0);
  });

  it("finds no seat on something too tall to sit on", async () => {
    const room = new THREE.Group();
    box(room, [-0.5, 0.5], [-0.5, 0.5], [0, 1.06]); // a tall crate
    expect(await seatProfile(room, SEAT, FORWARD)).toBeNull();
  });

  it("sees a wall taller than any ray start: nobody sits into it", async () => {
    const room = new THREE.Group();
    box(room, [-0.25, 0.25], [-0.25, 0.25], [0, 0.45]); // a stool against ...
    box(room, [-2, 2], [-0.6, -0.25], [0, 3.2]); // ... a wall behind it
    const prof = (await seatProfile(room, SEAT, FORWARD))!;
    const behind = prof.slabs[prof.lanes.indexOf(0)][Math.round((-0.4 - prof.from) / prof.step)];
    expect(behind).toEqual([0, expect.closeTo(3.2, 2)]);
    const b = body();
    const fit = fitSeat(b, prof)!;
    expect(fit.inside).toBe(0);
    expect(insideBoxes(room, b, fit.t, fit.lift)).toBe(0);
  });

  it("treats two overlapping meshes as one solid, with no gap where they meet", async () => {
    const room = new THREE.Group();
    box(room, [-0.25, 0.25], [-0.25, 0.25], [0, 0.45]); // a stool ...
    box(room, [-0.5, 0.5], [0.4, 0.8], [0.4, 0.5]); // ... facing a shelf made of two
    box(room, [-0.5, 0.5], [0.4, 0.8], [0.42, 0.6]); // overlapping boards
    const prof = (await seatProfile(room, SEAT, FORWARD))!;
    const shelf = prof.slabs[prof.lanes.indexOf(0)][Math.round((0.6 - prof.from) / prof.step)];
    expect(shelf).toEqual([expect.closeTo(0.4, 2), expect.closeTo(0.6, 2)]);
  });

  it("does not sit where the legs cannot hang clear", async () => {
    // A solid block as deep as the thighs are long, with a wall right in
    // front: every spot on it leaves the shins inside something.
    const room = new THREE.Group();
    box(room, [-0.5, 0.5], [-0.3, 0.3], [0, 0.5]);
    box(room, [-0.5, 0.5], [0.3, 0.5], [0, 1.5]);
    const fit = fitSeat(body(), (await seatProfile(room, SEAT, FORWARD))!);
    expect(fit?.inside ?? 1).toBeGreaterThan(0);
  });
});
