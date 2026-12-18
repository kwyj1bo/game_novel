import { z } from "zod";
import { PresetSchema } from "../assets/preset";

// A "target" is either a named mark in the location, an actor id, or a raw [x, z] floor point.
const Target = z.union([z.string(), z.tuple([z.number(), z.number()])]);
export type Target = z.infer<typeof Target>;

export const ANIM_CLIPS = [
  "idle",
  "wave",
  "point",
  "cast",
  "nod",
  "shake",
  "cower",
  "fall",
  "kneel",
  "jump",
  "struggle",
  "reach",
  "drink",
  "celebrate",
  "play_flute",
  "laugh",
  "unwrap",
  "crumble",
  // two-person interactions
  "pat",
  "hug",
  "push",
  "stagger",
  "give",
  "sit",
  "lean",
  // creature clips
  "sleep",
  "wake",
  "lunge",
  "roar",
] as const;
export type AnimClip = (typeof ANIM_CLIPS)[number];

export const CAMERA_SHOTS = ["wide", "close", "medium", "two", "over", "low", "high", "orbit", "pov"] as const;
export type CameraShot = (typeof CAMERA_SHOTS)[number];

export const FX_KINDS = [
  "spell",
  "burst",
  "fire",
  "smoke",
  "flash",
  "sparkles",
  "shake",
  "fade_out",
  "fade_in",
  "red_out",
] as const;
export type FxKind = (typeof FX_KINDS)[number];

const SayBeat = z.object({
  say: z.string(),
  text: z.string().min(1),
  // Speak through this actor under another name (a voice from offstage, a possessed host).
  as: z.string().optional(),
  color: z.string().optional(),
  anim: z.enum(ANIM_CLIPS).optional(),
  mood: z.enum(["calm", "urgent", "scared", "angry", "whisper"]).optional(),
});
const NarrateBeat = z.object({ narrate: z.string().min(1) });
const MoveBeat = z.object({
  move: z.string(),
  to: Target,
  run: z.boolean().optional(),
  // Move without waiting for arrival.
  async: z.boolean().optional(),
});
const LookBeat = z.object({ look: z.string(), at: Target });
const AnimBeat = z.object({
  anim: z.string(),
  clip: z.enum(ANIM_CLIPS),
  hold: z.boolean().optional(),
  async: z.boolean().optional(),
});
const CameraBeat = z.object({
  camera: z.enum(CAMERA_SHOTS),
  on: Target.optional(),
  with: Target.optional(),
  ms: z.number().nonnegative().optional(),
});
const FxBeat = z.object({
  fx: z.enum(FX_KINDS),
  from: Target.optional(),
  to: Target.optional(),
  at: Target.optional(),
  color: z.string().optional(),
  ms: z.number().nonnegative().optional(),
  async: z.boolean().optional(),
});
const WaitBeat = z.object({ wait: z.number().nonnegative() });
const SfxBeat = z.object({ sfx: z.string() });
const MusicBeat = z.object({ music: z.string() });
const PropBeat = z.object({ prop: z.string(), state: z.string() });
const SpawnBeat = z.object({ spawn: z.string(), at: Target });
const DespawnBeat = z.object({ despawn: z.string() });
// Plays a generated actor's clip for a use ("talk", "hands over the coins").
const PerformBeat = z.object({ perform: z.string(), use: z.string(), target: Target.optional(), hold: z.boolean().optional(), async: z.boolean().optional() });
// Props: appears in an actor's hand, passes from one hand to another, is put down at a spot.
const TakeBeat = z.object({ take: z.string(), actor: z.string() });
const GiveBeat = z.object({ give: z.string(), from: z.string(), to: z.string() });
const PutBeat = z.object({ put: z.string(), at: Target });
// V4 world state and performance.
const SitBeat = z.object({ sit: z.string(), at: Target.optional() });
const StandBeat = z.object({ stand: z.string() });
export const EMOTIONS = ["calm", "happy", "sad", "angry", "afraid", "surprised", "tense"] as const;
const EmoteBeat = z.object({ emote: z.string(), emotion: z.enum(EMOTIONS) });
// A rigged actor's hairstyle changes (a haircut); null removes the hair.
const RestyleBeat = z.object({ restyle: z.string(), hair: z.string().nullable() });
const RevealBeat = z.object({ reveal: z.string() });
const HideBeat = z.object({ hide: z.string() });
const OpenBeat = z.object({ open: z.string() });
const CloseBeat = z.object({ close: z.string() });
export const SHOTS = ["establishing", "wide", "medium", "two", "ots", "reaction", "close", "detail", "high", "low"] as const;
const ShotBeat = z.object({ shot: z.enum(SHOTS), on: Target.optional(), with: Target.optional(), ms: z.number().nonnegative().optional() });
// Performs an action asset from the manifest with its parameters.
const ActBeat = z.object({ act: z.string(), actor: z.string(), target: z.string().optional(), object: z.string().optional() });

