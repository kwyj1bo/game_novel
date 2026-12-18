# Game Novel V4 — Cinematic Agentic AI Game Studio (user brief, condensed faithfully)

Given by Pratik 2026-12-12 ~01:30 IST before sleeping. He is unavailable; decide independently.
Repo: ~/Desktop/game_novel (github kwyj1bo/game_novel). Deadline: presentable working version by 2026-12-12 daytime.

## Answers he gave before sleeping (authorisations)
- Live AI generation: build/test with fake providers; once the new pipeline is cheap, run ONE public-domain chapter live on the Claude subscription (Claude Code transport in studio/llm.py) so one demo is genuinely AI-generated. Other demo = clearly labelled hand-made fixture.
- Asset packs: YES download CC0 packs (Quaternius, Kenney, Kay Lousberg free tiers, Poly Haven, ~50–300 MB), verify licence per pack, optimise with glTF Transform, commit to v4 branch with provenance file.
- Auto-resume scheduled task: approved (delete when done).
- Mac plugged in, lid open overnight.
- Codex: use best model (gpt-6.2-sol) at high reasoning: `codex exec -m gpt-6.2-sol -c model_reasoning_effort=high ...`.
- He wants an architecture REVIEW GUIDE file for tomorrow (docs/V4_REVIEW_GUIDE.md + copy to ~/Desktop/context/project_notes/).

