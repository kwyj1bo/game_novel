import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { z } from "zod";
import { kitModel, loadRegistry, type RegistryAsset } from "../assets/registry";
import { rng } from "../core/math";
import type { LocationDef, LocationInstance } from "./Location";
import type { Footprint } from "./navigate";

// V4 places: composed from the asset kit (floors, modular walls, doors,
// windows, furniture, nature) with named anchors actors and objects use,
// and a lighting preset. The studio's environment designer writes a PlaceSpec;
// this turns it into a location the engine plays. Deterministic: the same
// spec always builds the same place.

export const LIGHTING = ["warm_interior", "candlelit", "daylight", "overcast", "dusk", "moonlit", "modern_indoor"] as const;
export type Lighting = (typeof LIGHTING)[number];

const XZ = z.tuple([z.number(), z.number()]);
export const PlaceSchema = z
  .object({
    title: z.string(),
    kind: z.enum(["interior", "exterior"]),
    size: XZ,
    lighting: z.enum(LIGHTING),
    floor: z.string().optional(), // floor tile asset (interiors, paved exteriors)
    wall: z.string().optional(), // plain wall segment
    wallWindow: z.string().optional(),
    wallDoor: z.string().optional(),
    door: z.string().optional(), // door leaf asset
    // Which wall the entrance is on; windows go on the back wall.
    entrance: z.enum(["left", "right", "back"]).default("right"),
    windows: z.number().int().min(0).max(6).default(2),
    ground: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), // exterior ground colour
    backdrop: z.enum(["none", "village", "forest", "fields"]).default("none"),
    pieces: z
      .array(
        z
          .object({
            asset: z.string(),
            at: XZ,
            yaw: z.number().default(0),
            y: z.number().default(0),
            size: z.number().positive().optional(), // longest side override
            // Names an anchor in front of the piece ("table" -> mark "at_table").
            name: z.string().optional(),
            // Seats: the mark "seat_<name>" is on the piece itself.
            seat: z.boolean().optional(),
          })
          .strict(),
      )
      .default([]),
    anchors: z.record(z.string(), z.object({ at: XZ, yaw: z.number().optional() }).strict()).default({}),
    seed: z.number().int().default(1),
  })
  .strict();
export type PlaceSpec = z.infer<typeof PlaceSchema>;

interface LightPreset {
  sky: string;
  ground: string;
  hemi: number;
  key: string;
  keyI: number;
  keyPos: [number, number, number];
  bg: string;
  fog: string;
  fogD: number;
  env: number;
  envKind: "sky" | "interior";
  local: string; // colour of practical lights (candles, lanterns)
  localI: number;
  music: string;
}
const PRESETS: Record<Lighting, LightPreset> = {
  warm_interior: { sky: "#ffe9cc", ground: "#4a3424", hemi: 0.75, key: "#ffd6a0", keyI: 2.4, keyPos: [-3, 6, -2], bg: "#1c140e", fog: "#21170f", fogD: 0.018, env: 0.45, envKind: "interior", local: "#ffb067", localI: 2.2, music: "mystery" },
  candlelit: { sky: "#6a5a7a", ground: "#20160e", hemi: 0.32, key: "#9fb0e0", keyI: 0.55, keyPos: [-3, 6, -2], bg: "#0a0806", fog: "#0e0a07", fogD: 0.03, env: 0.18, envKind: "interior", local: "#ff9a4a", localI: 3.2, music: "dread" },
  daylight: { sky: "#cfe4ff", ground: "#6d5c3e", hemi: 0.95, key: "#fff1d8", keyI: 3.0, keyPos: [6, 12, 5], bg: "#a8cbe8", fog: "#bcd3e6", fogD: 0.012, env: 0.85, envKind: "sky", local: "#ffcf8a", localI: 0, music: "mystery" },
  overcast: { sky: "#d6dde4", ground: "#5c5a52", hemi: 1.05, key: "#e8eef4", keyI: 1.0, keyPos: [4, 12, 6], bg: "#aeb8c2", fog: "#b4bec8", fogD: 0.022, env: 0.7, envKind: "sky", local: "#ffcf8a", localI: 0.6, music: "mystery" },
  dusk: { sky: "#ffbe96", ground: "#3a2a30", hemi: 0.6, key: "#ffb070", keyI: 2.2, keyPos: [-10, 5, -4], bg: "#e7a07c", fog: "#c98a74", fogD: 0.02, env: 0.5, envKind: "sky", local: "#ffb067", localI: 2.0, music: "mystery" },
  moonlit: { sky: "#5c6c9c", ground: "#141420", hemi: 0.42, key: "#aabfff", keyI: 1.0, keyPos: [-6, 10, -6], bg: "#0c1328", fog: "#111a33", fogD: 0.028, env: 0.18, envKind: "sky", local: "#ffa457", localI: 3.0, music: "dread" },
  modern_indoor: { sky: "#f3f1ec", ground: "#5a554e", hemi: 0.95, key: "#ffffff", keyI: 1.7, keyPos: [-3, 6, -2], bg: "#20201e", fog: "#2a2926", fogD: 0.012, env: 0.6, envKind: "interior", local: "#fff0d8", localI: 1.2, music: "mystery" },
};

