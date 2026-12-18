// Walking paths around furniture. A place gives the floor footprints of its
// pieces; this plans a path on a coarse grid of the floor (A*), then cuts it
// down to the few corners a person would actually turn at. Pure and
// deterministic: the same room and endpoints always give the same path.

export type XZ = [number, number];

// A footprint on the floor, in world metres: a box turned by `yaw` about its
// centre (pieces stand at angles), or axis-aligned when yaw is 0.
export interface Footprint {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  yaw?: number;
}

// The box in its own frame: centre, half sizes, and the turn to undo.
function frame(o: Footprint): { cx: number; cz: number; hx: number; hz: number; c: number; s: number } {
  const yaw = o.yaw ?? 0;
  return { cx: (o.minX + o.maxX) / 2, cz: (o.minZ + o.maxZ) / 2, hx: (o.maxX - o.minX) / 2, hz: (o.maxZ - o.minZ) / 2, c: Math.cos(yaw), s: Math.sin(yaw) };
}

// A world point in the box's own (unturned) frame. Inverse of a yaw turn
// about +y: x' = c*dx - s*dz, z' = s*dx + c*dz.
function local(p: XZ, f: ReturnType<typeof frame>): XZ {
  const dx = p[0] - f.cx;
  const dz = p[1] - f.cz;
  return [f.cx + f.c * dx - f.s * dz, f.cz + f.s * dx + f.c * dz];
}

export interface PathOptions {
  // Half a body's width: how far a walker keeps from a footprint.
  radius?: number;
  // Grid cell size in metres.
  cell?: number;
  // The floor a walker may use (a room's inside). Endpoints outside it, such
  // as the offstage mark beyond the door, join it at the nearest point.
  area?: Footprint;
}

const RADIUS = 0.3;
const CELL = 0.2;
// Safety limit for huge exteriors: beyond this many cells, walk straight.
const MAX_CELLS = 250_000;

// Returns the points to walk through after `from`, ending with `to`.
// With nothing in the way the answer is just [to].
export function findPath(from: XZ, to: XZ, obstacles: Footprint[], opts: PathOptions = {}): XZ[] {
  const radius = opts.radius ?? RADIUS;
  const cell = opts.cell ?? CELL;
  const grown = obstacles.map((o) => ({ minX: o.minX - radius, minZ: o.minZ - radius, maxX: o.maxX + radius, maxZ: o.maxZ + radius, yaw: o.yaw }));
  if (!grown.length || clear(from, to, grown)) return [to];

  // The grid covers both endpoints and every footprint, with a margin to walk round.
  const reach = grown.map((o) => {
    const f = frame(o);
    return Math.hypot(f.hx, f.hz);
  });
  const xs = [from[0], to[0], ...grown.flatMap((o, i) => [(o.minX + o.maxX) / 2 - reach[i], (o.minX + o.maxX) / 2 + reach[i]])];
  const zs = [from[1], to[1], ...grown.flatMap((o, i) => [(o.minZ + o.maxZ) / 2 - reach[i], (o.minZ + o.maxZ) / 2 + reach[i]])];
  const x0 = Math.min(...xs) - 1;
  const z0 = Math.min(...zs) - 1;
  const nx = Math.ceil((Math.max(...xs) + 1 - x0) / cell) + 1;
  const nz = Math.ceil((Math.max(...zs) + 1 - z0) / cell) + 1;
  if (nx * nz > MAX_CELLS) return [to];

  const area = opts.area;
  const outside = (x: number, z: number) => !!area && (x < area.minX + radius || x > area.maxX - radius || z < area.minZ + radius || z > area.maxZ - radius);
  const blocked = new Uint8Array(nx * nz);
  for (let k = 0; k < nz; k++)
    for (let i = 0; i < nx; i++) {
      const x = x0 + i * cell;
      const z = z0 + k * cell;
      if (outside(x, z) || inside(x, z, grown)) blocked[k * nx + i] = 1;
    }
  const index = (p: XZ) => Math.round((p[1] - z0) / cell) * nx + Math.round((p[0] - x0) / cell);
  const point = (n: number): XZ => [x0 + (n % nx) * cell, z0 + Math.floor(n / nx) * cell];

  // A walker who starts in a footprint (getting up from a chair) first steps
  // out to the nearest free cell; one whose goal is in a footprint (sitting
  // down) walks to the nearest free cell and steps in from there.
  const start = nearestFree(index(from), blocked, nx, nz);
  const goal = nearestFree(index(to), blocked, nx, nz);
  if (start < 0 || goal < 0) return [to];
  const cells = astar(start, goal, blocked, nx, nz);
  if (!cells) return [to];

  // Keep only the corners: from each point, jump to the furthest one in clear view.
  const pts: XZ[] = cells.map(point);
  const out: XZ[] = [];
  let at: XZ = blocked[index(from)] ? pts[0] : from;
  if (blocked[index(from)]) out.push(pts[0]);
  let i = 0;
  while (i < pts.length - 1) {
    let j = pts.length - 1;
    while (j > i + 1 && !clear(at, pts[j], grown)) j--;
    out.push(pts[j]);
    at = pts[j];
    i = j;
  }
  // The last grid point is close to the goal: replace it with the goal itself
  // when the goal is in clear view, otherwise step in from it.
  if (out.length && clear(out.length > 1 ? out[out.length - 2] : from, to, grown)) out.pop();
  out.push(to);
  return dedupe(out);
}

