import { readFileSync } from "node:fs";
import { parseStory } from "../src/engine/story/schema";
import { validateStory } from "../src/engine/story/validate";
import { ACTIONS, LOCATION_INFO, storyLocations } from "../src/locations";

// Usage: npm run validate [-- path/to/story.json ...]
const paths = process.argv.length > 2 ? process.argv.slice(2) : ["src/content/hp/troll.story.json", "src/content/hp/trapdoor.story.json"];
let failed = 0;
for (const path of paths) {
  let story;
  try {
    story = parseStory(JSON.parse(readFileSync(path, "utf8")));
  } catch (e) {
    // A schema error: one line per problem, with where it is.
    const issues = (e as { issues?: { path: (string | number)[]; message: string }[] }).issues ?? [{ path: [], message: String(e) }];
    for (const i of issues.slice(0, 20)) console.log(`${path} schema: ${i.path.join(".")}: ${i.message}`);
    console.log(`${path}: ${issues.length} issue(s)`);
    failed += issues.length;
    continue;
  }
  const own = Object.fromEntries(Object.values(storyLocations(story)).map((l) => [l.id, l.info]));
  const issues = validateStory(story, { ...LOCATION_INFO, ...own }, ACTIONS);
  for (const i of issues) console.log(`${path} ${i.scene ?? "-"}: ${i.message}`);
  console.log(issues.length ? `${path}: ${issues.length} issue(s)` : `${path}: OK (${Object.keys(story.scenes).length} scenes)`);
  failed += issues.length;
}
process.exit(failed ? 1 : 0);
