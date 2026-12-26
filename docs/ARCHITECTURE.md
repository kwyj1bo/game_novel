# Architecture (V4)

Game Novel turns a chapter of a book into a short interactive 3D film. You watch the scenes, and at the hero's real decisions you choose. Wrong choices end the run, and you try again from the decision.

V4 follows one rule: **AI directs, deterministic software executes.** Models read the book and decide what happens, who is in it, and what the places look like. They answer only in typed JSON. Code checks every answer and turns it into a story file. The engine plays that file the same way every time. No text from a model is run as code.

## The three planes

```mermaid
flowchart LR
  subgraph Control["Control plane (app/v4)"]
    API[FastAPI API] --> DB[(Postgres / SQLite)]
    API --> Q[[Redis RQ / thread queue]]
    API --> S3[(SeaweedFS / S3 / local files)]
  end
  subgraph Data["Data plane (worker)"]
    W[Worker] --> R[runners.py]
    R --> ST[studio.v4.api.build_chapter]
    ST --> GW[LLM gateway]
    GW --> P{{Provider: user's key / local subscription / fake}}
    ST --> V[Engine validator - Node]
  end
  subgraph Play["Play plane (browser)"]
    UI[Product UI web/src/app] --> ENG[Engine: Director, ThreeStage, RiggedActor]
    ENG --> ASSETS[(CC0 asset kit web/public/assets/v4)]
  end
  Q --> W
  W --> S3
  UI -->|story JSON, progress| API
```

- **Control plane** (`app/v4/`): accounts, sessions, BYOK credentials (encrypted), uploads, jobs, quotas and rate limits. It never calls a model.
- **Data plane** (worker): runs the studio for one job with the job owner's credential. The queue holds only a job ID, never a key.
- **Play plane** (browser): downloads a published story and plays it. Playing makes no model calls.

## The studio (studio/v4)

One chapter goes through a LangGraph graph (`studio/v4/graph.py`):

```mermaid
flowchart TD
  plan[plan: narrative planner] --> retrieve[retrieve: multi-query hybrid RAG]
  retrieve --> write[write: screenwriter]
  write --> review[review: LLM-as-judge]
  review -->|scores < 4 and rewrites left| rewrite[rewrite: targeted repair]
  rewrite --> review
  review --> cast[design_cast: ReAct agent]
  cast --> sets[design_sets: ReAct agent]
  sets --> chor[choreograph + direct: deterministic]
  chor --> val[validate: engine validator]
  val -->|issues and fixes left| fix[fix: screenwriter with validator notes]
  fix --> chor
  val --> pub[publish]
```

| Node | What it does | Model? | File |
| --- | --- | --- | --- |
| plan | Events with their causes and source paragraphs, cast, places, objects, the hero's decision points | deep tier | `agents.plan` |
| retrieve | For each person and place, several queries, BM25 + embeddings fused by RRF, whole paragraphs with ids | no | `agents.gather`, `indexing.BookStore.search` |
| write | Scenes of semantic beats (act with a use from the catalogue, take, give, sit, restyle, say) | deep tier | `agents.screenplay` |
| review | Rubric scores 1-5 for coverage, causality, fidelity, staging, choices; issues per scene | standard tier | `agents.review` |
| rewrite | Sends only the reviewer's issues back; unchanged scenes stay | deep tier | `agents.screenplay(notes=...)` |
| design_cast | ReAct: searches the book for looks, picks kit body, outfit, hair, colours; checks itself with a tool | standard tier | `agents.design_cast` |
| design_sets | ReAct: searches the asset catalogue and the book; picks pieces per place and an asset per object | standard tier | `agents.design_sets` |
| choreograph | Layout, casting, choreography, shot grammar, story structure | no | `assemble.py` |
| validate | The engine's own TypeScript validator on the finished story | no | `graph.validate` |

Every model answer is a pydantic model (`schemas.py`). Each agent also has a code check (`check_plan`, `check_screenplay`, `check_cast`, `check_sets`). Their errors go back to the model for a repair, within the budget.

