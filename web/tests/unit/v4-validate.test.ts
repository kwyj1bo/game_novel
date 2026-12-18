import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseStory, type Story } from "../../src/engine/story/schema";
import { validateStory } from "../../src/engine/story/validate";
import { ACTIONS, LOCATION_INFO, storyLocations } from "../../src/locations";

// V4 rules: rigged actors, world objects, composed places and continuity.
const DEMO_A = "src/content/v4/sea-chest.story.json";

function check(raw: unknown): string[] {
  const story = parseStory(raw);
  const own = Object.fromEntries(Object.values(storyLocations(story)).map((l) => [l.id, l.info]));
  return validateStory(story, { ...LOCATION_INFO, ...own }, ACTIONS).map((i) => `${i.scene ?? "-"}: ${i.message}`);
}

const demo = (): any => JSON.parse(readFileSync(DEMO_A, "utf8"));

// A small V4 story: two rigged actors in a composed room with a coin and a chest.
function tiny(beats: unknown[]): any {
  const look = (body: string) => ({ body, outfit: [`outfit.${body}.peasant.body`], palette: { skin: "#e0b090", hair: "#402010" } });
  return {
    id: "t",
    title: "T",
    version: 4,
    start: "a",
    actors: { ann: { name: "Ann", height: 1.6, rigged: look("female") }, tom: { name: "Tom", height: 1.8, rigged: look("male") } },
    objects: { coin: { asset: "props.Coin", name: "a coin", place: "room", at: "center", hidden: true } },
    places: {
      room: {
        title: "Room",
        kind: "interior",
        size: [8, 6],
        lighting: "daylight",
        pieces: [
          { asset: "props.Chest_Wood", at: [1, -2], name: "chest" },
          { asset: "props.Bench", at: [-2, -2.4], name: "bench", seat: true },
        ],
      },
    },
    scenes: { a: { location: "room", cast: { ann: "center", tom: "entrance" }, beats, ending: { kind: "victory", title: "e", text: "e" } } },
  };
}

describe("V4 validation", () => {
  it("accepts the hand-made Demo A", () => {
    expect(check(demo())).toEqual([]);
  });

  it("rejects a semantic action that is not in the uses catalogue", () => {
    expect(check(tiny([{ perform: "ann", use: "moonwalk" }])).join()).toMatch(/not a known action/);
  });

  it("lets actors walk to and look at world objects", () => {
    expect(check(tiny([{ reveal: "coin" }, { move: "ann", to: "coin" }, { look: "tom", at: "coin" }]))).toEqual([]);
  });

  it("finds a walk to an object that lies in another room", () => {
    const story = tiny([{ move: "ann", to: "coin" }]);
    story.objects.coin = { asset: "props.Coin", name: "a coin", place: "cellar", at: "center" };
    expect(check(story).join()).toMatch(/"coin" is not here \(it lies in cellar\)/);
  });

  it("finds an object targeted while its holder is off stage", () => {
    const story = tiny([{ look: "ann", at: "coin" }]);
    story.objects.coin = { asset: "props.Coin", name: "a coin", owner: "mother" };
    expect(check(story).join()).toMatch(/mother holds it and is not on stage/);
  });

  it("finds an object taken while it is still hidden", () => {
    expect(check(tiny([{ take: "coin", actor: "ann" }])).join()).toMatch(/hidden/);
  });

  it("finds an object taken from someone else's hand", () => {
    const msgs = check(tiny([{ reveal: "coin" }, { take: "coin", actor: "ann" }, { take: "coin", actor: "tom" }]));
    expect(msgs.join()).toMatch(/ann/);
  });

  it("finds a give by someone who does not hold the object", () => {
    expect(check(tiny([{ reveal: "coin" }, { give: "coin", from: "tom", to: "ann" }])).join()).toMatch(/give/);
  });

  it("finds walking while seated and standing when not seated", () => {
    const seated = check(tiny([{ sit: "tom", at: "seat_bench" }, { move: "tom", to: "center" }]));
    expect(seated.join()).toMatch(/walks while seated/);
    expect(check(tiny([{ stand: "ann" }])).join()).toMatch(/not seated/);
    expect(check(tiny([{ sit: "tom", at: "seat_bench" }, { stand: "tom" }, { move: "tom", to: "center" }]))).toEqual([]);
  });

  it("only opens what can open", () => {
    expect(check(tiny([{ open: "chest" }]))).toEqual([]);
    expect(check(tiny([{ open: "bench" }])).length).toBeGreaterThan(0);
  });

  it("accepts a haircut with a kit hairstyle and rejects anything else", () => {
    expect(check(tiny([{ restyle: "ann", hair: "hair.buzzed_female" }]))).toEqual([]);
    expect(check(tiny([{ restyle: "ann", hair: null }]))).toEqual([]);
    expect(check(tiny([{ restyle: "ann", hair: "props.Coin" }])).join()).toMatch(/not a hairstyle/);
  });

  it("names the marks a composed place offers for its named pieces", () => {
    expect(check(tiny([{ move: "ann", to: "at_chest" }, { sit: "tom", at: "seat_bench" }]))).toEqual([]);
    expect(check(tiny([{ move: "ann", to: "at_wardrobe" }])).join()).toMatch(/not a mark/);
  });

  it("rejects an object that starts in a hand and on the floor at once", () => {
    const s = tiny([]);
    s.objects.coin.owner = "ann";
    expect(check(s).join()).toMatch(/coin/);
  });

  it("keeps world state per branch: a wrong branch does not see the right branch's take", () => {
    const s = demo() as Story & any;
    // In the 'caught' branch nobody has taken the packet; taking it from Jim there must fail.
    s.scenes.caught.beats.push({ give: "packet", from: "jim", to: "mother" });
    expect(check(s).some((m) => m.startsWith("caught"))).toBe(true);
  });
});

describe("character age", () => {
  it("defaults to adult, accepts the four ages and rejects others", () => {
    const raw = JSON.parse(readFileSync(DEMO_A, "utf8"));
    const story = parseStory(raw);
    expect(story.actors.jim.rigged?.age).toBe("child");
    expect(story.actors.mother.rigged?.age).toBe("adult");
    expect(story.actors.pew.rigged?.age).toBe("older");
    const bad = structuredClone(raw);
    bad.actors.jim.rigged.age = "toddler";
    expect(() => parseStory(bad)).toThrow();
  });
});
