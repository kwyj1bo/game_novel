# V4 progress

STATUS: COMPLETE (overnight run, 2026-12-12). PR: https://github.com/kwyj1bo/game_novel/pull/32 (open, not merged)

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
- [x] Demo A (adventure, hand-made fixture): both wrong options, Try again with world state restored, and the right path to victory verified in the browser; automated in web/tests/e2e-v4
- [x] Demo B (grounded, non-fantasy, live AI): "The Gift of the Magi" built on the Claude subscription (first attempt failed in set design, fixed in 3761d526, resumed from checkpoint); played through in the browser (wrong option, retry, haircut, victory). docs/evidence/README.md

## P1 product (Codex: branch v4-product-ui)
- [x] Landing, library, upload with mode and preset (e2e: register, upload, index, generate, play)
- [x] Studio progress view (real stages; e2e follows an index and a chapter job)
- [~] HUD polish, settings, completion screen (built and merged; completion screen seen in Demo B; no design review yet)
- [x] BYOK UI (e2e: the key is not in localStorage or sessionStorage after saving)

## P2 infrastructure
- [x] app/v4 DB, auth, BYOK, jobs, storage, quotas, API (Codex, 836d1692; merged edcae21a)
- [x] docker compose (Codex). Ran end to end on 2026-12-26 with Postgres, Redis and SeaweedFS (MinIO images were withdrawn)
- [x] Studio V4 graph with checkpoints, budget, routing (f1bf8410; tests in tests/v4/test_studio_pipeline.py)

## P3 evidence
- [x] pytest 147 passed, vitest 88 passed, tsc clean, V4 Playwright 3 passed twice (2026-12-12). The e2e suite found 3 bugs, fixed in 38c6962d
- [x] Codex review: 15 findings, all fixed (46fd11e5, 9e348204, 598e7bf0). After the fixes: pytest 159, vitest 91, tsc clean, V4 Playwright 3 passed
- [~] Evaluations: narrative (LLM-judge scores before and after the rewrite), grounding and cost for Demo B are measured (docs/evidence). No animation-quality evaluation: only manual play-through
- [~] Screenshots: V4 "after" shots in docs/evidence/screens. The "before" shots are of a copyrighted book and stay local
- [x] README, ARCHITECTURE, GENAI_CONCEPTS, V4_REVIEW_GUIDE, DEMOS, evidence (89e98f94, c74c0035)
- [x] PR opened: https://github.com/kwyj1bo/game_novel/pull/32 (base ai-engine; not merged)
- [x] Production build (`npx vite build`) passes; one chunk over 500 kB (warning)
- [ ] Performance measurements (FPS, draw calls, memory, load time): not done
- [ ] Load test (~20 clients): not done
- [ ] Animation-quality metrics and RAG P@k/MRR on V4: not done (choreography counts only)
- [x] Docker compose run: 2026-12-26, fake pipeline, upload to playable story through nginx, data kept across restart
