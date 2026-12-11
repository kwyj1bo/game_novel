# V4 review guide

Use this page to review the V4 branch in about two hours. Read it from top to bottom. Each step says what to open, what to look for, and the question to ask yourself.

Branch: `v4-cinematic-agentic-studio`. Start with `git log --oneline ai-engine..` for the commit list.

## 0. Ten-minute overview

1. Read `docs/ARCHITECTURE.md`: the three planes and the studio graph. The key idea is **AI directs, deterministic software executes**.
2. Play Demo A: run the web dev server and open `http://localhost:5180/?v4demo`. Make one wrong choice, press **Try again**, then make the right ones.
3. Play Demo B (the live AI chapter): open the product UI at `http://localhost:5180/` and go to Demos, or open `http://localhost:5180/?story=/demos/gift-of-the-magi.story.json`.
4. Open `docs/evidence/demo_b_build_report.json`. It shows what the build cost and how it went.

## 1. The engine: what the player sees (45 min)

Read in this order:

| File | Look for | Ask yourself |
| --- | --- | --- |
| `web/src/engine/story/schema.ts` | The V4 additions: `RiggedSchema`, `WorldObjectSchema`, and the beats `Sit`, `Emote`, `Reveal`, `Open`, `Shot`, `Restyle` | Is every beat something the stage can do in a fixed way? |
| `web/src/engine/actors/RiggedActor.ts` | `load()` (parts rebound to one skeleton; body trimmed under the outfit), `perform()` (use → clip), `baseKey()` (state machine), `applyLayers()` (posture by emotion), `setHair()` | Why trim the body? (The outfit pack says the full body clips through clothes.) |
| `web/src/engine/world/compose.ts` | `PlaceSchema`, `placeMarks()` (how `at_table` and `seat_bench` come from named pieces), the cutaway front wall, window sky panels | What makes the same spec always build the same room? |
| `web/src/engine/world/ThreeStage.ts` | World objects: `useObjects`, `restoreObjectsInPlace`, `attachToHand`, `snapshotObjects`; `shot()` | How does "Try again" put the coins back? (Director snapshot per scene.) |
| `web/src/engine/story/validate.ts` | `checkContinuity` (DFS per branch: owner, hidden, seated) | Why per branch? (A wrong branch must not see the right branch's take.) |

Tests: `web/tests/unit/v4-validate.test.ts`.

## 2. The studio: where the AI is (45 min)

| File | Look for | Ask yourself |
| --- | --- | --- |
| `studio/v4/api.py` | The contract the service calls; `Secret` | How does the service pass the user's key without logging it? |
| `studio/v4/schemas.py` | Every model answer as a pydantic class | What can a model *not* say? (Anything outside these fields.) |
| `studio/v4/gateway.py` | `model_for` (routing), `check_budget`, `ask` (repair loop), `react` (ReAct), `clean_schema`, the three transports | Where would a cost spike be stopped? |
| `studio/v4/agents.py` | The prompts, `check_plan` and `check_screenplay` (object-holder tracking), the two ReAct designers and their tools | Which rules are only in the prompt, and which are also enforced in code? |
| `studio/v4/indexing.py` | `BookStore.search`: multi-query, chapter scope, small-to-big, de-duplication | Why only earlier chapters? (No spoilers, and continuity.) |
| `studio/v4/assemble.py` | `layout` (rectangle collision, wall cursors, standing spots), `Choreographer.beat` (inserted steps), the shot grammar, `assemble` (choices, wrong branches, endings) | What does a model's `take` become in the engine? |
| `studio/v4/graph.py` | The LangGraph nodes and conditional edges, `SqliteSaver`, `grounding`, `validate` | What happens if the worker dies after `design_cast`? |
| `studio/v4/fake.py` | The offline provider | Is the fake labelled so its output is never taken for AI output? |

Tests: `tests/v4/test_studio_pipeline.py`. Run them with `./venv/bin/python -m pytest tests/v4 -q`.

## 3. The service and the UI (20 min)

These were built by Codex and reviewed and merged by Claude.

- `docs/SERVICE.md`, then `app/v4/credentials.py` (encryption; no silent fallback), `app/v4/jobs.py` (leases, heartbeats, retries, checkpoint restore), `app/v4/runners.py` (the call into the studio).
- `docs/PRODUCT_UI.md`, then `web/src/app/settings.ts` (a key goes to the server once and is never stored in the browser), `web/src/app/studio.ts` (job progress by stage).

## 4. Evidence (10 min)

- `docs/evidence/demo_b_build_report.json`: usage by task and by model, stage times, review scores, rewrites, choreography statistics, grounding.
- `docs/V4_PROGRESS.md`: the checklist. Every `[x]` has a commit or a test.
- The final report (`~/Desktop/context/project_notes/V4_FINAL_REPORT.md`) lists what is done, what is partial, and what was not done.

## Interview questions this project answers

1. *Why not let the model write Three.js code?* Untrusted output must not run. Typed beats and a deterministic engine are safe, testable and replayable.
2. *How do you stop a hallucinated object hand-over?* The screenplay check tracks who holds what. The engine validator does it again per branch. Errors go back to the model.
3. *How is retrieval better than "stuff the chapter in"?* The designers need facts from earlier chapters too (looks, places). Multi-query hybrid search with paragraph ids finds them and cites them.
4. *What does the gateway give you?* One place for routing, budgets, caching, cost and errors.
5. *Why LangGraph and not a loop?* Conditional edges for the review and fix loops, a checkpoint after every node for resume, and a graph you can draw and test.
