import { expandAction, type ActionRegistry } from "./actions";
import type { Beat, Scene, Story, Target } from "./schema";
import catalogue from "../assets/catalogue.json";

const KIT_USES: Record<string, string[]> = catalogue.uses;
const KIT_ASSETS: Record<string, string> = catalogue.assets;

// Static facts a location exposes so stories can be checked without a renderer.
export interface LocationInfo {
  marks: readonly string[];
  props: Readonly<Record<string, readonly string[]>>;
  // Words in a text that suggest this place (used by the novel pipeline).
  keywords?: readonly string[];
}

export type LocationRegistryInfo = Readonly<Record<string, LocationInfo>>;

export interface ValidationIssue {
  scene?: string;
  message: string;
}

// Checks the rules the game design depends on:
// - every reference (scene, actor, location, mark, prop state) resolves
// - a choice has exactly one correct option
// - a wrong option is a dead end: its branch reaches an ending without another choice
// - a correct option leads on (never straight into a losing ending)
// - the graph has no cycles and every scene is reachable from the start
export function validateStory(story: Story, locations: LocationRegistryInfo, actions: ActionRegistry = {}): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const scenes = story.scenes;

  if (!scenes[story.start]) issues.push({ message: `start scene "${story.start}" does not exist` });

  for (const [id, scene] of Object.entries(scenes)) {
    checkScene(id, scene, story, locations, issues, actions);
  }

  for (const [id, scene] of Object.entries(scenes)) {
    if (!scene.choice) continue;
    for (const opt of scene.choice.options) {
      if (!scenes[opt.goto]) continue;
      const branch = walkLinear(opt.goto, scenes);
      if (opt.correct) {
        if (branch.ending && branch.ending.kind !== "victory") {
          issues.push({ scene: id, message: `correct option "${opt.label}" leads to a ${branch.ending.kind} ending` });
        }
      } else {
        if (branch.choiceAt) {
          issues.push({
            scene: id,
            message: `wrong option "${opt.label}" must end the run, but reaches a choice at "${branch.choiceAt}"`,
          });
        } else if (branch.ending?.kind === "victory") {
          issues.push({ scene: id, message: `wrong option "${opt.label}" leads to a victory ending` });
        }
      }
    }
  }

  issues.push(...checkGraph(story));
  issues.push(...checkObjects(story, locations));
  issues.push(...checkContinuity(story));
  return issues;
}

// V4: rigged actors name real kit parts; world objects name real kit assets.
function checkObjects(story: Story, locations: LocationRegistryInfo): ValidationIssue[] {
  const out: ValidationIssue[] = [];
  for (const [id, a] of Object.entries(story.actors)) {
    if (!a.rigged) continue;
    for (const part of [...a.rigged.outfit, a.rigged.hair, a.rigged.beard]) {
      if (part && !KIT_ASSETS[part]) out.push({ message: `actor ${id}: unknown character part "${part}"` });
    }
    if (a.rigged.idle && !KIT_USES[a.rigged.idle]) out.push({ message: `actor ${id}: unknown idle "${a.rigged.idle}"` });
  }
  for (const [id, o] of Object.entries(story.objects ?? {})) {
    if (!KIT_ASSETS[o.asset]) out.push({ message: `object ${id}: unknown asset "${o.asset}"` });
    if (o.owner && !story.actors[o.owner]) out.push({ message: `object ${id}: owner "${o.owner}" is not an actor` });
    if (o.owner && o.at !== undefined) out.push({ message: `object ${id}: starts both held and at a place` });
    if (o.place && !locations[o.place]) out.push({ message: `object ${id}: unknown place "${o.place}"` });
    if (typeof o.at === "string" && o.place && locations[o.place] && !locations[o.place].marks.includes(o.at)) {
      out.push({ message: `object ${id}: "${o.at}" is not a mark in ${o.place}` });
    }
  }
  for (const [id, p] of Object.entries(story.places ?? {})) {
    for (const piece of (p as { pieces?: { asset: string }[] }).pieces ?? []) {
      if (!KIT_ASSETS[piece.asset]) out.push({ message: `place ${id}: unknown asset "${piece.asset}"` });
    }
  }
  return out;
}

