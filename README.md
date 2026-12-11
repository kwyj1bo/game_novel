# game_novel

A game engine that renders a novel as a playable 3D story. The player watches each scene and makes choices at key moments. Each choice has two options. The wrong option plays its consequence and ends the run. The right option continues the story. After a wrong choice, the player can try the same choice again.

You upload a novel (PDF or plain text). The engine splits it into chapters and builds a playable game for each chapter on its own, with no manual step. Rules find the story. When a Claude model is available, a story director also stages each chapter's scenes (see [Story director](#story-director)); without one, the rules do everything. It can stage only the assets that it has. The asset manifest lists them: what each character looks like, every scenery, and which animation and sound each word triggers.

The manifest has the cast and places of *Harry Potter and the Philosopher's Stone*, plus generic sceneries (forest, tavern, street, ship and more) for other books. Characters it does not know get a generated look.

Two hand-made chapters from that book (the troll, and the trapdoor) are kept as reference demos. Open them with `?demos`.

## V4: cinematic agentic studio

V4 follows one rule: **AI directs, deterministic software executes.** Models read the book and answer in typed JSON (a plan, a screenplay, a review, cast and set designs). Code checks every answer, choreographs it into engine beats, and validates the story. The engine plays rigged CC0 characters in composed rooms, and a choice can change the world (who holds what, what is hidden, a haircut).

