// Merges the kit outputs into web/public/assets/v4/registry.json: every asset
// with provenance and licence, the animation clips that really exist, and the
// semantic action catalogue (use -> clip candidates + procedural layers).
// Fails if the catalogue names a clip the libraries do not have.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { OUT, RAW } from "./lib.mjs";

const chars = JSON.parse(readFileSync(join(OUT, "parts/characters.json"), "utf8"));
const env = JSON.parse(readFileSync(join(OUT, "parts/environment.json"), "utf8"));

// Outfit colour variants: the packs ship three base-colour textures per outfit.
const OUTFIT_TEX = join(RAW, "modular-character-outfits-fantasy/x/Modular Character Outfits - Fantasy[Standard]/Textures");
const variants = {};
mkdirSync(join(OUT, "chars/tex"), { recursive: true });
for (const outfit of ["Peasant", "Ranger"]) {
  variants[outfit.toLowerCase()] = [];
  for (const [i, name] of [`T_${outfit}_BaseColor.png`, `T_${outfit}_2_BaseColor.png`, `T_${outfit}_3_BaseColor.png`].entries()) {
    const out = `chars/tex/${outfit.toLowerCase()}_${i + 1}.webp`;
    await sharp(join(OUTFIT_TEX, outfit, name)).resize(1024, 1024).webp({ quality: 82 }).toFile(join(OUT, out));
    variants[outfit.toLowerCase()].push(out);
  }
}

// Image-based lighting (Poly Haven, CC0).
mkdirSync(join(OUT, "hdri"), { recursive: true });
const HDRI = [
  ["kloofendal_48d_partly_cloudy_puresky", "sky", "Daylight sky, partly cloudy"],
  ["lebombo", "interior", "Sunlit interior with windows"],
];
const hdri = [];
for (const [id, use, description] of HDRI) {
  const src = join(RAW, `polyhaven/${id}_1k.hdr`);
  if (!existsSync(src)) continue;
  copyFileSync(src, join(OUT, `hdri/${id}_1k.hdr`));
  hdri.push({ id: `hdri.${id}`, category: "lighting", subcategory: "hdri", file: `hdri/${id}_1k.hdr`, use, description,
    source: { url: `https://polyhaven.com/a/${id}`, license: "CC0-1.0", pack: "Poly Haven" }, tags: [use], genres: ["any"] });
}

// Semantic uses. `clips` are tried in order; `layer` is a procedural pose layer
// the engine adds on top (gaze, arm aim, posture), for actions no clip covers.
// `loop` uses replace the idle; one-shots play once and return.
const USES = {
  idle: { clips: ["Idle_Loop"], loop: true },
  idle_arms_folded: { clips: ["Idle_FoldArms_Loop"], loop: true },
  idle_lantern: { clips: ["Idle_Lantern_Loop"], loop: true },
  talk: { clips: ["Idle_Talking_Loop"], loop: true },
  walk: { clips: ["Walk_Loop"], loop: true, speed: 1.25 },
  walk_formal: { clips: ["Walk_Formal_Loop"], loop: true, speed: 1.2 },
  walk_carry: { clips: ["Walk_Carry_Loop"], loop: true, speed: 1.1 },
  run: { clips: ["Jog_Fwd_Loop"], loop: true, speed: 3.1 },
  sprint: { clips: ["Sprint_Loop"], loop: true, speed: 5.5 },
  crouch_idle: { clips: ["Crouch_Idle_Loop"], loop: true },
  crouch_walk: { clips: ["Crouch_Fwd_Loop"], loop: true, speed: 1.0 },
  sit_down: { clips: ["Sitting_Enter"] },
  sit_idle: { clips: ["Sitting_Idle_Loop"], loop: true },
  sit_talk: { clips: ["Sitting_Talking_Loop"], loop: true },
  stand_up: { clips: ["Sitting_Exit"] },
  nod: { clips: ["Yes"], description: "nods yes / agrees" },
  shake_head: { clips: ["Idle_No_Loop"], once: true, description: "shakes head / refuses / disagrees" },
  pick_up: { clips: ["PickUp_Table"], description: "picks something up from a table or surface" },
  interact: { clips: ["Interact"], description: "reaches forward to use, take, hand over or place something" },
  give: { clips: ["Interact"], layer: "reach_target", description: "hands an object to someone" },
  receive: { clips: ["Interact"], layer: "reach_target", description: "takes an object offered by someone" },
  put_down: { clips: ["PickUp_Table"], description: "puts something down on a surface" },
  open_container: { clips: ["Chest_Open"], description: "opens a chest, box or trunk" },
  open_door: { clips: ["Interact"], description: "opens or closes a door" },
  eat_drink: { clips: ["Consume"], description: "eats or drinks" },
  kneel_work: { clips: ["Fixing_Kneeling"], description: "kneels and works at something low" },
  flinch: { clips: ["Hit_Chest"], description: "startled recoil" },
  hit_head: { clips: ["Hit_Head"] },
  knocked_back: { clips: ["Hit_Knockback"] },
  collapse: { clips: ["Death01"], description: "collapses / falls down (hold for unconscious or dead)" },
  get_up: { clips: ["LayToIdle"], description: "gets up from lying on the ground" },
  celebrate: { clips: ["Dance_Loop"], once: true, description: "joyful celebration" },
  push: { clips: ["Push_Loop"], once: true },
  punch: { clips: ["Punch_Cross"] },
  throw: { clips: ["OverhandThrow"] },
  jump: { clips: ["Jump_Start"] },
  roll: { clips: ["Roll"] },
  climb: { clips: ["ClimbUp_1m"] },
  sword_attack: { clips: ["Sword_Attack"], genres: ["fantasy", "historical", "adventure"] },
  sword_block: { clips: ["Sword_Block"], genres: ["fantasy", "historical", "adventure"] },
  chop_wood: { clips: ["TreeChopping_Loop"], once: true },
  harvest: { clips: ["Farm_Harvest"] },
  cast_spell: { clips: ["Spell_Simple_Shoot"], genres: ["fantasy"], description: "casts a spell (fantasy only)" },
  phone_call: { clips: ["Idle_TalkingPhone_Loop"], loop: true, genres: ["contemporary"] },
  // Composed: an idle base plus a procedural layer (no clip in the libraries does these alone).
  point: { clips: ["Idle_Loop"], layer: "point_target", description: "points at a person, object or place" },
  wave: { clips: ["Idle_Loop"], layer: "wave", description: "waves a greeting" },
  look_around: { clips: ["Idle_Loop"], layer: "look_around", description: "looks around the place" },
  read: { clips: ["Idle_Loop"], layer: "read", description: "holds a letter or book and reads it" },
  write: { clips: ["Sitting_Idle_Loop"], layer: "write", seated: true, description: "writes at a desk (seated)" },
  listen: { clips: ["Idle_Loop"], layer: "attend", description: "listens attentively" },
  think: { clips: ["Idle_FoldArms_Loop"], layer: "head_down", description: "thinks, weighs a decision" },
  sad: { clips: ["Idle_Loop"], layer: "sad", description: "sadness, grief, disappointment" },
  afraid: { clips: ["Idle_Loop"], layer: "afraid", description: "fear, shrinking back" },
  angry: { clips: ["Idle_Loop"], layer: "angry", description: "anger, confrontation" },
  surprised: { clips: ["Hit_Chest"], layer: "surprised", description: "surprise or shock" },
  hug: { clips: ["Idle_Loop"], layer: "hug", description: "embraces someone (arms around)" },
};

