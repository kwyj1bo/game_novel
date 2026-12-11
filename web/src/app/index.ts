import { ApiClient, ApiError } from "./api";
import { showDashboard } from "./dashboard";
import { button, element, errorMessage, link, message, showMessage } from "./dom";
import { showHome } from "./home";
import { showBook, showLibrary } from "./library";
import { paths, readRoute } from "./router";
import type { Screen } from "./screen";
import { showSettings } from "./settings";
import { showStudio } from "./studio";
import "./product.css";

export function startApp(host: HTMLElement): void {
  document.title = "Game Novel";
  let current: AbortController | undefined;
  let signInDestination: string = paths.library;
  window.addEventListener("hashchange", () => void render());
  void render();

  async function render() {
    current?.abort();
    current = new AbortController();
    const { signal } = current;
    const hash = location.hash;
    const route = readRoute(hash);
    const api = new ApiClient(undefined, signal);
    const shell = element("div", undefined, undefined, "product-shell");
    const header = element("header", shell, undefined, "product-header");
    link(header, "Game Novel", paths.home, "product-brand");
    const nav = element("nav", header, undefined, "product-nav");
    nav.setAttribute("aria-label", "Main navigation");
    link(nav, "Library", paths.library);
    const main = element("main", shell, undefined, "product-main");
    main.tabIndex = -1;
    host.replaceChildren(shell);
    main.focus();
    const screen: Screen = {
      main,
      api,
      signal,
      go: (path) => {
        if (!signal.aborted && location.hash === hash) location.hash = path;
      },
    };
    const session = api.account().catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    });

    void session.then((user) => {
      if (!user || signal.aborted) return;
      link(nav, "Settings", paths.settings);
      link(nav, "Developer", paths.dev);
      const logout = button(nav, "Sign out", "product-button quiet-action");
      logout.onclick = async () => {
        logout.disabled = true;
        try {
          await api.logout();
          if (signal.aborted) return;
          signInDestination = paths.library;
          if (route.page === "home") void render();
          else screen.go(paths.home);
        } catch (error) {
          if (!signal.aborted) showMessage(message(header), errorMessage(error), true);
        } finally {
          logout.disabled = false;
        }
      };
    }).catch(() => undefined);

    try {
      if (route.page === "home") {
        showHome(screen, session, signInDestination);
        return;
      }
      if (route.page === "missing") {
        element("h1", main, "Page not found");
        link(main, "Return home", paths.home);
        return;
      }
      if (route.page === "demo") {
        const { showPlayer } = await import("./play");
        if (!signal.aborted) await showPlayer(screen, route, session.catch(() => null));
        return;
      }

      const loading = message(main, "Checking your session…");
      const user = await session;
      if (signal.aborted) return;
      loading.remove();
      if (!user) {
        element("h1", main, "Sign in to continue");
        const signIn = link(main, "Sign in or register", paths.home, "product-button primary-action");
        signIn.onclick = () => { signInDestination = hash; };
        return;
      }
      signInDestination = paths.library;
      switch (route.page) {
        case "library": await showLibrary(screen); break;
        case "book": await showBook(screen, route.id); break;
        case "settings": await showSettings(screen); break;
        case "studio": showStudio(screen, route.id); break;
        case "dev": await showDashboard(screen); break;
        case "play": {
          const { showPlayer } = await import("./play");
          if (!signal.aborted) await showPlayer(screen, route, Promise.resolve(user));
          break;
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      const feedback = message(main);
      showMessage(feedback, errorMessage(error), true);
      const retry = button(main, "Try again");
      retry.onclick = () => void render();
    }
  }
}