const WALL_H = 3.12;
// The sky seen through an interior's windows, by lighting.
const WINDOW_VIEW: Record<Lighting, string> = {
  warm_interior: "#cfe0f0", candlelit: "#1a2238", daylight: "#bcd8f2", overcast: "#c9d0d8", dusk: "#f0a878", moonlit: "#1c2a4c", modern_indoor: "#d8e6f2",
};
const OPENABLE = /Chest|Cabinet/;
// Ground you walk on, not round: paths, paving, rugs.
const WALKABLE = /RockPath|Path_|Paving|Cobble|Rug|Carpet|Floor/i;
const SEG = 2;

export function placeMarks(spec: PlaceSpec): Record<string, [number, number]> {
  const [w, d] = spec.size;
  const out: Record<string, [number, number]> = {};
  for (const [k, a] of Object.entries(spec.anchors)) out[k] = a.at;
  for (const p of spec.pieces) {
    if (!p.name) continue;
    // The piece itself (for looking, pointing and framing) ...
    out[p.name] ??= p.at;
    // ... and where someone stands to use it.
    const off = (p.seat ? 0 : 0.95);
    // In front of the piece (its local +z), where someone stands to use it.
    out[p.seat ? `seat_${p.name}` : `at_${p.name}`] = [p.at[0] + Math.sin(p.yaw) * off, p.at[1] + Math.cos(p.yaw) * off];
    if (p.seat) out[`at_${p.name}`] = [p.at[0] + Math.sin(p.yaw) * 0.7, p.at[1] + Math.cos(p.yaw) * 0.7];
  }
  const entry: [number, number] = spec.kind === "exterior" ? [w * 0.42, d * 0.35] : spec.entrance === "left" ? [-w / 2 + 0.8, 0] : spec.entrance === "back" ? [0, -d / 2 + 0.8] : [w / 2 - 0.8, 0];
  out.entrance ??= entry;
  out.door ??= entry;
  out.center ??= [0, 0];
  out.offstage = spec.kind === "exterior" ? [w * 0.6, d * 0.45] : spec.entrance === "left" ? [-w / 2 - 1.5, 0] : spec.entrance === "back" ? [0, -d / 2 - 1.5] : [w / 2 + 1.5, 0];
  return out;
}

// The marks a story can use without building any 3D (for the validator).
export function placeMarkNames(spec: PlaceSpec): string[] {
  const legacy = ["auto_1", "auto_2", "auto_3", "auto_4", "auto_5", "auto_threat", "auto_entry"];
  return [...new Set([...Object.keys(placeMarks(spec)), ...legacy])];
}