interface WorldState {
  owner: Map<string, string | null>;
  hidden: Map<string, boolean>;
  seated: Set<string>;
  // Where an object nobody holds lies; null: it has no place and is drawn everywhere.
  place: Map<string, string | null>;
}

// Follows every path through the story with the world state (who holds which
// object, what is visible, who is seated) and reports beats that contradict it:
// giving an object the giver does not hold, taking one someone else holds,
// standing up when not seated, an object that is used while still hidden.
function checkContinuity(story: Story): ValidationIssue[] {
  const objects = story.objects ?? {};
  if (!Object.keys(objects).length && !Object.values(story.scenes).some((s) => s.beats.some((b) => "sit" in b))) return [];
  const out = new Map<string, ValidationIssue>();
  const report = (scene: string, message: string) => out.set(`${scene}|${message}`, { scene, message });
  const init: WorldState = {
    owner: new Map(Object.entries(objects).map(([id, o]) => [id, o.owner ?? null])),
    hidden: new Map(Object.entries(objects).map(([id, o]) => [id, o.hidden])),
    seated: new Set(),
    place: new Map(Object.entries(objects).map(([id, o]) => [id, o.place ?? null])),
  };
  const visit = (id: string, st: WorldState, depth: number, prevLocation: string | null) => {
    const scene = story.scenes[id];
    if (!scene || depth > 200) return;
    const w: WorldState = { owner: new Map(st.owner), hidden: new Map(st.hidden), seated: new Set(prevLocation === scene.location ? st.seated : []), place: new Map(st.place) };
    const present = new Set(Object.keys(scene.cast));
    // An object can be targeted only where it is: in the hand of someone on
    // stage, or lying in this location (the stage cannot find it elsewhere).
    const reachable = (o: string) => {
      const holder = w.owner.get(o);
      if (holder) return present.has(holder);
      const at = w.place.get(o);
      return at === null || at === undefined || at === scene.location;
    };
    const step = (b: Beat, path: string) => {
      if ("together" in b) return b.together.forEach((x, i) => step(x, `${path}.together[${i}]`));
      const known = (o: string) => o in objects;
      if ("spawn" in b) present.add(b.spawn);
      for (const key of ["to", "target", "on", "at", "take"] as const) {
        const t = (b as Record<string, unknown>)[key];
        if (typeof t === "string" && known(t) && !reachable(t)) {
          const holder = w.owner.get(t);
          report(id, `${path}: "${t}" is not here (${holder ? `${holder} holds it and is not on stage` : `it lies in ${w.place.get(t)}`})`);
        }
      }
      if ("take" in b && known(b.take)) {
        const holder = w.owner.get(b.take);
        if (holder && holder !== b.actor) report(id, `${path}: ${b.actor} takes "${b.take}" but ${holder} is holding it (use give)`);
        if (w.hidden.get(b.take)) report(id, `${path}: "${b.take}" is taken while hidden (reveal it first)`);
        w.owner.set(b.take, b.actor);
        w.hidden.set(b.take, false);
      }
      if ("give" in b && known(b.give)) {
        if (w.owner.get(b.give) !== b.from) report(id, `${path}: ${b.from} gives "${b.give}" but does not hold it`);
        w.owner.set(b.give, b.to);
      }
      if ("put" in b && known(b.put)) {
        if (!w.owner.get(b.put)) report(id, `${path}: "${b.put}" is put down but nobody holds it`);
        w.owner.set(b.put, null);
        w.place.set(b.put, scene.location);
      }
      if ("reveal" in b && known(b.reveal)) w.hidden.set(b.reveal, false);
      if ("hide" in b && known(b.hide)) w.hidden.set(b.hide, true);
      if ("sit" in b) w.seated.add(b.sit);
      if ("stand" in b) {
        if (!w.seated.has(b.stand)) report(id, `${path}: ${b.stand} stands up but is not seated`);
        w.seated.delete(b.stand);
      }
      if (("move" in b) && w.seated.has(b.move)) report(id, `${path}: ${b.move} walks while seated (add a stand beat)`);
    };
    scene.beats.forEach((b, i) => step(b, `beats[${i}]`));
    for (const next of successors(scene)) visit(next, w, depth + 1, scene.location);
  };
  visit(story.start, init, 0, null);
  return [...out.values()];
}

