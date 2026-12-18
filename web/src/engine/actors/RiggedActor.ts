import * as THREE from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { loadAsset, loadClips, loadRegistry, loadTexture, type Registry, type UseDef } from "../assets/registry";
import { angleDelta, clamp, damp, rng } from "../core/math";
import type { ActorSpec, Age, AnimClip } from "../story/schema";
import type { GripKind, HandFrame } from "../world/grip";
import type { SeatedBody } from "../world/seating";
import { Actor } from "./Actor";

// A character assembled from the V4 asset kit: a base body, outfit and hair
// parts bound to the body's skeleton, tinted from the character's palette,
// animated by the shared clip library. The story asks for semantic uses
// ("talk", "sit_down", "give", "read"); the registry maps each to real clips
// plus, where no clip exists, a procedural pose layer (gaze, arm aim, posture).
// Hands are empty unless the story gives the character an object.

export type Emotion = "calm" | "happy" | "sad" | "angry" | "afraid" | "surprised" | "tense";

const FADE = 0.28;
// Bones of the hips and legs: the skin that sits on a seat or hangs from it.
const LEG_BONES = /pelvis|hips|thigh|calf|shin|knee|foot|ball|toe/i;
// The bones a seated body keeps in the sitting pose while its upper body acts.
const SEATED_LEGS = /^(root|pelvis|thigh_[lr]|calf_[lr]|foot_[lr]|ball_[lr]|ball_leaf_[lr]|thigh_twist\w*|calf_twist\w*)$/;
// How fast a seated body rises onto (or sinks off) its seat, per second.
const SEAT_LIFT_RATE = 6;
const UP = new THREE.Vector3(0, 1, 0);
const V1 = new THREE.Vector3();
const V2 = new THREE.Vector3();
const V3 = new THREE.Vector3();
const Q1 = new THREE.Quaternion();
const Q2 = new THREE.Quaternion();
const Q3 = new THREE.Quaternion();

// Old procedural clip names still used by v1–v3 stories, mapped to uses.
const LEGACY: Partial<Record<AnimClip, string>> = {
  wave: "wave", point: "point", nod: "nod", shake: "shake_head", cower: "afraid", fall: "collapse", kneel: "kneel_work",
  jump: "jump", reach: "interact", drink: "eat_drink", celebrate: "celebrate", laugh: "celebrate", pat: "interact",
  hug: "hug", push: "push", stagger: "flinch", give: "give", sit: "sit_down", lean: "think", cast: "cast_spell",
  struggle: "afraid", unwrap: "interact", crumble: "collapse", sleep: "collapse", wake: "get_up",
};

// Postures layered on top of whatever clip plays. Angles in degrees.
interface Posture {
  spine?: number; // lean forward (+) / back (-)
  head?: number; // pitch down (+) / up (-)
  roll?: number; // head tilt
  arms?: "chest" | "guard" | "up" | "forward_low"; // both hands toward a point
}
const POSTURES: Record<string, Posture> = {
  sad: { spine: 10, head: 22 },
  afraid: { spine: -6, head: 8, arms: "guard" },
  angry: { spine: 8, head: 4 },
  head_down: { head: 18 },
  attend: { spine: 3, roll: 7 },
  surprised: { spine: -7, head: -10, arms: "up" },
  read: { head: 24, arms: "chest" },
  write: { head: 26, spine: 8, arms: "forward_low" },
};
const EMOTION_POSTURE: Partial<Record<Emotion, string>> = { sad: "sad", afraid: "afraid", angry: "angry", surprised: "surprised", tense: "attend" };

interface Layer {
  name: string;
  weight: number;
  target: number;
}

// Body proportions by age, as bone scales set over every animation frame (the
// clips key every bone's scale at 1). Legs scale at the thigh, which carries
// the calf and foot; arms at the clavicle. The whole figure is then scaled to
// the character's height, so these change proportions, not size.
const PROPORTIONS: Record<Age, Record<string, number>> = {
  child: { Head: 1.22, thigh_l: 0.86, thigh_r: 0.86, clavicle_l: 0.88, clavicle_r: 0.88, spine_03: 0.94 },
  teen: { Head: 1.07, thigh_l: 0.95, thigh_r: 0.95, clavicle_l: 0.95, clavicle_r: 0.95 },
  adult: {},
  older: {},
};
// Finger bends (radians) for each phalanx 1-3, and the thumb, by grip.
const CURL: Record<GripKind, [number, number, number, number]> = {
  long: [1.15, 1.25, 0.85, 0.5],
  small: [0.75, 0.9, 0.6, 0.35],
  flat: [0.3, 0.4, 0.25, 0.2],
};

// An older person's resting stoop, in degrees of spine pitch.
const STOOP: Record<Age, number> = { child: 0, teen: 0, adult: 0, older: 9 };

export class RiggedActor extends Actor {
  readonly ready: Promise<void>;
  private reg!: Registry;
  private model: THREE.Object3D | null = null;
  private readonly bones = new Map<string, THREE.Bone>();
  private mixer: THREE.AnimationMixer | null = null;
  private clips = new Map<string, THREE.AnimationClip>();
  private base: { key: string; action: THREE.AnimationAction } | null = null;
  private oneShot: { action: THREE.AnimationAction; hold: boolean; resolve: () => void } | null = null;
  private heldShot: THREE.AnimationAction | null = null;