export function composedLocation(id: string, raw: unknown): LocationDef {
  const spec = PlaceSchema.parse(raw);
  const [w, d] = spec.size;
  const marks2d = placeMarks(spec);
  const preset = PRESETS[spec.lighting];
  let models: Map<string, THREE.Object3D> | null = null;
  return {
    id,
    title: spec.title,
    info: {
      marks: placeMarkNames(spec),
      props: { door: ["open", "closed"], ...Object.fromEntries(spec.pieces.filter((p) => p.name && OPENABLE.test(p.asset)).map((p) => [p.name!, ["open", "closed"]])) },
      keywords: [spec.title],
    },
    async preload() {
      const reg = await loadRegistry();
      const ids = new Set<string>([...spec.pieces.map((p) => p.asset)]);
      for (const k of [spec.floor, spec.wall, spec.wallWindow, spec.wallDoor, spec.door]) if (k) ids.add(k);
      if (spec.backdrop === "village") ["village.Wall_Plaster_WoodGrid", "village.Wall_Plaster_Window_Wide_Flat", "village.Wall_UnevenBrick_Door_Flat", "village.Roof_RoundTiles_6x8", "village.Wall_UnevenBrick_Straight"].forEach((x) => ids.add(x));
      if (spec.backdrop === "forest" || spec.backdrop === "fields" || spec.backdrop === "village") ["nature.CommonTree_1", "nature.CommonTree_3", "nature.Pine_1", "nature.Pine_3", "nature.Bush_Common", "nature.Grass_Common_Short", "nature.Rock_Medium_2", "nature.Fern_1", "nature.Flower_3_Group"].forEach((x) => ids.add(x));
      const assets = [...ids].map((i) => reg.assets.find((a) => a.id === i)).filter((a): a is RegistryAsset => !!a?.kit);
      const loaded = await Promise.all(assets.map(async (a) => [a.id, await kitModel(a)] as const));
      models = new Map(loaded);
    },
    build(ctx): LocationInstance {
      const root = new THREE.Group();
      root.name = `place:${id}`;
      const get = (asset?: string) => {
        const m = asset ? models?.get(asset) : undefined;
        return m ? cloneSkinned(m) : null;
      };
      const rand = rng(spec.seed * 9973 + 17);
      const practical: THREE.Vector3[] = [];

      // Ground.
      if (spec.kind === "interior" || spec.floor) {
        const tile = spec.floor;
        const nx = Math.ceil(w / SEG), nz = Math.ceil(d / SEG);
        for (let i = 0; i < nx; i++)
          for (let k = 0; k < nz; k++) {
            const t = get(tile);
            if (!t) continue;
            root.add(place(t, [-w / 2 + SEG / 2 + i * SEG, -d / 2 + SEG / 2 + k * SEG], 0, 0));
          }
      }
      if (spec.kind === "exterior") {
        const g = new THREE.Mesh(new THREE.CircleGeometry(60, 48), new THREE.MeshStandardMaterial({ color: spec.ground ?? "#6f7a46", roughness: 1 }));
        g.rotation.x = -Math.PI / 2;
        g.position.y = spec.floor ? -0.01 : 0;
        g.receiveShadow = true;
        root.add(g);
      }

      // Walls: back, left, right; the front (camera side) stays open.
      if (spec.kind === "interior") {
        const nb = Math.round(w / SEG);
        const windowSlots = new Set<number>();
        for (let i = 0; i < Math.min(spec.windows, nb); i++) windowSlots.add(Math.round(((i + 1) * nb) / (Math.min(spec.windows, nb) + 1) - 0.5));
        for (let i = 0; i < nb; i++) {
          const isDoor = spec.entrance === "back" && i === Math.floor(nb / 2);
          const a = isDoor ? spec.wallDoor : windowSlots.has(i) ? spec.wallWindow ?? spec.wall : spec.wall;
          const m = get(a);
          if (m) root.add(place(m, [-w / 2 + SEG / 2 + i * SEG, -d / 2 - 0.2], 0, 0));
          if (windowSlots.has(i) && !isDoor) {
            practical.push(new THREE.Vector3(-w / 2 + SEG / 2 + i * SEG, 2, -d / 2 + 0.4));
            // What is seen through the window: an unlit panel behind the opening.
            const view = new THREE.Mesh(new THREE.PlaneGeometry(SEG, WALL_H), new THREE.MeshBasicMaterial({ color: WINDOW_VIEW[spec.lighting], fog: false }));
            view.position.set(-w / 2 + SEG / 2 + i * SEG, WALL_H / 2, -d / 2 - 0.55);
            root.add(view);
          }
        }
        const ns = Math.round(d / SEG);
        for (const side of [-1, 1]) {
          for (let i = 0; i < ns; i++) {
            const isDoor = ((side === -1 && spec.entrance === "left") || (side === 1 && spec.entrance === "right")) && i === Math.floor(ns / 2);
            const m = get(isDoor ? spec.wallDoor : spec.wall);
            if (m) root.add(place(m, [side * (w / 2 + 0.2), -d / 2 + SEG / 2 + i * SEG], Math.PI / 2, 0));
          }
        }
      }

      // Front wall: drawn while the camera is inside the room, hidden while the
      // camera looks in from outside, so shots from any side see walls, not void.
      const front: THREE.Object3D[] = [];
      if (spec.kind === "interior") {
        const nb = Math.round(w / SEG);
        for (let i = 0; i < nb; i++) {
          const m = get(spec.wall);
          if (!m) continue;
          const holder = place(m, [-w / 2 + SEG / 2 + i * SEG, d / 2 + 0.2], Math.PI, 0);
          holder.traverse((o) => (o.userData.cutaway = true));
          front.push(holder);
          root.add(holder);
        }
      }

      // Door leaf, hinged so open/close swings it.
      let door: THREE.Object3D | null = null;
      if (spec.kind === "interior" && spec.door) {
        const leaf = get(spec.door);
        if (leaf) {
          const hinge = new THREE.Group();
          const size = new THREE.Box3().setFromObject(leaf).getSize(new THREE.Vector3());
          place(leaf, [size.x / 2, 0], 0, 0);
          hinge.add(leaf);
          const e = marks2d.door;
          if (spec.entrance === "back") {
            hinge.position.set(-size.x / 2, 0, -d / 2 - 0.2);
          } else {
            const s = spec.entrance === "left" ? -1 : 1;
            hinge.position.set(s * (w / 2 + 0.2), 0, e[1] + size.x / 2 * s);
            hinge.rotation.y = s === 1 ? Math.PI / 2 : -Math.PI / 2;
          }
          hinge.userData.closedYaw = hinge.rotation.y;
          root.add(hinge);
          door = hinge;
        }
      }

      // Furniture and props. Named chests and cabinets can open (their lid bone turns).
      const lids = new Map<string, THREE.Object3D>();
      const obstacles: Footprint[] = [];
      // Half each named piece's depth, once its model is known: the mark in
      // front of it goes just past its edge, not a fixed distance from its centre.
      const halfDepth = new Map<string, number>();
      for (const p of spec.pieces) {
        const m = get(p.asset);
        if (!m) continue;
        if (p.size) {
          const s = new THREE.Box3().setFromObject(m).getSize(new THREE.Vector3());
          m.scale.setScalar(p.size / Math.max(0.001, s.x, s.y, s.z));
        }
        const fp = footprint(m, p.at, p.yaw, p.y);
        root.add(place(m, p.at, p.yaw, p.y));
        if (fp && !WALKABLE.test(p.asset)) obstacles.push(fp);
        if (fp && p.name && !p.seat) halfDepth.set(p.name, (fp.maxZ - fp.minZ) / 2);
        if (p.name && OPENABLE.test(p.asset)) {
          let lid: THREE.Object3D | null = null;
          m.traverse((o) => {
            if (!lid && (o as THREE.Bone).isBone && /top|lid/i.test(o.name)) lid = o;
          });
          if (lid) {
            (lid as THREE.Object3D).userData.closed = (lid as THREE.Object3D).quaternion.clone();
            (lid as THREE.Object3D).userData.piece = m;
            lids.set(p.name, lid);
          }
        }
        if (/candle|lantern|torch|chandelier/i.test(p.asset)) practical.push(new THREE.Vector3(p.at[0], p.y + 0.6, p.at[1]));
      }

      // Backdrops beyond the acting area.
      if (spec.kind === "exterior") backdrop(root, spec, get, rand);

      // Light.
      const hemi = new THREE.HemisphereLight(preset.sky, preset.ground, preset.hemi);
      root.add(hemi);
      const key = new THREE.DirectionalLight(preset.key, preset.keyI);
      key.position.set(...preset.keyPos);
      key.castShadow = true;
      key.shadow.mapSize.set(2048, 2048);
      key.shadow.bias = -0.0004;
      key.shadow.normalBias = 0.03;
      key.shadow.radius = 4;
      const span = Math.max(w, d) * 0.75 + 2;
      Object.assign(key.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 0.5, far: 60 });
      key.target.position.set(0, 0, 0);
      root.add(key, key.target);
      // Practical lights (candles, lanterns, windows): at most three, no shadows.
      if (preset.localI > 0)
        for (const p of practical.slice(0, 3)) {
          const l = new THREE.PointLight(preset.local, preset.localI, 7, 1.6);
          l.position.copy(p);
          root.add(l);
        }

      const marks: Record<string, THREE.Vector3> = {};
      for (const [k, v] of Object.entries(marks2d)) marks[k] = new THREE.Vector3(v[0], 0, v[1]);
      // Standing marks just past each piece's front edge, by its real depth.
      for (const p of spec.pieces) {
        const h = p.name ? halfDepth.get(p.name) : undefined;
        if (h === undefined || p.seat) continue;
        const off = Math.max(0.95, h + 0.45);
        marks[`at_${p.name}`] = new THREE.Vector3(p.at[0] + Math.sin(p.yaw) * off, 0, p.at[1] + Math.cos(p.yaw) * off);
      }
      // Legacy marks so v1-v3 beats still resolve.
      const r = Math.min(1.8, Math.min(w, d) * 0.2);
      [0, -28, 28, -56, 56].forEach((deg, i) => {
        const a = THREE.MathUtils.degToRad(deg);
        marks[`auto_${i + 1}`] ??= new THREE.Vector3(Math.sin(a) * r, 0, Math.cos(a) * r * 0.6);
      });
      marks.auto_threat ??= new THREE.Vector3(0, 0, -r * 1.5);
      marks.auto_entry ??= marks.entrance.clone();

      const wide = spec.kind === "interior"
        ? { pos: new THREE.Vector3(w * 0.12, 2.6, d / 2 + 2.2), look: new THREE.Vector3(0, 1.0, -d * 0.1) }
        : { pos: new THREE.Vector3(2.5, 3.0, d / 2 + 5), look: new THREE.Vector3(0, 1.1, 0) };
      const bounds = spec.kind === "interior"
        ? new THREE.Box3(new THREE.Vector3(-w / 2 + 0.25, 0.35, -d / 2 + 0.25), new THREE.Vector3(w / 2 - 0.25, WALL_H - 0.3, d / 2 + 4))
        : new THREE.Box3(new THREE.Vector3(-40, 0.35, -40), new THREE.Vector3(40, 20, 40));
      void ctx;
      return {
        root,
        marks,
        wide,
        bounds,
        background: new THREE.Color(preset.bg),
        fog: new THREE.FogExp2(preset.fog, preset.fogD),
        environmentIntensity: preset.env,
        environment: preset.envKind,
        music: preset.music,
        walk: {
          obstacles,
          area: spec.kind === "interior" ? { minX: -w / 2, minZ: -d / 2, maxX: w / 2, maxZ: d / 2 } : undefined,
        },
        update() {},
        cutaway(camera: THREE.Vector3) {
          const outside = camera.z > d / 2 + 0.05;
          for (const f of front) f.visible = !outside;
        },
        setProp(prop, state, instant) {
          const lid = lids.get(prop);
          if (lid) {
            const closed = lid.userData.closed as THREE.Quaternion;
            const open = closed.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -1.9));
            const [from, to] = [lid.quaternion.clone(), state === "open" ? open : closed];
            // Skinned bounds are cached: refresh them so the camera's occlusion rays see the moved lid.
            const refresh = () =>
              (lid.userData.piece as THREE.Object3D).traverse((o) => {
                const sm = o as THREE.SkinnedMesh;
                if (sm.isSkinnedMesh) {
                  sm.updateMatrixWorld(true);
                  sm.computeBoundingBox();
                  sm.computeBoundingSphere();
                }
              });
            if (instant) {
              lid.quaternion.copy(to);
              refresh();
            } else void ctx.timeline.tween(800, (u) => lid.quaternion.slerpQuaternions(from, to, u * u * (3 - 2 * u))).then(refresh);
            return;
          }
          if (prop !== "door" || !door) return;
          const target = (door.userData.closedYaw as number) + (state === "open" ? -1.6 : 0);
          if (instant) door.rotation.y = target;
          else {
            const from = door.rotation.y;
            void ctx.timeline.tween(700, (u) => (door!.rotation.y = from + (target - from) * u * u * (3 - 2 * u)));
          }
        },
      } as LocationInstance;
    },
  };
}

