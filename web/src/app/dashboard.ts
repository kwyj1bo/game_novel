import type { Dashboard, Usage } from "./contracts";
import { button, element, errorMessage, field, labelFor, message, showMessage, submit } from "./dom";
import type { Screen } from "./screen";

const usageHeaders = ["Provider", "Model", "Calls", "Input tokens", "Output tokens", "Estimated USD", "Actual USD"];
type Cell = string | number | boolean | null | undefined;

export async function showDashboard(screen: Screen): Promise<void> {
  element("h1", screen.main, "Developer dashboard");
  const section = element("section", screen.main, undefined, "product-section");
  element("h2", section, "Job details");
  const form = element("form", section, undefined, "product-form");
  const id = field(form, "Job ID", element("input"));
  id.required = true;
  id.maxLength = 100;
  const status = message(form);
  const details = element("div", section, undefined, "dashboard-details");
  let latest = 0;
  submit(form, "View job", status, () => loadJob(id.value));

  const usage = element("section", screen.main, undefined, "product-section");
  element("h2", usage, "Usage by job");
  const usageStatus = message(usage);
  const table = makeTable(usage, ["Job", ...usageHeaders]);
  table.parentElement!.parentElement!.hidden = true;
  const more = button(usage, "Load more");
  more.hidden = true;
  let offset = 0;
  more.onclick = () => void loadUsage();
  await loadUsage();

  async function loadJob(jobId: string) {
    const request = ++latest;
    const job = jobId.trim();
    details.replaceChildren();
    if (!job) {
      showMessage(status, "Enter a job ID.", true);
      return;
    }
    id.value = job;
    showMessage(status, "Loading job details…");
    try {
      const report = await screen.api.dashboard(job);
      if (screen.signal.aborted || request !== latest) return;
      showMessage(status, "");
      showReport(details, report);
    } catch (error) {
      if (request === latest && !screen.signal.aborted) showMessage(status, errorMessage(error), true);
    }
  }

  async function loadUsage() {
    more.disabled = true;
    showMessage(usageStatus, "Loading usage…");
    try {
      const items = await screen.api.usage(offset);
      if (screen.signal.aborted) return;
      for (const item of items) {
        const row = element("tr", table);
        const select = button(element("td", row), item.job_id, "product-button job-id");
        select.onclick = () => {
          void loadJob(item.job_id);
          id.focus();
        };
        addCells(row, usageCells(item));
      }
      offset += items.length;
      more.hidden = items.length < 100;
      table.parentElement!.parentElement!.hidden = !offset;
      showMessage(usageStatus, offset ? "" : "No usage reports yet.");
    } catch (error) {
      more.hidden = false;
      showMessage(usageStatus, errorMessage(error), true);
    } finally {
      more.disabled = false;
    }
  }
}

function showReport(parent: HTMLElement, report: Dashboard): void {
  element("h3", parent, `Job ${report.job.id}`, "job-id");
  element("p", parent, `${labelFor(report.job.state)} · ${report.duration_seconds} seconds`);
  element("h3", parent, "Stage times");
  const stages = makeTable(parent, ["Stage", "Event duration (s)", "Reported duration (s)", "Done", "Total"]);
  for (const [stage, metrics] of Object.entries(report.stages)) {
    addCells(element("tr", stages), [labelFor(stage), metrics.duration_seconds, metrics.seconds, metrics.done, metrics.total]);
  }
  if (!stages.rows.length) addEmptyRow(stages, 5, "No stage times reported.");

  element("h3", parent, "Job usage");
  if (report.usage) {
    const usage = makeTable(parent, usageHeaders);
    addCells(element("tr", usage), usageCells(report.usage));
  } else {
    element("p", parent, "No usage reported.");
  }

  element("h3", parent, "Cache, validation, and repairs");
  const diagnostics = makeTable(parent, ["Category", "Metric", "Value"]);
  const repairs = typeof report.repairs === "number" ? { total: report.repairs } : report.repairs;
  for (const [category, metrics] of Object.entries({ cache: report.cache, validation: report.validation, repairs })) {
    const entries = Object.entries(metrics);
    if (!entries.length) addCells(element("tr", diagnostics), [labelFor(category), "No metrics reported", null]);
    for (const [name, value] of entries) addCells(element("tr", diagnostics), [labelFor(category), labelFor(name), value]);
  }
}

function usageCells(item: Usage): Cell[] {
  return [item.provider, item.model, item.calls, item.input_tokens, item.output_tokens, item.estimated_usd, item.actual_usd];
}

function makeTable(parent: HTMLElement, headers: string[]): HTMLTableSectionElement {
  const wrap = element("div", parent, undefined, "product-table-wrap");
  const table = element("table", wrap, undefined, "product-table");
  const head = element("tr", element("thead", table));
  for (const title of headers) element("th", head, title).scope = "col";
  return element("tbody", table);
}

function addCells(row: HTMLTableRowElement, cells: Cell[]): void {
  for (const value of cells) element("td", row, value == null ? "—" : String(value));
}

function addEmptyRow(body: HTMLTableSectionElement, columns: number, text: string): void {
  element("td", element("tr", body), text).colSpan = columns;
}
