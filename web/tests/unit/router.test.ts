import { describe, expect, it } from "vitest";
import { paths, readRoute, useLegacyBoot } from "../../src/app/router";

describe("product routes", () => {
  it.each(["", "#", "#/"])("opens the landing page at %j", (hash) => {
    expect(readRoute(hash)).toEqual({ page: "home" });
  });

  it.each(["library", "settings", "dev"])("opens the %s screen", (page) => {
    expect(readRoute(`#/${page}`)).toEqual({ page });
  });

  it("round-trips book, studio, demo, and chapter links", () => {
    expect(readRoute(paths.book("a book"))).toEqual({ page: "book", id: "a book" });
    expect(readRoute(paths.studio("job#1"))).toEqual({ page: "studio", id: "job#1" });
    expect(readRoute(paths.demo("sea-chest"))).toEqual({ page: "demo", id: "sea-chest" });
    expect(readRoute(paths.play("book-id", 12))).toEqual({ page: "play", bookId: "book-id", chapter: 12 });
  });

  it.each([
    "#/other", "#/library/", "#/book/", "#/book/%", "#/book/%2E%2E", "#/studio/job/extra",
    "#/play/demo", "#/play/demo/..", "#/play/book/0", "#/play/book/1.5",
    "#/play/book/2147483648", "#/play/book/1/extra",
  ])("rejects invalid routes at %j", (hash) => {
    expect(readRoute(hash)).toEqual({ page: "missing" });
  });
});

describe("legacy boot", () => {
  it.each(["story", "demos", "scene", "fast", "mute", "showcase", "v4demo"])(
    "keeps ?%s on the legacy path even with an empty value",
    (flag) => expect(useLegacyBoot(`?${flag}=`)).toBe(true),
  );

  it("uses the product shell for an empty query or unrelated flags", () => {
    expect(useLegacyBoot("")).toBe(false);
    expect(useLegacyBoot("?capture&other=fast")).toBe(false);
  });
});
