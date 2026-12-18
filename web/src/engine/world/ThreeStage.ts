import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import { RiggedActor, type Emotion } from "../actors/RiggedActor";
import { ASSET_ROOT, assetById, kitModel } from "../assets/registry";
import type { Actor } from "../actors/Actor";
import { createActor } from "../actors/createActor";
import type { AudioEngine } from "../audio/AudioEngine";
import { Timeline } from "../core/Timeline";
import { FxSystem } from "../fx/FxSystem";
import { Particles } from "../fx/Particles";
import { CameraRig, type ShotSubject } from "../render/CameraRig";
import type { FxOptions, Stage } from "../story/ports";
import type { ActorSpec, AnimClip, CameraShot, FxKind, PropModel, Target, WorldObject } from "../story/schema";
import { ClipActor, loadGltf } from "../actors/GltfActor";
import { buildParts } from "../actors/procedural";
import type { LocationContext, LocationDef, LocationInstance } from "./Location";
import { findPath, freeSpot, inside, type XZ } from "./navigate";
import { holdPose } from "./grip";
import { angleDelta } from "../core/math";
import { fitSeat, seatProfile, type SeatFit, type SeatProfile } from "./seating";

const FOCUS_LIFT = 1.3;
// People standing still keep at least this far apart (centre to centre, metres).
const PERSONAL_SPACE = 1.0;
// Walking up to someone to talk or hand something over stops this far from them.
const TALK_DISTANCE = 1.1;
// Half a body's width, for walking around people.
const BODY = 0.22;
// People walking at the same time keep at least this far apart (centre to centre).
const PASSING = 0.7;
// People nearer than this to a speaker turn their whole body to them.
const TURN_TO_TALK = 3.0;
const UP = new THREE.Vector3(0, 1, 0);
// The share of leg skin that may brush furniture for a moment while sitting
// down (heels against the side of a bed); none may end up inside.
const SWEEP_GRAZE = 0.05;

// The 3D world behind the Stage port: owns the scene, the current location,
// actors, camera, particles and effects, and advances them every frame.
export class ThreeStage implements Stage {
  readonly scene = new THREE.Scene();
  readonly timeline = new Timeline();
  readonly particles = new Particles();
  readonly rig: CameraRig;
  readonly fxs: FxSystem;
  private location: LocationInstance | null = null;
  private locationId: string | null = null;
  private readonly actors = new Map<string, Actor>();
  private readonly explicitLook = new Set<string>();
  // Generated props this story can use, and the ones made so far.
  private propModels: Record<string, PropModel> = {};
  private readonly props = new Map<string, THREE.Object3D>();
  private readonly ctx: LocationContext;
  private time = 0;
  // V4 world-state objects: where each is, who holds it, whether it is visible.
  private objectSpecs: Record<string, WorldObject> = {};
  private readonly objects = new Map<string, { node: THREE.Group; owner: string | null; hidden: boolean; loaded: Promise<void> }>();
  private pmrem: THREE.PMREMGenerator | null = null;
  private readonly envMaps = new Map<string, Promise<THREE.Texture>>();
  private roomEnv: THREE.Texture | null = null;

  constructor(
    private readonly locations: Record<string, LocationDef>,
    readonly audio: AudioEngine,
    overlay: HTMLElement,
    aspect: number,
  ) {
    this.rig = new CameraRig(aspect);
    // Soft fill that travels with the camera keeps faces readable in dark rooms.
    const fill = new THREE.PointLight("#ffe2c4", 0.45, 6, 1.5);
    fill.position.set(0.4, 0.3, 0);
    this.rig.camera.add(fill);
    this.scene.add(this.rig.camera);
    this.particles.addTo(this.scene);
    this.fxs = new FxSystem(this.scene, this.particles, this.timeline, this.rig, audio, overlay);
    this.ctx = {
      particles: this.particles,
      audio,
      timeline: this.timeline,
      actor: (id) => this.actors.get(id),
    };
  }

  // Image-based lighting for metal and glossy surfaces; needs the GL context.
  setupEnvironment(gl: THREE.WebGLRenderer): void {
    this.pmrem = new THREE.PMREMGenerator(gl);
    this.roomEnv = this.pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.roomEnv;
  }

  // Image-based light from a Poly Haven HDRI (sky outdoors, a sunlit room indoors).
  private envMap(kind: string): Promise<THREE.Texture> {
    if (!this.envMaps.has(kind)) {
      const file = kind === "sky" ? "hdri/kloofendal_48d_partly_cloudy_puresky_1k.hdr" : "hdri/lebombo_1k.hdr";
      this.envMaps.set(
        kind,
        new HDRLoader().loadAsync(ASSET_ROOT + file).then((t) => {
          t.mapping = THREE.EquirectangularReflectionMapping;
          const env = this.pmrem ? this.pmrem.fromEquirectangular(t).texture : t;
          t.dispose();
          return env;
        }),
      );
    }
    return this.envMaps.get(kind)!;
  }

  // ---- Stage port ------------------------------------------------------

