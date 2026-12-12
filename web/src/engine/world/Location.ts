import type * as THREE from "three";
import type { AudioEngine } from "../audio/AudioEngine";
import type { Particles } from "../fx/Particles";
import type { Actor } from "../actors/Actor";
import type { Timeline } from "../core/Timeline";
import type { LocationInfo } from "../story/validate";
import type { Footprint } from "./navigate";

export interface LocationContext {
  particles: Particles;
  audio: AudioEngine;
  timeline: Timeline;
  actor(id: string): Actor | undefined;
}

export interface LocationInstance {
  root: THREE.Object3D;
  marks: Record<string, THREE.Vector3>;
  wide: { pos: THREE.Vector3; look: THREE.Vector3 };
  // Camera is kept inside this box so it never clips through walls.
  bounds: THREE.Box3;
  background: THREE.Color;
  fog: THREE.Fog | THREE.FogExp2 | null;
  environmentIntensity?: number;
  // Image-based light to use ("sky" outdoors, "interior" for rooms).
  environment?: "sky" | "interior";
  music?: string;
  // Furniture footprints and the walkable floor, for walking around pieces.
  walk?: { obstacles: Footprint[]; area?: Footprint };
  update(dt: number, t: number): void;
  // Hides walls the camera is outside of (a dollhouse cutaway), each frame.
  cutaway?(camera: THREE.Vector3): void;
  setProp(prop: string, state: string, instant: boolean): void;
  dispose?(): void;
}

export interface LocationDef {
  id: string;
  title: string;
  // Static description, used by the validator without building any 3D.
  info: LocationInfo;
  // Async setup that must finish before build (loading a model file).
  preload?(): Promise<void>;
  build(ctx: LocationContext): LocationInstance;
}
