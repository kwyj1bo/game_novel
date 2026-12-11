# Evidence

Measured results for V4. Every number here comes from a file in this folder or from a test run on 2026-12-12. Nothing here is estimated.

## Demo B: one live chapter ("The Gift of the Magi")

- Source: O. Henry, public domain (Project Gutenberg #7256). See `demos/books/gift-of-the-magi/PROVENANCE.md`.
- Command:

  ```bash
  ./venv/bin/python -m studio.v4 demos/books/gift-of-the-magi --provider claude_code --preset standard --max-seconds 3600 --out web/public/demos/gift-of-the-magi.story.json --report docs/evidence/demo_b_build_report.json
  ```

- Provider: the operator's Claude subscription through the Claude Code CLI. The dollar figures are what the same tokens would cost at API list prices. No API charge was made.
- Output: `web/public/demos/gift-of-the-magi.story.json`, labelled `"provenance": "ai"`.
- Full report: `demo_b_build_report.json`.

### First attempt: failed, then fixed

The set designer could not finish. The screenplay used furniture the asset kit does not have (a couch, a pier glass, a jeweller's case), and the agent's check rejected every design. The fix (commit "Studio: furniture vocabulary, set completion..."):

- the screenwriter gets the kit's furniture list, and a code check rejects other names;
- the asset search understands synonyms (couch → bench) and hides building parts;
- a deterministic step builds any named piece or object that is still missing, and the report lists each one (`set_completion`);
- when a ReAct agent runs out of steps, its last answer is kept and its open problems go to `unresolved_checks`.

Up to the failure, the log shows 7 calls, 132,627 input and 29,747 output tokens, about $0.93 at API prices. The set designer's steps after that were not recorded: the CLI could not write the failure report, which is also fixed.

### Second attempt: resumed from the checkpoint

LangGraph resumed at `design_sets`. Plan, retrieval, screenplay, review and rewrite were not run again.

| Measure | Value |
| --- | --- |
| Model calls (this run) | 10 (8 of them ReAct tool steps) |
| Tokens (this run) | 37,330 input, 5,703 output, 58,511 cache reads |
| Cost at API prices (this run) | $0.14 |
| Wall time (this run) | 67 s |
| Plan | 12 events (8 core), 3 characters, 3 places, 6 objects, 2 decisions |
| Review round 1 (coverage, causality, fidelity, staging, choices) | 4, 3, 4, 3, 3 (mean 3.4), 6 issues |
| Review round 2, after one targeted rewrite | 5, 4, 4, 4, 4 (mean 4.2), 5 issues |
| Choreography | 144 screenplay beats became 250 engine beats (30 inserted steps, 76 shots) |
| Grounding | 100% of events cite paragraphs, 100% of core events are shown, 100% of beats cite a paragraph, narration is 12% of beats |
| Set completion needed | none (the agent named every piece) |
| Engine validator | 0 issues |

The review scores are an LLM judge's opinion (Claude Sonnet 5.5), not a human rating.

### Played in the browser

These steps were checked by hand in the in-app browser on 2026-12-12:

1. The flat loads. Della holds the coins (this found an engine bug: an object an actor holds at the start of a scene was not put in the hand. It is fixed in `ThreeStage.placeActor`).
2. First decision: "Spend the $1.87 on some small trinket" ends in the failure "A Trinket for Jim". **Try again** returns to the decision.
3. "Sell her beautiful hair" leads to the hair shop. After the cut, Della's hair is short (`restyle`).
4. Second decision (Jim's): the right option leads to the victory ending "The Magi".

Screenshots: `screens/demo-b-1-first-decision.jpg`, `screens/demo-b-2-after-the-haircut.jpg`, `screens/demo-b-3-victory.jpg`.

Known faults seen while playing:

- (Fixed in 598e7bf0) An actor who held two objects showed both in the same hand. Now only the last one taken or used shows.
- The street scene has no buildings in the middle distance. The kit's village backdrop is far away, and some shots frame furniture rather than people.
- The kit has no couch, mirror or stove, so stand-ins are used (a bench, cabinets).

## Tests

| Suite | Command | Result (2026-12-12) |
| --- | --- | --- |
| Python (all) | `./venv/bin/python -m pytest tests -q` | 159 passed |
| Studio V4 | `./venv/bin/python -m pytest tests/v4/test_studio_pipeline.py -q` | 31 passed |
| Web unit | `cd web && npx vitest run` | 91 passed |
| Type check | `cd web && npx tsc --noEmit` | no errors |
| V4 end to end | `cd web && npm run test:e2e:v4` | 3 passed, twice in a row |

The V4 end-to-end suite (`web/tests/e2e-v4/v4.spec.ts`) runs its own Vite server and V4 API with the fake pipeline and a throwaway database:

1. Demo A: a wrong choice, Try again, then the right path to victory, with no page errors.
2. The public demos list and a demo opens without an account.
3. Register, add a credential (and check it is not in localStorage or sessionStorage), upload a book, index it, generate a chapter, play it to the end.

This suite found three bugs that unit tests could not, because they use a mock `fetch` and no real server:

- The API client called `window.fetch` unbound, so every API call in Chrome failed with "Illegal invocation".
- The Vite dev proxy rewrote the Host header, so the server's same-origin check refused every sign-in and upload in development.
- The fake pipeline's story had no `meta` block, so the player refused it.

## Code review by Codex

Codex (GPT-6.2 Sol, high reasoning effort) reviewed the branch read-only on 2026-12-12. It reported 16 findings and verified each by reading the code. All 16 were fixed, each with a regression test or a check:

| Area | Finding | Fix |
| --- | --- | --- |
| Security | `ANTHROPIC_BASE_URL` or `ANTHROPIC_CUSTOM_HEADERS` on a worker could redirect a user's key | Fixed origin; headers from the environment removed or forced to the user's key (9e348204) |
| Security | Owner funding trusted a self-registered email | Account ids in `OWNER_FUNDED_ACCOUNT_IDS`, local mode only (46fd11e5) |
| Security | Deduplication ignored which credential pays | Billing identity in the deduplication key (46fd11e5) |
| Security | An Anthropic key saved as OpenAI was sent to OpenAI on Validate | Provider and key must match (46fd11e5) |
| Security | The Claude Code CLI inherited every secret in the worker's environment | Minimal environment (9e348204) |
| Untrusted text | The designers saw retrieved passages outside `<source>` | Evidence and search results wrapped (9e348204) |
| Budget | One answer could overrun the dollar budget; unknown models counted as free | `max_tokens` capped by what is left; unknown prices refused (9e348204) |
| Budget | Repairs shared one ledger entry; a tool limit of one allowed none | One entry per request; job-wide repairs; off-by-one fixed (9e348204) |
| Recovery | A retried worker restarted the graph from scratch | Whole checkpoint restored (46fd11e5) |
| Story | A wrong branch inherited reveals from the right path | Reveal state snapshotted at the choice (9e348204) |
| Engine | An object in another room passed validation, then crashed playback | Location tracking in the validator; fallback on stage (598e7bf0) |
| Engine | A haircut was lost in the next room | Hairstyle kept as stage state and restored on retry (598e7bf0) |
| Engine | A saved game resumed with the initial world state | The right path is replayed instantly first (598e7bf0) |
| Tests | The resume test did not interrupt a real graph; the key-masking test checked an empty string | Real interruption test; masking tested on `LLMConfig` (9e348204) |
