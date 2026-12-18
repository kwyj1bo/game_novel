export type Route =
  | { page: "home" | "library" | "settings" | "dev" | "missing" }
  | { page: "book"; id: string }
  | { page: "demo"; id: string }
  | { page: "studio"; id: string }
  | { page: "play"; bookId: string; chapter: number };

const legacyFlags = ["story", "demos", "scene", "fast", "mute", "showcase", "v4demo"];

export function useLegacyBoot(search: string): boolean {
  const params = new URLSearchParams(search);
  return legacyFlags.some((flag) => params.has(flag));
}

export function readRoute(hash: string): Route {
  if (!hash || hash === "#" || hash === "#/") return { page: "home" };
  if (!hash.startsWith("#/")) return { page: "missing" };

  try {
    const [page, id, tail, ...rest] = hash.slice(2).split("/").map(decodeURIComponent);
    if (id === undefined && (page === "library" || page === "settings" || page === "dev")) return { page };
    if (!id || id === "." || id === ".." || rest.length) return { page: "missing" };
    if (tail === undefined && (page === "book" || page === "studio")) return { page, id };
    if (page === "play" && id === "demo" && tail && tail !== "." && tail !== "..") return { page: "demo", id: tail };
    if (page === "play" && tail && /^[1-9][0-9]*$/.test(tail) && Number(tail) <= 2 ** 31 - 1) {
      return { page: "play", bookId: id, chapter: Number(tail) };
    }
  } catch {
    // A malformed escape is an unknown route.
  }
  return { page: "missing" };
}

export const paths = {
  home: "#/",
  library: "#/library",
  settings: "#/settings",
  dev: "#/dev",
  book: (id: string) => `#/book/${encodeURIComponent(id)}`,
  studio: (id: string) => `#/studio/${encodeURIComponent(id)}`,
  demo: (id: string) => `#/play/demo/${encodeURIComponent(id)}`,
  play: (id: string, chapter: number) => `#/play/${encodeURIComponent(id)}/${chapter}`,
};
