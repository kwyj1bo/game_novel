import { describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../../src/app/api";

function mockApi(response: Response, signal?: AbortSignal) {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
  return { fetcher, api: new ApiClient(fetcher, signal) };
}

describe("V4 API client", () => {
  it("reads public demos with same-origin cookies and the route signal", async () => {
    const signal = new AbortController().signal;
    const demos = [{ id: "sea-chest", title: "The Sea-Chest", story_id: "demo-sea-chest" }];
    const { fetcher, api } = mockApi(Response.json(demos), signal);
    await expect(api.demos()).resolves.toEqual(demos);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/v4/demos", { credentials: "same-origin", signal });
  });

  it.each(["register", "login"] as const)("sends a JSON account request to %s", async (action) => {
    const user = { id: "user", email: "reader@example.invalid" };
    const { fetcher, api } = mockApi(Response.json(user));
    const password = "test password";
    await expect(api[action](user.email, password)).resolves.toEqual(user);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`/api/v4/auth/${action}`, expect.objectContaining({
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: user.email, password }),
    }));
  });

  it("uploads multipart data without supplying its boundary header", async () => {
    const receipt = { book_id: "book", job_id: "index-job" };
    const { fetcher, api } = mockApi(Response.json(receipt, { status: 202 }));
    const file = new File(["Chapter One"], "sample.txt", { type: "text/plain" });
    await expect(api.upload(file, "credential")).resolves.toEqual(receipt);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("/api/v4/books");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin" });
    expect(init?.headers).toBeUndefined();
    const body = init?.body as FormData;
    expect(body.get("file")).toBe(file);
    expect(body.get("credential_id")).toBe("credential");
  });

  it("reports book validation errors from the API", async () => {
    const detail = "Upload a PDF or plain text file";
    const { api } = mockApi(Response.json({ detail }, { status: 422 }));
    await expect(api.upload(new File([], "bad.doc"))).rejects.toMatchObject({ status: 422, message: detail });
  });

  it("formats structured validation errors without echoing rejected input", async () => {
    const response = Response.json({ detail: [
      { loc: ["body", "file"], msg: "Field required", input: "private data" },
      { loc: ["body", "credential_id"], msg: "Invalid value" },
    ] }, { status: 422 });
    const { api } = mockApi(response);
    await expect(api.books()).rejects.toMatchObject({
      status: 422,
      message: "file — Field required\ncredential_id — Invalid value",
    });
  });

  it("uses a status-only fallback for a non-JSON error", async () => {
    const { api } = mockApi(new Response("<h1>Unavailable</h1>", { status: 502 }));
    await expect(api.demos()).rejects.toThrow(new ApiError(502, "Request failed (502)."));
  });

  it("does not parse an empty response after deletion", async () => {
    const { api, fetcher } = mockApi(new Response(null, { status: 204 }));
    await expect(api.deleteBook("book")).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/v4/books/book", expect.objectContaining({ method: "DELETE" }));
  });

  it("encodes identifiers and sends the job event cursor", async () => {
    const { api, fetcher } = mockApi(Response.json([]));
    await expect(api.events("a job?#", 17)).resolves.toEqual([]);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/v4/jobs/a%20job%3F%23/events?after=17", expect.any(Object));
  });

  it("sends the selected generation settings", async () => {
    const { api, fetcher } = mockApi(Response.json({ job_id: "job" }, { status: 202 }));
    const body = { mode: "cinematic", preset: "preview", credential_id: "key-id" } as const;
    await expect(api.generate("book", 2, body)).resolves.toEqual({ job_id: "job" });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/v4/books/book/chapters/2/generate", expect.objectContaining({
      method: "POST",
      body: JSON.stringify(body),
    }));
  });

  it("sends provider keys only in the JSON request body", async () => {
    const { api, fetcher } = mockApi(Response.json({ id: "credential", masked_key: "••••1234" }, { status: 201 }));
    const sample = { provider: "fake", api_key: "synthetic-value", models: { default: "fake" }, max_usd: 2 } as const;
    await api.addCredential(sample);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/v4/credentials", expect.objectContaining({
      method: "POST",
      body: JSON.stringify(sample),
    }));
  });

  it("clears a saved checkpoint by replacing it with an empty object", async () => {
    const { api, fetcher } = mockApi(Response.json({}));
    await expect(api.saveProgress("demo-sea-chest", {})).resolves.toEqual({});
    expect(fetcher).toHaveBeenCalledExactlyOnceWith("/api/v4/progress/demo-sea-chest", expect.objectContaining({
      method: "PUT",
      body: "{}",
    }));
  });
});