// The floor area a piece blocks once placed at `at`, turned by `yaw` (measured
// before placing, in the piece's own frame), or null for pieces nobody walks
// into: flat ones (rugs) and ones above head height (shelves, hanging lamps).
export function footprint(m: THREE.Object3D, at: [number, number], yaw: number, y: number): Footprint | null {
  m.updateWorldMatrix(true, true);
  const b = new THREE.Box3().setFromObject(m);
  if (b.isEmpty() || b.max.y - b.min.y < 0.12 || y > 1.1) return null;
  const hx = (b.max.x - b.min.x) / 2;
  const hz = (b.max.z - b.min.z) / 2;
  return { minX: at[0] - hx, minZ: at[1] - hz, maxX: at[0] + hx, maxZ: at[1] + hz, yaw };
}

// Centres a model on its footprint at [x, z], bottom at y, turned by yaw.
function place(m: THREE.Object3D, at: [number, number], yaw: number, y: number): THREE.Object3D {
  const box = new THREE.Box3().setFromObject(m);
  const c = box.getCenter(new THREE.Vector3());
  const holder = new THREE.Group();
  m.position.sub(new THREE.Vector3(c.x, box.min.y, c.z));
  holder.add(m);
  holder.position.set(at[0], y, at[1]);
  holder.rotation.y = yaw;
  return holder;
}