const clipNames = new Set(Object.keys(chars.clips));
const missing = Object.entries(USES).flatMap(([u, d]) => d.clips.filter((c) => !clipNames.has(c)).map((c) => `${u}: ${c}`));
if (missing.length) throw new Error(`catalogue names clips that do not exist:\n${missing.join("\n")}`);

const registry = {
  version: 1,
  generated: new Date().toISOString().slice(0, 10),
  rigs: { ual: { description: "UE-mannequin style humanoid skeleton shared by Quaternius UBC, outfits and UAL 1+2",
    sockets: { hand_r: "hand_r", hand_l: "hand_l", head: "Head", hips: "pelvis", spine: "spine_03" } } },
  animations: { files: ["anim/ual1.glb", "anim/ual2.glb"], clips: chars.clips, uses: USES },
  outfit_textures: variants,
  assets: [...chars.assets, ...env.assets, ...hdri],
};
writeFileSync(join(OUT, "registry.json"), JSON.stringify(registry, null, 1));

// A small static copy for the story validator (no 3D loading needed to check a story).
const catalogue = {
  uses: Object.fromEntries(Object.entries(USES).map(([u, d]) => [u, d.genres ?? ["any"]])),
  assets: Object.fromEntries(registry.assets.map((a) => [a.id, a.category + (a.subcategory ? `/${a.subcategory}` : "")])),
};
writeFileSync(new URL("../../src/engine/assets/catalogue.json", import.meta.url), JSON.stringify(catalogue, null, 1) + "\n");

// Licence record, one line per pack, generated from the registry.
const packs = new Map();
for (const a of registry.assets) {
  const k = a.source.pack;
  if (!packs.has(k)) packs.set(k, { ...a.source, count: 0 });
  packs.get(k).count++;
}
let md = "# Asset licences (V4)\n\nGenerated by `web/scripts/assets/build-registry.mjs`. Every bundled 3D asset comes from a free tier that is licensed CC0 1.0 (public domain dedication). The licence text was checked in each downloaded archive (`License.txt` / `License_Standard.txt`) and on the download page. Paid tiers (Source/Pro) were not used.\n\n| Pack | Author | Licence | Source | Assets used |\n| --- | --- | --- | --- | --- |\n";
for (const p of packs.values()) md += `| ${p.pack} | ${p.pack === "Poly Haven" ? "Poly Haven (Greg Zaal et al.)" : "Quaternius"} | ${p.license} | ${p.url} | ${p.count} |\n`;
md += "\nModifications: meshes welded, deduplicated and compressed (meshopt), textures resized and converted to WebP, models merged into kits. No asset was otherwise altered.\n";
writeFileSync(join(OUT, "LICENSES.md"), md);
console.log(`registry: ${registry.assets.length} assets, ${clipNames.size} clips, ${Object.keys(USES).length} uses`);
