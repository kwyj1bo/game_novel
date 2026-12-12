import { ApiError } from "./api";
import { stagesFor, type Job, type JobEvent, type Stage } from "./contracts";
import { button, element, errorMessage, labelFor, link, message, showMessage } from "./dom";
import { paths } from "./router";
import type { Screen } from "./screen";

const terminal = new Set<Stage>(["ready", "failed", "cancelled"]);
const pollInterval = 1500;

export function showStudio(screen: Screen, id: string): void {
  const { main, api, signal } = screen;
  link(main, "Back to library", paths.library);
  element("h1", main, "Studio");
  const what = element("p", main, undefined, "studio-what");
  const summary = message(main, "Loading job…");
  const elapsed = element("p", main, undefined, "product-note");
  const failure = message(main);
  // Shown when the job ends well: what is ready and what to do next.
  const done = element("div", main, undefined, "studio-done");
  done.hidden = true;
  const doneText = element("p", done);
  const next = link(done, "Open book", paths.library, "product-button primary-action");
  const feedback = message(main);
  const actions = element("div", main, undefined, "product-actions");
  const cancel = button(actions, "Cancel");
  cancel.hidden = true;
  const book = link(actions, "Open book", paths.library);
  book.hidden = true;
  const play = link(actions, "Play", paths.library, "product-button primary-action");
  play.hidden = true;
  const section = element("section", main, undefined, "product-section");
  element("h2", section, "Stage timeline");
  const timeline = element("ol", section, undefined, "studio-timeline");
  timeline.setAttribute("aria-live", "polite");
  // Rows are made once the job is known: only the stages this kind of job runs.
  let rows: Map<Stage, { row: HTMLElement; status: HTMLElement }> | undefined;
  const makeRows = (current: Job) => {
    const end: Stage = current.state === "failed" || current.state === "cancelled" ? current.state : "ready";
    timeline.replaceChildren();
    rows = new Map((["queued", ...stagesFor(current), end] as Stage[]).map((stage) => {
      const row = element("li", timeline);
      element("span", row, labelFor(stage), "stage-name");
      return [stage, { row, status: element("span", row, "", "stage-count") }];
    }));
  };
  element("p", main, `Job ID · ${id}`, "product-note job-id");

  let timer: number | undefined;
  let cursor = 0;
  let job: Job | undefined;
  let cancelling = false;
  let cancelRequested = false;
  let queued: JobEvent | undefined;
  const events = new Map<number, Map<Stage, JobEvent>>();
  signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
  cancel.onclick = async () => {
    cancelling = true;
    cancel.disabled = true;
    showMessage(feedback, "");
    try {
      const result = await api.cancel(id);
      if (signal.aborted) return;
      cancelRequested = result.cancel_requested;
      if (result.state === "cancelled") cancelRequested = true;
    } catch (error) {
      if (!signal.aborted) showMessage(feedback, errorMessage(error), true);
    } finally {
      cancelling = false;
      if (job && !signal.aborted) updateActions(job);
    }
  };
  void poll();

  async function poll() {
    const started = performance.now();
    let finished = false;
    try {
      const [latest, batch] = await Promise.all([api.job(id), api.events(id, cursor)]);
      if (signal.aborted) return;
      job = latest;
      for (const event of batch) {
        cursor = event.id;
        if (event.stage === "queued") queued = event;
        if (event.attempt < latest.attempt) continue;
        let attempt = events.get(event.attempt);
        if (!attempt) events.set(event.attempt, attempt = new Map());
        attempt.set(event.stage, event);
      }
      for (const attempt of events.keys()) {
        if (attempt < latest.attempt) events.delete(attempt);
      }
      render(latest);
      // The two reads are independent. Keep polling until the last event arrives.
      finished = terminal.has(latest.state) && !!events.get(latest.attempt)?.has(latest.state);
    } catch (error) {
      if (signal.aborted) return;
      showMessage(failure, errorMessage(error), true);
      finished = error instanceof ApiError && (error.status === 401 || error.status === 404);
    } finally {
      if (!finished && !signal.aborted) {
        timer = window.setTimeout(poll, Math.max(0, pollInterval - (performance.now() - started)));
      }
    }
  }

  function render(current: Job) {
    const progress = current.progress;
    const stageCount = progress ? ` · ${progress.finished_stages} of ${progress.total_stages} work stages complete` : "";
    showMessage(summary, `${labelFor(current.state)}${stageCount}`);
    const end = terminal.has(current.state) ? current.updated_at : Date.now() / 1000;
    elapsed.textContent = `Elapsed time · ${duration(end - current.created_at)}`;
    showMessage(failure, current.error ?? "", !!current.error);
    updateActions(current);
    book.hidden = false;
    book.href = paths.book(current.book_id);
    play.hidden = current.state !== "ready" || current.chapter === null;
    if (current.chapter !== null) play.href = paths.play(current.book_id, current.chapter);
    const indexing = current.type === "index_book" || current.chapter === null;
    what.textContent = indexing ? "Reading and indexing your book" : `Building chapter ${current.chapter}`;
    // A clear finish: what is ready and the next step.
    done.hidden = current.state !== "ready";
    if (current.state === "ready") {
      doneText.textContent = indexing
        ? "Your book is ready. Open it and press Generate on a chapter to build a playable scene."
        : "Your chapter is ready to play.";
      next.textContent = indexing ? "Open book" : "Play";
      next.href = indexing ? paths.book(current.book_id) : paths.play(current.book_id, current.chapter!);
      book.hidden = true;
      play.hidden = true;
    }

    const lastRow = rows && [...rows.keys()].at(-1);
    const wantEnd = current.state === "failed" || current.state === "cancelled" ? current.state : "ready";
    if (!rows || lastRow !== wantEnd) makeRows(current);
    const finishedJob = terminal.has(current.state);
    for (const [stage, { row, status }] of rows!) {
      const event = stage === "queued" ? queued : events.get(current.attempt)?.get(stage);
      const active = stage === current.state;
      // A stage with no events yet is waiting; once the job has ended, it was not needed
      // (repairing runs only when validation finds a problem).
      const value = event
        ? (event.total > 0 ? `${event.done} / ${event.total}` : terminal.has(stage) ? "✓" : "done")
        : finishedJob ? (terminal.has(stage) ? "" : "not needed") : active ? "running…" : "waiting";
      row.classList.toggle("stage-active", active);
      row.classList.toggle("stage-done", !!event && event.total > 0 && event.done === event.total);
      if (active) row.setAttribute("aria-current", "step");
      else row.removeAttribute("aria-current");
      if (status.textContent !== value) status.textContent = value;
    }
  }

  function updateActions(current: Job) {
    cancel.hidden = terminal.has(current.state);
    const requested = cancelRequested || current.cancel_requested;
    cancel.disabled = cancelling || requested;
    cancel.textContent = requested ? "Cancellation requested" : "Cancel";
  }
}

function duration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const remainder = whole % 60;
  return minutes ? `${minutes}m ${remainder}s` : `${remainder}s`;
}