export type Beat =
  | z.infer<typeof SayBeat>
  | z.infer<typeof NarrateBeat>
  | z.infer<typeof MoveBeat>
  | z.infer<typeof LookBeat>
  | z.infer<typeof AnimBeat>
  | z.infer<typeof CameraBeat>
  | z.infer<typeof FxBeat>
  | z.infer<typeof WaitBeat>
  | z.infer<typeof SfxBeat>
  | z.infer<typeof MusicBeat>
  | z.infer<typeof PropBeat>
  | z.infer<typeof SpawnBeat>
  | z.infer<typeof DespawnBeat>
  | z.infer<typeof ActBeat>
  | z.infer<typeof PerformBeat>
  | z.infer<typeof TakeBeat>
  | z.infer<typeof GiveBeat>
  | z.infer<typeof PutBeat>
  | z.infer<typeof SitBeat>
  | z.infer<typeof StandBeat>
  | z.infer<typeof EmoteBeat>
  | z.infer<typeof RestyleBeat>
  | z.infer<typeof RevealBeat>
  | z.infer<typeof HideBeat>
  | z.infer<typeof OpenBeat>
  | z.infer<typeof CloseBeat>
  | z.infer<typeof ShotBeat>
  | { together: Beat[] };

export const BeatSchema: z.ZodType<Beat> = z.lazy(() =>
  z.union([
    SayBeat.strict(),
    NarrateBeat.strict(),
    MoveBeat.strict(),
    LookBeat.strict(),
    AnimBeat.strict(),
    CameraBeat.strict(),
    FxBeat.strict(),
    WaitBeat.strict(),
    SfxBeat.strict(),
    MusicBeat.strict(),
    PropBeat.strict(),
    SpawnBeat.strict(),
    DespawnBeat.strict(),
    ActBeat.strict(),
    PerformBeat.strict(),
    TakeBeat.strict(),
    GiveBeat.strict(),
    PutBeat.strict(),
    SitBeat.strict(),
    StandBeat.strict(),
    EmoteBeat.strict(),
    RestyleBeat.strict(),
    RevealBeat.strict(),
    HideBeat.strict(),
    OpenBeat.strict(),
    CloseBeat.strict(),
    ShotBeat.strict(),
    z.object({ together: z.array(BeatSchema).min(1) }).strict(),
  ]),
);

export const ChoiceOptionSchema = z
  .object({
    label: z.string().min(1),
    correct: z.boolean(),
    goto: z.string(),
  })
  .strict();

export const ChoiceSchema = z
  .object({
    prompt: z.string().min(1),
    seconds: z.number().positive().default(10),
    options: z.array(ChoiceOptionSchema).min(2).max(3),
  })
  .strict();

export const EndingSchema = z
  .object({
    kind: z.enum(["death", "failure", "victory"]),
    title: z.string(),
    text: z.string(),
  })
  .strict();

export const SceneSchema = z
  .object({
    title: z.string().optional(),
    location: z.string(),
    // actor id -> starting target (mark or [x, z]).
    cast: z.record(z.string(), Target).default({}),
    beats: z.array(BeatSchema).default([]),
    // Exactly one of these ends the scene.
    choice: ChoiceSchema.optional(),
    goto: z.string().optional(),
    ending: EndingSchema.optional(),
  })
  .strict()
  .refine((s) => [s.choice, s.goto, s.ending].filter(Boolean).length === 1, {
    message: "scene must end with exactly one of: choice, goto, ending",
  });

// A rigged GLB and the GLB files holding its animation clips; `uses` maps what
// the story asks for ("idle", "walk", "talk", "hands over the coins") to a clip name.
export const GeneratedModelSchema = z
  .object({
    url: z.string(),
    clips: z.array(z.string()).default([]),
    uses: z.record(z.string(), z.string()).default({}),
    height: z.number().positive(),
  })
  .strict();
export type GeneratedModel = z.infer<typeof GeneratedModelSchema>;

// Models the studio's model builds from shapes: a part sits on a joint (or the
// root), in metres, turned in degrees.
const Vec3 = z.tuple([z.number(), z.number(), z.number()]);
export const ModelPartSchema = z
  .object({
    joint: z.string(),
    shape: z.enum(["box", "sphere", "capsule", "cylinder", "cone", "torus"]),
    size: Vec3,
    offset: Vec3,
    rotation: Vec3,
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    roughness: z.number().min(0).max(1).optional(),
    metal: z.number().min(0).max(1).optional(),
    glow: z.boolean().optional(),
  })
  .strict();