// True when (x, z) is inside any footprint.
export function inside(x: number, z: number, obs: Footprint[]): boolean {
  for (const o of obs) {
    const [lx, lz] = local([x, z], frame(o));
    if (lx > o.minX && lx < o.maxX && lz > o.minZ && lz < o.maxZ) return true;
  }
  return false;
}

// True when the straight line a-b crosses no footprint.
export function clear(a: XZ, b: XZ, obs: Footprint[]): boolean {
  for (const o of obs) if (segmentHitsBox(a, b, o)) return false;
  return true;
}

// Slab test of a segment against a box (open interior), in the box's own frame.
function segmentHitsBox(wa: XZ, wb: XZ, o: Footprint): boolean {
  const f = frame(o);
  const a = o.yaw ? local(wa, f) : wa;
  const b = o.yaw ? local(wb, f) : wb;
  let t0 = 0;
  let t1 = 1;
  const d = [b[0] - a[0], b[1] - a[1]];
  const lo = [o.minX, o.minZ];
  const hi = [o.maxX, o.maxZ];
  for (let k = 0; k < 2; k++) {
    if (Math.abs(d[k]) < 1e-9) {
      if (a[k] <= lo[k] || a[k] >= hi[k]) return false;
      continue;
    }
    let ta = (lo[k] - a[k]) / d[k];
    let tb = (hi[k] - a[k]) / d[k];
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    if (t0 >= t1) return false;
  }
  return true;
}

function nearestFree(start: number, blocked: Uint8Array, nx: number, nz: number): number {
  if (start < 0 || start >= blocked.length) return -1;
  if (!blocked[start]) return start;
  const seen = new Uint8Array(blocked.length);
  const queue = [start];
  seen[start] = 1;
  for (let q = 0; q < queue.length; q++) {
    const n = queue[q];
    for (const m of neighbours(n, nx, nz, false)) {
      if (seen[m]) continue;
      if (!blocked[m]) return m;
      seen[m] = 1;
      queue.push(m);
    }
  }
  return -1;
}

function* neighbours(n: number, nx: number, nz: number, diagonal: boolean): Generator<number> {
  const i = n % nx;
  const k = Math.floor(n / nx);
  for (let dk = -1; dk <= 1; dk++)
    for (let di = -1; di <= 1; di++) {
      if (!di && !dk) continue;
      if (!diagonal && di && dk) continue;
      const a = i + di;
      const b = k + dk;
      if (a >= 0 && a < nx && b >= 0 && b < nz) yield b * nx + a;
    }
}

// A* over free cells with diagonal steps (no corner cutting).
function astar(start: number, goal: number, blocked: Uint8Array, nx: number, nz: number): number[] | null {
  const n = blocked.length;
  const g = new Float64Array(n).fill(Infinity);
  const from = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const gx = goal % nx;
  const gz = Math.floor(goal / nx);
  const h = (c: number) => {
    const dx = Math.abs((c % nx) - gx);
    const dz = Math.abs(Math.floor(c / nx) - gz);
    return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
  };
  const heap = new MinHeap();
  g[start] = 0;
  heap.push(start, h(start));
  while (heap.size) {
    const c = heap.pop();
    if (c === goal) {
      const path = [c];
      for (let p = from[c]; p >= 0; p = from[p]) path.push(p);
      return path.reverse();
    }
    if (closed[c]) continue;
    closed[c] = 1;
    const ci = c % nx;
    const ck = Math.floor(c / nx);
    for (const m of neighbours(c, nx, nz, true)) {
      if (blocked[m] || closed[m]) continue;
      const mi = m % nx;
      const mk = Math.floor(m / nx);
      const diag = mi !== ci && mk !== ck;
      if (diag && (blocked[ck * nx + mi] || blocked[mk * nx + ci])) continue;
      const cost = g[c] + (diag ? Math.SQRT2 : 1);
      if (cost < g[m]) {
        g[m] = cost;
        from[m] = c;
        heap.push(m, cost + h(m));
      }
    }
  }
  return null;
}