| Part | Where | Read first |
| --- | --- | --- |
| Studio (LangGraph, RAG, ReAct agents, LLM gateway) | `studio/v4/` | [ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Service (FastAPI, Postgres or SQLite, Redis or threads, S3 or files, BYOK, quotas) | `app/v4/` | [SERVICE.md](docs/SERVICE.md) |
| Product UI | `web/src/app/` | [PRODUCT_UI.md](docs/PRODUCT_UI.md) |
| Engine additions (rigged actors, world objects, composed places) | `web/src/engine/` | [ARCHITECTURE.md](docs/ARCHITECTURE.md#the-engine-websrcengine) |
| GenAI concepts and where they are in the code | | [GENAI_CONCEPTS.md](docs/GENAI_CONCEPTS.md) |
| Demos, results and test runs | `web/public/demos/`, `docs/evidence/` | [DEMOS.md](docs/DEMOS.md), [evidence](docs/evidence/README.md) |
| Review order for the branch | | [V4_REVIEW_GUIDE.md](docs/V4_REVIEW_GUIDE.md) |

Build one chapter offline with the fake provider (no model calls):

```bash
./venv/bin/python -m studio.v4 demos/books/gift-of-the-magi --provider fake --out web/public/_scratch.story.json
```

Use `--provider anthropic` with `ANTHROPIC_API_KEY` set to build with your own key, or `--provider claude_code` to use a local Claude Code sign-in. Tests: `./venv/bin/python -m pytest tests/v4`, `cd web && npx vitest run`, `cd web && npm run test:e2e:v4`.

## AI studio, V3 (all-AI pipeline, earlier)

`studio/` turns a novel into a game with models only; the rule pipeline in `pipeline/` is being replaced. Every agent's answer has a JSON schema, a checker whose errors go back to the model until the answer is clean, a cache, and a cost ledger (`studio/llm.py`).

| Step | Module | What the model does |
| --- | --- | --- |
| Book index | `index.py` | Summarises each chapter, splits it into scenes (place, time, who is present), merges one cast for the book: a PageIndex-style tree. |
| Retrieval | `rag.py` | Navigates the tree to the scenes that answer a question, then ranks sentences with hybrid search (BM25 + embeddings, RRF) and returns cited quotes. |
| Screenplay | `screenplay.py` | Writes each chapter as scenes of beats (narration, dialogue, actions, entrances, exits), objects, and choices with a wrong path. |
| Bibles | `bible.py` | Designs every character, place and object from quotes of the book, citing them. |
| Production | `production.py`, `modeler.py` | Builds every character from shapes on a humanoid skeleton, every object and set piece from shapes at real size, and writes the animations as keyframes of joint controls (shared idle, walk, talk, and one clip per scripted action). Free: the same Claude sign-in. |
| Director | `director.py` | Lays out each set and stages every beat: positions, walks, looks, clips, props passing from hand to hand, camera. |
| Assembly | `assemble.py` | Turns all of it into a story the engine plays (`BuiltActor` plays the built skeleton and clips with an animation mixer). |
| Evaluation | `evaluate.py` | Pairwise LLM judge (both orders) against the rule-built chapter; grounding of designs in the book. |

```bash
python -m studio index library/<book>                      # once per book
python -m studio build library/<book> --chapter 10         # screenplay, designs, models, clips, staging, story
```

First run on *Harry Potter and the Philosopher's Stone*: the index (17 chapters, 173 scenes, 106 people) took 18 requests, 11 minutes and $3.43; chapter 10 with every character, object and set piece built by the model (19 characters of 30 to 35 parts each, 22 objects, 269 set pieces, staged and validated) took 45 requests (10 from the cache) with 17 self-repairs, 94 minutes and $21.58 of usage.

## Run the game

You need Node.js 20 or later.

1. Go to the engine folder: `cd web`
2. Install the dependencies: `npm install`
3. Start the dev server: `npm run dev`
4. Open http://localhost:5173

The start screen is your library. Use the "Upload a novel" card to add a book: each chapter becomes a card. Uploaded books are kept (in `library/`), so they are still there after a reload. The game saves your progress at each choice. "Continue" starts that chapter again from the entrance of the chamber you reached.

Uploading needs the backend. Start it next to the dev server: `uvicorn app.main:app --port 8000` from the repository root.

Controls: click or press Space to advance dialogue. Press 1 or 2 (or the left and right arrow keys) to choose.

URL flags for testing:

- `?scene=<id>` skips the menu and starts at a scene.
- `?demos` adds the hand-made demo chapters to the menu.
- `?showcase=<scenery>` shows one scenery from the manifest, to check an asset.
- `?fast` shows text instantly and gives choices a 30 second timer.
- `?mute` turns off audio.

## Tests

| Command | What it checks |
| --- | --- |
| `npm test` | Unit tests for the story validator and the story runtime. These run without a browser. |
| `npm run test:e2e` | Playwright plays the game in Chromium: a full run of each chapter, every wrong choice followed by a retry, a timer timeout, saved progress and the chapter menu. Run `npx playwright install chromium` once first. |
| `npm run validate` | Checks the story files against the rules below. |
| `npm run typecheck` | TypeScript type check. |

CI (`.github/workflows/web.yml`) runs the type check, unit tests, story validation and build. The e2e suite runs locally only, because it depends on real frame timing.

`scripts/shoot.ts` captures screenshots on a schedule for visual review. For example: `npx vite-node scripts/shoot.ts -- "scene=chess_enter&mute&fast" shots 5000,10000 correct@100`.

## How the engine works

A story is a JSON file in `web/src/content/hp/`. Each story is one chapter. It lists the actors and the scenes. Each scene names a location, places its cast on named marks, and lists its beats. A beat is one action: a line of dialogue, a move, an animation, a camera shot, an effect, a sound or a prop change. Beats in a `together` block run at the same time.

Each scene ends in one of three ways: a `goto` to the next scene, a `choice`, or an `ending`.

`web/story.schema.json` describes the story format for editors: a story file that sets `"$schema"` gets autocomplete and inline errors. Run `npm run schema` after you change the zod schema in `schema.ts`. CI fails when the file is out of date.

The validator (`web/src/engine/story/validate.ts`) enforces the game design:

- A choice has exactly one correct option.
- A wrong option leads to an ending with no further choice.
- A correct option never leads to a losing ending.
- Every scene is reachable, and the story has no loops.
- Every actor, mark and prop state that a beat uses exists.

The engine checks the story when it starts and refuses to run an invalid story.

An `act` beat (`{"act": "pat", "actor": "ron", "target": "harry"}`) performs an action asset. The engine expands it into the asset's steps, and the validator checks the expanded steps too.

### Main parts

| Folder | Contents |
| --- | --- |
| `web/src/engine/story` | Story schema, validator, `Director` (plays the beats of one scene) and `StoryRuntime` (moves between scenes, choices, endings and retries). |
| `web/src/engine/world` | `ThreeStage`, which connects story beats to the 3D scene. |
| `web/src/engine/actors` | Procedural characters: a jointed human with face, hair, outfit and hat variants, a three-headed dog and a troll. Animation clips are code, not keyframe files. |
| `web/src/engine/render` | WebGL renderer with bloom, filmic tone mapping, vignette and grain. The camera rig frames named shots and moves around props that block the view. |
| `web/src/engine/fx` | Particle system and effects: spells, fire, smoke, sparkles, screen fades. |
| `web/src/engine/audio` | Music and sound effects made with the Web Audio API. |
| `web/src/engine/ui` | Subtitles, timed choice cards, title and ending screens. |
| `web/src/locations` | The eight locations. Each location declares its marks and props, then builds its geometry. |

The `Director` talks to the 3D world and the UI only through two interfaces (`Stage` and `Hud` in `ports.ts`). The unit tests use fake versions of both, so the story logic runs without a browser.

A retry rebuilds the room without delay: the runtime replays the scenes since the last location change in instant mode, then asks the choice again.

### Play as any character

Each chapter card of a saved book has a **Play as** list: up to six people who act or speak in the chapter, the book's hero first. Pick someone else and the backend rebuilds the chapter around them (`GET /api/library/{book}/{chapter}/as/{hero}`). Their decisions become the choices, and the ending follows them. The narration is still the book's. A rebuild is made once and kept, and progress is saved per character.

### Voices

Lines are read aloud with the browser's built-in speech (the Web Speech API), so no recorded audio or voice model is needed (`web/src/engine/audio/Voices.ts`). Each character keeps the same system voice. It is picked from the natural English voices of their gender, which the pipeline writes into the story, and joke voices and Chrome's online Google voices are left out. The character's `voice` value sets the pitch, and the line's mood sets the speed and volume: whispers are slow and quiet, urgent lines fast. A narrator reads the narration in a macOS voice (Daniel, then Samantha, Karen and others); with no such voice installed, narration is shown but not read. With Auto on, a line waits until it has been said. The **Voices** button turns speech off. Speech is off in testing mode (`?fast`).

## Assets

`web/assets/manifest.json` lists every asset. The engine and the pipeline both read it, so adding an asset is an edit to this file, not to code. `web/assets/manifest.schema.json` gives your editor autocomplete for it.

| Section | An entry has |
| --- | --- |
| `sceneries` | An id, a title, the keywords that place a scene there, and one way to build it: `preset` (a room, hall, tavern, forest, street, shore and 14 more types, with size, time of day, colours and props), `model` (a glTF file; empties named `mark_<name>` become marks), or `code` (one of the hand-built rooms). |
| `characters` | Every name the text may use ("Harry", "Harry Potter", "Potter") and the look: height, robe, skin, hair style, glasses, beard, hat. |
| `creatures` | The words for an unnamed creature ("troll", "owl", "dragon") and its look. Named creatures (Hedwig, Fang, Norbert) are `characters` with a creature `kind`. Creature rigs: three-headed dog, troll, dog, cat, owl, dragon, centaur, unicorn. A human with `ghost: true` is translucent and glows. |
| `actions` | A piece of choreography with parameters (`actor`, `target`, `object`). It has the verbs that trigger it, steps (story beats where `$actor`, `$target` and `$object` stand for the parameters), a narration template, a choice label, its `opposite` action, and whether it is a `decision` (opening a door is; falling is not). For example, `pat(actor, target)` walks the actor to the target, turns them to face each other, plays the pat and the target's nod. Its opposite is `shove`. |
| `sounds` | A sound and the words that trigger it. |
| `defaults.scenery` | Where a chapter goes when no keyword matches. |

Every scenery has generic marks (`auto_1` to `auto_5`, `auto_threat`, `auto_entry`), so a generated story can stage any cast anywhere. After you edit the manifest, run `npm run catalog` in `web/`. This writes `web/catalog.json`, the resolved asset list the pipeline reads. CI fails when it is out of date.

## From novel to game

The pipeline in `pipeline/` turns a novel (PDF or plain text) into one story file per chapter. The rules below need no AI model. spaCy supplies sentences, part-of-speech tags and the dependency parse. WordNet supplies antonyms. Every other decision is a rule in `pipeline/analyze.py` and `pipeline/build.py`, or a word list in `pipeline/lexicon.py`. The same input always gives the same story.

The steps are:

1. **Text:** split the file into chapters and paragraphs (`text.py`).
2. **Characters:** find names, merge variants ("Professor McGonagall", "McGonagall"), match each person to a manifest character by any of its names ("Mr. Dursley" and "Uncle Vernon" are one asset), detect creatures and unnamed speakers ("the innkeeper"), and work out genders from honorifics and subject pronouns. Names of places ("Gringotts") are not people.
3. **Dialogue:** pull out quotes, attribute each one to a speaker from tags such as "said Ron" or "she whispered", and set the mood from the speech verb.
4. **Actions:** match each verb to an action asset and fill its parameters from the dependency parse. "Ron walked up to Harry and patted him on the head" becomes `approach(ron, harry)` then `pat(ron, harry)`. Sounds and spells are found too. Actions that did not happen ("did not run", "before he went") are ignored. Pronouns are resolved to the most recent character of the right gender.
5. **Scenes:** start a new scene at a scene break, a time jump, or a change of location. Locations come from keyword matches in narration, using the keywords each location declares.
6. **Event chain:** reduce the chapter to its important events. Each paragraph is a candidate. It scores for involving the hero, real actions, decisions, tension, a sudden rise in tension, spells, creatures, sounds, a character's first appearance, a change of location, closeness to the climax, leading straight into a choice or a turn, and TextRank centrality (how many words it shares with the rest of the chapter). Scene openings, choices and the last paragraph are always kept. At most half the paragraphs survive, and never more than 14. The events form a chain: each one names the next. An event shows its key lines and at most two lines of dialogue. Only the chain is played. Narration is written from the actions ("Ron walks over to Harry. Ron gives Harry a pat."), not copied from the book. The book's sentence is used, shortened, only when no action matched.
7. **Choices:** the hero is the character the whole book follows (most named in narration, actions count double). Score the hero's decisions by tension, verb and position. When the action asset has an opposite, both options are actions: picking one plays that action. Pick up to three. The correct option is what the hero did. The wrong option is its direct opposite ("Open the door" against "Keep the door shut"). A wrong choice acts out the opposite action, plays its consequence and ends the run. The ending says what the hero did in the book.
8. **Story:** stage the cast on each location's generic `auto_*` marks, add camera shots, and write story JSON that the engine validator accepts.

### Run it

You need Python 3.12.

1. Install the dependencies: `pip install -r requirements.txt`
2. Get the spaCy model: `python -m spacy download en_core_web_sm`
3. Get WordNet: `python -c "import nltk; nltk.download('wordnet')"`
4. Build a novel: `python -m pipeline build book.pdf --validate`

Each chapter is written to `web/public/generated/`. Open one with `http://localhost:5173/?story=/generated/<file>.story.json`. Add `--debug out/` to write the output of each step for inspection. `5-event-chain.json` is the chapter's outline: each event with its summary, characters, location, score, the reasons for the score, and the next event. The upload API returns the same chain with each chapter.

To upload from the browser, start the backend with `uvicorn app.main:app --port 8000` next to `npm run dev`. The chapter menu then has an "Upload a novel" card.

`python -m pipeline inventory book.pdf` reports what a book needs that the manifest lacks: every character (with mentions, and whether a manifest character covers them) and every on-screen verb (with counts, and whether an action asset covers it). Use it to decide which assets to add next.

### AI assets for new characters and places

A character the manifest does not have gets a look made by Claude (`pipeline/assetgen.py`). The pipeline collects what the book says about the character ("a tall man with a grey beard") and asks the model for an actor spec: height, robe, skin, hair, hair style, glasses, beard and voice. The engine draws it like any manifest character. Only the look comes from the model. The story is still found by the rules above.

A scene that no manifest keyword places gets an AI-made place. The model reads the scene and answers with a `preset`: the closest type (room, cellar, forest, shore...), the time of day, a wall colour, a floor and up to six kinds of props. The story file carries the place in its `sceneries`, and the engine builds it in 3D like a manifest scenery. Scenes in the same place share one design.

Generated assets go into one shared library, `library/assets/` (`looks.json` and `places.json`), that every book and every user of the server reuses. A character is asked for only if the library has no look for that name. For places, the model sees the library's places and reuses one when it fits a scene, so a second book set in a windmill gets the first book's windmill. The library grows with every book, and each new book needs fewer requests. A book makes at most one request for looks and one for places. Every answer is checked against the engine's formats, so building the same book again gives the same game and costs nothing.

A name means one look across the whole library: two different books with a character called "Tom" share Tom's look.

#### What the model reads

A book is too long to send whole, so a retrieval step (`pipeline/rag/`) picks the text for each request. `NOVEL_RETRIEVAL` chooses how:

| Mode | How it finds text about a character's looks or a scene's place |
| --- | --- |
| `keyword` | Sentences that name the character and contain a look word ("hair", "tall"); the first lines of a scene. |
| `hybrid` (default for places) | BM25 and a sentence-embedding model rank the sentences near the character, or inside the scene, and reciprocal rank fusion merges the two rankings. |
| `tree` (default for looks) | PageIndex-style: the book becomes a table of contents (chapter, scene, section of a few paragraphs, each with a summary). The model reads it and chooses the sections to open, in two requests (scenes first, then sections). Hybrid search ranks the sentences inside them. |

Every mode returns the same amount of text: six sentences for a character, 900 characters for a scene. The library places shown to the model for reuse are the five most similar to each scene, not the first 80.

Embeddings need `pip install sentence-transformers` (the model, `all-MiniLM-L6-v2`, downloads on first use). Without the package, or with `NOVEL_EMBEDDINGS=0`, hybrid search is BM25 only. The tree needs no embeddings and no extra model calls to build: its scenes and summaries come from the rule pipeline and TextRank.

`NOVEL_RETRIEVAL` sets one mode for both. The defaults are the winners in [docs/evaluation.md](docs/evaluation.md): on the Harry Potter cast, with invented names, looks scored 79.9% with the tree, 74.1% with hybrid search, 69.7% with the keyword rule and 54.7% with no book text. For places, the keyword rule and hybrid search were level and the tree was worse.

`python -m pipeline.rag.evaluate --book <library folder>` compares the modes on a book with hand-made assets. It hides the book's cast and sceneries and replaces every name with an invented one, so the model cannot answer from memory of the novel. Then it scores the generated looks and places, field by field, against the hand-made ones.

It reaches the model in one of two ways:

- **Claude Code** on this computer, signed in with a Claude subscription (Pro or Max). This needs no API key. Requests count toward the subscription's usage limits. The pipeline finds `claude` on the PATH or the copy inside the VS Code extension; `NOVEL_CLAUDE_BIN` points it at another one. Sign in once with `claude auth login`.
- **An API key:** set `ANTHROPIC_API_KEY` before you start the backend. API usage is billed separately, in the Claude Console. When a key is set, it is used instead of Claude Code. Without credentials, or with `NOVEL_ASSET_AI=0`, characters keep their generated looks and scenes use the default scenery. `NOVEL_ASSET_MODEL` picks the model (default `claude-opus-5-5`).

### Story director

With a model available (the same Claude Code sign-in or API key as the AI assets), the model can take two more decisions from the rules (`pipeline/director/`). `NOVEL_DIRECTOR=0` turns them off.

- **What the chapter shows.** The rules score paragraphs by surface signals (actions, names, exclamation marks), so a loud aside can beat a quiet reveal. The director reads the chapter as a table of contents, scenes with summaries and the opening of every paragraph under them, and picks the paragraphs a player needs to follow the plot. This is the PageIndex idea: reason over the document's structure. The choices and their setup stay whatever it picks. This is off by default, because it did not beat the rules in the evaluation; `NOVEL_DIRECTOR_BEATS=1` turns it on.
- **How each scene is staged.** The rules put people on numbered spots in order of appearance and turn verbs into actions ("go", "move" and "come" all become `approach`). The director runs on Opus at high effort (`NOVEL_DIRECTOR_EFFORT`). It reads each scene part's own book text, so people who are only talked about stay off stage, with the place's spots, the people who may be there, and the engine's actions, animation clips and camera shots. It answers who stands where, who walks in or leaves at which line, and how every line is played: the shot, who looks at whom, the speaker's gesture and mood, the listeners' reactions and the actions. Generated places have a spot beside each kind of prop (`at_fireplace`, `at_table`), so someone can wait by the fire. Every location has ten crowd spots behind the group: when the book implies other people around (a feast, a lesson, a street), the director asks for a crowd of students, adults or both, and plain extras fill those spots.

Every staging suggestion is checked against the engine: the spot exists, the person is in the scene, the action exists and a creature can do it. What fails is dropped, and a scene part without a usable plan keeps the rule staging. Lines with a plan read the book's sentence instead of a templated one ("Ron walks over to Harry."). Answers are cached in `library/assets/director.json`, so building a chapter again gives the same game and costs nothing. Staging costs one request per chapter (about 15 minutes at high effort), and picking beats one more.

`python -m pipeline.director.evaluate --book <library folder>` compares the director with the rules. On six Harry Potter chapters both versions pass the engine's validator. The director stands people on named spots 69 times where the rules never do, plays 113 story actions against 26 and 105 gestures and reactions against none, fills 28 of 60 scene parts with a crowd, and 99.4% of its suggestions pass the checks. Full results: [docs/evaluation.md](docs/evaluation.md).

`python -m pytest` runs the pipeline tests on original fixture texts in `tests/pipeline/fixtures/`: two single chapters and two whole books, one in the Harry Potter world and one with no known assets.

## Earlier prototype

The rest of the Python code in `app/` is the first prototype: PDF text and chapter extraction. The pipeline replaces its scene and entity detection.
