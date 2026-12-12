# GenAI and agentic AI concepts in this project

This page maps the usual GenAI and agentic-AI concepts to the code that uses them. It also says which concepts the project does not use, and why. The parts follow the order of a standard GenAI course: prompting, LangChain and LangGraph, RAG, guardrails, evaluation, gateways.

## Prompt engineering

| Concept | Where | How |
| --- | --- | --- |
| System prompt vs user prompt | `studio/v4/agents.py` (`PLAN_SYSTEM`, `SCREEN_SYSTEM`, `REVIEW_SYSTEM`, `CAST_SYSTEM`, `SET_SYSTEM`) | The role, rules and catalogue are fixed in the system prompt. The chapter and plan go in the user prompt. |
| Constraints in the prompt | `SCREEN_SYSTEM` | Rules such as "show, do not tell", "at most a third of the beats may be narration" and "only the holder can give". Code checks the same rules, so they are enforced, not only asked for. |
| Grounding and citations | `schemas.Event.paras`, `Beat.para`, `Look.evidence` | Answers cite paragraph numbers. The build report measures how many do (`grounding`). |
| Prompt caching | `gateway.anthropic_transport` | The system prompt is sent with `cache_control`. Cache reads are counted in the ledger. |

## Structured output

- Every answer is a pydantic class (`studio/v4/schemas.py`). The JSON schema sent to the provider comes from the same class (`gateway.clean_schema`), so the request and the parser cannot drift apart.
- Validation is in two layers: the schema (types, enums, lengths), then domain checks in code (`agents.check_*`). Example: "tom gives the coin but does not hold it".
- **Repair loop**: errors go back to the model with its previous answer (`Gateway.ask`). The budget's `max_repairs` limits the rounds.

## Tools and agents

| Concept | Where | How |
| --- | --- | --- |
| Tool calling | `Gateway.react` | Each step is a typed `Step`: a thought, an action and arguments. Tools are plain Python functions. |
| ReAct (reason + act) | `agents.design_cast`, `agents.design_sets` | The agent thinks, calls `search_book`, `search_assets` or a self-check tool, observes, and finishes with a typed answer. A rejected finish goes back as an observation. |
| Tool errors as observations | `Gateway.react` | An unknown tool or bad arguments becomes an observation the agent can fix. It does not crash the run. |
| Least privilege | tool definitions in `agents.py` | Tools are read-only searches and checks. No shell, files or network. |
| Workflow vs agent | `graph.py` | The fixed parts (plan, write, review, assemble, validate) are a workflow. Only design, where the search is open-ended, uses agents. |

## LangGraph

| Concept | Where |
| --- | --- |
| State, nodes, edges | `graph.State`, `run_build` (11 nodes) |
| Conditional edges | `after_review` (rewrite or go on), `after_validate` (fix or publish) |
| Loops with limits | review → rewrite → review (`MAX_REWRITES`); validate → fix → choreograph (`MAX_FIXES`) |
| Checkpointer and resume | `SqliteSaver` in the job's checkpoint directory, with thread id `tenant-chapter-preset`. A restarted job resumes at the next node. |
| Evaluator-optimizer pattern | review (the evaluator) + rewrite (the optimizer) |

## RAG

| Stage | Where | How |
| --- | --- | --- |
| Loading and chunking | `pipeline/text.py`, `pipeline/rag/search.py:book_passages` | Chapters, then paragraphs, then sentences (sentence chunks with paragraph ids). |
| Embeddings | `pipeline/rag/search.py:SentenceEncoder` | `all-MiniLM-L6-v2`, normalised vectors, cached per text. |
| Hybrid retrieval | `SearchIndex.search` | BM25 for exact names and rare words, dense vectors for meaning, fused with reciprocal rank fusion (RRF). |
| Multi-query | `agents.gather`, `BookStore.search` | Each need becomes several queries (name, "hair face eyes", "wore dressed coat"...). Their rankings are fused. |
| Metadata filtering | `BookStore.search(chapter=...)` | Only the current and earlier chapters are searched, so later chapters cannot spoil the story. |
| Small-to-big | `BookStore.search` | A matched sentence returns its whole paragraph, with its id (`c3p12`). |
| De-duplication (MMR-like) | `BookStore.search` | A paragraph that overlaps a kept one by more than 60% (Jaccard) is dropped. |
| Agentic RAG | `search_book` tool | The designer agents decide what to search for. |

No vector database is used: one book fits in memory, and the index is rebuilt in seconds. A service with thousands of books would store vectors in pgvector.

## Memory

- **Short-term**: the graph state for one chapter, and the ReAct transcript for one agent.
- **Long-term**: `memory.json` in the book's directory (`BookStore.remember`). Each character's look and each place's design are saved, so a later chapter reuses them. The planner is told which characters already exist.

## Guardrails and security

| Risk | Defence | Where |
| --- | --- | --- |
| Prompt injection from book text | Book text is wrapped in `<source>` tags, and the system prompt says it is data. Answers must fit a schema, and no answer is executed. | `gateway.source`, `SAFETY` |
| Excessive agency | Tools are read-only. Outputs are data (JSON beats), never code. The engine has a fixed beat set. | `agents.py`, `schema.ts` |
| Sensitive data leaks | Keys are encrypted, never logged, never sent to the browser. `Secret` masks its value. Provider errors are reported by type only. | `app/v4/credentials.py`, `studio/v4/api.Secret`, `Gateway._send` |
| Unbounded consumption | Per-job budgets (calls, tokens, dollars, seconds), per-account quotas and rate limits. | `Gateway.check_budget`, `app/v4/rate_limit.py` |
| Wrong provider for user data | The job uses only its own credential. There is no silent fallback to the owner's key. An unsupported provider fails. | `app/v4/credentials.py`, `gateway.make_transport` |

## Evaluation

| Kind | Where | What it measures |
| --- | --- | --- |
| LLM-as-judge with a rubric | `agents.review` | Coverage, causality, fidelity, staging, choices (1-5), with issues per scene. |
| Code-based checks | `agents.check_*`, `web/src/engine/story/validate.ts` | Structure, continuity, catalogue use. These are exact, not model opinions. |
| Grounding metrics | `graph.grounding` | Share of events with evidence, core events shown, beats citing the source, narration share. |
| Cost and latency | `Ledger.totals`, `stage_seconds` | Tokens, cache reads, dollars, seconds per stage. |
| Offline tests | `tests/v4/test_studio_pipeline.py` | The whole graph with the fake provider, budgets, cancellation, resume, gateway repair, ReAct, layout, choreography. |

## LLM gateway and LLMOps

The gateway (`studio/v4/gateway.py`) is a small LLM gateway inside the app:

- routing by task to a model tier (deep, standard, fast), with overrides per credential;
- one budget and one ledger for every call;
- an answer cache (exact-match, keyed by a hash);
- usage and cost reporting by task and by model;
- error handling that never leaks prompts or keys.

Effort is set per tier, low for simple tasks. This is one of the cost levers.

## Concepts not used, and why

- **Fine-tuning (LoRA, QLoRA)**: not needed. The task changes with every book, so retrieval and prompting fit better than training.
- **MCP**: the tools are in-process Python functions for one pipeline. An MCP server would add a transport layer and no benefit.
- **Vector database**: see RAG above.
- **Human-in-the-loop approval inside the graph**: the reader plays the result, and the decision points are the human part. Builds run unattended in workers.
