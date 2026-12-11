# V4 handoff: read this first when resuming

Updated: 2026-12-12 02:30 IST

- Repo: `~/Desktop/game_novel`, branch `v4-cinematic-agentic-studio` (from `ai-engine` 69b33825). Pushed to origin. Never push to or merge into main.
- Assignment: `docs/V4_BRIEF.md`. Contracts: `docs/V4_CONTRACTS.md`. Checklist: `docs/V4_PROGRESS.md`.
- Raw CC0 packs (not in git): `~/Desktop/context/v4_assets_raw/`.
- Dev servers: launch configs `game-novel-v4-api` (port 8020) and `game-novel-v4-web` (port 5180) in `~/Desktop/context/.claude/launch.json`.
- Heartbeat: touch `~/Desktop/context/project_notes/V4_HEARTBEAT` while working.
- Browser pane tip: when the pane is hidden, requestAnimationFrame runs at about 1.5 fps. To test playback, drive frames by hand:
  `setInterval(() => { engine.stage.update(0.033); engine.renderer.render(0.033) }, 33)`.

## Assignments
- Claude: engine, assets, studio/v4, docs, review and merge.
- Codex (`codex exec -m gpt-6.2-sol -c model_reasoning_effort=high`): service (done, merged) and product UI in worktree `~/Desktop/game_novel_v4_ui` on branch `v4-product-ui`. The Codex sandbox cannot run git in worktrees: review its diff, run the tests, commit for it (no AI attribution lines).

## Where things are
- Engine V4: `web/src/engine/actors/RiggedActor.ts`, `web/src/engine/world/compose.ts`, `web/src/engine/world/ThreeStage.ts`, `web/src/engine/story/{schema,validate,Director}.ts`.
- Studio V4: `studio/v4/` (api, gateway, indexing, agents, assemble, graph, fake, __main__).
- Service: `app/v4/` (calls `studio.v4.api` through `app/v4/runners.py`).
- Demo A: `web/src/content/v4/sea-chest.story.json` (hand-made, labelled), `?v4demo` in the player.
- Demo B source: `demos/books/gift-of-the-magi/`. Build: `python -m studio.v4 demos/books/gift-of-the-magi --provider claude_code --preset standard --max-seconds 3600 --out web/public/demos/gift-of-the-magi.story.json --report docs/evidence/demo_b_build_report.json`. Log: `~/Desktop/context/project_notes/demo_b_live_log.txt`.

## Exact next steps
1. When the Demo B build ends: read the report, validate, play it in the browser (both branches, retry), fix engine or studio problems, rebuild only if needed (the gateway cache makes unchanged calls free).
2. When Codex finishes the UI (result in `~/Desktop/context/project_notes/codex_ui_result.md`): review, run tsc and vitest, commit on `v4-product-ui`, merge into the V4 branch.
3. Evaluations with real numbers (`docs/evidence/`), Playwright smoke test, docs (README, ARCHITECTURE, GENAI_CONCEPTS, V4_REVIEW_GUIDE plus a copy in `~/Desktop/context/project_notes/`).
4. Codex review of the whole branch, fixes, open the PR (never merge it), final report `~/Desktop/context/project_notes/V4_FINAL_REPORT.md`, delete the scheduled task `game-novel-v4-resume`.

## Blockers
None.
