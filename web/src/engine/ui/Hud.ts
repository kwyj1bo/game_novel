import type { AudioEngine } from "../audio/AudioEngine";
import { Voices } from "../audio/Voices";
import { Aborted } from "../story/Director";
import type { EndingAction, Hud, Speaker } from "../story/ports";
import type { Choice, Ending, Story } from "../story/schema";

export interface MenuChapter {
  id: string;
  number: string;
  title: string;
  // Set when there is saved progress to resume.
  resumeLabel?: string;
  // The saved book this chapter belongs to (its cards sit in that book's folder).
  book?: string;
  // Who it can be played as, the book's hero first.
  cast?: { id: string; name: string }[];
}

export interface HudOptions {
  // Testing mode: instant text, short holds.
  fast: boolean;
  onChoiceMode(active: boolean): void;
  playback?: { pause(paused: boolean): void; restart(): void; quit(): void };
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent?: HTMLElement, text?: string) {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

// DOM overlay: subtitles with typewriter, timed choice cards, scene cards,
// title and ending screens. Input: click, Space/Enter to advance, 1/2/3 or
// arrow keys to choose.
export class DomHud implements Hud {
  private readonly root: HTMLElement;
  private readonly subtitle: HTMLElement;
  private readonly speakerEl: HTMLElement;
  private readonly textEl: HTMLElement;
  private readonly card: HTMLElement;
  private readonly choiceEl: HTMLElement;
  private readonly letterbox: HTMLElement[];
  private readonly listeners = new AbortController();
  private run = new AbortController();
  private pauseMenu?: HTMLDialogElement;
  private pausedAt: number | null = null;
  private pausedTime = 0;
  private textSpeed = 1;
  private speaking = false;
  private advanceFn: (() => void) | null = null;
  private pickFn: ((i: number) => void) | null = null;
  auto = true;
  // Lines read aloud with the browser's speech; off in testing mode.
  readonly voices = new Voices();
  // Exposed for tests and debugging.
  state: "idle" | "title" | "line" | "choice" | "ending" = "idle";
  lastLine = "";

  constructor(
    host: HTMLElement,
    private readonly audio: AudioEngine,
    private readonly opts: HudOptions,
  ) {
    this.root = el("div", "hud", host);
    this.letterbox = [el("div", "bar top", this.root), el("div", "bar bottom", this.root)];
    this.card = el("div", "scene-card", this.root);
    this.subtitle = el("div", "subtitle", this.root);
    this.speakerEl = el("div", "speaker", this.subtitle);
    this.textEl = el("div", "line", this.subtitle);
    this.choiceEl = el("div", "choice", this.root);
    this.choiceEl.inert = true;
    this.voices.enabled = !opts.fast;
    this.buildToolbar();

    host.addEventListener("pointerdown", (e) => {
      if (this.pausedAt !== null || (e.target as HTMLElement).closest("button, a, input, dialog")) return;
      this.advanceFn?.();
    }, { signal: this.listeners.signal });
    window.addEventListener("keydown", (e) => {
      if (e.repeat) return;
      if (e.key === "Escape" && this.pauseMenu) {
        e.preventDefault();
        this.setPaused(this.pausedAt === null);
        return;
      }
      if (this.pausedAt !== null || (e.target instanceof Element && e.target.closest("input, select, textarea, dialog"))) return;
      if (e.key === " " || e.key === "Enter") {
        if (e.target instanceof Element && e.target.closest("button, a")) return;
        if (this.state === "line") {
          e.preventDefault();
          this.advanceFn?.();
        }
      }
      if (this.pickFn) {
        const n = Number(e.key);
        if (n >= 1 && n <= 3) this.pickFn(n - 1);
        if (e.key === "ArrowLeft" || e.key === "a" || e.key === "q") this.pickFn(0);
        if (e.key === "ArrowRight" || e.key === "d" || e.key === "e") this.pickFn(1);
      }
    }, { signal: this.listeners.signal });
  }

  private buildToolbar(): void {
    const bar = el("div", "toolbar", this.root);
    const autoBtn = el("button", "tool", bar, "Auto ●");
    autoBtn.title = "Auto-advance dialogue";
    autoBtn.onclick = () => {
      this.auto = !this.auto;
      autoBtn.textContent = this.auto ? "Auto ●" : "Auto ○";
    };
    const sndBtn = el("button", "tool", bar, this.audio.enabled ? "Sound ●" : "Sound ○");
    sndBtn.onclick = () => {
      this.audio.enabled = !this.audio.enabled;
      this.audio.setMuted(!this.audio.enabled);
      sndBtn.textContent = this.audio.enabled ? "Sound ●" : "Sound ○";
      if (!this.audio.enabled) this.voices.stop();
    };
    if (this.voices.available) {
      const voiceBtn = el("button", "tool", bar, "Voices ●");
      voiceBtn.title = "Read lines aloud";
      voiceBtn.onclick = () => {
        this.voices.enabled = !this.voices.enabled;
        if (!this.voices.enabled) this.voices.stop();
        voiceBtn.textContent = this.voices.enabled ? "Voices ●" : "Voices ○";
      };
    }
    if (this.opts.playback) {
      this.buildPauseMenu(bar, this.opts.playback);
      el("button", "tool", bar, "Back to library").onclick = this.opts.playback.quit;
    }
  }

  private buildPauseMenu(bar: HTMLElement, playback: NonNullable<HudOptions["playback"]>): void {
    el("button", "tool", bar, "Pause").onclick = () => this.setPaused(true);
    const dialog = this.pauseMenu = el("dialog", "pause-menu", this.root);
    dialog.setAttribute("aria-label", "Game paused");
    dialog.oncancel = (event) => {
      event.preventDefault();
      this.setPaused(false);
    };
    const panel = el("div", "pause-panel", dialog);
    el("h2", "pause-title", panel, "Game paused");
    for (const channel of ["master", "music", "voice"] as const) {
      const label = channel.charAt(0).toUpperCase() + channel.slice(1);
      this.slider(panel, `${label} volume`, 0, 100, 100, (value) => this.audio.setVolume(channel, value / 100));
    }
    this.slider(panel, "Text speed", 50, 200, 100, (value) => { this.textSpeed = value / 100; });
    const row = el("div", "actions", panel);
    const resume = el("button", "primary", row, "Resume");
    resume.autofocus = true;
    resume.onclick = () => this.setPaused(false);
    el("button", "secondary", row, "Restart chapter").onclick = playback.restart;
    el("button", "secondary", row, "Quit to library").onclick = playback.quit;
  }

  private slider(parent: HTMLElement, title: string, min: number, max: number, value: number, change: (value: number) => void): void {
    const label = el("label", "pause-slider", parent, title);
    const input = el("input", "", label);
    input.type = "range";
    input.min = String(min);
    input.max = String(max);
    input.value = String(value);
    input.oninput = () => change(input.valueAsNumber);
  }

  private setPaused(paused: boolean): void {
    if (!this.pauseMenu || paused === (this.pausedAt !== null)) return;
    const now = performance.now();
    if (paused) {
      this.pausedAt = now;
      this.pauseMenu.showModal();
      if (this.speaking) speechSynthesis.pause();
    } else {
      this.pausedTime += now - this.pausedAt!;
      this.pausedAt = null;
      this.pauseMenu.close();
      if (this.speaking) speechSynthesis.resume();
    }
    this.root.classList.toggle("is-paused", paused);
    this.audio.setPaused(paused);
    this.opts.playback?.pause(paused);
  }

  interrupt(): void {
    this.setPaused(false);
    this.run.abort();
  }

  resetPlayback(): void {
    this.run = new AbortController();
    this.state = "idle";
    this.setLetterbox(true);
  }

  dispose(): void {
    this.interrupt();
    this.listeners.abort();
    this.voices.stop();
    this.root.remove();
  }

  setLetterbox(on: boolean): void {
    for (const b of this.letterbox) b.classList.toggle("on", on);
  }

  // ---- Hud port --------------------------------------------------------

  showTitle(story: Story): Promise<void> {
    this.state = "title";
    const screen = el("div", "screen title-screen", this.root);
    el("div", "eyebrow", screen, "An interactive novel");
    el("h1", "title", screen, story.title);
    if (story.subtitle) el("div", "subtitle-text", screen, story.subtitle);
    const btn = el("button", "primary", screen, "Begin");
    el("div", "hint", screen, "Click or Space to advance · 1 / 2 to choose");
    return new Promise((resolve) => {
      btn.onclick = () => {
        this.audio.unlock();
        screen.classList.add("leaving");
        setTimeout(() => screen.remove(), 900);
        this.state = "idle";
        this.setLetterbox(true);
        resolve();
      };
    });
  }

  // Chapter select. Resolves with the chosen chapter and whether to resume it.
  // `hero` is set when the player picked someone other than the book's hero.
  showMenu(heading: string, chapters: MenuChapter[], upload?: (file: File) => Promise<MenuChapter[]>): Promise<{ id: string; resume: boolean; hero?: string }> {
    this.state = "title";
    this.setLetterbox(false);
    const screen = el("div", "screen title-screen", this.root);
    el("div", "eyebrow", screen, "An interactive novel");
    el("h1", "title", screen, heading);
    const crumbs = el("div", "menu-crumbs", screen);
    const list = el("div", "chapters", screen);
    el("div", "hint", screen, "Click or Space to advance · 1 / 2 to choose");
    const all = [...chapters];
    return new Promise((resolve) => {
      const go = (id: string, resume: boolean, hero?: string) => {
        this.audio.unlock();
        screen.classList.add("leaving");
        setTimeout(() => screen.remove(), 900);
        this.state = "idle";
        this.setLetterbox(true);
        resolve({ id, resume, hero });
      };
      const card = (cls: string, number: string, title: string) => {
        const c = el("div", `chapter ${cls}`.trim(), list);
        el("div", "chapter-number", c, number);
        el("div", "chapter-title", c, title);
        return c;
      };
      const addCard = (c: MenuChapter) => {
        const cardEl = card("", c.number, c.title);
        cardEl.dataset.id = c.id;
        let picker: HTMLSelectElement | null = null;
        if (c.cast && c.cast.length > 1) {
          const label = el("label", "play-as", cardEl, "Play as ");
          picker = el("select", "", label);
          for (const p of c.cast) el("option", "", picker, p.name).value = p.id;
        }
        const row = el("div", "actions", cardEl);
        el("button", "primary", row, "Begin").onclick = () => {
          const hero = picker && picker.selectedIndex > 0 ? picker.value : undefined;
          go(c.id, false, hero);
        };
        if (c.resumeLabel) el("button", "secondary", row, `Continue · ${c.resumeLabel}`).onclick = () => go(c.id, true);
      };
      const books = () => [...new Set(all.flatMap((c) => (c.book ? [c.book] : [])))];
      const uploadCard = upload ? this.uploadCard(upload, (added) => {
        for (const c of added) {
          const i = all.findIndex((x) => x.id === c.id);
          if (i >= 0) all[i] = c;
          else all.push(c);
        }
        const book = added.find((c) => c.book)?.book;
        show(book ?? null, `Added ${added.length} chapter${added.length === 1 ? "" : "s"}.`);
      }) : null;
      // null: the home view; "": the saved books folder; otherwise one book.
      const show = (view: string | null, message = "") => {
        list.replaceChildren();
        crumbs.replaceChildren();
        if (view !== null) {
          el("button", "secondary menu-back", crumbs, "← Back").onclick = () => show(view === "" ? null : "");
          el("span", "menu-path", crumbs, view === "" ? "Saved books" : view);
        }
        if (message) el("span", "menu-status", crumbs, message);
        if (view === null) {
          if (uploadCard) list.append(uploadCard);
          const n = books().length;
          if (n) {
            const folder = card("folder", "Library", "Saved books");
            el("div", "upload-status", folder, `${n} book${n === 1 ? "" : "s"} you have made`);
            el("button", "secondary", el("div", "actions", folder), "Open").onclick = () => show("");
          }
          all.filter((c) => !c.book).forEach(addCard);
        } else if (view === "") {
          for (const b of books()) {
            const count = all.filter((c) => c.book === b).length;
            const bookCard = card("book", `${count} chapter${count === 1 ? "" : "s"}`, b);
            el("button", "secondary", el("div", "actions", bookCard), "Open").onclick = () => show(b);
          }
        } else {
          all.filter((c) => c.book === view).forEach(addCard);
        }
      };
      show(null);
    });
  }

  // The "Upload a novel" card. Calls `done` with the chapters a book added.
  private uploadCard(upload: (file: File) => Promise<MenuChapter[]>, done: (added: MenuChapter[]) => void): HTMLElement {
    const card = el("div", "chapter upload");
    el("div", "chapter-number", card, "Your own book");
    el("div", "chapter-title", card, "Upload a novel");
    const input = el("input", "file-input", card) as HTMLInputElement;
    input.type = "file";
    input.accept = ".pdf,.txt";
    const status = el("div", "upload-status", card, "PDF or plain text");
    const row = el("div", "actions", card);
    const pickBtn = el("button", "secondary", row, "Choose file");
    pickBtn.onclick = () => input.click();
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      pickBtn.disabled = true;
      status.textContent = `Reading “${file.name}”…`;
      try {
        done(await upload(file));
        status.textContent = "PDF or plain text";
      } catch (e) {
        status.textContent = e instanceof Error ? e.message : String(e);
      } finally {
        pickBtn.disabled = false;
        input.value = "";
      }
    };
    return card;
  }

  sceneCard(title: string): Promise<void> {
    this.card.textContent = title;
    this.card.classList.remove("show");
    void this.card.offsetWidth;
    this.card.classList.add("show");
    return this.delay(this.opts.fast ? 0 : 500);
  }

  async showLine(speaker: Speaker | null, text: string, mood?: string): Promise<void> {
    if (this.pausedAt !== null) await this.delay(0);
    this.state = "line";
    this.lastLine = text;
    this.subtitle.classList.add("show");
    this.subtitle.classList.toggle("narration", !speaker);
    this.subtitle.dataset.mood = mood ?? "";
    this.speakerEl.textContent = speaker?.name ?? "";
    this.speakerEl.style.color = speaker?.color ?? "";
    this.textEl.textContent = "";
    const cps = this.opts.fast ? 10000 : speaker ? 42 : 34;
    let shown = 0;
    let typing = true;
    let finished = false;
    let spoken = false;
    let typedAt = Infinity;
    let speechEndsAt = Infinity;
    const speechLimit = this.now + 2000 + text.split(/\s+/).length * 450;

    if (this.audio.enabled && this.voices.available && !this.run.signal.aborted) {
      const onSpoken = () => { speechEndsAt = this.now; };
      if (this.opts.playback) {
        spoken = this.audio.speak(text, speaker, mood, onSpoken);
      } else {
        spoken = true;
        void this.voices.speak(text, speaker, mood).then(onSpoken);
      }
    }
    this.speaking = spoken;

    const finishTyping = () => {
      typing = false;
      this.textEl.textContent = text;
      if (!this.auto && !this.opts.fast) return;
      typedAt = this.now;
    };
    this.advanceFn = () => {
      if (typing) finishTyping();
      else finished = true;
    };
    let characters = 0;
    let previous = 0;
    try {
      await this.animate((elapsed) => {
        if (finished) return true;
        if (!typing) {
          if (spoken) return this.now >= Math.max(typedAt, Math.min(speechEndsAt, speechLimit)) + 500;
          const hold = this.opts.fast ? 60 : (1100 + text.length * 32) / this.textSpeed;
          return this.now >= typedAt + hold;
        }
        characters += (elapsed - previous) * cps * this.textSpeed / 1000;
        previous = elapsed;
        const n = Math.min(text.length, Math.floor(characters));
        if (n > shown) {
          if (speaker && !spoken && Math.floor(n / 3) > Math.floor(shown / 3) && text[n - 1] !== " ") this.audio.blip(speaker.voice);
          shown = n;
          this.textEl.textContent = text.slice(0, n);
        }
        if (n >= text.length) finishTyping();
      });
    } finally {
      if (spoken) this.voices.stop();
      this.speaking = false;
      this.advanceFn = null;
      this.state = "idle";
      this.hideLine();
    }
  }

  hideLine(): void {
    this.subtitle.classList.remove("show");
  }

  async showChoice(choice: Choice): Promise<number> {
    if (this.pausedAt !== null) await this.delay(0);
    this.state = "choice";
    this.opts.onChoiceMode(true);
    this.audio.sfx("choice");
    this.audio.heartbeat(true);
    const box = this.choiceEl;
    box.inert = false;
    box.replaceChildren();
    el("div", "prompt", box, choice.prompt);
    const timer = el("div", "timer", box);
    const fill = el("div", "fill", timer);
    const row = el("div", "options", box);
    const buttons = choice.options.map((o, i) => {
      const b = el("button", "option", row);
      el("span", "key", b, String(i + 1));
      el("span", "label", b, o.label);
      return b;
    });
    box.classList.add("show");
    const duration = (this.opts.fast ? 30 : choice.seconds) * 1000;
    let picked = -1;
    const finish = (i: number) => {
      if (!this.pickFn || i >= buttons.length) return;
      this.pickFn = null;
      picked = i;
      this.state = "idle";
      this.audio.heartbeat(false);
      if (i >= 0) {
        this.audio.sfx("select");
        buttons[i].classList.add("picked");
        buttons.forEach((b, j) => j !== i && b.classList.add("faded"));
      } else {
        box.classList.add("timeout");
      }
    };
    this.pickFn = finish;
    buttons.forEach((b, i) => (b.onclick = () => finish(i)));
    try {
      await this.animate((elapsed) => {
        if (!this.pickFn) return true;
        fill.style.transform = `scaleX(${Math.max(0, 1 - elapsed / duration)})`;
        if (elapsed >= duration) finish(-1);
        return !this.pickFn;
      });
      await this.delay(this.opts.fast ? 0 : 750);
      return picked;
    } finally {
      this.pickFn = null;
      this.audio.heartbeat(false);
      box.classList.remove("show", "timeout");
      box.inert = true;
      this.opts.onChoiceMode(false);
    }
  }

  private get now(): number {
    return (this.pausedAt ?? performance.now()) - this.pausedTime;
  }

  private delay(ms: number): Promise<void> {
    return this.animate((elapsed) => elapsed >= ms);
  }

  private animate(update: (elapsed: number) => boolean | void): Promise<void> {
    const { signal } = this.run;
    if (signal.aborted) return Promise.reject(new Aborted());
    const start = this.now;
    return new Promise((resolve, reject) => {
      let frame = 0;
      const abort = () => {
        cancelAnimationFrame(frame);
        reject(new Aborted());
      };
      const tick = () => {
        if (this.pausedAt === null && update(this.now - start)) {
          signal.removeEventListener("abort", abort);
          resolve();
        } else {
          frame = requestAnimationFrame(tick);
        }
      };
      signal.addEventListener("abort", abort, { once: true });
      tick();
    });
  }

  async showEnding(ending: Ending, canRetry: boolean): Promise<EndingAction> {
    if (this.pausedAt !== null) await this.delay(0);
    this.state = "ending";
    this.setLetterbox(false);
    this.audio.music(ending.kind === "victory" ? "triumph" : "sorrow");
    const screen = el("div", `screen ending ${ending.kind}`, this.root);
    if (this.opts.playback && ending.kind === "victory") screen.classList.add("chapter-complete");
    el("div", "eyebrow", screen, ending.kind === "victory" ? "Chapter complete" : ending.kind === "death" ? "You died" : "The story ends here");
    el("h1", "title", screen, ending.title);
    el("p", "body", screen, ending.text);
    const row = el("div", "actions", screen);
    const { signal } = this.run;
    return new Promise((resolve, reject) => {
      const abort = () => {
        screen.remove();
        reject(new Aborted());
      };
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
      const go = (a: EndingAction) => {
        signal.removeEventListener("abort", abort);
        screen.classList.add("leaving");
        setTimeout(() => screen.remove(), 700);
        this.state = "idle";
        this.setLetterbox(true);
        resolve(a);
      };
      if (canRetry) el("button", "primary", row, "Try again").onclick = () => go("retry");
      el("button", canRetry ? "secondary" : "primary", row, ending.kind === "victory" ? "Play again" : "Restart chapter").onclick = () => go("restart");
      el("button", "secondary", row, this.opts.playback ? "Back to library" : "Chapters").onclick = () => go("menu");
    });
  }

  // ---- test hooks --------------------------------------------------------

  advance(): void {
    this.advanceFn?.();
  }

  pick(i: number): void {
    this.pickFn?.(i);
  }

  clickEnding(label: string): boolean {
    const b = [...this.root.querySelectorAll<HTMLButtonElement>(".ending button")].find((x) => x.textContent === label);
    b?.click();
    return !!b;
  }
}