export type ModelPart = z.infer<typeof ModelPartSchema>;
export const PartsModelSchema = z.object({ parts: z.array(ModelPartSchema).min(1) }).strict();
export type PartsModel = z.infer<typeof PartsModelSchema>;

// Joint controls in degrees (which ones apply depends on the joint).
const JointPoseSchema = z
  .object({
    raise: z.number(), spread: z.number(), twist: z.number(), bend: z.number(), lift: z.number(),
    nod: z.number(), turn: z.number(), tilt: z.number(), lean: z.number(),
  })
  .partial()
  .strict(); // fmt: skip
export type JointPose = z.infer<typeof JointPoseSchema>;
export const RigSchema = z
  .object({
    height: z.number().positive(),
    shoulders: z.number().positive().default(1),
    hips: z.number().positive().default(1),
    arms: z.number().positive().default(1),
    legs: z.number().positive().default(1),
  })
  .strict();
export type Rig = z.infer<typeof RigSchema>;
// A character the studio built: skeleton, parts, keyframe clips, and which clip plays for each use.
export const BuiltModelSchema = z
  .object({
    rig: RigSchema,
    parts: z.array(ModelPartSchema).min(1),
    clips: z.record(
      z.string(),
      z
        .object({
          duration: z.number().positive(),
          loop: z.boolean().default(false),
          keys: z.array(z.object({ t: z.number().nonnegative(), joints: z.record(z.string(), JointPoseSchema), drop: z.number().optional() }).strict()).min(1),
        })
        .strict(),
    ),
    uses: z.record(z.string(), z.string()).default({}),
  })
  .strict();
export type BuiltModel = z.infer<typeof BuiltModelSchema>;

// A generated object: a GLB scaled so its longest side is `size` metres, or shapes built to scale.
export const PropModelSchema = z
  .object({ url: z.string().optional(), parts: z.array(ModelPartSchema).optional(), size: z.number().positive(), held: z.boolean().default(false) })
  .strict()
  .refine((p) => !!p.url !== !!p.parts, { message: "a prop has a url or parts" });
export type PropModel = z.infer<typeof PropModelSchema>;

// A set built from generated pieces: a floor, walls or sky, light, and models placed at [x, z].
export const SetSchema = z
  .object({
    indoor: z.boolean(),
    size: z.tuple([z.number().positive(), z.number().positive()]),
    floor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    wall: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    light: z.enum(["day", "dusk", "night"]),
    pieces: z
      .array(
        z
          .object({ url: z.string().optional(), parts: z.array(ModelPartSchema).optional(), at: z.tuple([z.number(), z.number()]), yaw: z.number().default(0), size: z.number().positive() })
          .strict(),
      )
      .default([]),
  })
  .strict();
export type GeneratedSet = z.infer<typeof SetSchema>;

// A rigged character from the V4 asset kit (see assets/registry.ts): base body,
// outfit and hair parts, palette. No objects in hand unless the story gives one.
const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const AGES = ["child", "teen", "adult", "older"] as const;
export type Age = (typeof AGES)[number];
export const RiggedSchema = z
  .object({
    body: z.enum(["male", "female"]),
    outfit: z.array(z.string()).default([]),
    // Which of the outfit's three colourways (1-3).
    outfitStyle: z.number().int().min(1).max(3).default(1),
    hair: z.string().optional(),
    beard: z.string().optional(),
    palette: z.object({ skin: Hex, hair: Hex, tint: Hex.optional() }).strict(),
    // Width of the frame relative to the base body (0.85 slim - 1.15 broad).
    build: z.number().min(0.8).max(1.2).default(1),
    // Resting idle use ("idle", "idle_arms_folded").
    idle: z.string().optional(),
    // Expressive speakers gesture while talking; reserved ones stay still.
    manner: z.enum(["expressive", "reserved"]).default("expressive"),
    // Age shapes the body: a child has a larger head, shorter legs and narrower
    // shoulders; an older person stoops a little and walks more slowly.
    age: z.enum(AGES).default("adult"),
  })
  .strict();
export type RiggedSpec = z.infer<typeof RiggedSchema>;