function backdrop(root: THREE.Group, spec: PlaceSpec, get: (a: string) => THREE.Object3D | null, rand: () => number): void {
  const [w, d] = spec.size;
  const clear = (x: number, z: number) => Math.abs(x) < w / 2 + 1.5 && Math.abs(z) < d / 2 + 1.5;
  const scatter = (assets: string[], n: number, rMin: number, rMax: number, scale: [number, number], behindOnly = false) => {
    for (let i = 0; i < n; i++) {
      const a = (behindOnly ? Math.PI * (0.55 + rand() * 0.9) : rand() * Math.PI * 2) + Math.PI / 2;
      const r = rMin + rand() * (rMax - rMin);
      const x = Math.cos(a) * r, z = -Math.abs(Math.sin(a) * r) * (behindOnly ? 1 : Math.sign(Math.sin(a)) || 1);
      if (clear(x, z)) continue;
      const m = get(assets[Math.floor(rand() * assets.length)]);
      if (!m) continue;
      m.scale.multiplyScalar(scale[0] + rand() * (scale[1] - scale[0]));
      root.add(place(m, [x, z], rand() * Math.PI * 2, 0));
    }
  };
  // Low plants near the edge of the acting area, small enough to read as grass.
  scatter(["nature.Grass_Common_Short", "nature.Fern_1", "nature.Flower_3_Group"], 26, Math.max(w, d) * 0.55, Math.max(w, d) * 1.1, [0.3, 0.5]);
  if (spec.backdrop === "forest") {
    scatter(["nature.CommonTree_1", "nature.CommonTree_3", "nature.Pine_1", "nature.Pine_3"], 38, Math.max(w, d) * 0.75, 30, [0.8, 1.2]);
    scatter(["nature.Bush_Common", "nature.Rock_Medium_2"], 12, Math.max(w, d) * 0.6, 14, [0.5, 0.9]);
  }
  if (spec.backdrop === "fields") scatter(["nature.CommonTree_1", "nature.Bush_Common"], 10, 18, 35, [0.8, 1.1]);
  if (spec.backdrop === "village") {
    // A row of house fronts behind the scene, roofs on top, trees between.
    const fronts = ["village.Wall_Plaster_WoodGrid", "village.Wall_Plaster_Window_Wide_Flat", "village.Wall_UnevenBrick_Door_Flat", "village.Wall_Plaster_WoodGrid", "village.Wall_UnevenBrick_Straight"];
    const z0 = -d / 2 - 2.5;
    let x = -w / 2 - 6;
    let k = 0;
    while (x < w / 2 + 6) {
      const segs = 3;
      for (let s = 0; s < segs; s++) for (let floor = 0; floor < 2; floor++) {
        const m = get(fronts[(k + s + floor) % fronts.length]);
        if (m) root.add(place(m, [x + s * SEG + SEG / 2, z0 - (k % 2) * 1.2], 0, floor * WALL_H));
      }
      const roof = get("village.Roof_RoundTiles_6x8");
      if (roof) root.add(place(roof, [x + 3, z0 - (k % 2) * 1.2 - 4.2], 0, WALL_H * 2));
      x += segs * SEG + 0.6;
      k++;
    }
    scatter(["nature.CommonTree_1", "nature.CommonTree_3"], 8, 16, 30, [0.8, 1.1], true);
  }
}
