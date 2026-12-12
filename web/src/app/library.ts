import type { Book, Chapter, Credential, Mode, Preset } from "./contracts";
import { button, element, errorMessage, field, labelFor, link, message, option, showMessage, submit } from "./dom";
import { paths } from "./router";
import type { Screen } from "./screen";

const modes: Record<Mode, string> = {
  cinematic: "The V4 studio uses AI to direct scenes with existing characters and environments.",
  deterministic: "Rules create scenes from the parsed chapter without model calls.",
  experimental: "The legacy AI studio generates its own shapes and scenes.",
};

// Limits match PRESET_LIMITS in app/v4/runners.py.
const presets: Record<Preset, string> = {
  preview: "$0.75 · 60 model calls · 12 tool calls · 180,000 input tokens · 30,000 output tokens · 1 repair · 5 min",
  standard: "$3 · 120 model calls · 35 tool calls · 500,000 input tokens · 90,000 output tokens · 2 repairs · 15 min",
  cinematic: "$8 · 200 model calls · 70 tool calls · 1,000,000 input tokens · 180,000 output tokens · 4 repairs · 30 min",
};

export async function showLibrary(screen: Screen): Promise<void> {
  element("h1", screen.main, "Library");
  const upload = element("section", screen.main, undefined, "product-section");
  element("h2", upload, "Upload a book");
  const form = element("form", upload, undefined, "product-form");
  const file = field(form, "Book file (PDF or plain text)", element("input"));
  file.type = "file";
  file.accept = ".pdf,.txt";
  file.required = true;
  const picker = credentialPicker(form);
  const credentialNote = element("p", form, "Manage your provider key in ", "product-note");
  link(credentialNote, "Settings", paths.settings);
  credentialNote.append(".");
  const uploadStatus = message(form);
  submit(form, "Upload and index", uploadStatus, async () => {
    const selected = file.files?.[0];
    if (!selected) return;
    showMessage(uploadStatus, "Uploading book…");
    const job = await screen.api.upload(selected, picker.value || undefined);
    screen.go(paths.studio(job.job_id));
  });

  void screen.api.credentials().then((items) => {
    if (screen.signal.aborted) return;
    for (const credential of items) addCredentialOption(picker, credential);
  }).catch((error) => {
    if (!screen.signal.aborted) showMessage(uploadStatus, errorMessage(error), true);
  });

  const section = element("section", screen.main, undefined, "product-section");
  element("h2", section, "Your books");
  const status = message(section);
  const rows = element("div", section, undefined, "product-rows");
  const more = button(section, "Load more");
  more.hidden = true;
  let offset = 0;

  async function load() {
    more.disabled = true;
    showMessage(status, "Loading books…");
    try {
      const books = await screen.api.books(offset);
      if (screen.signal.aborted) return;
      for (const book of books) showBookRow(screen, rows, book, () => {
        offset--;
        if (!rows.firstChild) showMessage(status, "Your library is empty.");
      });
      offset += books.length;
      more.hidden = books.length < 100;
      showMessage(status, rows.firstChild ? "" : "Your library is empty.");
    } catch (error) {
      more.hidden = false;
      showMessage(status, errorMessage(error), true);
    } finally {
      more.disabled = false;
    }
  }

  more.onclick = () => void load();
  await load();
}

function showBookRow(screen: Screen, parent: HTMLElement, book: Book, onDeleted: () => void): void {
  const row = element("article", parent, undefined, "product-row");
  const detail = element("div", row);
  link(element("h3", detail), book.title, paths.book(book.id));
  const status = book.state === "ready" ? "Indexed" : book.state ? labelFor(book.state) : "Index unavailable";
  element("p", detail, `${book.chapter_count} chapter${book.chapter_count === 1 ? "" : "s"} · ${status}`, "product-note");
  const actions = element("div", row, undefined, "product-actions");
  if (book.index_job_id && book.state !== "ready") link(actions, "View index job", paths.studio(book.index_job_id));
  const remove = button(actions, "Delete");
  remove.setAttribute("aria-label", `Delete ${book.title}`);
  const feedback = message(detail);
  remove.onclick = async () => {
    if (!window.confirm(`Delete “${book.title}” and its generated chapters?`)) return;
    remove.disabled = true;
    try {
      await screen.api.deleteBook(book.id);
      row.remove();
      onDeleted();
    } catch (error) {
      showMessage(feedback, errorMessage(error), true);
      remove.disabled = false;
    }
  };
}