  override get posed(): boolean {
    return this.heldShot !== null || super.posed;
  }
  private readonly layers = new Map<string, Layer>();
  private readonly rand: () => number;
  private scale = 1;
  // Bone scales for the character's age, and how far shorter legs lift the
  // feet in the clips (put back when seated, where the hips rest on the seat).
  private proportions: [THREE.Bone, number][] = [];
  private legLift = 0;
  private seatLift = 0;
  seated = false;
  // Set by the stage before a sit: how far this seat raises the body above
  // where the sit clip has it (a bench higher than the clip's chair).
  seatRaise = 0;
  // Stepping back onto a seat: stand in the sit clip's first frame until the sit.
  private sitReady = false;
  readySit(on: boolean): void {
    this.sitReady = on;
  }
  private seatedBodyCache: SeatedBody | null = null;
  // What the right hand holds, by shape (set by the stage): it curls the
  // fingers around the object and raises the forearm to carry it.
  hold: GripKind | null = null;
  private carry = 0;
  private handFrameCache: HandFrame | null = null;
  emotion: Emotion = "calm";
  // Where arm layers aim (a person or object the action is about).
  attention: THREE.Vector3 | null = null;
  private walkUse = "walk";

  constructor(id: string, spec: ActorSpec) {
    super(id, spec);
    let seed = 0;
    for (const ch of id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
    this.rand = rng(seed || 7);
    this.ready = this.load().catch((e) => console.error(`could not load ${id}:`, e));
  }

  get height(): number {
    return this.spec.height;
  }

  // ---- loading ----------------------------------------------------------------

  private async load(): Promise<void> {
    const r = this.spec.rigged!;
    this.reg = await loadRegistry();
    const find = (id: string) => this.reg.assets.find((a) => a.id === id);
    const bodyAsset = find(`body.${r.body}`);
    if (!bodyAsset?.file) throw new Error(`no body ${r.body}`);
    const [body, clips] = await Promise.all([loadAsset(bodyAsset.file), loadClips()]);
    this.clips = clips;
    const model = cloneSkinned(body.scene);
    model.traverse((o) => {
      if ((o as THREE.Bone).isBone) this.bones.set(o.name, o as THREE.Bone);
    });
    const skinned = [] as THREE.SkinnedMesh[];
    model.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(o as THREE.SkinnedMesh);
    });
    const mount = skinned[0]?.parent ?? model;

    // Body materials: skin, eyes, brows (brows take the hair colour).
    for (const m of skinned) this.tint(m, (name) => (/hair/i.test(name) ? r.palette.hair : /eye/i.test(name) ? null : r.palette.skin));

    // Outfit and hair parts share the body's skeleton: rebind them bone by bone.
    const parts = [...r.outfit, ...(r.hair ? [r.hair] : []), ...(r.beard ? [r.beard] : [])];
    const files = parts.map((p) => find(p)).filter((a): a is NonNullable<typeof a> => !!a?.file);
    const loaded = await Promise.all(files.map((a) => loadAsset(a.file!)));
    const variant = clamp(r.outfitStyle ?? 1, 1, 3);
    this.mount = mount;
    for (const [i, g] of loaded.entries()) {
      const meshes = await this.attach(files[i], g.scene, variant);
      if (files[i].id === r.hair) this.hairMeshes = meshes;
    }
    for (const m of skinned) m.frustumCulled = false;
    // Outfit pieces carry the skin they show; the pack's notes say to hide the
    // base body under them (else it clips through). Keep the head, and any part
    // no piece covers (hands, when the sleeves stop at the wrist).
    if (r.outfit.length) {
      const covered = new Set<string>();
      mount.traverse((o) => {
        const m = o as THREE.SkinnedMesh;
        if (!m.isSkinnedMesh || !m.userData.outfit) return;
        const si = m.geometry.getAttribute("skinIndex");
        const sw = m.geometry.getAttribute("skinWeight");
        for (let v = 0; v < si.count; v++) for (let k = 0; k < 4; k++) if (sw.getComponent(v, k) > 0.3) covered.add(m.skeleton.bones[si.getComponent(v, k)].name);
      });
      for (const m of skinned) if (/superhero/i.test(m.name)) keepOnly(m, (bone) => HEAD_BONES.test(bone) || !covered.has(bone));
    }

    // Age proportions, applied in the rest pose first so the height below is measured with them.
    const age = r.age ?? "adult";
    for (const [name, f] of Object.entries(PROPORTIONS[age])) {
      const b = this.bones.get(name);
      if (b) this.proportions.push([b, f]);
    }
    const thigh = this.bones.get("thigh_l");
    const legFactor = PROPORTIONS[age].thigh_l ?? 1;
    model.updateMatrixWorld(true);
    const restBox = new THREE.Box3().setFromObject(model);
    if (thigh && legFactor !== 1) this.legLift = (thigh.getWorldPosition(new THREE.Vector3()).y - restBox.min.y) * (1 - legFactor);
    this.applyProportions();
    model.updateMatrixWorld(true);
    // Skinned bounds are cached: recompute them all (outfit and hair parts too) with the new proportions.
    model.traverse((o) => (o as THREE.SkinnedMesh).isSkinnedMesh && (o as THREE.SkinnedMesh).computeBoundingBox());

