import { describe, expect, it } from "vitest";
import { clear, findPath, freeSpot, inside, type Footprint, type XZ } from "../../src/engine/world/navigate";

// Walking around furniture: a path never crosses a footprint, except to step
// off a seat at the start or onto one at the end.
const table: Footprint = { minX: -0.6, minZ: -0.4, maxX: 0.6, maxZ: 0.4 };
const room: Footprint = { minX: -3, minZ: -2.5, maxX: 3, maxZ: 2.5 };

function crossings(from: XZ, path: XZ[], obs: Footprint[]): number {
  const pts = [from, ...path];
  let n = 0;
  for (let i = 0; i < pts.length - 1; i++) if (!clear(pts[i], pts[i + 1], obs)) n++;
  return n;
}

describe("findPath", () => {
  it("walks straight when nothing is in the way", () => {
    expect(findPath([-2, 1.5], [2, 1.5], [table])).toEqual([[2, 1.5]]);
  });

  it("goes around a table instead of through it", () => {
    const path = findPath([-2, 0], [2, 0], [table], { area: room });
    expect(path.length).toBeGreaterThan(1);
    expect(path[path.length - 1]).toEqual([2, 0]);
    expect(crossings([-2, 0], path, [table])).toBe(0);
    // A short detour, not a lap of the room.
    let len = 0;
    let at: XZ = [-2, 0];
    for (const p of path) {
      len += Math.hypot(p[0] - at[0], p[1] - at[1]);
      at = p;
    }
    expect(len).toBeLessThan(5.5);
  });

  it("keeps a body's width from the furniture", () => {
    const path = findPath([-2, 0], [2, 0], [table], { area: room, radius: 0.3 });
    for (const [x, z] of path.slice(0, -1)) {
      const inside = x > table.minX - 0.29 && x < table.maxX + 0.29 && z > table.minZ - 0.29 && z < table.maxZ + 0.29;
      expect(inside).toBe(false);
    }
  });

  it("stays inside the room: no shortcut behind a table against the wall", () => {
    const wallTable: Footprint = { minX: -0.6, minZ: -2.5, maxX: 0.6, maxZ: -1.2 };
    const path = findPath([-2, -2], [2, -2], [wallTable], { area: room });
    expect(crossings([-2, -2], path, [wallTable])).toBe(0);
    for (const [, z] of path) expect(z).toBeGreaterThanOrEqual(room.minZ);
  });

  it("steps out of a seat and into another one", () => {
    const chair: Footprint = { minX: -2.2, minZ: -0.2, maxX: -1.8, maxZ: 0.2 };
    const chair2: Footprint = { minX: 1.8, minZ: -0.2, maxX: 2.2, maxZ: 0.2 };
    const obs = [table, chair, chair2];
    const path = findPath([-2, 0], [2, 0], obs, { area: room });
    expect(path[path.length - 1]).toEqual([2, 0]);
    // Only the first step (off the chair) and the last (onto the other) touch a footprint.
    expect(crossings([-2, 0], path, [table])).toBe(0);
  });

  it("joins the room from offstage through the nearest point (the door)", () => {
    const path = findPath([4.5, 0], [-2, 0], [table], { area: room });
    expect(path[path.length - 1]).toEqual([-2, 0]);
    expect(crossings([4.5, 0], path, [table])).toBe(0);
  });

  it("uses the turned shape of an angled piece, not the box around it", () => {
    // A long, narrow table turned 45 degrees: its axis-aligned box would cover the centre of the room.
    const angled: Footprint = { minX: 0.2, minZ: -0.3, maxX: 2.2, maxZ: 0.3, yaw: Math.PI / 4 };
    // Points beside the table, inside its axis-aligned box but off the table.
    expect(inside(1.9, 0.9, [angled])).toBe(false);
    expect(inside(1.2, 0, [angled])).toBe(true);
    expect(clear([0.4, 1.2], [1.8, 1.4], [angled])).toBe(true);
    const path = findPath([0, 1.2], [2.4, -1.2], [angled], { area: room });
    expect(crossings([0, 1.2], path, [angled])).toBe(0);
  });

  it("is deterministic", () => {
    const a = findPath([-2, 0.1], [2, -0.1], [table], { area: room });
    const b = findPath([-2, 0.1], [2, -0.1], [table], { area: room });
    expect(a).toEqual(b);
  });

  it("falls back to a straight walk when no way round exists", () => {
    const wall: Footprint = { minX: -0.2, minZ: -2.5, maxX: 0.2, maxZ: 2.5 };
    expect(findPath([-2, 0], [2, 0], [wall], { area: room })).toEqual([[2, 0]]);
  });
});

describe("freeSpot", () => {
  const table: Footprint = { minX: -0.5, minZ: -0.5, maxX: 0.5, maxZ: 0.5 };
  const room: Footprint = { minX: -4, minZ: -4, maxX: 4, maxZ: 4 };

  it("keeps a free point as it is", () => {
    expect(freeSpot([2, 2], [table], { area: room })).toEqual([2, 2]);
  });

  it("moves a point out of the furniture", () => {
    const p = freeSpot([0, 0], [table], { area: room });
    expect(inside(p[0], p[1], [table])).toBe(false);
    expect(Math.hypot(p[0], p[1])).toBeLessThan(1.2);
  });

  it("keeps personal space from people already standing", () => {
    const p = freeSpot([2, 2], [], { area: room, others: [[2.2, 2]], space: 1 });
    expect(Math.hypot(p[0] - 2.2, p[1] - 2)).toBeGreaterThanOrEqual(1 - 1e-6);
  });

  it("stops at conversation distance, on the side the walker comes from", () => {
    const p = freeSpot([0, 3], [], { area: room, facing: { at: [0, 3], distance: 1.1, from: [0, -3] } });
    expect(Math.hypot(p[0], p[1] - 3)).toBeCloseTo(1.1, 5);
    expect(p[1]).toBeLessThan(3);
  });
  it("in a crowded room, takes the clear spot with the most room rather than an occupied one", () => {
    const tight = { minX: 0, minZ: 0, maxX: 1.6, maxZ: 1.6 };
    const p = freeSpot([0.8, 0.8], [], { area: tight, others: [[0.8, 0.8]], space: 3 });
    expect(Math.hypot(p[0] - 0.8, p[1] - 0.8)).toBeGreaterThan(0.3);
  });
});
