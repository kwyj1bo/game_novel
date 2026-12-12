// Builds the environment kits: one GLB per CC0 pack holding every chosen
// model as a named root node (textures are shared, so a kit downloads once).
// Writes web/public/assets/v4/env/<kit>.glb and parts/environment.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Document } from "@gltf-transform/core";
import { mergeDocuments, unpartition } from "@gltf-transform/functions";
import { OUT, RAW, getIO, readAsset, sizeOf, writeOptimised } from "./lib.mjs";

const VILLAGE = join(RAW, "medieval-village-megakit/x/Medieval Village MegaKit[Standard]/glTF");
const PROPS = join(RAW, "fantasy-props-megakit/x/Exports/glTF");
const NATURE = join(RAW, "stylized-nature-megakit/x/glTF");

const SRC = {
  village: { url: "https://quaternius.itch.io/medieval-village-megakit", license: "CC0-1.0", pack: "Medieval Village MegaKit (Standard)" },
  props: { url: "https://quaternius.itch.io/fantasy-props-megakit", license: "CC0-1.0", pack: "Fantasy Props MegaKit (Standard)" },
  nature: { url: "https://quaternius.itch.io/stylized-nature-megakit", license: "CC0-1.0", pack: "Stylized Nature MegaKit (Standard)" },
};