function dedupe(pts: XZ[]): XZ[] {
  const out: XZ[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.05) out.push(p);
  }
  return out;
}

class MinHeap {
  private items: number[] = [];
  private keys: number[] = [];
  get size(): number {
    return this.items.length;
  }
  push(item: number, key: number): void {
    this.items.push(item);
    this.keys.push(key);
    let i = this.items.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= this.keys[i]) break;
      this.swap(i, p);
      i = p;
    }
  }
  pop(): number {
    const top = this.items[0];
    const lastItem = this.items.pop()!;
    const lastKey = this.keys.pop()!;
    if (this.items.length) {
      this.items[0] = lastItem;
      this.keys[0] = lastKey;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < this.items.length && this.keys[l] < this.keys[m]) m = l;
        if (r < this.items.length && this.keys[r] < this.keys[m]) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number): void {
    [this.items[a], this.items[b]] = [this.items[b], this.items[a]];
    [this.keys[a], this.keys[b]] = [this.keys[b], this.keys[a]];
  }
}

export interface SpotOptions {
  // Other people's standing points: keep `space` metres from each.
  others?: XZ[];
  space?: number;
  // Half a body's width: how far to keep from furniture.
  radius?: number;
  area?: Footprint;
  // Stand this far from a person being approached (conversation distance),
  // on the side of `from` if possible.
  facing?: { at: XZ; distance: number; from: XZ };
}

// The nearest point to `want` where a person can stand: out of furniture,
// inside the room, and at least `space` from everyone else. With `facing`,
// the point is on the circle at conversation distance around that person,
// nearest the approach direction. Returns `want` when nothing better exists.
export function freeSpot(want: XZ, obstacles: Footprint[], opts: SpotOptions = {}): XZ {
  const radius = opts.radius ?? RADIUS;
  const space = opts.space ?? 1.0;
  const others = opts.others ?? [];
  const area = opts.area;
  const grown = obstacles.map((o) => ({ minX: o.minX - radius, minZ: o.minZ - radius, maxX: o.maxX + radius, maxZ: o.maxZ + radius, yaw: o.yaw }));
  const clear = (p: XZ) =>
    !inside(p[0], p[1], grown) &&
    (!area || (p[0] > area.minX + radius && p[0] < area.maxX - radius && p[1] > area.minZ + radius && p[1] < area.maxZ - radius));
  const room = (p: XZ) => Math.min(Infinity, ...others.map((o) => Math.hypot(p[0] - o[0], p[1] - o[1])));
  // When no spot has full personal space: the clear spot with the most room.
  let fallback: XZ | null = null;
  let fallbackRoom = -1;
  const ok = (p: XZ) => {
    if (!clear(p)) return false;
    const r = room(p);
    if (r >= space - 1e-6) return true;
    if (r > fallbackRoom) [fallback, fallbackRoom] = [p, r];
    return false;
  };
  if (opts.facing) {
    const { at, distance, from } = opts.facing;
    const base = Math.atan2(from[0] - at[0], from[1] - at[1]);
    // Around the person, starting from the side the walker comes from.
    for (let k = 0; k <= 24; k++) {
      const a = base + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 12);
      for (const d of [distance, distance + 0.25, distance + 0.5]) {
        const p: XZ = [at[0] + Math.sin(a) * d, at[1] + Math.cos(a) * d];
        if (ok(p)) return p;
      }
    }
    return fallback ?? want;
  }
  if (ok(want)) return want;
  // Rings around the wanted point, nearest first.
  for (let r = 0.15; r <= 3.0; r += 0.15)
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const p: XZ = [want[0] + Math.sin(a) * r, want[1] + Math.cos(a) * r];
      if (ok(p)) return p;
    }
  return fallback ?? want;
}