export const ActorSpecSchema = z
  .object({
    name: z.string(),
    kind: z.enum(["human", "dog3", "troll", "dog", "cat", "owl", "dragon", "centaur", "unicorn"]).default("human"),
    // Translucent and glowing (ghosts).
    ghost: z.boolean().default(false),
    height: z.number().positive().default(1.6),
    robe: z.string().default("#222222"),
    trim: z.string().optional(),
    skin: z.string().default("#e8c4a0"),
    hair: z.string().default("#3a2a1a"),
    hairStyle: z.enum(["messy", "short", "long", "bushy", "bun", "bald", "turban", "ginger_mop"]).default("short"),
    eyes: z.string().default("#3a5a2a"),
    glasses: z.enum(["none", "round", "halfmoon", "square"]).default("none"),
    beard: z.enum(["none", "short", "long"]).default("none"),
    // Students wear the school jumper and shirt under the robe.
    outfit: z.enum(["student", "adult"]).default("student"),
    hat: z.enum(["none", "witch"]).default("none"),
    scar: z.boolean().default(false),
    // Carries a wand (procedural figures only). Hands are empty by default.
    wand: z.boolean().optional(),
    voice: z.number().default(1),
    // Picks a matching spoken voice; without it the pitch decides.
    gender: z.enum(["m", "f"]).optional(),
    subtitleColor: z.string().default("#ffffff"),
    // A generated, rigged model (a GLB) or one built from shapes: drawn instead of the procedural figure.
    model: GeneratedModelSchema.optional(),
    built: BuiltModelSchema.optional(),
    rigged: RiggedSchema.optional(),
  })
  .strict();

export const StoryMetaSchema = z
  .object({
    generator: z.string(),
    mode: z.enum(["deterministic", "cinematic", "experimental", "hand-made"]),
    preset: z.string().optional(),
    provenance: z.enum(["ai", "hand-made", "rules"]),
    source: z.object({ title: z.string(), author: z.string().optional(), chapter: z.string().optional(), license: z.string().optional() }).strict().optional(),
    created: z.string().optional(),
    note: z.string().optional(),
  })
  .strict();

export const WorldObjectSchema = z
  .object({
    asset: z.string(),
    name: z.string().optional(),
    // Longest side in metres (the asset is scaled to it).
    size: z.number().positive().optional(),
    holdable: z.boolean().default(true),
    // Exactly one of at / owner says where it starts; hidden objects appear with a reveal beat.
    at: Target.optional(),
    // The location `at` refers to (objects lying in other places are not drawn).
    place: z.string().optional(),
    owner: z.string().optional(),
    hidden: z.boolean().default(false),
    yaw: z.number().default(0),
    // Lifted above the floor (on a table: 0.78).
    y: z.number().default(0),
  })
  .strict();
export type WorldObject = z.infer<typeof WorldObjectSchema>;

export const StorySchema = z
  .object({
    // Lets editors find story.schema.json; ignored by the engine.
    $schema: z.string().optional(),
    id: z.string(),
    title: z.string(),
    subtitle: z.string().optional(),
    start: z.string(),
    actors: z.record(z.string(), ActorSpecSchema),
    scenes: z.record(z.string(), SceneSchema),
    // Places this story brings with it (made for its book): a preset, or a generated set.
    sceneries: z
      .record(
        z.string(),
        z
          .object({ title: z.string(), preset: PresetSchema.optional(), set: SetSchema.optional() })
          .strict()
          .refine((s) => !!s.preset !== !!s.set, { message: "a scenery has a preset or a set" }),
      )
      .optional(),
    // Generated objects that can be held, handed over or put down.
    props: z.record(z.string(), PropModelSchema).optional(),
    // V4: format version and where the story came from.
    version: z.number().int().optional(),
    meta: StoryMetaSchema.optional(),
    // V4 world-state objects from the asset kit: where each starts, who holds it.
    objects: z.record(z.string(), WorldObjectSchema).optional(),
    // V4 places composed from the asset kit (see world/compose.ts).
    places: z.record(z.string(), z.any()).optional(),
  })
  .strict();

export type ChoiceOption = z.infer<typeof ChoiceOptionSchema>;
export type Choice = z.infer<typeof ChoiceSchema>;
export type Ending = z.infer<typeof EndingSchema>;
export type Scene = z.infer<typeof SceneSchema>;
export type ActorSpec = z.infer<typeof ActorSpecSchema>;
export type Story = z.infer<typeof StorySchema>;

export function parseStory(raw: unknown): Story {
  return StorySchema.parse(raw);
}

// Helpers to narrow beats without repeating `in` checks everywhere.
export function beatKind(beat: Beat): string {
  return Object.keys(beat).find((k) => BEAT_KEYS.has(k)) ?? "unknown";
}

const BEAT_KEYS = new Set([
  "say",
  "narrate",
  "move",
  "look",
  "anim",
  "camera",
  "fx",
  "wait",
  "sfx",
  "music",
  "prop",
  "spawn",
  "despawn",
  "act",
  "perform",
  "take",
  "give",
  "put",
  "sit",
  "stand",
  "emote",
  "reveal",
  "hide",
  "open",
  "close",
  "shot",
  "together",
]);