function checkScene(
  id: string,
  scene: Scene,
  story: Story,
  locations: LocationRegistryInfo,
  issues: ValidationIssue[],
  actions: ActionRegistry,
): void {
  const loc = locations[scene.location];
  if (!loc) {
    issues.push({ scene: id, message: `unknown location "${scene.location}"` });
    return;
  }
  const present = new Set(Object.keys(scene.cast));
  const err = (message: string) => issues.push({ scene: id, message });

  const checkActor = (actor: string, where: string) => {
    if (!story.actors[actor]) err(`${where}: unknown actor "${actor}"`);
    else if (!present.has(actor)) err(`${where}: actor "${actor}" is not on stage`);
  };
  const checkTarget = (t: Target | undefined, where: string) => {
    if (t === undefined || Array.isArray(t)) return;
    // An actor who is not on stage cannot be framed or targeted. World objects
    // can be walked to, looked at and framed (the stage resolves where they are).
    if (!loc.marks.includes(t) && !present.has(t) && !story.objects?.[t]) {
      err(`${where}: "${t}" is not a mark in ${scene.location} or an actor on stage`);
    }
  };

  for (const [actor, at] of Object.entries(scene.cast)) {
    if (!story.actors[actor]) err(`cast: unknown actor "${actor}"`);
    checkTarget(at, `cast.${actor}`);
  }

  const visit = (beat: Beat, path: string) => {
    if ("together" in beat) return beat.together.forEach((b, i) => visit(b, `${path}.together[${i}]`));
    if ("act" in beat) {
      const def = actions[beat.act];
      if (!def) return err(`${path}: unknown action "${beat.act}"`);
      checkActor(beat.actor, path);
      if (def.params.includes("target")) {
        if (!beat.target) return err(`${path}: action "${beat.act}" needs a target`);
        checkActor(beat.target, path);
      }
      // The expanded steps must be valid in this scene too.
      try {
        expandAction(def, beat).forEach((b, i) => visit(b, `${path}<${beat.act}>[${i}]`));
      } catch (e) {
        err(`${path}: action "${beat.act}" expands to an invalid beat: ${(e as Error).message.slice(0, 120)}`);
      }
      return;
    }
    if ("say" in beat) checkActor(beat.say, path);
    if ("move" in beat) {
      checkActor(beat.move, path);
      checkTarget(beat.to, path);
    }
    if ("look" in beat) {
      checkActor(beat.look, path);
      checkTarget(beat.at, path);
    }
    if ("clip" in beat) checkActor(beat.anim, path);
    if ("camera" in beat) {
      checkTarget(beat.on, path);
      checkTarget(beat.with, path);
    }
    if ("fx" in beat) {
      checkTarget(beat.from, path);
      checkTarget(beat.to, path);
      checkTarget(beat.at, path);
    }
    if ("prop" in beat) {
      const states = loc.props[beat.prop];
      if (!states) err(`${path}: unknown prop "${beat.prop}" in ${scene.location}`);
      else if (!states.includes(beat.state)) err(`${path}: prop "${beat.prop}" has no state "${beat.state}"`);
    }
    if ("perform" in beat && story.actors[beat.perform]?.rigged) {
      checkActor(beat.perform, path);
      if (!KIT_USES[beat.use]) err(`${path}: "${beat.use}" is not a known action (see the uses catalogue)`);
      if (beat.target !== undefined && !(typeof beat.target === "string" && story.objects?.[beat.target])) checkTarget(beat.target, path);
    } else if ("perform" in beat) {
      checkActor(beat.perform, path);
      const spec = story.actors[beat.perform];
      const uses = spec?.model?.uses ?? spec?.built?.uses;
      if (!uses) err(`${path}: "${beat.perform}" has no generated model to perform with`);
      else if (!uses[beat.use]) err(`${path}: "${beat.perform}" has no clip for "${beat.use}"`);
      else if (spec.built && !spec.built.clips[uses[beat.use]]) err(`${path}: "${beat.perform}" has no clip named "${uses[beat.use]}"`);
    }
    const checkProp = (prop: string) => {
      if (!story.props?.[prop] && !story.objects?.[prop]) err(`${path}: unknown prop "${prop}"`);
    };
    const checkObject = (o: string) => {
      if (!story.objects?.[o] && !loc.props[o]) err(`${path}: unknown object "${o}"`);
    };
    if ("sit" in beat) {
      checkActor(beat.sit, path);
      checkTarget(beat.at, path);
    }
    if ("stand" in beat) checkActor(beat.stand, path);
    if ("emote" in beat) checkActor(beat.emote, path);
    if ("restyle" in beat) {
      checkActor(beat.restyle, path);
      if (!story.actors[beat.restyle]?.rigged) err(`${path}: only a kit-built (rigged) actor can change hairstyle`);
      if (beat.hair !== null && KIT_ASSETS[beat.hair] !== "character/hair") err(`${path}: "${beat.hair}" is not a hairstyle in the asset kit`);
    }
    if ("reveal" in beat) checkObject(beat.reveal);
    if ("hide" in beat) checkObject(beat.hide);
    if ("open" in beat) checkObject(beat.open);
    if ("close" in beat) checkObject(beat.close);
    if ("shot" in beat) {
      if (!(typeof beat.on === "string" && story.objects?.[beat.on])) checkTarget(beat.on, path);
      checkTarget(beat.with, path);
    }
    if ("take" in beat) {
      checkProp(beat.take);
      checkActor(beat.actor, path);
    }
    if ("give" in beat) {
      checkProp(beat.give);
      checkActor(beat.from, path);
      checkActor(beat.to, path);
    }
    if ("put" in beat) {
      checkProp(beat.put);
      checkTarget(beat.at, path);
    }
    if ("spawn" in beat) {
      if (!story.actors[beat.spawn]) err(`${path}: unknown actor "${beat.spawn}"`);
      present.add(beat.spawn);
      checkTarget(beat.at, path);
    }
    if ("despawn" in beat) {
      checkActor(beat.despawn, path);
      present.delete(beat.despawn);
    }
  };
  scene.beats.forEach((b, i) => visit(b, `beats[${i}]`));

  if (scene.choice) {
    const correct = scene.choice.options.filter((o) => o.correct).length;
    if (correct !== 1) err(`choice must have exactly one correct option (has ${correct})`);
    for (const o of scene.choice.options) {
      if (!story.scenes[o.goto]) err(`choice option "${o.label}" goes to unknown scene "${o.goto}"`);
    }
  }
  if (scene.goto && !story.scenes[scene.goto]) err(`goto unknown scene "${scene.goto}"`);
}

