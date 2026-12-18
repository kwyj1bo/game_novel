// Shared helpers for the asset build: read a glTF from a CC0 pack (fixing
// texture file names some packs get wrong), optimise it with glTF Transform
// and write a compact GLB the engine loads.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, meshopt, prune, resample, textureCompress, weld } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import sharp from "sharp";

export const RAW = process.env.RAW_ASSETS ?? join(process.env.HOME, "Desktop/context/v4_assets_raw");
export const OUT = new URL("../../public/assets/v4/", import.meta.url).pathname;

let io;
export async function getIO() {
  if (!io) {
    await MeshoptDecoder.ready;
    await MeshoptEncoder.ready;
    io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });
  }
  return io;
}

// Copies a .gltf and the files it names into a temp folder, resolving names
// that point at missing files ("T_Hair_1_Normal_png.png") to the real file,
// optionally swapping textures (e.g. the light skin base colour).
function staged(gltfPath, swap = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gn-asset-"));
  const json = JSON.parse(readFileSync(gltfPath, "utf8"));
  const src = dirname(gltfPath);
  const search = [src, join(src, ".."), join(src, "../Textures"), join(src, "../../Textures"), join(src, "../../../Textures"), join(src, "../../../../Textures")];
  const find = (name) => {
    const candidates = [name, name.replace(/_png\.png$/, ".png"), name.replace(/\.png$/, "_png.png")];
    for (const d of search) for (const c of candidates) if (existsSync(join(d, c)) && statSync(join(d, c)).isFile()) return join(d, c);
    return null;
  };
  for (const list of [json.images ?? [], json.buffers ?? []]) {
    for (const item of list) {
      if (!item.uri || item.uri.startsWith("data:")) continue;
      let name = decodeURIComponent(item.uri);
      if (swap[name]) name = swap[name];
      const file = find(name);
      if (!file) throw new Error(`${basename(gltfPath)}: missing ${item.uri}`);
      const local = basename(file);
      copyFileSync(file, join(dir, local));
      item.uri = local;
    }
  }
  const out = join(dir, basename(gltfPath));
  writeFileSync(out, JSON.stringify(json));
  return { path: out, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export async function readAsset(path, swap = {}) {
  const io = await getIO();
  if (path.endsWith(".glb")) return io.read(path);
  const s = staged(path, swap);
  try {
    return await io.read(s.path);
  } finally {
    s.cleanup();
  }
}

// Optimise and write: dedup, weld, prune, resample clips, textures to WebP
// at most `texSize` px, meshopt compression.
export async function writeOptimised(doc, outRel, { texSize = 1024, animations = true, compress = true } = {}) {
  const io = await getIO();
  if (!animations) for (const a of doc.getRoot().listAnimations()) a.dispose();
  const steps = [dedup(), weld(), resample(), prune({ keepLeaves: false, keepAttributes: false })];
  if (doc.getRoot().listTextures().length) steps.push(textureCompress({ encoder: sharp, targetFormat: "webp", resize: [texSize, texSize], quality: 82 }));
  if (compress) steps.push(meshopt({ encoder: MeshoptEncoder, level: "medium" }));
  await doc.transform(...steps);
  const out = join(OUT, outRel);
  mkdirSync(dirname(out), { recursive: true });
  const bin = await io.writeBinary(doc);
  writeFileSync(out, bin);
  return { file: outRel, bytes: bin.byteLength, hash: createHash("sha256").update(bin).digest("hex").slice(0, 16), ...stats(doc) };
}

export function stats(doc) {
  let tris = 0;
  for (const m of doc.getRoot().listMeshes()) {
    for (const p of m.listPrimitives()) {
      const idx = p.getIndices();
      const pos = p.getAttribute("POSITION");
      tris += Math.floor((idx ? idx.getCount() : pos ? pos.getCount() : 0) / 3);
    }
  }
  const textures = doc.getRoot().listTextures().map((t) => t.getSize()?.join("x") ?? "?");
  return { tris, textures };
}

// Axis-aligned size of a document's meshes in metres (scene units).
export function sizeOf(doc) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const m = node.getWorldMatrix();
    for (const p of mesh.listPrimitives()) {
      const pos = p.getAttribute("POSITION");
      if (!pos) continue;
      const lo = pos.getMin([]), hi = pos.getMax([]);
      for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) {
        const v = [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
        for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], v[i]); max[i] = Math.max(max[i], v[i]); }
      }
    }
  }
  return min[0] === Infinity ? [0, 0, 0] : max.map((v, i) => +(v - min[i]).toFixed(3));
}

export function listFiles(dir, ext) {
  return readdirSync(dir).filter((f) => f.toLowerCase().endsWith(ext)).sort();
}