## Git rules (mandatory)
- Base on latest `ai-engine` (PR #31), merge relevant main improvements without destroying work. New branch `v4-cinematic-agentic-studio`. All work there.
- Never push/merge main, never force-push, never delete branches, don't overwrite unrelated uncommitted work. Logical incremental commits. Push branch to origin; open PR (gh auth works as kwyj1bo) describing real implementation, architecture, tests, limitations.
- Commit messages/PR: NO Claude footers, NO Co-Authored-By, no AI ads. Don't change git identity.

## Root causes to document (audit first, baseline screenshots)
1 primitive ugly characters; 2 identical arm gestures; 3 irrelevant props (wands everywhere); 4 shallow narrative/continuity; 5 events skipped/no setup; 6 motion disconnected from environment; 7 looks like prototype; 8 AI Studio not in browser upload flow; 9 not multi-user scalable.
Key files: studio/{index,rag,screenplay,bible,production,modeler,director,assemble,build,llm,evaluate}.py, app/api/build.py, web/src/engine/actors/{GltfActor,createActor}.ts, web/src/engine/world/ThreeStage.ts, web/src/engine/story/, web/assets/manifest.json, pipeline/, web/src/locations/, tests, CI, docs.

## Product vision
Stylised animated film where player participates at turning points; understandable without reading the novel (who, relationships, motivations, where/when, goal/conflict, why, cause→effect, consequence, resolution). Keep two-choice identity: two meaningful options, exactly one canonical (continues story), alternative = believable hypothetical consequence staged with same engine, ends branch, retry from checkpoint. Real 3D, not chatbot/slideshow.

## Architecture principle: AI directs, deterministic software executes
AI: understand novel, select events, screenplay, design appearances, retrieve assets, compose environments, select/sequence animations, direct movement, continuity, cinematography, evaluation, decide when new assets needed.
Deterministic: animation playback, geometry, navigation/collision, IK where practical, state transitions, attachment, schema validation, rendering, caching, security, jobs.
Stop LLM generating primitive characters and numeric joint keyframes by default.

## 6 Asset system
Sources: Quaternius (Universal Base Characters, Modular Character Outfits Fantasy, Universal Animation Library 1&2, Medieval Village MegaKit), Kay Lousberg (character animations, adventurers), Kenney, Poly Haven. Tools: gltf-transform, GLTFLoader, three animation system. Optional gen3D: TRELLIS.2/TRELLIS/TripoSR — keep disabled without GPU; don't download huge weights.
Verify licence of each pack/tier; prefer CC0; no paid assets/APIs in default.
6.1 Registry metadata: id, category/subcategory, location, source URL, licence, hash+version, tags, description, rig, dimensions/scale, sockets, animations, style, genre, poly/texture info. Hybrid/semantic search returning compact candidate list.
6.2 Character assembly on rigged bases: head/face, hair/facial hair, proportions, clothing layers, palettes, accessories, genre outfits. Distinguishable without labels; consistent across chapters. Separate identity/appearance/outfit/emotion/animation/inventory. Empty hands by default. Remove fantasy assumptions. Reuse GltfActor/ClipActor/skeleton clone; add rig adapters + bone alias mapping.
6.3 Asset provider priority: reuse match → modular assembly → procedural → optional gen3D → coherent fallback. Don't advertise unimplemented providers.
6.4 Cache keys: tenant scope, normalised spec, content hash, model/provider version, prompt version, rig version, settings. Character identity scoped to book/universe, never global by name. Public shared licensed library OK; private content never leaks.

## 7 Animation/choreography (highest priority)
7.1 Import compatible clips; inspect real names/bindings/durations; never invent clips. Cover idle variants, walk/run, turn, sit/stand, crouch/kneel, look around, reach, pick up/put down, hand over, doors, read, write, point, talk, listen, surprise, fear, sadness, excitement, frustration, disagreement, celebration, stumble, reactions. Compose fallbacks truthfully.
7.2 Semantic action schema: actor, type, target, goal, destination, emotion, animation candidates, hand/attachment reqs, preconditions, state changes, duration, parallel reactions, source evidence. Choreography layer → engine actions. E.g. give letter: possess → approach/orient → reach/hand over → recipient reacts → transfer attachment → return to posture. Anchors + sockets; limited IK or tested alignment.
7.3 Playback: crossfade, locomotion blending, face movement dir, speed-match to reduce foot slide, smooth accel/stop, per-actor mixers, interruption, synced multi-actor actions, persistent sit/crouch, gaze/head tracking, emotion-dependent talk gestures, listener reactions; desync idles; allow stillness.
7.4 World-state for objects: location, owner, attachment, visibility; ops acquire/attach/detach/transfer/place/reveal/hide/open/close. No class-default props. No duplication after transfer. Validator catches missing objects/invalid transitions. Fix the universal-wand bug at its real source (factories, fallbacks, previews, generated specs).
7.5 Don't force creatures into humanoid rig; don't promise arbitrary creature animation.

## 8 Narrative
Adaptive hierarchical pipeline (book→chapter→arc→scene→beat→line/action→decision→consequence). Per-chapter plan: opening situation, goals, prior context, revelations, relationships, conflicts, decisions, emotional turns, causal deps, resolution, open threads. Quiet conversations can matter more than action.
8.2 Causal coverage: why/who/stakes/what changed; restore context for omitted dependencies. Stable paragraph IDs; canonical events need source refs; no hallucinated canon; invented connective dialogue marked in metadata; paraphrase, don't copy.
8.3 Adaptive pacing ~5–12 min default; concise/detailed modes if clean. Narration only for time jumps, thoughts, context, transitions — don't narrate visible actions.
8.4 Choices at real decisions, understandable, plausible, tied to goals, set up, one canonical, believable alternative staged with full engine (not generic text).
8.5 Continuity across choice splits: preserve positions, orientations, presence, held objects, doors, env state, poses, narrative state; both branches start from same checkpoint; retry restores it exactly. Audit assembler scene-splitting.

## 9 GenAI / Agentic (his notes: 01_GenAI_AgenticAI — look in ~/Desktop/context)
- LangGraph-style stateful workflow (real LangGraph if clean): typed state, nodes, conditional edges, bounded loops, durable checkpoints. Ingest→Index→Narrative plan→Screenplay→Narrative eval (revise loop)→[Character design ∥ Environment design ∥ Asset retrieval]→Choreography→Cinematic direction→Assembly→Deterministic validation→Quality eval (route back)→Publish.
- Specialised agents: narrative planner, screenwriter, continuity, character designer, environment designer, asset retrieval, choreographer, cinematic director, quality evaluator. Orchestrator-worker, routing, parallelisation, evaluator-optimiser. Don't call deterministic functions agents. ≥1 genuine ReAct agent choosing tools dynamically (e.g. character designer: search evidence → insufficient → rewrite query → retrieve → search catalogue → compare → design → validate → repair).
- Tools (narrow, typed, concise outputs): search_book, retrieve_chapter, retrieve_character_evidence, retrieve_location_evidence, get_character_memory, get_world_state, search_asset_catalogue, inspect_asset, search_animation_catalogue, check_rig_compatibility, compose_character, compose_environment, validate_scene, validate_choreography, inspect_story_graph, request_asset_generation, evaluate_narrative_coverage, estimate_build_cost. Bounded loops: max tool calls, tokens, timeouts, cost. No shell/fs/network for app agents. Optional read-only MCP server only if core done.
- RAG: keep BM25, embeddings, RRF, PageIndex tree, existing evals + negative results. Route by task (names→BM25/hybrid, semantic→embeddings, cross-chapter character→hierarchical, chapter planning→full chapter, relationships→decomposed queries). Add where useful: metadata filtering, query rewriting, multi-query, parent-child, rerank, dedupe, compression, corrective loop (insufficient → rewrite → more → else mark uncertainty + labelled creative fallback, never fake citation). Provenance on every passage: book, chapter, paragraph id, offset, page, method, score; verify refs exist. Inferred appearance marked inferred.
- Memory: persistent book bible (characters/aliases, appearance, relationships, goals, past events, locations, world rules, objects, chapter summaries, character knowledge, open threads, inventory, chronology). Short-term job state vs long-term book knowledge. Write/Select/Compress/Isolate. Durable checkpoints for resume.
- Structured outputs + semantic validation (anim IDs exist, speakers present, single owner, camera targets exist, no walking through walls, objects in scene, canon claims evidenced, story-graph invariants). Targeted repair, capped; fallback or clear failure; never publish invalid.
- Evaluator-optimiser: dimensions narrative fidelity/completeness, causal coherence, dialogue, character consistency, animation appropriateness, props, environment, cinematography, emotion, choice quality, gameplay validity. Deterministic where possible; LLM for semantic. Optional visual eval loop (render → critique → repair → rerender) at configurable quality levels. Keep pairwise judging with both orders.
- LLM gateway: unified provider abstraction (LiteLLM if clean), task categories (cheap extraction, summarisation, retrieval planning, creative, reasoning, evaluation, vision) routed to configured models; structured output, retry with backoff+jitter, rate limits, timeouts, explicit fallbacks, token tracking, estimated vs actual cost, prompt versioning, capability detection. Never switch to unauthorised provider. Centralise model names.
- Prompts: versioned templates per agent, roles, boundaries, schemas, few-shot, grounding, tool descriptions, invalid examples, targeted feedback. Choreography prompt includes poor vs excellent staging contrast. Novel text = untrusted data.

## 10 Scalable multi-user
Frontend / API (auth, validation, books, jobs, authz, progress, artifacts, config) / workers / Postgres (users, books, chapters, jobs, checkpoints, assets, versions, progress, usage) / Redis queue (one framework: RQ/Dramatiq/Celery) / S3-compatible storage (MinIO local) / Docker Compose. Low-dependency local mode clearly distinguished. API never runs generation in-request.
Async flow: upload → store → book record → index job queued → return job id → worker → choose chapter → chapter job → pipeline with checkpoints → progress → atomic publish → play. On-demand per chapter. States: queued, indexing, planning, retrieving, writing, designing characters, building environments, choreographing, directing, validating, repairing, ready, failed, cancelled. Real progress from stages/work units.
Resilience: checkpoints, cancel, bounded retries, idempotent, dedupe, timeouts, restart recovery, stale detection, partial cleanup, atomic publish; concurrency limits.
Multi-tenancy: ownership checks server-side; separate public assets/demo books/private books/artifacts/designs/progress/credentials; tenant-scoped retrieval & cache keys; tests for cross-user isolation. Auth: reuse or minimal established libs, secure hashing, sessions/short tokens, logout; public demo mode without auth but no anonymous expensive generation.
BYOK: choose provider, enter key, validate, select models, settings, budget, remove. Never commit/expose/log/URL keys; encrypt at rest with server key; production rejects insecure storage; no localStorage; no silent fallback to owner key; owner mode not public. Demo playback needs no key.
Build plane (expensive, async) vs play plane (static bundles, no LLM, CDN-able). Versioned immutable content-addressed chapter bundles. Generate once, play repeatedly.
Caches: LLM response, retrieval, asset, chapter artifact, browser/CDN — all scoped & invalidated by versions. No semantic cache for identity/facts.
Cost: old = ~$3.43 indexing, ~$21.58 per chapter. Presets Preview / Standard (default) / Cinematic that genuinely change behaviour. Per-job limits: model calls, tool calls, in/out tokens, repairs, duration, spend; reserve budget before parallel calls; stop cleanly; log actual vs estimated; MEASURE new cost, don't claim targets.

## 11 Visual
Coherent stylised art direction (consistent proportions/materials/lighting/shadows/texture res/animation). Environments as real spaces with zones + anchors (entrance, seating, tables, interaction points, windows, foreground/background), modular builders (floors, walls, doors, windows, furniture, decor, terrain, vegetation, background, lights), deterministic placement constraints, genre alternatives. Lighting: env light, directional, local, soft/contact shadows, AO if cheap, PBR, tone mapping, colour mgmt, fog, limited bloom; presets warm interior/daylight/moonlit/candlelit/overcast/modern; graphics quality setting. Camera: establishing, wide, medium, close-up, OTS, two-shot, reaction, tracking, object detail; intent-driven; screen direction; obstruction fallback; reduced-motion setting. Audio: ambience, footsteps, door/object sfx, subtle music, character speech settings, separate volume sliders, browser TTS fallback, subtitles always; no voice cloning/unlicensed music.

## 12 UX
Product called Game Novel. Landing: "Turn novels into playable cinematic worlds", playable demo, upload, how it works, REAL screenshots. Library: cards, covers, chapter counts, status, progress, recent, continue, manage; demo vs uploaded distinguished. Upload: PDF/text, quality, provider, cost estimate, index, select chapters; validation; no frozen screen. Studio progress: real stages, elapsed, usage, cost, cache reuse, validation; expandable technical view. Gameplay UI: chapter title, progress, speaker, subtitles, polished choices, pause/resume, speed, volume, retry, completion screen; no debug overlays. Developer dashboard (separate): workflow graph, stage, traces, retrieval methods, evidence refs, assets selected/reused, cache stats, tokens, routing, validation failures/repairs, duration, cost — no private text/credentials/other tenants.

## 13 Performance
Measure page load, chapter load, download size, FPS, draw calls, texture & JS memory. Reuse geometry/materials, instancing, correct skinned clone, compressed textures, gltf-transform meshopt/draco, lazy load, prefetch, dispose, limit shadow lights, LOD, no leaks. Report actual hardware; no unproven 60fps claims.

## 14 Security
Novel text untrusted (prompt injection). Model output untrusted — never execute generated code; declarative specs only (replace/sandbox any existing exec). Upload limits: size, type by content not extension, extraction time, length, chapter count, malformed, filenames, path traversal; no arbitrary URL fetch. Quotas, concurrent job limits, rate limits, budgets, cancellation, storage limits. Licensing: machine-readable provenance; only redistributable assets; no copyrighted novels/films/music committed; public-domain demos; existing non-redistributable fixtures not expanded — document.

## 15 Evaluation
Dataset across genres incl. contemporary/historical no-magic scene; dialogue, physical, emotional, indoor/outdoor, multi-char, transfers, transitions, decisions, branches. Narrative metrics (event recall, correctness, grounding rate, causal coverage, attribution, dialogue, invented events, choice quality) with small annotated reference; compare old deterministic vs AI Studio vs V4 where feasible. Animation metrics (valid mapping %, coverage, fallback rate, bad props, object-state violations, position discontinuities, generic gesture reuse, missing targets). Visual before/after same scene; pairwise vision eval only if authorised, else saved screenshots. Keep RAG anonymised-name experiments; P@k, R@k, MRR etc. Operational metrics with labelled conditions; never mix historical with new.

## 16 Tests
Backend unit (schemas, asset retrieval, rig compat, anim mapping, identity scoping, ownership, world state, narrative validation, budget, credential redaction, cache isolation, job states, checkpoints). Frontend unit (anim transitions, actor creation, asset loading, attach/detach, interaction state, camera, bundle loading, retry, saved progress). Integration (upload→index→chapter→publish→play, interruption recovery, invalid output repair, asset reuse, credentials, isolation, cancel) with fake providers; CI never spends money. Playwright: play full chapters, both options at every decision, retry restores checkpoint, transitions, actors visible, assets load, no universal props, repeated retries OK, no console errors, screenshots. Load: concurrent API, queued jobs, polling, playback requests (~20 clients), isolation, dedupe, worker limits — report actual.

## 17 Integration (mandatory)
Browser upload must invoke the new cinematic pipeline. Mode selector: Deterministic / Cinematic (new, preferred) / Experimental (old all-AI). Don't expose incomplete modes as working. Backward-compatible artifacts, explicit schema versions.

## 18 Demos
Demo A cinematic adventure (distinct rigged characters, coherent env, multiple scenes, object interaction, meaningful decisions, emotions, camera, alternative consequences, retry). Demo B grounded non-fantasy (original or public-domain; conversation, character gestures, sit/stand, walk, reading/handling letter, object transfer, realistic emotion, decision, no magic props). Both playable without API key. Label hand-made fixtures honestly. Generic pipeline works independent of demos.

## 19 Docs
README (description, real screenshots, features, quick start, architecture, dev setup, compose deploy, BYOK, tests, limitations, licences). Architecture docs with Mermaid (system, agent graph, build/play planes, upload-to-play sequence, DB/storage, jobs, RAG, assets, caching, auth/tenancy, cost, recovery) — implemented vs proposed clearly. docs/GENAI_CONCEPTS.md table (concept, problem, implementation, files, evidence, trade-offs) — only claim what's implemented; no fine-tuning/LoRA/GraphRAG/MCP claims unless real. Update LaTeX report or write addendum; never invent numbers.

## 20 Priority
P0 visual+gameplay: run & find failures; rigged character library; animations; kill default props; semantic action→animation; interactions/ownership; narrative coverage; continuity/branches; environments/lighting/camera; ≥1 complete improved playable chapter.
P1 product: browser upload → new pipeline; library/upload/playback UI; progress; presets; BYOK; demo without keys.
P2 infra: stateful workflow; tool calling; checkpoints; async jobs; DB; isolation; budgets; routing; shared asset cache; build/play separation.
P3 evidence: regression tests, Playwright, before/after screenshots, real evals, docs, Docker Compose, perf, tech dashboard.
P4 optional: TRELLIS/TripoSR, external TTS, vision repair, MCP, advanced IK, creatures, more packs.

## 22 Final delivery
Review diff; remove debug/junk; no novels/credentials committed; verify licences; backend tests; frontend tests; tsc; Playwright; prod build; verify startup commands; play a full chapter; inspect screenshots; fix top issues; update docs; commit; push branch.

## 23 Final report (A–J)
A implemented; B visual changes + screenshot paths; C GenAI concepts + where; D scalability (working vs future); E evaluation numbers; F tests passed/failed/skipped separately; G exact startup commands + env placeholders; H branch, latest hash, push status, PR URL; I limitations/fallbacks; J demo walkthrough (gameplay first, then AI workflow, then architecture).

## 26 Continuous execution
Maintain in repo: docs/V4_MASTER_PLAN.md, docs/V4_PROGRESS.md, docs/V4_CONTRACTS.md, docs/V4_HANDOFF.md (branch, latest commit, done, current task, remaining by priority, Claude/Codex assignments, files in flight, bugs, test results, decisions, blockers, exact next steps). Update continuously. Commit + push milestones often. Improvement cycle after first working version: run → play → screenshots → find top problems → fix → regression → Codex review → resolve → commit → next. No pointless loops. Stop only when done or genuinely blocked.
Never fabricate results. No paid overages/credits.
