import type { EndingAction, Hud, Stage } from "../../src/engine/story/ports";
import type { Choice, Ending, Story } from "../../src/engine/story/schema";

// Records everything the director does so tests can assert on it.
export class FakeStage implements Stage {
  log: string[] = [];
  location: string | null = null;
  actors = new Map<string, unknown>();
  props = new Map<string, string>();
  // World-state objects: who holds each (null = lying somewhere).
  owners = new Map<string, string | null>();
  seated = new Set<string>();

  async loadLocation(id: string) {
    this.location = id;
    this.props.clear();
    this.log.push(`load:${id}`);
  }
  currentLocation() {
    return this.location;
  }
  hasActor(id: string) {
    return this.actors.has(id);
  }
  placeActor(id: string, _spec: unknown, at: unknown) {
    this.actors.set(id, at);
    this.log.push(`place:${id}@${String(at)}`);
  }
  removeActor(id: string) {
    this.actors.delete(id);
    this.log.push(`remove:${id}`);
  }
  clearActors() {
    this.actors.clear();
  }
  async moveActor(id: string, to: unknown, _run: boolean, instant: boolean) {
    this.actors.set(id, to);
    this.log.push(`move:${id}->${String(to)}${instant ? "!" : ""}`);
  }
  lookAt() {}
  async playAnim(id: string, clip: string) {
    this.log.push(`anim:${id}:${clip}`);
  }
  setSpeaking() {}
  async camera(shot: string) {
    this.log.push(`camera:${shot}`);
  }
  async fx(kind: string) {
    this.log.push(`fx:${kind}`);
  }
  setProp(prop: string, state: string) {
    this.props.set(prop, state);
    this.log.push(`prop:${prop}=${state}`);
  }
  async perform(id: string, use: string) {
    this.log.push(`perform:${id}:${use}`);
  }
  takeProp(prop: string, actor: string) {
    this.owners.set(prop, actor);
    this.log.push(`take:${actor}:${prop}`);
  }
  async giveProp(prop: string, from: string, to: string) {
    this.owners.set(prop, to);
    this.log.push(`give:${prop}:${from}->${to}`);
  }
  putProp(prop: string, at: unknown) {
    this.owners.set(prop, null);
    this.log.push(`put:${prop}@${String(at)}`);
  }
  async settle() {}
  async sit(id: string, at: unknown, instant: boolean) {
    this.seated.add(id);
    this.log.push(`sit:${id}${at ? `@${String(at)}` : ""}${instant ? "!" : ""}`);
  }
  async stand(id: string) {
    this.seated.delete(id);
    this.log.push(`stand:${id}`);
  }
  async restyle(id: string, hair: string | null) {
    this.log.push(`restyle:${id}:${hair}`);
  }
  emote(id: string, emotion: string) {
    this.log.push(`emote:${id}:${emotion}`);
  }
  revealObject(id: string, visible: boolean) {
    this.log.push(`${visible ? "reveal" : "hide"}:${id}`);
  }
  openObject(id: string, open: boolean) {
    this.log.push(`${open ? "open" : "close"}:${id}`);
  }
  async shot(kind: string) {
    this.log.push(`shot:${kind}`);
  }
  snapshotObjects() {
    return new Map(this.owners);
  }
  restoreObjects(s: unknown) {
    this.owners = new Map(s as Map<string, string | null>);
    this.log.push("restore-objects");
  }
  sfx() {}
  music() {}
  resetLook() {}
}

// Answers choices and endings from scripted queues.
export class FakeHud implements Hud {
  lines: string[] = [];
  endings: Ending[] = [];
  constructor(
    private choices: number[],
    private endingActions: EndingAction[],
  ) {}
  async showTitle(_s: Story) {}
  async sceneCard() {}
  async showLine(_speaker: unknown, text: string) {
    this.lines.push(text);
  }
  hideLine() {}
  async showChoice(_c: Choice) {
    const next = this.choices.shift();
    if (next === undefined) throw new Error("no more scripted choices");
    return next;
  }
  async showEnding(ending: Ending): Promise<EndingAction> {
    this.endings.push(ending);
    const next = this.endingActions.shift();
    if (next === undefined) throw new StopRun();
    return next;
  }
}

export class StopRun extends Error {}

export const LOCATIONS = {
  hall: { marks: ["a", "b", "door"], props: { door: ["open", "closed"] } },
  pit: { marks: ["a", "b"], props: {} },
};

export function makeStory(): Story {
  return {
    id: "t",
    title: "Test",
    start: "s1",
    actors: {
      harry: actor("Harry"),
      ron: actor("Ron"),
    },
    scenes: {
      s1: {
        location: "hall",
        cast: { harry: "a", ron: "b" },
        beats: [{ say: "harry", text: "Hi" }, { prop: "door", state: "open" }],
        goto: "s2",
      },
      s2: {
        location: "hall",
        cast: { harry: "a", ron: "b" },
        beats: [{ move: "harry", to: "door" }],
        choice: {
          prompt: "Which?",
          seconds: 5,
          options: [
            { label: "Right", correct: true, goto: "ok" },
            { label: "Wrong", correct: false, goto: "bad" },
          ],
        },
      },
      bad: {
        location: "hall",
        cast: { harry: "a" },
        beats: [{ anim: "harry", clip: "fall" }],
        ending: { kind: "death", title: "Dead", text: "x" },
      },
      ok: {
        location: "pit",
        cast: { harry: "a" },
        beats: [{ narrate: "Down we go" }],
        ending: { kind: "victory", title: "Win", text: "y" },
      },
    },
  };
}

function actor(name: string) {
  return {
    name,
    kind: "human" as const,
    height: 1.6,
    robe: "#000",
    skin: "#fff",
    hair: "#000",
    hairStyle: "short" as const,
    eyes: "#000",
    glasses: "none" as const,
    beard: "none" as const,
    outfit: "student" as const,
    hat: "none" as const,
    ghost: false,
    scar: false,
    voice: 1,
    subtitleColor: "#fff",
  };
}
