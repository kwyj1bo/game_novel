import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

// The V4 asset registry (web/public/assets/v4/registry.json, built by
// scripts/assets/build-registry.mjs): rigged character parts, the shared
// animation library, semantic action uses and environment kits.

export const ASSET_ROOT = "/assets/v4/";

export interface UseDef {
  clips: string[];
  loop?: boolean;
  once?: boolean;
  speed?: number;
  layer?: string;
  seated?: boolean;
  genres?: string[];
  description?: string;
}

export interface RegistryAsset {
  id: string;
  category: string;
  subcategory: string;
  file?: string;
  kit?: string;
  node?: string;
  size_m?: [number, number, number];
  tags: string[];
  genres?: string[];
  slot?: string;
  sex?: string;
  outfit?: string;
}

export interface Registry {
  rigs: Record<string, { sockets: Record<string, string> }>;
  animations: { files: string[]; clips: Record<string, { file: string; duration: number; loop: boolean }>; uses: Record<string, UseDef> };
  outfit_textures: Record<string, string[]>;
  assets: RegistryAsset[];
}

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
const gltfs = new Map<string, Promise<GLTF>>();
const textures = new Map<string, Promise<THREE.Texture>>();
let registry: Promise<Registry> | null = null;
let clips: Promise<Map<string, THREE.AnimationClip>> | null = null;

export function loadRegistry(): Promise<Registry> {
  registry ??= fetch(`${ASSET_ROOT}registry.json`).then((r) => {
    if (!r.ok) throw new Error(`asset registry: ${r.status}`);
    return r.json() as Promise<Registry>;
  });
  return registry;
}

// Each file is fetched and parsed once; callers clone what they need.
export function loadAsset(file: string): Promise<GLTF> {
  const url = file.startsWith("/") ? file : ASSET_ROOT + file;
  if (!gltfs.has(url)) gltfs.set(url, loader.loadAsync(url));
  return gltfs.get(url)!;
}

export function loadTexture(file: string): Promise<THREE.Texture> {
  const url = ASSET_ROOT + file;
  if (!textures.has(url)) {
    textures.set(
      url,
      new THREE.TextureLoader().loadAsync(url).then((t) => {
        t.flipY = false;
        t.colorSpace = THREE.SRGBColorSpace;
        return t;
      }),
    );
  }
  return textures.get(url)!;
}

// Every clip of the animation library, by name. Position tracks other than the
// pelvis are dropped: bones keep their own rest lengths, so bodies of any
// proportion play the same clips without stretching.
export function loadClips(): Promise<Map<string, THREE.AnimationClip>> {
  clips ??= loadRegistry().then(async (reg) => {
    const out = new Map<string, THREE.AnimationClip>();
    for (const f of reg.animations.files) {
      const g = await loadAsset(f);
      for (const c of g.animations) {
        c.tracks = c.tracks.filter((t) => !t.name.endsWith(".position") || t.name.startsWith("pelvis.") || t.name.startsWith("root."));
        out.set(c.name, c);
      }
    }
    return out;
  });
  return clips;
}

// One model of an environment kit (a named root node of the kit GLB), cloned.
export async function kitModel(asset: RegistryAsset): Promise<THREE.Object3D> {
  const g = await loadAsset(asset.kit!);
  // GLTFLoader sanitises node names ("props.Chair_1" -> "props_Chair_1").
  const node = g.scene.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(asset.node!));
  if (!node) throw new Error(`kit ${asset.kit} has no ${asset.node}`);
  // SkeletonUtils.clone rebinds skinned parts (a chest lid) to the copied bones.
  const copy = cloneSkinned(node);
  copy.position.set(0, 0, 0);
  copy.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      o.userData.shared = true; // geometry and materials belong to the cached kit
    }
  });
  return copy;
}

export async function assetById(id: string): Promise<RegistryAsset | undefined> {
  return (await loadRegistry()).assets.find((a) => a.id === id);
}