// [model, subcategory, tags, genres]. Genre-neutral furniture is tagged "any";
// overtly fantasy objects are tagged "fantasy" so other genres skip them.
const ANY = ["any"];
const HIST = ["historical", "fantasy", "rural"];
const FANT = ["fantasy"];
const KITS = {
  village: { dir: VILLAGE, items: [
    ["Floor_WoodDark", "floor", ["wood floor", "dark planks", "interior"], ANY], ["Floor_WoodLight", "floor", ["wood floor", "light planks", "interior"], ANY],
    ["Floor_Brick", "floor", ["brick floor", "paving", "street"], HIST], ["Floor_RedBrick", "floor", ["red brick floor", "paving"], HIST], ["Floor_UnevenBrick", "floor", ["cobbles", "stone floor", "street"], HIST],
    ["Wall_Plaster_Straight", "wall", ["plaster wall", "interior", "white wall"], ANY], ["Wall_Plaster_WoodGrid", "wall", ["timber frame wall", "tudor"], HIST],
    ["Wall_Plaster_Window_Wide_Flat", "wall_window", ["window", "plaster wall"], ANY], ["Wall_Plaster_Window_Wide_Round", "wall_window", ["arched window", "plaster wall"], HIST],
    ["Wall_Plaster_Window_Thin_Round", "wall_window", ["narrow window", "plaster wall"], HIST], ["Wall_Plaster_Door_Flat", "wall_door", ["doorway", "plaster wall", "entrance"], ANY],
    ["Wall_Plaster_Door_Round", "wall_door", ["arched doorway", "entrance"], HIST], ["Wall_UnevenBrick_Straight", "wall", ["brick wall", "stone wall"], HIST],
    ["Wall_UnevenBrick_Window_Wide_Flat", "wall_window", ["brick wall", "window"], HIST], ["Wall_UnevenBrick_Door_Flat", "wall_door", ["brick wall", "doorway"], HIST],
    ["Wall_Arch", "wall", ["arch", "passage"], HIST], ["Wall_BottomCover", "trim", ["wall base", "skirting"], ANY],
    ["Corner_Interior_Big", "corner", ["interior corner"], ANY], ["Corner_Exterior_Brick", "corner", ["exterior corner", "brick"], HIST], ["Corner_Exterior_Wood", "corner", ["exterior corner", "wood"], HIST],
    ["Door_1_Flat", "door", ["door", "wooden door"], ANY], ["Door_2_Flat", "door", ["door", "plank door"], HIST], ["Door_4_Flat", "door", ["door", "panel door"], ANY], ["Door_1_Round", "door", ["arched door"], HIST],
    ["DoorFrame_Flat_WoodDark", "door_frame", ["door frame"], ANY], ["Window_Wide_Flat1", "window", ["window", "glass"], ANY], ["Window_Thin_Round1", "window", ["arched window"], HIST],
    ["WindowShutters_Wide_Flat_Open", "window", ["shutters", "open"], HIST], ["Stair_Interior_Simple", "stairs", ["stairs", "interior"], ANY],
    ["Prop_Crate", "prop", ["crate", "box"], ANY], ["Prop_Wagon", "prop", ["wagon", "cart"], HIST], ["Prop_WoodenFence_Single", "fence", ["wooden fence"], HIST],
    ["Prop_MetalFence_Simple", "fence", ["iron railing", "fence"], ANY], ["Prop_Vine2", "decor", ["ivy", "vine", "plants"], ANY], ["Prop_Support", "beam", ["wooden post", "support beam"], HIST],
    ["Prop_Chimney", "roof", ["chimney"], HIST], ["Roof_RoundTiles_6x8", "roof", ["tiled roof"], HIST], ["Roof_Front_Brick6", "roof", ["gable", "brick"], HIST],
    ["Stairs_Exterior_Straight", "stairs", ["outdoor steps"], HIST], ["Balcony_Simple_Straight", "balcony", ["balcony"], HIST],
  ] },
  props: { dir: PROPS, items: [
    ["Table_Large", "furniture", ["table", "dining table", "large wooden table"], ANY], ["Chair_1", "furniture", ["chair", "wooden chair", "seat"], ANY],
    ["Bench", "furniture", ["bench", "seat"], ANY], ["Stool", "furniture", ["stool", "seat"], ANY], ["Bed_Twin1", "furniture", ["bed", "bedroom"], ANY],
    ["Bed_Twin2", "furniture", ["bed", "bedroom"], ANY], ["Bookcase_2", "furniture", ["bookcase", "bookshelf", "library", "study"], ANY],
    ["Cabinet", "furniture", ["cabinet", "cupboard"], ANY], ["Nightstand_Shelf", "furniture", ["nightstand", "side table"], ANY], ["Shelf_Simple", "furniture", ["shelf", "wall shelf"], ANY],
    ["Shelf_Arch", "furniture", ["shelf", "arched shelf"], HIST], ["Workbench", "furniture", ["workbench", "desk", "work table"], ANY], ["Workbench_Drawers", "furniture", ["desk with drawers", "writing desk"], ANY],
    ["Chest_Wood", "container", ["chest", "sea chest", "trunk", "box"], HIST], ["Barrel", "container", ["barrel", "cask"], HIST], ["Barrel_Apples", "container", ["barrel of apples"], HIST],
    ["Crate_Wooden", "container", ["crate", "box", "package", "parcel"], ANY], ["FarmCrate_Apple", "container", ["crate of apples", "market"], HIST], ["Bag", "container", ["bag", "sack"], ANY],
    ["Pouch_Large", "container", ["pouch", "purse", "money bag"], HIST], ["Bucket_Wooden_1", "container", ["bucket"], ANY], ["Stall_Empty", "furniture", ["market stall", "shop counter"], HIST],
    ["Stall_Cart_Empty", "furniture", ["market cart"], HIST], ["Book_5", "small", ["book", "volume"], ANY], ["Book_7", "small", ["book", "open book"], ANY],
    ["Book_Stack_1", "small", ["stack of books"], ANY], ["BookGroup_Medium_1", "small", ["books on a shelf"], ANY], ["BookStand", "small", ["lectern", "book stand"], ANY],
    ["Scroll_1", "small", ["letter", "paper", "scroll", "note", "document", "map"], ANY], ["Scroll_2", "small", ["rolled letter", "scroll", "map"], ANY],
    ["Mug", "small", ["mug", "cup", "tankard"], ANY], ["Chalice", "small", ["goblet", "chalice"], HIST], ["Bottle_1", "small", ["bottle", "wine"], ANY],
    ["Table_Plate", "small", ["plate", "dish"], ANY], ["Table_Fork", "small", ["fork", "cutlery"], ANY], ["Table_Knife", "small", ["knife", "cutlery"], ANY],
    ["Candle_1", "light", ["candle"], ANY], ["CandleStick", "light", ["candlestick", "candle"], ANY], ["CandleStick_Triple", "light", ["candelabra"], ANY],
    ["CandleStick_Stand", "light", ["standing candle", "floor candlestick"], HIST], ["Chandelier", "light", ["chandelier"], HIST], ["Lantern_Wall", "light", ["wall lantern", "lamp"], ANY],
    ["Torch_Metal", "light", ["torch"], HIST], ["Coin", "small", ["coin", "money"], ANY], ["Coin_Pile", "small", ["coins", "money", "pile of coins"], ANY],
    ["Key_Metal", "small", ["key", "iron key"], ANY], ["Key_Gold", "small", ["gold key"], HIST], ["Vase_2", "decor", ["vase", "pot"], ANY], ["Pot_1", "small", ["cooking pot"], ANY],
    ["Rope_1", "small", ["rope", "coil of rope"], ANY], ["Peg_Rack", "furniture", ["coat rack", "peg rack"], ANY], ["Banner_1", "decor", ["banner", "flag"], FANT],
    ["Sword_Bronze", "weapon", ["sword", "blade"], FANT], ["Shield_Wooden", "weapon", ["shield"], FANT], ["Axe_Bronze", "tool", ["axe"], HIST],
    ["Potion_1", "small", ["potion", "magic"], FANT], ["Cauldron", "furniture", ["cauldron", "witch"], FANT],
  ] },
  nature: { dir: NATURE, items: [
    ["CommonTree_1", "tree", ["tree", "oak", "leafy tree"], ANY], ["CommonTree_3", "tree", ["tree", "leafy tree"], ANY], ["CommonTree_5", "tree", ["tree", "leafy tree"], ANY],
    ["Pine_1", "tree", ["pine", "conifer", "forest"], ANY], ["Pine_3", "tree", ["pine", "conifer"], ANY], ["DeadTree_2", "tree", ["dead tree", "bare tree", "winter"], ANY],
    ["TwistedTree_2", "tree", ["twisted tree", "gnarled tree"], ANY], ["Bush_Common", "bush", ["bush", "shrub", "hedge"], ANY], ["Bush_Common_Flowers", "bush", ["flowering bush"], ANY],
    ["Fern_1", "plant", ["fern"], ANY], ["Grass_Common_Tall", "grass", ["tall grass"], ANY], ["Grass_Common_Short", "grass", ["grass"], ANY], ["Grass_Wispy_Tall", "grass", ["wispy grass"], ANY],
    ["Flower_3_Group", "plant", ["flowers"], ANY], ["Flower_4_Group", "plant", ["flowers"], ANY], ["Plant_1_Big", "plant", ["plant", "leafy plant"], ANY], ["Mushroom_Common", "plant", ["mushroom"], ANY],
    ["Rock_Medium_1", "rock", ["rock", "boulder"], ANY], ["Rock_Medium_2", "rock", ["rock"], ANY], ["Rock_Medium_3", "rock", ["rock"], ANY],
    ["RockPath_Round_Wide", "path", ["stepping stones", "path"], ANY], ["RockPath_Square_Wide", "path", ["flagstone path"], ANY], ["Pebble_Round_3", "rock", ["pebbles"], ANY],
  ] },
};

