import type {
  Book, Chapter, Credential, CredentialInput, Dashboard, Demo, Generate, Job,
  JobEvent, JobReceipt, Progress, UploadReceipt, Usage, User,
} from "./contracts";

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

function errorDetail(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || !("detail" in body)) return;
  const { detail } = body;
  if (typeof detail === "string") return detail;
  if (!Array.isArray(detail)) return;

  return detail.flatMap((issue) => {
    if (!issue || typeof issue.msg !== "string") return [];
    const fields = Array.isArray(issue.loc) ? issue.loc.slice(1).join(".") : "";
    return fields ? `${fields} — ${issue.msg}` : issue.msg;
  }).join("\n") || undefined;
}

const segment = encodeURIComponent;
const bookPath = (id: string) => `/books/${segment(id)}`;
const chapterPath = (id: string, chapter: number) => `${bookPath(id)}/chapters/${chapter}`;
const jobPath = (id: string) => `/jobs/${segment(id)}`;
const credentialPath = (id: string) => `/credentials/${segment(id)}`;
const progressPath = (id: string) => `/progress/${segment(id)}`;
const demoPath = (id: string) => `/demos/${segment(id)}`;

export class ApiClient {
  // The default is bound: Chrome throws "Illegal invocation" when window.fetch
  // is called as a method of another object.
  constructor(private readonly fetcher: typeof fetch = (input, init) => fetch(input, init), private readonly signal?: AbortSignal) {}

  account() { return this.request<User>("/auth/me"); }
  register(email: string, password: string) { return this.json<User>("/auth/register", "POST", { email, password }); }
  login(email: string, password: string) { return this.json<User>("/auth/login", "POST", { email, password }); }
  logout() { return this.request<void>("/auth/logout", { method: "POST" }); }

  demos() { return this.request<Demo[]>("/demos"); }
  demoStory(id: string) { return this.request<unknown>(`${demoPath(id)}/story`); }
  chapterStory(id: string, chapter: number) { return this.request<unknown>(`${chapterPath(id, chapter)}/story`); }
  progress(id: string) { return this.request<Progress>(progressPath(id)); }
  saveProgress(id: string, progress: Progress) { return this.json<Progress>(progressPath(id), "PUT", progress); }

  books(offset = 0) { return this.request<Book[]>(`/books?offset=${offset}`); }
  book(id: string) { return this.request<Book>(bookPath(id)); }
  deleteBook(id: string) { return this.request<void>(bookPath(id), { method: "DELETE" }); }
  chapters(id: string) { return this.request<Chapter[]>(`${bookPath(id)}/chapters`); }
  generate(id: string, chapter: number, body: Generate) {
    return this.json<JobReceipt>(`${chapterPath(id, chapter)}/generate`, "POST", body);
  }

  upload(file: File, credentialId?: string) {
    const body = new FormData();
    body.append("file", file);
    if (credentialId) body.append("credential_id", credentialId);
    return this.request<UploadReceipt>("/books", { method: "POST", body });
  }

  credentials() { return this.request<Credential[]>("/credentials"); }
  addCredential(body: CredentialInput) { return this.json<Credential>("/credentials", "POST", body); }
  validateCredential(id: string) { return this.request<{ valid: boolean }>(`${credentialPath(id)}/validate`, { method: "POST" }); }
  deleteCredential(id: string) { return this.request<void>(credentialPath(id), { method: "DELETE" }); }

  job(id: string) { return this.request<Job>(jobPath(id)); }
  events(id: string, after: number) { return this.request<JobEvent[]>(`${jobPath(id)}/events?after=${after}`); }
  cancel(id: string) { return this.request<Job>(`${jobPath(id)}/cancel`, { method: "POST" }); }
  usage(offset = 0) { return this.request<Usage[]>(`/usage?offset=${offset}`); }
  dashboard(id: string) { return this.request<Dashboard>(`/dashboard/jobs/${segment(id)}`); }

  private json<T>(path: string, method: string, body: object): Promise<T> {
    return this.request<T>(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.fetcher(`/api/v4${path}`, {
      ...init,
      credentials: "same-origin",
      signal: this.signal,
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => undefined);
      throw new ApiError(response.status, errorDetail(body) ?? `Request failed (${response.status}).`);
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  }
}