// Follows goto links until a choice or an ending.
function walkLinear(
  from: string,
  scenes: Story["scenes"],
): { ending?: Scene["ending"]; choiceAt?: string } {
  const seen = new Set<string>();
  let id: string | undefined = from;
  while (id && scenes[id] && !seen.has(id)) {
    seen.add(id);
    const s: Scene = scenes[id];
    if (s.choice) return { choiceAt: id };
    if (s.ending) return { ending: s.ending };
    id = s.goto;
  }
  return {};
}

export function successors(scene: Scene): string[] {
  if (scene.choice) return scene.choice.options.map((o) => o.goto);
  if (scene.goto) return [scene.goto];
  return [];
}

function checkGraph(story: Story): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const state = new Map<string, "visiting" | "done">();

  const dfs = (id: string, trail: string[]) => {
    const scene = story.scenes[id];
    if (!scene) return;
    const st = state.get(id);
    if (st === "visiting") {
      issues.push({ scene: id, message: `cycle: ${[...trail, id].join(" -> ")}` });
      return;
    }
    if (st === "done") return;
    state.set(id, "visiting");
    for (const next of successors(scene)) dfs(next, [...trail, id]);
    state.set(id, "done");
  };
  dfs(story.start, []);

  for (const id of Object.keys(story.scenes)) {
    if (!state.has(id)) issues.push({ scene: id, message: "scene is unreachable from start" });
  }
  return issues;
}
