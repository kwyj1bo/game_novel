import { Engine, savedScene } from "../engine/Engine";
import { parseStory } from "../engine/story/schema";
import { ACTIONS, LOCATIONS, storyLocations } from "../locations";
import { ApiClient, ApiError } from "./api";
import type { Progress, User } from "./contracts";
import { button, element, errorMessage, link, message, showMessage } from "./dom";
import { paths, type Route } from "./router";
import type { Screen } from "./screen";

type PlayRoute = Extract<Route, { page: "play" | "demo" }>;
const pendingSaves = new Map<string, Promise<void>>();
const saveApi = new ApiClient();

export async function showPlayer(screen: Screen, route: PlayRoute, session: Promise<User | null>): Promise<void> {
  const { main, api, signal } = screen;
  link(main, "Back to library", paths.library);
  const heading = element("h1", main, "Play chapter");
  const feedback = message(main, "Loading story…");
  const demo = route.page === "demo";
  const raw = await (demo ? api.demoStory(route.id) : api.chapterStory(route.bookId, route.chapter));
  if (signal.aborted) return;
  const story = parseStory(raw);
  heading.textContent = story.title;
  if (story.subtitle) element("p", main, story.subtitle);
  // Demo bundles retain their own ids. The progress API authorizes the public slug.
  const storyId = demo ? `demo-${route.id}` : story.id;
  showMessage(feedback, "Loading saved progress…");
  const user = await session;
  let from: string | undefined;
  if (user) {
    try {
      await pendingSaves.get(`${user.id}/${storyId}`);
      if (signal.aborted) return;
      from = (await api.progress(storyId)).scene;
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) {
        showMessage(feedback, `Could not restore progress. ${errorMessage(error)}`, true);
      }
    }
  } else {
    from = savedScene(story.id);
  }
  if (signal.aborted) return;
  if (!feedback.classList.contains("product-error")) showMessage(feedback, "");
  const checkpoint = typeof from === "string" && Object.hasOwn(story.scenes, from) ? from : undefined;
  const actions = element("div", main, undefined, "product-actions");
  const begin = button(actions, checkpoint ? "Continue" : "Begin", "product-button primary-action");
  begin.onclick = () => void start(checkpoint ?? story.start);
  if (checkpoint) button(actions, "Start from beginning").onclick = () => void start(story.start);

  async function start(scene: string) {
    if (signal.aborted) return;
    const player = element("div", main, undefined, "product-player");
    player.tabIndex = -1;
    const notice = message(player);
    notice.classList.add("player-notice");
    const back = () => screen.go(paths.library);
    let engine: Engine | undefined;
    actions.hidden = true;
    player.focus();
    try {
      engine = new Engine({
        host: player,
        title: story.title,
        chapters: [{ number: demo ? "Demo" : `Chapter ${route.chapter}`, story }],
        locations: { ...LOCATIONS },
        actions: ACTIONS,
        storyLocations,
        menuScenery: story.scenes[story.start].location,
        playback: {
          quit: back,
          ...(user && {
            save: (progress: Progress) => save(user.id, storyId, progress, (error) => {
              if (!signal.aborted) showMessage(notice, `Could not save progress. ${errorMessage(error)}`, true);
            }),
          }),
        },
      });
      const stop = () => engine?.dispose();
      signal.addEventListener("abort", stop, { once: true });
      try {
        await engine.start({ from: scene });
      } finally {
        signal.removeEventListener("abort", stop);
      }
    } catch (error) {
      if (!signal.aborted) showMessage(feedback, errorMessage(error), true);
    } finally {
      engine?.dispose();
      player.remove();
      actions.hidden = false;
    }
  }
}

function save(userId: string, storyId: string, progress: Progress, onError: (error: unknown) => void): void {
  const key = `${userId}/${storyId}`;
  const previous = pendingSaves.get(key) ?? Promise.resolve();
  const next = previous.then(async () => {
    // Skip queued writes when the account has changed.
    if ((await saveApi.account()).id !== userId) throw new Error("Your session changed.");
    await saveApi.saveProgress(storyId, progress);
  }).catch(onError).finally(() => {
    if (pendingSaves.get(key) === next) pendingSaves.delete(key);
  });
  pendingSaves.set(key, next);
}