    // Scale to the character's height; `build` widens or narrows the frame.
    const box = new THREE.Box3().setFromObject(model);
    const h = Math.max(0.1, box.max.y - box.min.y);
    this.scale = this.spec.height / h;
    const build = r.build ?? 1;
    model.scale.set(this.scale * build, this.scale, this.scale * build);
    model.position.y = -box.min.y * this.scale;
    this.legLift *= this.scale;
    model.userData.groundY = model.position.y;
    model.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    this.root.add(model);
    this.model = model;
    this.mixer = new THREE.AnimationMixer(model);
    this.mixer.addEventListener("finished", (e) => this.onFinished(e.action as THREE.AnimationAction));
    if (r.idle && this.useDef(r.idle)) this.idleUse = r.idle;
  }

  private idleUse = "idle";
  private mount: THREE.Object3D | null = null;
  private hairMeshes: THREE.SkinnedMesh[] = [];

  // Puts a kit part on the body: its meshes are rebound to the body's bones.
  private async attach(asset: Registry["assets"][number], scene: THREE.Object3D, variant: number): Promise<THREE.SkinnedMesh[]> {
    const r = this.spec.rigged!;
    const part = cloneSkinned(scene);
    const meshes: THREE.SkinnedMesh[] = [];
    part.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) meshes.push(o as THREE.SkinnedMesh);
    });
    const tex = asset.outfit ? await loadTexture(this.reg.outfit_textures[asset.outfit][variant - 1]) : null;
    for (const m of meshes) {
      const bones = m.skeleton.bones.map((b) => this.bones.get(b.name) ?? b);
      m.bind(new THREE.Skeleton(bones, m.skeleton.boneInverses), m.bindMatrix);
      m.frustumCulled = false;
      m.castShadow = true;
      this.mount!.add(m);
      m.userData.outfit = asset.subcategory === "outfit";
      if (asset.subcategory === "outfit") this.tint(m, () => r.palette.tint ?? null, tex);
      else this.tint(m, () => r.palette.hair);
    }
    return meshes;
  }

  // A new hairstyle mid-story (a haircut, a hood pulled back): the old hair
  // meshes go, the new part is bound to the same skeleton. null: no hair.
  async setHair(id: string | null): Promise<void> {
    await this.ready;
    if (!this.mount) return;
    for (const m of this.hairMeshes) m.parent?.remove(m);
    this.hairMeshes = [];
    const asset = id ? this.reg.assets.find((a) => a.id === id) : null;
    if (!asset?.file) return;
    const g = await loadAsset(asset.file);
    this.hairMeshes = await this.attach(asset, g.scene, 1);
  }

  private tint(m: THREE.Mesh, color: (materialName: string) => string | null | undefined, map: THREE.Texture | null = null): void {
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    const out = mats.map((mat) => {
      const c = (mat as THREE.MeshStandardMaterial).clone();
      const col = color(mat.name);
      if (map) c.map = map;
      if (col) c.color.set(col);
      c.roughness = Math.max(c.roughness, 0.55);
      return c;
    });
    m.material = Array.isArray(m.material) ? out : out[0];
  }

  // ---- uses ---------------------------------------------------------------------

  private useDef(use: string): UseDef | undefined {
    return this.reg?.animations.uses[use];
  }

  hasUse(use: string): boolean {
    return !!this.useDef(use);
  }

  private clipFor(use: string): THREE.AnimationClip | undefined {
    const d = this.useDef(use);
    if (!d) return undefined;
    for (const name of d.clips) {
      const c = this.clips.get(name);
      if (c) return c;
    }
    return undefined;
  }

  protected clipDuration(clip: AnimClip): number {
    const c = this.clipFor(LEGACY[clip] ?? clip);
    return c ? c.duration : 0.01;
  }

  override play(name: AnimClip, hold: boolean, instant: boolean): Promise<void> {
    if (name === "idle") {
      this.endShot(true);
      return Promise.resolve();
    }
    return this.perform(LEGACY[name] ?? name, hold, instant);
  }

  // Plays a use once (or holds its last frame). Seated uses sit first.
  async perform(use: string, hold: boolean, instant: boolean): Promise<void> {
    await this.ready;
    if (use === "sit_down") return this.sit(instant);
    if (use === "stand_up") return this.stand(instant);
    const d = this.useDef(use);
    if (!d || !this.mixer) return;
    this.endShot(false, this.seated);
    for (const l of this.layers.values()) l.target = 0;
    if (d.layer) this.layer(d.layer, 1, instant);
    const clip = this.clipFor(use);
    const isIdleBase = !clip || clip === this.clipFor("idle") || clip === this.clipFor("sit_idle");
    if (isIdleBase || d.loop) {
      // A layer on the base pose (point, read, listen...): hold it for a beat.
      if (instant) {
        if (!hold && d.layer) this.layer(d.layer, 0, true);
        return;
      }
      await wait(hold ? 900 : 1600);
      if (!hold && d.layer) this.layer(d.layer, 0, false);
      return;
    }
    // Seated, a standing clip moves only the upper body: the hips and legs
    // keep the sitting pose, so nothing stands up through the seat.
    if (this.seated) this.holdSeatedLegs();
    const action = this.mixer.clipAction(this.seated ? this.partClip(clip, "upper") : clip);
    action.reset();
    action.setLoop(d.once ? THREE.LoopRepeat : THREE.LoopOnce, d.once ? 1 : 1);
    action.clampWhenFinished = true;
    action.timeScale = 1;
    if (instant) {
      if (hold) {
        action.play();
        action.time = clip.duration - 0.001;
        action.weight = 1;
        this.heldShot = action;
      }
      return;
    }
    action.fadeIn(FADE).play();
    this.base?.action.fadeOut(FADE);
    await new Promise<void>((resolve) => {
      this.oneShot = { action, hold, resolve };
    });
    if (!hold && d.layer) this.layer(d.layer, 0, false);
  }

  private onFinished(action: THREE.AnimationAction): void {
    const s = this.oneShot;
    if (!s || s.action !== action) return;
    this.oneShot = null;
    if (s.hold) this.heldShot = action;
    else {
      action.fadeOut(FADE);
      this.base = null;
      this.releaseSeatedLegs();
    }
    s.resolve();
  }

  // The sitting pose on the hips and legs alone, under an upper-body clip.
  private seatedLegs: THREE.AnimationAction | null = null;
  private readonly parts = new Map<string, THREE.AnimationClip>();

  // At full weight at once, and the same clip as the seated base: the legs
  // never blend towards a standing pose while the clips above them change.
  private holdSeatedLegs(): void {
    const sit = this.clipFor("sit_idle");
    if (!sit || !this.mixer) return;
    const legs = this.mixer.clipAction(this.partClip(sit, "legs"));
    legs.stopFading();
    if (!legs.isRunning()) {
      legs.reset().setLoop(THREE.LoopRepeat, Infinity).play();
      if (this.base?.action.getClip() === sit) legs.time = this.base.action.time;
    }
    legs.enabled = true;
    legs.setEffectiveWeight(1);
    this.seatedLegs = legs;
  }

  private releaseSeatedLegs(): void {
    this.seatedLegs?.fadeOut(FADE);
    this.seatedLegs = null;
  }

  // A clip cut down to the hips and legs, or to everything above them.
  private partClip(clip: THREE.AnimationClip, part: "legs" | "upper"): THREE.AnimationClip {
    const key = `${clip.uuid}:${part}`;
    let out = this.parts.get(key);
    if (!out) {
      const legs = (t: THREE.KeyframeTrack) => SEATED_LEGS.test(t.name.split(".")[0]);
      out = new THREE.AnimationClip(`${clip.name}:${part}`, clip.duration, clip.tracks.filter((t) => (part === "legs" ? legs(t) : !legs(t))));
      this.parts.set(key, out);
    }
    return out;
  }

  private endShot(clearLayers: boolean, keepLegs = false): void {
    if (!keepLegs) this.releaseSeatedLegs();
    if (this.oneShot) {
      const s = this.oneShot;
      this.oneShot = null;
      s.action.fadeOut(FADE);
      s.resolve();
    }
    if (this.heldShot) {
      this.heldShot.fadeOut(FADE);
      this.heldShot = null;
      this.base = null;
    }
    if (clearLayers) for (const l of this.layers.values()) l.target = 0;
  }

  // This character's body when seated and while sitting down, measured once:
  // the sit clips are posed on a copy of the body and the lower-body skin is
  // read back, in the actor's own frame (x to the side, z forward, y up).
  async seatedBody(): Promise<SeatedBody | null> {
    await this.ready;
    if (this.seatedBodyCache) return this.seatedBodyCache;
    const idle = this.clipFor("sit_idle");
    const down = this.clipFor("sit_down");
    if (!(idle ?? down) || !this.model) return null;
    // Cloning copies userData through JSON, and some of it points back at this actor.
    const kept: [THREE.Object3D, Record<string, unknown>][] = [];
    this.model.traverse((o) => {
      kept.push([o, o.userData]);
      o.userData = {};
    });
    let copy: THREE.Object3D;
    try {
      copy = cloneSkinned(this.model);
    } finally {
      for (const [o, d] of kept) o.userData = d;
    }
    copy.position.set(this.model.position.x, this.model.userData.groundY as number, this.model.position.z);
    const bones = new Map<string, THREE.Bone>();
    copy.traverse((o) => {
      if ((o as THREE.Bone).isBone) bones.set(o.name, o as THREE.Bone);
    });
    const pelvis = bones.get("pelvis");
    if (!pelvis) return null;
    const hair = new Set(this.hairMeshes.map((m) => m.name));
    const meshes: THREE.SkinnedMesh[] = [];
    copy.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (m.isSkinnedMesh && !hair.has(m.name)) meshes.push(m);
    });
    const mixer = new THREE.AnimationMixer(copy);
    const v = new THREE.Vector3();
    // The skin that moves with the hips and legs (not hands resting on the lap).
    const pose = (clip: THREE.AnimationClip, time: number): Float32Array => {
      mixer.stopAllAction();
      mixer.clipAction(clip).reset().play();
      mixer.setTime(time);
      for (const [b, f] of this.proportions) bones.get(b.name)?.scale.setScalar(f);
      copy.updateMatrixWorld(true);
      const out: number[] = [];
      for (const m of meshes) {
        const pos = m.geometry.getAttribute("position");
        const si = m.geometry.getAttribute("skinIndex");
        const sw = m.geometry.getAttribute("skinWeight");
        if (!pos || !si || !sw) continue;
        const step = Math.max(1, Math.floor(pos.count / 3000));
        for (let i = 0; i < pos.count; i += step) {
          let top = 0;
          for (let k = 1; k < 4; k++) if (sw.getComponent(i, k) > sw.getComponent(i, top)) top = k;
          if (!LEG_BONES.test(m.skeleton.bones[si.getComponent(i, top)]?.name ?? "")) continue;
          m.getVertexPosition(i, v);
          v.applyMatrix4(m.matrixWorld);
          out.push(v.x, v.z, v.y);
        }
      }
      return new Float32Array(out);
    };
    const points = idle ? pose(idle, 0) : pose(down!, down!.duration - 1e-3);
    const hip = pelvis.getWorldPosition(new THREE.Vector3());
    const sweep = down ? [0, 0.08, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9].map((f) => ({ at: f * down.duration, points: pose(down, f * down.duration) })) : [];
    mixer.stopAllAction();
    mixer.uncacheRoot(copy);
    if (!points.length) return null;
    this.seatedBodyCache = { pelvis: [hip.z, hip.y], points, sweep, legLift: this.legLift, liftRate: SEAT_LIFT_RATE };
    return this.seatedBodyCache;
  }

  async sit(instant: boolean): Promise<void> {
    await this.ready;
    if (this.seated) return;
    this.endShot(false);
    this.seated = true;
    if (instant) this.seatLift = this.legLift + this.seatRaise;
    this.sitReady = false;
    const clip = this.clipFor("sit_down");
    if (instant || !clip || !this.mixer) {
      this.base = null;
      return;
    }
    const action = this.mixer.clipAction(clip);
    if (this.base?.key === "sit_ready" && this.base.action === action) {
      // Already standing in its first frame: carry on from there (at full
      // weight, even if something faded it out meanwhile).
      action.stopFading();
      action.enabled = true;
      action.setEffectiveWeight(1);
      action.paused = false;
      action.play();
      this.base = null;
    } else {
      action.reset().setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      action.fadeIn(0.2).play();
      this.base?.action.fadeOut(0.2);
    }
    await new Promise<void>((resolve) => (this.oneShot = { action, hold: false, resolve }));
  }

  async stand(instant: boolean): Promise<void> {
    this.sitReady = false;
    await this.ready;
    if (!this.seated) return;
    this.endShot(false);
    this.seated = false;
    const clip = this.clipFor("stand_up");
    if (instant || !clip || !this.mixer) {
      this.base = null;
      return;
    }
    const action = this.mixer.clipAction(clip);
    action.reset().setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.fadeIn(0.15).play();
    this.base?.action.fadeOut(0.15);
    await new Promise<void>((resolve) => (this.oneShot = { action, hold: false, resolve }));
  }

  setEmotion(e: Emotion, instant: boolean): void {
    this.emotion = e;
    for (const p of Object.values(EMOTION_POSTURE)) if (p) this.layer(`emo:${p}`, 0, instant);
    const p = EMOTION_POSTURE[e];
    if (p) this.layer(`emo:${p}`, e === "tense" ? 0.6 : 0.75, instant);
  }

  setGait(use: "walk" | "walk_formal" | "walk_carry" | "crouch_walk"): void {
    this.walkUse = use;
  }

  private layer(name: string, target: number, instant: boolean): void {
    let l = this.layers.get(name);
    if (!l) this.layers.set(name, (l = { name, weight: 0, target: 0 }));
    l.target = target;
    if (instant) l.weight = target;
  }

  // ---- per frame ------------------------------------------------------------------

  protected pose(dt: number): void {
    if (!this.mixer || !this.model) return;
    const key = this.sitReady && !this.seated ? "sit_ready" : this.baseKey();
    if (!this.oneShot && !this.heldShot && this.base?.key !== key && key === "sit_ready") {
      // About to sit: hold the sit clip's first frame (feet together, under the hips).
      const clip = this.clipFor("sit_down");
      if (clip) {
        const action = this.mixer.clipAction(clip);
        action.reset().setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
        action.paused = true;
        action.fadeIn(FADE).play();
        if (this.base && this.base.action !== action) this.base.action.fadeOut(FADE);
        this.base = { key, action };
      }
    } else if (!this.oneShot && !this.heldShot && this.base?.key !== key) {
      const clip = this.clipFor(key) ?? this.clipFor("idle");
      if (clip) {
        const action = this.mixer.clipAction(clip);
        action.reset().setLoop(THREE.LoopRepeat, Infinity);
        // Desynchronise: nobody breathes or gestures in lockstep.
        action.time = this.rand() * clip.duration;
        action.timeScale = 0.9 + this.rand() * 0.2;
        action.fadeIn(FADE).play();
        if (this.base && this.base.action !== action) this.base.action.fadeOut(FADE);
        this.base = { key, action };
      }
    }
    if (this.base && (key === this.walkUse || key === "run")) {
      const natural = (this.useDef(key)?.speed ?? 1.25) * (this.spec.height / 1.8);
      this.base.action.timeScale = clamp(this.speed / natural, 0.55, 1.6);
    }
    this.mixer.update(dt);
    this.applyProportions();
    // Seated, the hips rest on the seat: undo the standing lift from shorter legs (the feet dangle).
    this.seatLift = damp(this.seatLift, this.seated ? this.legLift + this.seatRaise : 0, SEAT_LIFT_RATE, dt);
    this.model.position.y = (this.model.userData.groundY as number) + this.seatLift;
    this.applyLayers(dt);
  }

  private applyProportions(): void {
    for (const [b, f] of this.proportions) b.scale.setScalar(f);
  }

  private baseKey(): string {
    if (this.seated) return this.speaking ? "sit_talk" : "sit_idle";
    if (this.speed > 0.2 && !this.steppingBack) return this.speed > this.walkSpeed() * 1.5 ? "run" : this.walkUse;
    if (this.speaking) {
      const reserved = this.spec.rigged?.manner === "reserved" || this.emotion === "sad" || this.emotion === "afraid";
      return reserved ? this.idleUse : "talk";
    }
    return this.idleUse;
  }

  protected override walkSpeed(): number {
    return 1.3 * (this.spec.height / 1.75) ** 0.5 * (this.spec.rigged?.age === "older" ? 0.85 : 1);
  }

  private applyLayers(dt: number): void {
    for (const l of this.layers.values()) l.weight = damp(l.weight, l.target, 5, dt);
    this.model!.updateMatrixWorld(true);
    const yaw = this.yaw;
    const fwd = V3.set(Math.sin(yaw), 0, Math.cos(yaw));
    const pitchAxis = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));

    // Postures (emotion and use layers add up).
    let spine = 0, head = 0, roll = 0;
    const arms: { kind: NonNullable<Posture["arms"]>; w: number }[] = [];
    for (const l of this.layers.values()) {
      if (l.weight < 0.01) continue;
      const p = POSTURES[l.name.replace(/^emo:/, "")];
      if (!p) continue;
      spine += (p.spine ?? 0) * l.weight;
      head += (p.head ?? 0) * l.weight;
      roll += (p.roll ?? 0) * l.weight;
      if (p.arms) arms.push({ kind: p.arms, w: l.weight });
    }
    const D = Math.PI / 180;
    if (!this.seated) spine += STOOP[this.spec.rigged?.age ?? "adult"];
    if (spine) this.rotateWorld("spine_03", pitchAxis, spine * D * 0.6), this.rotateWorld("spine_02", pitchAxis, spine * D * 0.4);
    if (head) this.rotateWorld("neck_01", pitchAxis, head * D * 0.4), this.rotateWorld("Head", pitchAxis, head * D * 0.6);
    if (roll) this.rotateWorld("Head", fwd, roll * D);

    // Gaze: head and neck turn toward what the character looks at.
    if (this.lookTarget && !this.seated) this.gaze(this.lookTarget, 0.85);
    else if (this.lookTarget) this.gaze(this.lookTarget, 0.6);

    const look = this.layers.get("look_around");
    if (look && look.weight > 0.01) this.rotateWorld("Head", UP, Math.sin(this.time * 1.4) * 0.8 * look.weight);

    // Arms toward a point (both hands): reading, guarding, reaching low.
    for (const a of arms) {
      const chest = this.bonePos("spine_03", V1);
      const h = this.spec.height;
      const p = V2.copy(chest).addScaledVector(fwd, a.kind === "forward_low" ? 0.45 * h / 1.8 : 0.32 * h / 1.8);
      if (a.kind === "chest") p.y -= 0.08 * h / 1.8;
      if (a.kind === "guard") p.y += 0.12 * h / 1.8;
      if (a.kind === "up") p.y += 0.35 * h / 1.8;
      if (a.kind === "forward_low") p.y -= 0.22 * h / 1.8;
      const side = V1.set(Math.cos(yaw), 0, -Math.sin(yaw)).multiplyScalar(0.07 * h / 1.8);
      this.aimArm("r", p.clone().sub(side), a.w);
      this.aimArm("l", p.clone().add(side), a.w);
    }

    // Carrying: the right forearm comes up in front of the body (not during a
    // clip of its own, which moves the arm itself).
    this.carry = damp(this.carry, this.hold && !this.oneShot && !this.heldShot ? 1 : 0, 6, dt);
    if (this.carry > 0.01) {
      // (Own vectors: fwd is a shared scratch vector.) `left` is the character's left.
      const ahead = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
      const left = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
      // Upper arm hangs a little forward and out; the forearm points ahead, slightly in, near level.
      this.swingBone("upperarm_r", "lowerarm_r", ahead.clone().multiplyScalar(0.3).add(new THREE.Vector3(0, -1, 0)).addScaledVector(left, -0.1), this.carry * 0.8);
      this.swingBone("lowerarm_r", "hand_r", ahead.clone().add(new THREE.Vector3(0, -0.2, 0)).addScaledVector(left, 0.25), this.carry * 0.85);
    }

    // Arm toward the attention point: point, give, receive, hug.
    const target = this.attention;
    for (const [name, arm] of [["point_target", "r"], ["reach_target", "r"], ["hug", "both"]] as const) {
      const l = this.layers.get(name);
      if (!l || l.weight < 0.01 || !target) continue;
      const t = V2.copy(target);
      if (name === "reach_target") t.lerp(this.bonePos("spine_03", V1), 0.45);
      if (arm === "both") {
        this.aimArm("r", t, l.weight * 0.8);
        this.aimArm("l", t, l.weight * 0.8);
      } else this.aimArm(arm, t, l.weight);
    }
    const wave = this.layers.get("wave");
    if (wave && wave.weight > 0.01) {
      const p = this.bonePos("Head", V2).addScaledVector(fwd, 0.15).add(V1.set(Math.cos(yaw), 0, -Math.sin(yaw)).multiplyScalar(-0.35 + Math.sin(this.time * 9) * 0.08));
      p.y += 0.25;
      this.aimArm("r", p, wave.weight);
    }
    if (this.hold) this.curlFingers(this.hold);
  }

  // Turns a bone so the direction to its child points along `dir` (weighted).
  private swingBone(name: string, child: string, dir: THREE.Vector3, w: number): void {
    const b = this.bones.get(name);
    const c = this.bones.get(child);
    if (!b || !c || !b.parent) return;
    const from = b.getWorldPosition(new THREE.Vector3());
    const cur = c.getWorldPosition(new THREE.Vector3()).sub(from).normalize();
    Q2.setFromUnitVectors(cur, dir.clone().normalize());
    Q2.slerp(Q3.identity(), 1 - clamp(w, 0, 1));
    this.turnWorld(b, Q2);
  }

  // Applies a world-space turn to a bone. The result is normalized: these
  // turns stack on the animation every frame, and a quaternion that drifts
  // off unit length scales the bone, which then grows frame after frame (an
  // arm metres long). A turn that is not finite is dropped.
  private turnWorld(b: THREE.Object3D, turn: THREE.Quaternion): void {
    if (!b.parent || ![turn.x, turn.y, turn.z, turn.w].every(Number.isFinite)) return;
    b.parent.getWorldQuaternion(Q1);
    Q1.normalize();
    b.quaternion.premultiply(Q3.copy(Q1).invert().multiply(turn.normalize()).multiply(Q1)).normalize();
    b.updateMatrixWorld(true);
  }

  // Closes the right hand's fingers around what it holds: a fist for long
  // things, a cupped hand for small ones, a light hold for flat ones.
  private curlFingers(kind: GripKind): void {
    const hand = this.bones.get("hand_r");
    const f = this.handFrame();
    if (!hand || !f) return;
    const curl = CURL[kind];
    // Bend about the knuckle line (the hand's across axis), toward the palm.
    const axis = f.across.clone().transformDirection(hand.matrixWorld);
    const tip = f.finger.clone().transformDirection(hand.matrixWorld);
    const toward = f.normal.clone().transformDirection(hand.matrixWorld);
    // A positive turn about `axis` takes the fingers toward the palm, or the other way: check once.
    const sign = new THREE.Vector3().crossVectors(axis, tip).dot(toward) >= 0 ? 1 : -1;
    for (const finger of ["index", "middle", "ring", "pinky"])
      for (let k = 1; k <= 3; k++) this.rotateWorld(`${finger}_0${k}_r`, axis, sign * curl[k - 1]);
    // The thumb closes over the object.
    this.rotateWorld("thumb_02_r", tip, sign * curl[3]);
    this.rotateWorld("thumb_03_r", tip, sign * curl[3] * 0.6);
  }

  // The right hand's frame in the hand bone's space (palm centre and axes), from the rig.
  handFrame(): HandFrame | null {
    if (this.handFrameCache) return this.handFrameCache;
    const [m, i, p, t] = ["middle_01_r", "index_01_r", "pinky_01_r", "thumb_01_r"].map((n) => this.bones.get(n));
    if (!m || !i || !p || !t) return null;
    const finger = m.position.clone().normalize();
    const across = i.position.clone().sub(p.position);
    across.addScaledVector(finger, -across.dot(finger)).normalize();
    const normal = new THREE.Vector3().crossVectors(finger, across).normalize();
    if (normal.dot(t.position) < 0) normal.negate();
    const palm = m.position.clone().multiplyScalar(0.6);
    this.handFrameCache = { palm, finger, across, normal };
    return this.handFrameCache;
  }

  private bonePos(name: string, out: THREE.Vector3): THREE.Vector3 {
    const b = this.bones.get(name);
    return b ? b.getWorldPosition(out) : this.root.getWorldPosition(out);
  }

  // Rotates a bone by a world-space rotation, so layers do not depend on the
  // rig's local axes.
  private rotateWorld(name: string, axis: THREE.Vector3, angle: number): void {
    const b = this.bones.get(name);
    if (!b || !b.parent) return;
    // local' = parent^-1 * q * parent * local
    this.turnWorld(b, Q2.setFromAxisAngle(axis.clone().normalize(), angle));
  }

  private gaze(target: THREE.Vector3, w: number): void {
    const head = this.bonePos("Head", V1);
    const dx = target.x - head.x, dz = target.z - head.z;
    const wantYaw = Math.atan2(dx, dz);
    const dyaw = clamp(angleDelta(this.yaw, wantYaw), -1.2, 1.2) * w;
    const dist = Math.hypot(dx, dz);
    const pitch = clamp(Math.atan2(head.y - target.y, Math.max(0.3, dist)), -0.5, 0.6) * w;
    const pitchAxis = V2.set(Math.cos(this.yaw + dyaw), 0, -Math.sin(this.yaw + dyaw));
    this.rotateWorld("neck_01", UP, dyaw * 0.4);
    this.rotateWorld("Head", UP, dyaw * 0.6);
    this.rotateWorld("Head", pitchAxis, pitch);
  }

  // Swings upper arm then forearm so the hand heads toward a world point.
  private aimArm(side: "l" | "r", target: THREE.Vector3, w: number): void {
    for (const [bone, child, amount] of [[`upperarm_${side}`, `lowerarm_${side}`, 0.85], [`lowerarm_${side}`, `hand_${side}`, 0.7]] as const) {
      const b = this.bones.get(bone);
      const c = this.bones.get(child);
      if (!b || !c || !b.parent) continue;
      const from = b.getWorldPosition(new THREE.Vector3());
      const cur = c.getWorldPosition(new THREE.Vector3()).sub(from).normalize();
      const want = target.clone().sub(from);
      if (want.lengthSq() < 1e-8 || cur.lengthSq() < 0.5) continue;
      Q2.setFromUnitVectors(cur, want.normalize());
      Q2.slerp(Q3.identity(), 1 - clamp(w * amount, 0, 1));
      this.turnWorld(b, Q2);
    }
  }

  override socket(name: string): THREE.Object3D {
    const bone = this.reg?.rigs.ual.sockets[name] ?? name;
    return this.bones.get(bone) ?? this.root;
  }

  headPosition(out: THREE.Vector3): THREE.Vector3 {
    const head = this.bones.get("Head");
    if (head) return head.getWorldPosition(out).add(V1.set(0, 0.08 * this.spec.height / 1.8, 0));
    return this.root.localToWorld(out.set(0, this.height * 0.93, 0));
  }

  castPoint(out: THREE.Vector3): THREE.Vector3 {
    return this.socket("hand_r").getWorldPosition(out);
  }

  override dispose(): void {
    // Anything waiting on this actor (a walk, a sit) finishes now.
    this.cancelMove();
    this.sitReady = false;
    this.endShot(true);
    this.mixer?.stopAllAction();
    this.root.removeFromParent();
    this.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        const mats = Array.isArray((o as THREE.Mesh).material) ? ((o as THREE.Mesh).material as THREE.Material[]) : [(o as THREE.Mesh).material as THREE.Material];
        for (const m of mats) m.dispose(); // per-actor material clones; geometry and textures stay cached
        if (o.userData.ownGeometry) (o as THREE.Mesh).geometry.dispose();
      }
    });
  }
}

const HEAD_BONES = /^(Head|neck_01)$/;

// Keeps the triangles of a skinned mesh whose vertices are mostly weighted to
// the bones `keep` accepts (on a private copy of the shared geometry).
function keepOnly(mesh: THREE.SkinnedMesh, keep: (bone: string) => boolean): void {
  const g = mesh.geometry.clone();
  const si = g.getAttribute("skinIndex");
  const sw = g.getAttribute("skinWeight");
  const bones = mesh.skeleton.bones.map((b) => keep(b.name));
  const kept = new Uint8Array(si.count);
  for (let v = 0; v < si.count; v++) {
    let w = 0;
    for (let k = 0; k < 4; k++) if (bones[si.getComponent(v, k)]) w += sw.getComponent(v, k);
    kept[v] = w >= 0.5 ? 1 : 0;
  }
  const index = g.index ? Array.from(g.index.array) : Array.from({ length: si.count }, (_, i) => i);
  const out: number[] = [];
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [index[i], index[i + 1], index[i + 2]];
    if (kept[a] && kept[b] && kept[c]) out.push(a, b, c);
  }
  g.setIndex(out);
  mesh.geometry = g;
  mesh.userData.ownGeometry = true;
}

function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
void Q2;
