# V4 progress

STATUS: IN PROGRESS

Legend: [x] done with evidence · [~] in progress · [ ] pending · [-] dropped (reason given)

## Setup
- [x] Audit; root causes in V4_MASTER_PLAN.md
- [x] Branch `v4-cinematic-agentic-studio` from `ai-engine` (main has no commits ai-engine lacks)
- [x] Baseline screenshots of the AI-studio chapter (local only: the source book is copyrighted)
- [x] CC0 asset packs downloaded to `~/Desktop/context/v4_assets_raw` (outside repo)

## P0 visual + gameplay
- [x] Asset optimisation, registry and LICENSES (a4768608: 158 assets, 84 clips, 56 uses)
- [x] RiggedActor and the animation catalogue (2685c9ee). Body trimmed under outfits; posture layers; sit and stand; restyle (5e8f7cd9)
- [x] Wand and HP defaults removed from the generic figure (wand only when `spec.wand`)
- [x] Semantic actions, choreography (studio/v4/assemble.py) and world-state objects (owner, hidden, placed; snapshot per scene for retry)
- [x] Environment composer and lighting presets (compose.ts; HDRI env maps; cutaway front wall; window sky panels)
- [x] Camera shot grammar (Shot beat; studio director rules in assemble.py)
- [x] Narrative planner, screenplay V4 and evaluation loop (studio/v4: plan, screenplay, LLM-as-judge review, targeted rewrite, validation fix loop)
- [~] Demo A (adventure, hand-made fixture) playable: right path to victory verified in the browser; wrong branches and retry not yet verified in the browser
- [~] Demo B (grounded, non-fantasy, live AI): "The Gift of the Magi" building on the Claude subscription

## P1 product (Codex: branch v4-product-ui)
- [~] Landing, library, upload with mode and preset
- [~] Studio progress view (real stages)
- [~] HUD polish, settings, completion screen
- [~] BYOK UI

## P2 infrastructure
- [x] app/v4 DB, auth, BYOK, jobs, storage, quotas, API (Codex, 836d1692; merged edcae21a)
- [x] docker compose (Codex; not run here: Docker is not used on this machine)
- [x] Studio V4 graph with checkpoints, budget, routing (f1bf8410; tests in tests/v4/test_studio_pipeline.py)

## P3 evidence
- [~] pytest 143 passed, vitest 49 passed, tsc clean (2026-12-12 02:24); Playwright pending
- [ ] Evaluations (narrative, animation, cost) with real numbers
- [ ] Before/after screenshots
- [ ] README, ARCHITECTURE, GENAI_CONCEPTS, V4_REVIEW_GUIDE
- [ ] PR opened