  async loadLocation(id: string): Promise<void> {
    const def = this.locations[id];
    if (!def) throw new Error(`unknown location ${id}`);
    const covered = this.locationId !== null;
    const loading = def.preload?.();
    if (covered) await this.fxs.fade("#000000", 1, 450);
    await loading;
    if (this.location) {
      this.location.dispose?.();
      this.scene.remove(this.location.root);
      disposeTree(this.location.root);
    }
    this.particles.clear();
    this.seats.clear();
    this.ops.clear();
    this.profiles.clear();
    const loc = def.build(this.ctx);
    for (const m of def.info.marks) {
      if (!loc.marks[m]) throw new Error(`location ${id} declares mark "${m}" but does not build it`);
    }
    this.location = loc;
    this.locationId = id;
    this.scene.add(loc.root);
    this.scene.background = loc.background;
    this.scene.fog = loc.fog;
    this.scene.environmentIntensity = loc.environmentIntensity ?? 0.25;
    this.scene.environment = this.roomEnv;
    if (loc.environment) {
      try {
        this.scene.environment = await this.envMap(loc.environment);
      } catch (e) {
        console.warn("environment map unavailable", e);
      }
    }
    this.restoreObjectsInPlace();
    this.rig.bounds = loc.bounds;
    // Props and architecture that cast shadows are solid enough to block a shot.
    const occluders: THREE.Object3D[] = [];
    loc.root.traverse((o) => {
      if (o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh) && o.castShadow && o.frustumCulled && !o.userData.cutaway) occluders.push(o);
    });
    this.rig.occluders = occluders;
    this.rig.cut(loc.wide.pos, loc.wide.look);
    if (loc.music) this.audio.music(loc.music);
    if (covered) void this.fxs.fade(null, 0, 700);
    else this.fxs.clearOverlay();
  }

  // Builds a location with no cast and lets the camera drift through it.
  async showcase(id: string): Promise<void> {
    await this.loadLocation(id);
    const loc = this.mustLocation();
    this.rig.drift(loc.wide.look, loc.wide.pos);
  }

  currentLocation(): string | null {
    return this.locationId;
  }

  hasActor(id: string): boolean {
    return this.actors.has(id);
  }

  placeActor(id: string, spec: ActorSpec, at: Target): void {
    this.removeActor(id);
    const a = createActor(id, spec);
    a.place(this.standingSpot(id, this.floorPoint(at), at));
    // Face the room's camera side by default so entrances read well.
    a.face(this.location?.wide.pos ?? new THREE.Vector3(0, 0, 10), true);
    this.actors.set(id, a);
    this.scene.add(a.root);
    if (this.hairOf.has(id) && a instanceof RiggedActor) void a.setHair(this.hairOf.get(id) ?? null);
    // Objects this actor already holds go to their hand; again once a rigged
    // actor's skeleton has loaded, because the hand bone exists only then.
    const holdOwned = () => {
      if (this.actors.get(id) !== a) return;
      for (const o of this.objects.values()) if (o.owner === id) this.attachToHand(o.node, a);
    };
    holdOwned();
    const ready = (a as { ready?: Promise<void> }).ready;
    if (ready) void ready.then(holdOwned);
  }

  removeActor(id: string): void {
    const a = this.actors.get(id);
    if (!a) return;
    // A sit still on its way gives up, and the seat is free again.
    this.bump(id);
    this.seats.delete(id);
    a.dispose();
    this.actors.delete(id);
  }

  clearActors(): void {
    for (const id of [...this.actors.keys()]) this.removeActor(id);
  }

  moveActor(id: string, to: Target, run: boolean, instant: boolean): Promise<void> {
    const a = this.need(id);
    // Walking up to someone stops at conversation distance, not in their face.
    const other = typeof to === "string" && to !== id ? this.actors.get(to) : undefined;
    const dest = this.standingSpot(id, this.floorPoint(to), to, other ? other.destination : undefined, a.position);
    const walk = a.moveTo(dest, run, instant, instant ? [] : this.route(a.position, dest, id));
    if (!instant) this.clearWay(id, dest);
    return walk;
  }

  // Someone already walking, whose way passes close to where `id` will now
  // stand, goes round that spot (two people sent off at once plan in turn).
  private clearWay(id: string, spot: THREE.Vector3): void {
    for (const [oid, o] of this.actors) {
      if (oid === id || !o.isMoving || o.posed || !o.root.visible) continue;
      let from = o.position;
      let near = false;
      for (const p of o.pathAhead) {
        if (segmentDistance(spot, from, p) < PASSING) near = true;
        from = p;
      }
      if (near && o.destination.distanceTo(spot) > BODY * 2) o.reroute(this.route(o.position, o.destination, oid));
    }
  }

  // Where an actor can actually stand near `want`: out of the furniture,
  // inside the room, and at least PERSONAL_SPACE from everyone else (where
  // they stand or are walking to). Seats are exempt: sitting is on the piece.
  private standingSpot(id: string, want: THREE.Vector3, at: Target, approach?: THREE.Vector3, from?: THREE.Vector3): THREE.Vector3 {
    if (typeof at === "string" && at.startsWith("seat_")) return want;
    const walk = this.location?.walk;
    // Entrances and exits (offstage, beyond the room) stay where they are.
    const area = walk?.area;
    if (at === "offstage" || (area && (want.x < area.minX || want.x > area.maxX || want.z < area.minZ || want.z > area.maxZ))) return want;
    const others: XZ[] = [];
    for (const [oid, o] of this.actors) if (oid !== id && o.root.visible) others.push([o.destination.x, o.destination.z]);
    const opts = {
      others: approach ? others.filter(([x, z]) => Math.hypot(x - approach.x, z - approach.z) > 0.01) : others,
      space: PERSONAL_SPACE,
      area: walk?.area,
      facing: approach ? { at: [approach.x, approach.z] as XZ, distance: TALK_DISTANCE, from: [(from ?? want).x, (from ?? want).z] as XZ } : undefined,
    };
    // The approached person still counts for spacing, at conversation distance.
    if (approach) opts.others.push([approach.x, approach.z]);
    const [x, z] = freeSpot([want.x, want.z], walk?.obstacles ?? [], opts);
    return new THREE.Vector3(x, want.y, z);
  }

  // The corners to walk through between two floor points, around the place's
  // furniture and the other people standing in it.
  private route(from: THREE.Vector3, to: THREE.Vector3, id?: string): THREE.Vector3[] {
    const walk = this.location?.walk;
    // Around everyone standing, and around where anyone walking will stand:
    // two people sent off together must not plan through each other's stops.
    const people = [...this.actors]
      .filter(([oid, o]) => oid !== id && o.root.visible)
      .map(([, o]) => o.destination)
      .map((p) => ({ minX: p.x - BODY, minZ: p.z - BODY, maxX: p.x + BODY, maxZ: p.z + BODY }));
    const obstacles = [...(walk?.obstacles ?? []), ...people];
    if (!obstacles.length) return [];
    const path = findPath([from.x, from.z], [to.x, to.z], obstacles, { area: walk?.area });
    return path.slice(0, -1).map(([x, z]) => new THREE.Vector3(x, to.y, z));
  }

  lookAt(id: string, at: Target, instant: boolean): void {
    const a = this.need(id);
    this.explicitLook.add(id);
    const p = this.focusPoint(at);
    a.lookAt(p);
    a.face(p, instant);
  }

  playAnim(id: string, clip: AnimClip, hold: boolean, instant: boolean): Promise<void> {
    return this.need(id).play(clip, hold, instant);
  }

  perform(id: string, use: string, hold: boolean, instant: boolean, target?: Target): Promise<void> {
    const a = this.need(id);
    // Using an object one holds brings it out: it becomes the one in the hand.
    const held = typeof target === "string" ? this.objects.get(target) : undefined;
    if (held && held.owner === id && !held.hidden) this.attachToHand(held.node, a);
    if (a instanceof RiggedActor) {
      a.attention = target !== undefined ? this.targetPoint(target) : null;
      if (target !== undefined && !this.isSelf(id, target)) a.face(this.floorPoint(target), instant);
      return a.perform(use, hold, instant);
    }
    return a instanceof ClipActor ? a.perform(use, hold, instant) : Promise.resolve();
  }

  private isSelf(id: string, t: Target): boolean {
    return t === id || (typeof t === "string" && this.objects.get(t)?.owner === id);
  }

  // Waits until every actor and object on stage has loaded its model.
  async settle(): Promise<void> {
    const waits: Promise<unknown>[] = [];
    for (const a of this.actors.values()) if (a instanceof RiggedActor) waits.push(a.ready);
    for (const o of this.objects.values()) waits.push(o.loaded);
    await Promise.all(waits);
  }

  async sit(id: string, at: Target | undefined, instant: boolean): Promise<void> {
    const a = this.need(id);
    // A later stand, or a new room, cancels a sit still on its way.
    const op = this.bump(id);
    // No seat named: the nearest free seat in the room. Without one, stay
    // standing: sitting on nothing puts the legs through whatever is in front.
    if (at === undefined) {
      at = this.freeSeat(id) ?? undefined;
      if (at === undefined) return;
    }
    if (typeof at === "string" && at.startsWith("seat_")) this.seats.set(id, at);
    const seat = this.floorPoint(at);
    const name = typeof at === "string" && at.startsWith("seat_") ? at.slice(5) : null;
    // The seat's front: where someone stands to sit down, and the way they face once seated.
    const front = name ? this.mark(`at_${name}`) : null;
    const facing = this.mark(`${typeof at === "string" ? at : ""}_facing`) ?? (front ? seat.clone().add(front.clone().sub(seat).multiplyScalar(3)) : null) ?? this.focusPoint(this.nearestOther(id) ?? "camera");
    let forward = facing.clone().sub(seat).setY(0);
    if (forward.lengthSq() < 1e-6) forward = new THREE.Vector3(Math.sin(a.facing), 0, Math.cos(a.facing));
    forward.normalize();
    // Where to stop, which way to face and how high to sit: from this body and
    // this seat's real shape. With no clean fit any way round, stay standing.
    let stop = seat;
    if (a instanceof RiggedActor) {
      // Walk to the seat's front while the fit is worked out.
      const [fit] = await Promise.all([this.fitSeat(a, seat, forward), !instant && front ? a.moveTo(front, false, false, this.route(a.position, front, id)) : null]);
      if (op !== this.ops.get(id)) return;
      if (!fit) {
        console.warn(`${id} cannot sit at ${typeof at === "string" ? at : "that spot"} without going through the furniture: standing instead`);
        this.seats.delete(id);
        a.face(facing, instant);
        return;
      }
      forward = fit.forward;
      stop = seat.clone().addScaledVector(forward, fit.t);
      a.seatRaise = fit.lift;
    }
    if (!instant) {
      // From the seat's front: turn round, then step back onto the seat
      // (walking at it would swing a foot into it).
      const backing = !!front && a.position.distanceTo(stop) < 1.0;
      if (backing) {
        a.face(stop.clone().add(forward), false);
        await this.turned(a);
        if (op !== this.ops.get(id)) return;
        if (a instanceof RiggedActor) a.readySit(true);
      }
      await a.moveTo(stop, false, false, backing ? [] : this.route(a.position, stop, id), backing);
    } else a.place(stop);
    if (op !== this.ops.get(id)) {
      if (a instanceof RiggedActor) a.readySit(false);
      return;
    }
    a.face(stop.clone().add(forward), instant);
    if (a instanceof RiggedActor) await a.sit(instant);
    else await a.play("sit", true, instant);
  }

  // Sampled seat surroundings, by seat and direction, for the current room.
  private readonly profiles = new Map<string, Promise<SeatProfile | null>>();
  // Resolves once the actor faces where it is turning to (or after a second).
  private async turned(a: Actor): Promise<void> {
    const t0 = performance.now();
    while (performance.now() - t0 < 1000) {
      if (Math.abs(angleDelta(a.yaw, a.facing)) < 0.15) return;
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
  }

  // Seat marks taken, by actor: kept until that actor stands or the room changes.
  private readonly seats = new Map<string, string>();
  // The latest sit or stand of each actor (an older one still running gives way).
  private readonly ops = new Map<string, number>();
  private opCount = 0;
  private bump(id: string): number {
    const op = ++this.opCount;
    this.ops.set(id, op);
    return op;
  }

  // The seat fit facing the seat's own way, else turned a quarter or half
  // round (the side of a bed, not its foot). Only a fit with no skin inside
  // furniture, seated or while sitting down, is used.
  private async fitSeat(a: RiggedActor, seat: THREE.Vector3, forward: THREE.Vector3): Promise<(SeatFit & { forward: THREE.Vector3 }) | null> {
    const root = this.location?.root;
    const body = root ? await a.seatedBody() : null;
    if (!root || !body) return null;
    for (const turn of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) {
      const dir = forward.clone().applyAxisAngle(UP, turn);
      // Furniture does not move: each seat and direction is sampled once per room.
      const key = `${seat.x.toFixed(2)},${seat.z.toFixed(2)},${Math.atan2(dir.x, dir.z).toFixed(2)}`;
      let profile = this.profiles.get(key);
      if (!profile) this.profiles.set(key, (profile = seatProfile(root, seat, dir)));
      const prof = await profile;
      if (this.location?.root !== root) return null;
      const fit = prof ? fitSeat(body, prof, SWEEP_GRAZE) : null;
      if (!fit || fit.inside > 0 || fit.sweep > SWEEP_GRAZE * body.points.length / 3) continue;
      // Brushing an edge for a moment while sitting down is allowed; ending inside furniture is not.
      return { ...fit, forward: dir };
    }
    return null;
  }

  // The nearest seat mark nobody is sitting on or standing at.
  private freeSeat(id: string): string | null {
    const marks = this.location?.marks ?? {};
    const a = this.need(id);
    let best: string | null = null;
    let bestD = Infinity;
    for (const [k, p] of Object.entries(marks)) {
      if (!k.startsWith("seat_") || k.endsWith("_facing")) continue;
      const taken = [...this.actors].some(([oid, o]) => oid !== id && o.root.visible && (this.seats.get(oid) === k || Math.hypot(o.destination.x - p.x, o.destination.z - p.z) < 0.4));
      const d = Math.hypot(a.position.x - p.x, a.position.z - p.z);
      if (!taken && d < bestD) [best, bestD] = [k, d];
    }
    return best;
  }

  async stand(id: string, instant: boolean): Promise<void> {
    const a = this.need(id);
    this.bump(id);
    this.seats.delete(id);
    if (a instanceof RiggedActor) await a.stand(instant);
    else await a.play("idle", false, instant);
  }

  emote(id: string, emotion: string, instant: boolean): void {
    const a = this.need(id);
    if (a instanceof RiggedActor) a.setEmotion(emotion as Emotion, instant);
  }

  // The current hairstyle of each actor who was restyled: a haircut lasts when
  // the actor is recreated in the next room, and "Try again" puts it back.
  private hairOf = new Map<string, string | null>();
  private hairAtStart = new Map<string, string | null>();

  async restyle(id: string, hair: string | null): Promise<void> {
    const a = this.need(id);
    if (!this.hairAtStart.has(id)) this.hairAtStart.set(id, a instanceof RiggedActor ? a.spec.rigged?.hair ?? null : null);
    this.hairOf.set(id, hair);
    if (a instanceof RiggedActor) await a.setHair(hair);
  }

  private nearestOther(id: string): string | null {
    const a = this.actors.get(id);
    if (!a) return null;
    let best: string | null = null;
    let d = Infinity;
    for (const [oid, o] of this.actors) {
      if (oid === id) continue;
      const k = o.position.distanceTo(a.position);
      if (k < d) [d, best] = [k, oid];
    }
    return best;
  }

  // ---- world-state objects ---------------------------------------------------

  useObjects(specs: Record<string, WorldObject>): void {
    for (const o of this.objects.values()) o.node.removeFromParent();
    this.objects.clear();
    this.objectSpecs = specs;
    for (const [id, spec] of Object.entries(specs)) {
      const node = new THREE.Group();
      node.name = `object:${id}`;
      node.userData.shared = true;
      const loaded = assetById(spec.asset).then(async (asset) => {
        if (!asset?.kit) return console.warn(`object ${id}: unknown asset ${spec.asset}`);
        const m = await kitModel(asset);
        const box = new THREE.Box3().setFromObject(m);
        const size = box.getSize(new THREE.Vector3());
        if (spec.size) m.scale.setScalar(spec.size / Math.max(0.001, size.x, size.y, size.z));
        const b2 = new THREE.Box3().setFromObject(m);
        const c = b2.getCenter(new THREE.Vector3());
        m.position.sub(new THREE.Vector3(c.x, b2.min.y, c.z));
        node.add(m);
        const sz = b2.getSize(new THREE.Vector3());
        node.userData.size = sz;
        node.userData.center = new THREE.Vector3(0, sz.y / 2, 0);
        // Taken before its model loaded: now its size is known, rest it in the palm properly.
        const holder = node.userData.holder as Actor | undefined;
        if (holder && node.parent === holder.socket("hand_r")) this.placeInHand(node, holder);
      });
      this.objects.set(id, { node, owner: null, hidden: spec.hidden, loaded });
    }
    this.resetObjects();
  }

  // Back to the story's starting state (a fresh start or a retry from the top).
  resetObjects(): void {
    for (const [id, o] of this.objects) {
      const spec = this.objectSpecs[id];
      o.owner = spec.owner ?? null;
      o.hidden = spec.hidden;
    }
    this.restoreObjectsInPlace();
  }

  // Puts every object where its state says (after a location change or reset).
  private restoreObjectsInPlace(): void {
    for (const [id, o] of this.objects) {
      const spec = this.objectSpecs[id];
      o.node.visible = !o.hidden;
      if (o.owner) {
        const holder = this.actors.get(o.owner);
        if (holder) this.attachToHand(o.node, holder);
        else o.node.removeFromParent();
      } else if (o.node.userData.placedAt) {
        if (o.node.userData.placedAt === this.locationId) this.scene.add(o.node);
        else o.node.removeFromParent();
      } else if (spec.at !== undefined && this.location && (spec.place ?? this.locationId) === this.locationId && this.canResolve(spec.at)) {
        this.scene.add(o.node);
        o.node.position.copy(this.floorPoint(spec.at)).setY(spec.y);
        o.node.rotation.set(0, spec.yaw, 0);
      } else o.node.removeFromParent();
    }
  }

  private canResolve(t: Target): boolean {
    return Array.isArray(t) || !!this.mark(t) || this.actors.has(t);
  }

  // One object shows in a hand at a time: the last one taken or used. The
  // others stay owned (and in the hand) but out of sight, as if pocketed.
  private attachToHand(node: THREE.Object3D, actor: Actor): void {
    const hand = actor.socket("hand_r");
    hand.add(node);
    for (const o of this.objects.values()) {
      if (o.node === node) o.node.visible = !o.hidden;
      else if (o.node.parent === hand) o.node.visible = false;
    }
    this.placeInHand(node, actor);
  }

  // Rests an object in the palm, turned by its shape (see grip.ts). Before its
  // model has loaded the size is unknown: the load places it again.
  private placeInHand(node: THREE.Object3D, actor: Actor): void {
    const hand = node.parent;
    if (!hand) return;
    const s = hand.getWorldScale(new THREE.Vector3()).x || 1;
    node.scale.setScalar(1 / s);
    const frame = actor instanceof RiggedActor ? actor.handFrame() : null;
    const size = node.userData.size as THREE.Vector3 | undefined;
    if (frame && size) {
      const pose = holdPose(size, node.userData.center as THREE.Vector3, frame, s);
      node.position.copy(pose.position);
      node.quaternion.copy(pose.quaternion);
      node.userData.grip = pose.kind;
      node.userData.gripped = true;
    } else {
      node.userData.gripped = false;
      node.position.set(0.09 / s, 0.02 / s, 0);
      node.rotation.set(0, 0, 0);
      node.userData.grip = "small";
    }
    node.userData.holder = actor;
  }

  // Each rigged actor knows what its right hand visibly holds (for the grip and carry pose).
  private updateHolds(): void {
    const held = new Map<Actor, string>();
    for (const o of this.objects.values()) {
      const holder = o.node.userData.holder as Actor | undefined;
      if (holder && o.owner && o.node.visible && !o.hidden && o.node.parent === holder.socket("hand_r")) held.set(holder, o.node.userData.grip);
    }
    for (const a of this.actors.values()) if (a instanceof RiggedActor) a.hold = (held.get(a) as RiggedActor["hold"]) ?? null;
  }

  snapshotObjects(): unknown {
    const objects = [...this.objects].map(([id, o]) => [id, o.owner, o.hidden, o.node.userData.placedAt ? [o.node.userData.placedAt, ...o.node.position.toArray()] : null] as const);
    return { objects, hair: [...this.hairOf] };
  }

  restoreObjects(snapshot: unknown): void {
    const snap = snapshot as { objects: [string, string | null, boolean, [string, number, number, number] | null][]; hair: [string, string | null][] };
    const hair = new Map(snap.hair);
    for (const id of new Set([...this.hairOf.keys(), ...hair.keys()])) {
      const want = hair.has(id) ? hair.get(id)! : this.hairAtStart.get(id) ?? null;
      const a = this.actors.get(id);
      if (a instanceof RiggedActor && want !== (this.hairOf.has(id) ? this.hairOf.get(id) : this.hairAtStart.get(id) ?? null)) void a.setHair(want);
    }
    this.hairOf = hair;
    for (const [id, owner, hidden, placed] of snap.objects) {
      const o = this.objects.get(id);
      if (!o) continue;
      o.owner = owner;
      o.hidden = hidden;
      o.node.userData.placedAt = placed ? placed[0] : null;
      if (placed) {
        o.node.position.set(placed[1], placed[2], placed[3]);
        o.node.scale.setScalar(1);
        o.node.rotation.set(0, this.objectSpecs[id].yaw, 0);
      }
    }
    this.restoreObjectsInPlace();
  }

  objectState(id: string): { owner: string | null; hidden: boolean } | undefined {
    const o = this.objects.get(id);
    return o ? { owner: o.owner, hidden: o.hidden } : undefined;
  }

  revealObject(id: string, visible: boolean): void {
    const o = this.objects.get(id);
    if (!o) return this.setProp(id, visible ? "shown" : "hidden");
    o.hidden = !visible;
    this.restoreObjectsInPlace();
  }

  openObject(id: string, open: boolean, instant: boolean): void {
    // Doors, chests and other location props with open/closed states.
    if (!this.objects.has(id)) this.mustLocation().setProp(id, open ? "open" : "closed", instant);
  }

  shot(kind: string, on: Target | undefined, withTarget: Target | undefined, ms: number): Promise<void> {
    const map: Record<string, CameraShot> = { establishing: "wide", wide: "wide", medium: "medium", two: "two", ots: "over", reaction: "close", close: "close", detail: "close", high: "high", low: "low" };
    if (kind === "detail" && on !== undefined) {
      const p = this.targetPoint(on);
      // A held object is framed from in front of the person holding it.
      const holder = typeof on === "string" ? this.objects.get(on)?.owner : null;
      const yaw = holder ? this.actors.get(holder)?.root.rotation.y : undefined;
      return this.rig.frame({ shot: "close", subject: { point: p, height: 0.9, yaw }, wide: this.mustLocation().wide }, ms);
    }
    return this.camera(map[kind] ?? "medium", on, withTarget, kind === "establishing" ? Math.max(ms, 1600) : ms);
  }

  private targetPoint(t: Target): THREE.Vector3 {
    if (typeof t === "string") {
      const o = this.objects.get(t);
      if (o && o.node.parent) return o.node.getWorldPosition(new THREE.Vector3());
      const a = this.actors.get(t);
      if (a) return a.headPosition(new THREE.Vector3()).add(new THREE.Vector3(0, -a.height * 0.25, 0));
    }
    return this.focusPoint(t);
  }

  useProps(models: Record<string, PropModel>): void {
    for (const p of this.props.values()) p.removeFromParent();
    this.props.clear();
    this.propModels = models;
  }

  takeProp(prop: string, actor: string): void {
    const o = this.objects.get(prop);
    if (o) {
      o.owner = actor;
      o.hidden = false;
      o.node.userData.placedAt = null;
      this.attachToHand(o.node, this.need(actor));
      o.node.visible = true;
      return;
    }
    this.need(actor).socket("hand_r").add(this.prop(prop));
  }

  async giveProp(prop: string, from: string, to: string, instant: boolean): Promise<void> {
    const o = this.objects.get(prop);
    if (o) {
      const giver = this.need(from);
      const taker = this.need(to);
      if (!o.node.parent || !o.node.visible) this.attachToHand(o.node, giver);
      if (!instant) {
        const start = o.node.getWorldPosition(new THREE.Vector3());
        this.scene.attach(o.node);
        const end = new THREE.Vector3();
        await this.timeline.tween(650, (u) => {
          taker.socket("hand_r").getWorldPosition(end);
          o.node.position.lerpVectors(start, end, u * u * (3 - 2 * u));
        });
      }
      o.owner = to;
      this.attachToHand(o.node, taker);
      return;
    }
    const p = this.prop(prop);
    const hand = this.need(to).socket("hand_r");
    if (!p.parent) this.need(from).socket("hand_r").add(p);
    if (!instant) {
      // Lift the prop out of the giver's hand and carry it across in world space.
      const start = p.getWorldPosition(new THREE.Vector3());
      this.scene.attach(p);
      const end = new THREE.Vector3();
      await this.timeline.tween(600, (u) => {
        hand.getWorldPosition(end);
        p.position.lerpVectors(start, end, u * u * (3 - 2 * u));
      });
    }
    hand.attach(p);
    p.position.set(0, 0, 0);
  }

  putProp(prop: string, at: Target): void {
    const o = this.objects.get(prop);
    if (o) {
      const spec = this.objectSpecs[prop];
      const dest = this.floorPoint(at);
      // On furniture marks the object sits at table height.
      const onTable = typeof at === "string" && /^(at_|on_)/.test(at);
      this.scene.add(o.node);
      o.node.scale.setScalar(1);
      o.node.position.copy(dest).setY(onTable ? 0.82 : spec.y);
      o.node.rotation.set(0, spec.yaw, 0);
      o.owner = null;
      o.node.userData.placedAt = this.locationId;
      return;
    }
    const p = this.prop(prop);
    this.scene.attach(p);
    p.position.copy(this.floorPoint(at));
    p.rotation.set(0, 0, 0);
  }

  // A generated prop, scaled so its longest side matches its size; the
  // model drops in when its file has loaded.
  private prop(id: string): THREE.Object3D {
    let p = this.props.get(id);
    if (p) return p;
    const model = this.propModels[id];
    if (!model) throw new Error(`unknown prop ${id}`);
    p = new THREE.Group();
    p.name = `prop:${id}`;
    p.userData.shared = true;
    this.props.set(id, p);
    const holder = p;
    if (model.parts) {
      p.add(buildParts({ parts: model.parts }));
      return p;
    }
    void loadGltf(model.url!).then((g) => {
      const body = g.scene.clone(true);
      const size = new THREE.Box3().setFromObject(body).getSize(new THREE.Vector3());
      body.scale.setScalar(model.size / Math.max(0.001, size.x, size.y, size.z));
      body.traverse((o) => (o.castShadow = true));
      holder.add(body);
    });
    return p;
  }

  setSpeaking(id: string, speaking: boolean): void {
    const a = this.need(id);
    a.speaking = speaking;
    if (!speaking) return;
    // Conversation blocking: listeners turn to the speaker; the speaker
    // addresses the nearest listener unless the story aimed them elsewhere.
    const head = a.headPosition(new THREE.Vector3());
    let nearest: Actor | null = null;
    let best = Infinity;
    for (const [oid, o] of this.actors) {
      if (oid === id) continue;
      const d = o.position.distanceTo(a.position);
      if (d < best && o.spec.kind === "human") {
        best = d;
        nearest = o;
      }
      if (!this.explicitLook.has(oid) && o.spec.kind === "human" && d < 8) {
        o.lookAt(head);
        // Close enough to be in the conversation: turn the body too, not just the head.
        if (d < TURN_TO_TALK && this.free(o)) o.face(a.position, false);
      }
    }
    if (!this.explicitLook.has(id) && nearest) {
      a.lookAt(nearest.headPosition(new THREE.Vector3()));
      if (best < TURN_TO_TALK && this.free(a)) a.face(nearest.position, false);
    }
  }

  // Standing still, not seated or frozen in a pose: free to turn to someone.
  private free(a: Actor): boolean {
    return !a.isMoving && !a.posed && !(a instanceof RiggedActor && a.seated);
  }

  async camera(shot: CameraShot, on: Target | undefined, withTarget: Target | undefined, ms: number): Promise<void> {
    const loc = this.mustLocation();
    const subject = on !== undefined ? this.subject(on) : undefined;
    const other = withTarget !== undefined ? this.subject(withTarget) : undefined;
    await this.rig.frame({ shot, subject, other, wide: loc.wide }, ms);
    const followable = shot === "close" || shot === "medium" || shot === "low" || shot === "high";
    if (followable && typeof on === "string" && this.actors.has(on)) {
      const actor = this.actors.get(on)!;
      const live: ShotSubject = { point: new THREE.Vector3() };
      Object.defineProperty(live, "point", { get: () => actor.headPosition(new THREE.Vector3()) });
      this.rig.follow(live);
    }
  }

  fx(kind: FxKind, o: FxOptions): Promise<void> {
    return this.fxs.run(kind, {
      from: o.from !== undefined ? this.castPoint(o.from) : undefined,
      to: o.to !== undefined ? this.hitPoint(o.to) : undefined,
      at: o.at !== undefined ? this.hitPoint(o.at) : undefined,
      color: o.color ?? "#ffd27a",
      ms: o.ms,
    });
  }

  setProp(prop: string, state: string): void {
    this.mustLocation().setProp(prop, state, false);
  }

  sfx(name: string): void {
    this.audio.sfx(name);
  }

  music(name: string): void {
    this.audio.music(name);
  }

  resetLook(): void {
    this.explicitLook.clear();
    for (const a of this.actors.values()) a.lookAt(null);
  }

  // ---- frame -------------------------------------------------------------

  update(dt: number): void {
    this.time += dt;
    this.timeline.update(dt);
    this.location?.update(dt, this.time);
    this.updateHolds();
    this.giveWay();
    for (const a of this.actors.values()) a.update(dt);
    this.separate(dt);
    this.fxs.update(dt);
    this.particles.update(dt);
    this.rig.update(dt);
    this.location?.cutaway?.(this.rig.camera.position);
  }

  // Two people whose walks cross: the one who started later slows and lets
  // the other pass, as people do in a doorway.
  private giveWay(): void {
    const on = [...this.actors.values()].filter((a) => a.root.visible && a.root.parent);
    for (const a of on) a.pace = 1;
    for (let i = 0; i < on.length; i++)
      for (let j = i + 1; j < on.length; j++) {
        const a = on[i];
        const b = on[j];
        if (!a.isMoving || !b.isMoving) continue;
        const d = Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z);
        if (d > 1.4) continue;
        // Closing in: both heading towards where the other is.
        const ta = a.destination.clone().sub(a.position);
        const tb = b.destination.clone().sub(b.position);
        const ab = b.position.clone().sub(a.position);
        if (ta.dot(ab) > 0 || tb.dot(ab) < 0) b.pace = Math.min(b.pace, Math.max(0.05, (d - PASSING) / 0.7));
      }
  }

  // Walkers step aside from anyone closer than PASSING: a walker takes the
  // whole step around someone standing, two walkers share it. Never into furniture.
  private separate(dt: number): void {
    const on = [...this.actors.values()].filter((a) => a.root.visible && a.root.parent);
    const obstacles = this.location?.walk?.obstacles ?? [];
    for (const a of on) {
      if (!a.isMoving) continue;
      const push = new THREE.Vector3();
      for (const b of on) {
        if (b === a) continue;
        const dx = a.position.x - b.position.x;
        const dz = a.position.z - b.position.z;
        const d = Math.hypot(dx, dz);
        if (d >= PASSING || d < 1e-4) continue;
        const share = b.isMoving ? 0.5 : 1;
        push.x += (dx / d) * (PASSING - d) * share;
        push.z += (dz / d) * (PASSING - d) * share;
        // Walking into each other: each also steps to their own right, so
        // two people meeting head-on pass instead of pushing straight back.
        const ahead = a.destination.clone().sub(a.position);
        ahead.y = 0;
        if (b.isMoving && ahead.lengthSq() > 1e-6 && ahead.x * -dx + ahead.z * -dz > 0) {
          ahead.normalize();
          push.x += -ahead.z * (PASSING - d) * 0.5;
          push.z += ahead.x * (PASSING - d) * 0.5;
        }
      }
      if (push.lengthSq() < 1e-8) continue;
      push.clampLength(0, 2.5 * dt);
      const x = a.root.position.x + push.x;
      const z = a.root.position.z + push.z;
      if (!inside(x, z, obstacles)) a.root.position.set(x, a.root.position.y, z);
    }
  }

  // ---- target resolution ---------------------------------------------------

  private need(id: string): Actor {
    const a = this.actors.get(id);
    if (!a) throw new Error(`actor ${id} is not on stage`);
    return a;
  }

  private mustLocation(): LocationInstance {
    if (!this.location) throw new Error("no location loaded");
    return this.location;
  }

  private mark(name: string): THREE.Vector3 | undefined {
    return this.location?.marks[name];
  }

  floorPoint(t: Target): THREE.Vector3 {
    if (Array.isArray(t)) return new THREE.Vector3(t[0], 0, t[1]);
    const m = this.mark(t);
    if (m) return m.clone();
    const a = this.actors.get(t);
    if (a) return a.position.clone();
    // A world object: the floor below it, wherever it is (in a hand or on a table).
    const o = this.objects.get(t);
    if (o?.node.parent) return o.node.getWorldPosition(new THREE.Vector3()).setY(0);
    // A known object that is not in this room (the validator reports it): look
    // at the room's centre rather than stop the film.
    if (o) {
      console.warn(`object "${t}" is not in this room`);
      return this.mark("center")?.clone() ?? new THREE.Vector3();
    }
    throw new Error(`cannot resolve target "${t}"`);
  }

  focusPoint(t: Target): THREE.Vector3 {
    if (typeof t === "string") {
      const a = this.actors.get(t);
      if (a) return a.headPosition(new THREE.Vector3());
      if (t === "camera") return this.rig.camera.position.clone();
      const o = this.objects.get(t);
      if (o?.node.parent) return o.node.getWorldPosition(new THREE.Vector3());
    }
    const p = this.floorPoint(t);
    if (p.y < 0.05) p.y += FOCUS_LIFT;
    return p;
  }

  private castPoint(t: Target): THREE.Vector3 {
    const a = typeof t === "string" ? this.actors.get(t) : undefined;
    return a ? a.castPoint(new THREE.Vector3()) : this.focusPoint(t);
  }

  private hitPoint(t: Target): THREE.Vector3 {
    const a = typeof t === "string" ? this.actors.get(t) : undefined;
    if (a) return a.headPosition(new THREE.Vector3()).add(new THREE.Vector3(0, -a.height * 0.18, 0));
    return this.floorPoint(t);
  }

  private subject(t: Target): ShotSubject {
    const a = typeof t === "string" ? this.actors.get(t) : undefined;
    if (a) return { point: a.headPosition(new THREE.Vector3()), yaw: a.facing, height: a.height };
    // Places get wider framing than faces.
    return { point: this.focusPoint(t), height: 2.6 };
  }

  actor(id: string): Actor | undefined {
    return this.actors.get(id);
  }
}

function disposeTree(root: THREE.Object3D): void {
  root.traverse((o) => {
    // Generated models share geometry with a cache; they are not freed here.
    if (o.userData.shared) return;
    if (o instanceof THREE.Mesh || o instanceof THREE.Points) {
      o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose();
        m.dispose();
      }
    }
  });
}

// Distance on the floor from p to the segment a-b.
function segmentDistance(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = dx * dx + dz * dz;
  const t = len > 1e-9 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len)) : 0;
  return Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t));
}