const assets = [];
for (const [kit, { dir, items }] of Object.entries(KITS)) {
  const io = await getIO();
  const target = new Document();
  target.createBuffer();
  const scene = target.createScene(kit);
  for (const [name, sub, tags, genres] of items) {
    const src = await readAsset(join(dir, `${name}.gltf`));
    const size = sizeOf(src);
    const map = mergeDocuments(target, src);
    const root = target.createNode(`${kit}.${name}`);
    for (const s of src.getRoot().listScenes()) for (const n of s.listChildren()) root.addChild(map.get(n));
    for (const s of target.getRoot().listScenes()) if (s !== scene) s.dispose();
    scene.addChild(root);
    assets.push({
      id: `${kit}.${name}`, category: kit === "nature" ? "nature" : kit === "village" ? "architecture" : "prop", subcategory: sub,
      kit: `env/${kit}.glb`, node: `${kit}.${name}`, source: SRC[kit], size_m: size, tags, genres, style: "stylised",
      description: `${name.replace(/_/g, " ")}: ${tags.join(", ")}.`,
    });
  }
  await target.transform(unpartition());
  const r = await writeOptimised(target, `env/${kit}.glb`, { texSize: 1024, animations: false });
  console.log(`${kit}: ${items.length} models, ${(r.bytes / 1e6).toFixed(1)} MB, ${r.tris} tris, textures ${r.textures.length}`);
  for (const a of assets) if (a.kit === `env/${kit}.glb`) Object.assign(a, { hash: r.hash, kit_bytes: r.bytes });
  void io;
}
mkdirSync(join(OUT, "parts"), { recursive: true });
writeFileSync(join(OUT, "parts/environment.json"), JSON.stringify({ assets }, null, 1));
