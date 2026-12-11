# V4 handoff — read this first when resuming

Updated: 2026-12-12 02:10 IST

- Repo: `~/Desktop/game_novel`, branch `v4-cinematic-agentic-studio` (from `ai-engine` 69b33825).
- Assignment: `docs/V4_BRIEF.md`. Contracts: `docs/V4_CONTRACTS.md`. Checklist: `docs/V4_PROGRESS.md`.
- Raw CC0 packs (not in git): `~/Desktop/context/v4_assets_raw/<pack>/*.zip` (Quaternius UAL1, UAL2, Universal Base Characters, Modular Outfits Fantasy, Medieval Village MegaKit; all Standard tier, CC0, from itch.io).
- Dev servers: launch configs `game-novel-v4-api` (port 8020) and `game-novel-v4-web` (port 5180, proxies /api to 8020) in `~/Desktop/context/.claude/launch.json`. Port 5173/8000 belong to another session.
- Heartbeat: touch `~/Desktop/context/project_notes/V4_HEARTBEAT` while working (the scheduled resume task skips if it is fresh).

## Assignments
- Claude: engine, assets, studio/v4, frontend, docs.
- Codex (gpt-6.2-sol, high): `app/v4/**` service infra in worktree `~/Desktop/game_novel_v4_backend` on branch `v4-backend-infra`. Merge into the v4 branch when its tests pass.

## Current task
P0 step 1: optimise assets, build registry.

## Exact next steps
1. Unzip packs, inspect, pick body/outfit/hair parts, merge UAL1+UAL2 clips into one animation GLB, optimise (meshopt + webp/ktx), write registry.json + LICENSES.md.
2. RiggedActor in the engine.

## Blockers
None.
