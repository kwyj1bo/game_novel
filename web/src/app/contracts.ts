export interface User {
  id: string;
  email: string;
}

export interface Demo {
  id: string;
  story_id: string;
  title: string;
}

export interface Progress {
  scene?: string;
  title?: string;
}

export interface Book {
  id: string;
  title: string;
  filename: string;
  state: Stage | null;
  index_job_id: string | null;
  chapter_count: number;
}

export interface Chapter {
  number: number;
  heading: string;
  title: string;
  version: number | null;
  story_id: string | null;
}

export type Mode = "cinematic" | "deterministic" | "experimental";
export type Preset = "preview" | "standard" | "cinematic";

export interface Generate {
  mode: Mode;
  preset: Preset;
  credential_id?: string;
}

export interface JobReceipt {
  job_id: string;
}

export interface UploadReceipt extends JobReceipt {
  book_id: string;
}

export const stages = [
  "queued", "indexing", "planning", "retrieving", "writing", "designing_characters",
  "building_environments", "choreographing", "directing", "validating", "repairing",
  "publishing", "ready", "failed", "cancelled",
] as const;

export type Stage = typeof stages[number];

// The work stages each kind of job runs, in order (mirrors app/v4/runners.py
// stages_for). The studio page shows only these, between Queued and the end.
const BUILD_STAGES: readonly Stage[] = [
  "planning", "retrieving", "writing", "designing_characters", "building_environments",
  "choreographing", "directing", "validating", "repairing", "publishing",
];
export function stagesFor(job: Pick<Job, "type" | "mode">): readonly Stage[] {
  if (job.type === "index_book") return ["indexing"];
  if (job.mode === "deterministic") return ["planning", "writing", "publishing"];
  if (job.mode === "experimental") return ["indexing", "directing", "publishing"];
  return BUILD_STAGES;
}

export interface Job {
  id: string;
  book_id: string;
  type?: "index_book" | "build_chapter";
  mode?: string;
  chapter: number | null;
  state: Stage;
  error: string | null;
  attempt: number;
  cancel_requested: boolean;
  created_at: number;
  updated_at: number;
  progress?: { finished_stages: number; total_stages: number; done: number; total: number };
}

export interface JobEvent {
  id: number;
  stage: Stage;
  done: number;
  total: number;
  attempt: number;
  created_at: number;
}

export type Provider = "anthropic" | "openai" | "fake";

export interface Credential {
  id: string;
  provider: Provider;
  masked_key: string;
  models: Record<string, string>;
  max_usd: number;
  validated: boolean;
}

export interface CredentialInput {
  provider: Provider;
  api_key: string;
  models: Record<string, string>;
  max_usd: number;
}

export interface Usage {
  job_id: string;
  provider: string | null;
  model: string | null;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  estimated_usd: number;
  actual_usd: number | null;
}

type Metrics = Record<string, number | boolean>;

export interface Dashboard {
  job: Job;
  duration_seconds: number;
  stages: Partial<Record<Stage, Metrics>>;
  usage: Usage | null;
  cache: Metrics;
  validation: Metrics;
  repairs: number | Metrics;
  // One entry per model request (names and numbers only), and seconds and
  // visits per workflow node. Absent for jobs that did not run the AI studio.
  trace?: TraceCall[];
  nodes?: Record<string, { seconds?: number; visits?: number }>;
}

export interface TraceCall {
  task: string;
  model: string;
  seconds?: number;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  cost_usd?: number;
  repairs?: number;
  tool_calls?: number;
  cached?: boolean;
  ok?: boolean;
}
