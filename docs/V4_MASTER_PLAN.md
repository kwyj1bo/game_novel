# Game Novel V4 — master plan

Full assignment (condensed, with the owner's authorisations): [V4_BRIEF.md](V4_BRIEF.md). Interfaces: [V4_CONTRACTS.md](V4_CONTRACTS.md). State: [V4_PROGRESS.md](V4_PROGRESS.md), [V4_HANDOFF.md](V4_HANDOFF.md).

## Root causes found in the audit (2026-12-12)

| # | Reported problem | Root cause in the code |
| --- | --- | --- |
| 1 | Primitive, ugly characters | Cinematic quality depended on (a) `Human.ts`, a procedural figure of capsules and spheres, and (b) the AI studio's `modeler.py`, which asks the LLM to place 30–35 primitive shapes on a skeleton (`BuiltActor`). No authored, rigged, textured models exist in the default paths. |
| 2 | Same arm gesture everywhere | The AI studio's `modeler.py` writes one keyframe clip per scripted action as joint angles; the model reaches for "raise arm" for most verbs. The rule pipeline maps many verbs onto a few code clips (`point`, `reach`, `give`), and the director's gesture list is small. Talking has a single `talk` clip for everyone, in sync. |
| 3 | Wands on everyone | `web/src/engine/actors/Human.ts:215` builds a wand into the right hand of every procedural human. The default figure was written for the Harry Potter demo and was never made genre-neutral (robes, school jumper, witch hat are defaults in `ActorSpecSchema`). |
| 4 | Shallow narrative, no continuity | Rule pipeline: fixed cap of 14 events and at most half the paragraphs (`pipeline/build.py`), chosen by surface signals. AI studio: one screenplay call with no narrative plan, no causal check, no evaluation loop before production. |
| 5 | Events skipped without setup | Nothing checks that an event's causes are shown; omitted paragraphs are not restored as context. |
| 6 | Motion disconnected from places | Sets have no anchors for furniture (no seats, desks, doors as interaction points), no navigation; actors walk to raw [x, z] numbers; `do` beats are narrated ("Ron walks over to Harry.") instead of staged. |
| 7 | Looks like a prototype | Flat-coloured procedural rooms, single directional light, black backgrounds, debug-style menus, no product UI. |
| 8 | AI Studio not in the browser flow | `/api/build` runs only the rule pipeline synchronously inside the HTTP request; the studio is CLI-only (`python -m studio build`). |
| 9 | Not multi-user | One global `library/` folder and `index.json`, no users, no auth, generation inside requests, a global asset library keyed by character name (two books' "Tom" share a look), no quotas or job queue. |

## Plan (priority order)

### P0 — visual and gameplay transformation
1. Download and verify CC0 packs (Quaternius UBC, outfits, UAL1+2, Medieval Village MegaKit; Kenney furniture/nature; one Poly Haven HDRI). Optimise with glTF Transform; write registry + LICENSES.
2. `RiggedActor` (extends `ClipActor`): base body + outfit/hair parts bound to one skeleton, palette tinting, shared animation library, semantic use → clip catalogue, crossfades, idle desync, speed-matched walk, persistent sit, gaze.
3. Remove default props (wand) and HP defaults from the generic figure.
4. Semantic actions + choreography compiler (Python, deterministic) → engine beats; world-state objects with owner/attachment; validator checks.
5. Environments: modular room/exterior composer with zones and anchors, lighting presets, HDRI, fog, soft shadows.
6. Camera: shot grammar by beat intent, 180° rule, obstruction fallback.
7. Narrative: planner (chapter plan with causal deps) → screenplay with semantic actions + source refs → evaluation → targeted revision.
8. Demo A (adventure, public domain) and Demo B (grounded, non-fantasy, public domain): complete playable chapters with both branches and retry.

### P1 — product
Landing, library, upload with mode/preset selector, studio progress view, gameplay HUD polish, settings (volume sliders, reduced motion), demo playable without keys, BYOK UI.

### P2 — infrastructure (Codex in parallel)
`app/v4`: SQLAlchemy models, auth, BYOK (Fernet), jobs (local threads / RQ), storage (local / S3), quotas, bundles, API `/api/v4/*`, docker compose. Studio V4 graph with checkpoints and budget.

### P3 — evidence
Tests (pytest, vitest, Playwright), evaluations (narrative, animation, cost), before/after screenshots, docs (README, ARCHITECTURE, GENAI_CONCEPTS, REVIEW_GUIDE), performance numbers.

## Acceptance checklist

Ticked only with evidence (file, test or screenshot) — see V4_PROGRESS.md.