export async function showBook(screen: Screen, id: string): Promise<void> {
  link(screen.main, "Back to library", paths.library);
  const heading = element("h1", screen.main, "Book");
  const status = message(screen.main, "Loading chapters…");
  const [book, chapters] = await Promise.all([screen.api.book(id), screen.api.chapters(id)]);
  if (screen.signal.aborted) return;
  heading.textContent = book.title;
  showMessage(status, book.state === "ready" ? "Index ready" : `Index status · ${labelFor(book.state ?? "unavailable")}`);
  if (book.index_job_id) link(screen.main, "View index job", paths.studio(book.index_job_id));

  const section = element("section", screen.main, undefined, "product-section");
  element("h2", section, "Chapters");
  const rows = element("div", section, undefined, "product-rows");
  if (!chapters.length) element("p", rows, "No chapters found.");
  for (const chapter of chapters) showChapter(screen, rows, book, chapter);
}

function showChapter(screen: Screen, parent: HTMLElement, book: Book, chapter: Chapter): void {
  const article = element("article", parent, undefined, "product-chapter");
  const row = element("div", article, undefined, "product-row");
  const detail = element("div", row);
  element("h3", detail, chapter.title);
  if (chapter.heading !== chapter.title) element("p", detail, chapter.heading, "product-note");
  const actions = element("div", row, undefined, "product-actions");
  if (chapter.version !== null) link(actions, "Play", paths.play(book.id, chapter.number), "product-button primary-action");
  const generate = button(actions, "Generate");
  generate.setAttribute("aria-expanded", "false");
  const panel = element("div", article, undefined, "generate-panel");
  panel.hidden = true;
  generate.onclick = () => {
    panel.hidden = !panel.hidden;
    generate.setAttribute("aria-expanded", String(!panel.hidden));
    if (panel.hidden) return;
    if (!panel.firstChild) generateForm(screen, panel, book, chapter);
    panel.querySelector("select")?.focus();
  };
}

function generateForm(screen: Screen, panel: HTMLElement, book: Book, chapter: Chapter): void {
  const form = element("form", panel, undefined, "product-form");
  const mode = field(form, "Mode", element("select"));
  for (const id of Object.keys(modes)) option(mode, id, labelFor(id));
  const modeNote = element("p", form, undefined, "product-note");
  modeNote.id = `chapter-${chapter.number}-mode`;
  mode.setAttribute("aria-describedby", modeNote.id);
  if (book.state !== "ready") {
    mode.options[0].disabled = true;
    mode.value = "deterministic";
    element("p", form, "The book index must finish before cinematic generation.", "product-note");
  }

  const preset = field(form, "Preset", element("select"));
  for (const id of Object.keys(presets)) option(preset, id, labelFor(id));
  preset.value = "standard";
  const budget = element("p", form, undefined, "product-note");
  budget.id = `chapter-${chapter.number}-budget`;
  preset.setAttribute("aria-describedby", budget.id);
  const picker = credentialPicker(form);
  const feedback = message(form);
  let credentials: Credential[] = [];

  function refresh() {
    modeNote.textContent = modes[mode.value as Mode];
    budget.textContent = mode.value === "deterministic"
      ? "This mode makes no model calls."
      : `${presets[preset.value as Preset]}. The credential can set a lower cost limit.`;
    const selected = picker.value;
    picker.length = 1;
    for (const credential of credentials) {
      if (mode.value !== "experimental" || credential.provider !== "openai") addCredentialOption(picker, credential);
    }
    if ([...picker.options].some((item) => item.value === selected)) picker.value = selected;
    else picker.value = "";
  }

  mode.onchange = refresh;
  preset.onchange = refresh;
  refresh();
  void screen.api.credentials().then((items) => {
    if (screen.signal.aborted) return;
    credentials = items;
    refresh();
  }).catch((error) => {
    if (!screen.signal.aborted) showMessage(feedback, errorMessage(error), true);
  });
  submit(form, "Start generation", feedback, async () => {
    const job = await screen.api.generate(book.id, chapter.number, {
      mode: mode.value as Mode,
      preset: preset.value as Preset,
      credential_id: picker.value || undefined,
    });
    screen.go(paths.studio(job.job_id));
  });
}

function credentialPicker(parent: HTMLElement): HTMLSelectElement {
  const picker = field(parent, "Credential", element("select"));
  option(picker, "", "Use account default");
  return picker;
}

function addCredentialOption(picker: HTMLSelectElement, credential: Credential): void {
  option(picker, credential.id, `${labelFor(credential.provider)} ${credential.masked_key}`);
}