### The LLM gateway (studio/v4/gateway.py)

All model calls go through one class:

- **Routing**: a task maps to a tier (plan, screenplay, repair: deep; review, cast, sets: standard; queries: fast). The credential's `models` may override a task or a tier.
- **Structured output and repair**: the JSON schema comes from the pydantic class. Parse errors and check errors go back as a numbered list.
- **Budget**: calls, tool calls, input and output tokens, dollars and seconds are checked before every call. Going over raises `BudgetExceeded` with the usage so far.
- **Cache**: answers are stored by a hash of model, prompt and schema. A retry or a rebuild of the same chapter costs nothing.
- **Ledger**: tokens, cache reads, cost, time, repairs and tool calls by task and by model. It goes into the build report.
- **Safety**: book text is wrapped in `<source>` tags, and the system prompt says it is data. Provider errors are reported by type only, so no prompt or key leaks into logs. Tools are read-only Python functions: no shell, files or network.

Providers: `anthropic` (the user's own key, Anthropic SDK), `claude_code` (the operator's local Claude subscription through the Claude Code CLI, for local runs only) and `fake` (deterministic, offline, for tests).

### Checkpoints and resume

The graph state is plain JSON. A `SqliteSaver` in the job's checkpoint directory stores it after every node. A restarted job continues from the last finished node. A finished chapter returns the stored result.

## The engine (web/src/engine)

| Part | Job |
| --- | --- |
| `story/schema.ts` | The story format (zod). Version 4 adds rigged actors, world objects, composed places, and the beats sit, stand, emote, reveal, hide, open, close, shot, restyle and perform with a target. |
| `story/validate.ts` | Static checks before play: known actors and marks, kit assets and uses, and continuity per branch (who holds what, what is hidden, who is seated). |
| `story/Director.ts` | Plays beats in order. It saves world objects at each scene start, so "Try again" restores them. |
| `world/ThreeStage.ts` | The 3D stage: actors, world objects (owner, hand attachment, hand-overs), shots, environment maps. |
| `world/compose.ts` | Builds a place from a PlaceSpec: kit floor, walls with windows and a door, furniture, lighting preset, HDRI, a cutaway front wall. Records each piece's floor footprint. |
| `world/navigate.ts` | Walking paths around furniture: A* on a floor grid around the footprints, cut down to the corners. Pure and deterministic. |
| `actors/RiggedActor.ts` | A kit character: body, outfit parts bound to one skeleton, hair, palette, height and build. It has an animation state machine, posture layers by emotion, gaze, sit and stand, and restyle. |
| `assets/registry.ts` | Loads the asset registry and the merged animation clips. |

Semantic uses (`pick_up`, `open_container`, `give`, `sad`...) map to clips in the registry (`animations.uses`). Each use has a fallback order and genre tags. Fantasy-only actions such as `cast_spell` are allowed only in fantasy stories.

## Assets

All 3D assets are CC0 (Quaternius packs). `web/public/assets/v4/registry.json` records each asset's id, file, size, tags, genres, licence and source URL. `web/scripts/assets/` contains the build scripts: optimisation, clip merging, registry and catalogue. See `web/public/assets/v4/LICENSES.md`.

## Security summary

- Keys: encrypted at rest (Fernet), resolved by the worker by account and credential id, never placed in queue payloads, URLs, logs, traces or the browser after submission. The studio's `Secret` type never prints its value.
- No silent fallback: a job uses its own credential. The owner's key works only in local mode, for allowlisted accounts.
- Untrusted text: book text is data inside `<source>` tags. Model output is parsed into schemas and validated. It is never executed.
- Tenancy: every query checks the owner. Another account's resource returns 404.

See `docs/SERVICE.md` for the service in detail, `docs/PRODUCT_UI.md` for the UI, and `docs/GENAI_CONCEPTS.md` for the GenAI ideas used and where they are in the code.
