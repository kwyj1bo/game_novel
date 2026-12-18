// Builds the rigged character kit from the Quaternius CC0 packs:
// two base bodies, hairstyles, modular outfit parts and the shared animation
// library (UAL 1 + 2). Everything shares one UE-style skeleton ("ual").
// Writes GLBs under web/public/assets/v4/chars and anim, and
// web/public/assets/v4/parts/characters.json for the registry.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OUT, RAW, listFiles, readAsset, writeOptimised } from "./lib.mjs";

const UBC = join(RAW, "universal-base-characters/x/Universal Base Characters[Standard]");
const OUTFITS = join(RAW, "modular-character-outfits-fantasy/x/Modular Character Outfits - Fantasy[Standard]/Exports/glTF (Godot-Unreal)/Modular Parts");
const UAL1 = join(RAW, "universal-animation-library/x/Universal Animation Library[Standard]/Unreal-Godot/UAL1_Standard.glb");
const UAL2 = join(RAW, "universal-animation-library-2/x/Universal Animation Library 2[Standard]/Unreal-Godot/UAL2_Standard.glb");

const SRC = {
  ubc: { url: "https://quaternius.itch.io/universal-base-characters", license: "CC0-1.0", pack: "Universal Base Characters (Standard)" },
  outfits: { url: "https://quaternius.itch.io/modular-character-outfits-fantasy", license: "CC0-1.0", pack: "Modular Character Outfits - Fantasy (Standard)" },
  ual1: { url: "https://quaternius.itch.io/universal-animation-library", license: "CC0-1.0", pack: "Universal Animation Library (Standard)" },
  ual2: { url: "https://quaternius.itch.io/universal-animation-library-2", license: "CC0-1.0", pack: "Universal Animation Library 2 (Standard)" },
};

const assets = [];
const clips = {};

async function body(sex) {
  const cap = sex === "male" ? "Male" : "Female";
  // The light skin texture tints best: the engine multiplies it by the skin colour.
  const light = sex === "male" ? "T_Superhero_Male_Ligh.png" : "T_Superhero_Female_Light_BaseColor.png";
  const dark = sex === "male" ? "T_Superhero_Male_Dark.png" : "T_Superhero_Female_Dark_BaseColor.png";
  const doc = await readAsset(join(UBC, `Base Characters/Godot - UE/Superhero_${cap}_FullBody.gltf`), { [dark]: light });
  const r = await writeOptimised(doc, `chars/body_${sex}.glb`, { texSize: 1024, animations: false });
  assets.push({
    id: `body.${sex}`, category: "character", subcategory: "body", ...r, source: SRC.ubc, rig: "ual",
    tags: [sex, "human", "adult", "base body"], description: `Stylised ${sex} human base body with eyes and eyebrows; skin is tinted per character.`,
    sockets: { hand_r: "hand_r", hand_l: "hand_l", head: "Head", hips: "pelvis", spine: "spine_03" }, style: "stylised", genres: ["any"],
  });
}

const HAIR = {
  Hair_SimpleParted: ["short", "parted", "neat"], Hair_Buzzed: ["short", "buzzed", "cropped"], Hair_BuzzedFemale: ["short", "buzzed", "pixie"],
  Hair_Long: ["long", "loose", "shoulder length"], Hair_Buns: ["buns", "tied up", "updo"], Hair_Beard: ["beard", "facial hair", "full beard"],
};

async function hair() {
  const dir = join(UBC, "Hairstyles/Rigged to Head Bone/glTF (Godot -Unreal)");
  for (const name of Object.keys(HAIR)) {
    const doc = await readAsset(join(dir, `${name}.gltf`));
    const id = name.replace(/^Hair_/, "").replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
    const r = await writeOptimised(doc, `chars/hair_${id}.glb`, { texSize: 512, animations: false });
    assets.push({
      id: `hair.${id}`, category: "character", subcategory: name === "Hair_Beard" ? "facial_hair" : "hair", ...r, source: SRC.ubc, rig: "ual",
      tags: HAIR[name], description: `Hairstyle: ${HAIR[name].join(", ")}; colour is tinted per character.`, style: "stylised", genres: ["any"],
    });
  }
}

// Outfit parts: Male/Female x Peasant/Ranger x Body/Arms/Legs/Feet/Acc/Head.
const OUTFIT_INFO = {
  Peasant: { genres: ["fantasy", "historical", "rural", "folk"], words: ["peasant", "commoner", "villager", "worker", "simple clothes", "tunic"] },
  Ranger: { genres: ["fantasy", "adventure", "historical", "outdoors"], words: ["ranger", "traveller", "hunter", "outdoors", "leather", "coat"] },
};

async function outfits() {
  for (const f of listFiles(OUTFITS, ".gltf")) {
    const [sex, style, slot, ...rest] = f.replace(".gltf", "").split("_");
    const doc = await readAsset(join(OUTFITS, f));
    const id = `outfit.${sex.toLowerCase()}.${style.toLowerCase()}.${[slot, ...rest].join("_").toLowerCase()}`;
    const r = await writeOptimised(doc, `chars/${id.replace(/\./g, "_")}.glb`, { texSize: 1024, animations: false });
    const info = OUTFIT_INFO[style];
    assets.push({
      id, category: "character", subcategory: "outfit", ...r, source: SRC.outfits, rig: "ual",
      tags: [sex.toLowerCase(), style.toLowerCase(), slot.toLowerCase(), ...rest.map((x) => x.toLowerCase()), ...info.words],
      description: `${style} outfit, ${[slot, ...rest].join(" ").toLowerCase()} piece (${sex.toLowerCase()} body).`,
      slot: slot.toLowerCase(), sex: sex.toLowerCase(), outfit: style.toLowerCase(), style: "stylised", genres: info.genres,
    });
  }
}

async function animations() {
  for (const [key, path] of [["ual1", UAL1], ["ual2", UAL2]]) {
    const doc = await readAsset(path);
    // Clips only: the skeleton's nodes stay (clips bind to bone names), meshes go.
    for (const n of doc.getRoot().listNodes()) {
      if (n.getMesh()) n.setMesh(null);
      if (n.getSkin()) n.setSkin(null);
    }
    for (const m of doc.getRoot().listMeshes()) m.dispose();
    for (const a of doc.getRoot().listAnimations()) {
      let d = 0;
      for (const s of a.listSamplers()) d = Math.max(d, s.getInput().getMax([])[0]);
      if (a.getName() === "A_TPose") a.dispose();
      else clips[a.getName()] = { file: `anim/${key}.glb`, duration: +d.toFixed(3), loop: /_Loop$|Idle$/.test(a.getName()), source: key };
    }
    const r = await writeOptimised(doc, `anim/${key}.glb`, { animations: true });
    assets.push({ id: `anim.${key}`, category: "animation", subcategory: "library", ...r, source: SRC[key], rig: "ual", tags: ["animation library"], description: `Quaternius ${SRC[key].pack}: humanoid clips for the ual rig.`, style: "stylised", genres: ["any"] });
  }
}

await body("male");
await body("female");
await hair();
await outfits();
await animations();
mkdirSync(join(OUT, "parts"), { recursive: true });
writeFileSync(join(OUT, "parts/characters.json"), JSON.stringify({ assets, clips }, null, 1));
const total = assets.reduce((s, a) => s + a.bytes, 0);
console.log(`${assets.length} character assets, ${Object.keys(clips).length} clips, ${(total / 1e6).toFixed(1)} MB`);
