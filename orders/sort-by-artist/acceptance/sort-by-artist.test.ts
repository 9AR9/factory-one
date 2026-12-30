import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handle } from "../app/handle.ts";

const open = (path: string) =>
  handle(new Request(`http://local${path}`)).text();

async function listTitles(path: string): Promise<string[]> {
  const page = await open(path);
  return [...page.matchAll(/<li>(.*?) <span>/g)].map(
    ([, title]) => title ?? "",
  );
}

const addedOrder = [
  "Dancing Queen",
  "Here Comes the Sun",
  "Redbone",
  "Midnight City",
  "Dreams",
  "Loser",
  "Lisztomania",
  "Everywhere",
  "Hey Ya!",
  "Somebody Else",
  "Breezeblocks",
  "Come Together",
];

describe("sort by artist", () => {
  it('should list songs by artist, ignoring capital letters and a leading "The"', async () => {
    const titles = await listTitles("/?sort=artist");
    assert.deepEqual(
      titles.filter((title) => !/Sun|Together|Dreams|Everywhere/.test(title)),
      [
        "Somebody Else",
        "Dancing Queen",
        "Breezeblocks",
        "Loser",
        "Redbone",
        "Midnight City",
        "Hey Ya!",
        "Lisztomania",
      ],
    );
  });

  it("should list songs by the same artist by title", async () => {
    const titles = await listTitles("/?sort=artist");
    assert.deepEqual(titles.slice(3, 5), [
      "Come Together",
      "Here Comes the Sun",
    ]);
    assert.deepEqual(titles.slice(7, 9), ["Dreams", "Everywhere"]);
  });

  it("should sort the songs a search finds", async () => {
    assert.deepEqual(await listTitles("/?search=the&sort=artist"), [
      "Somebody Else",
      "Come Together",
      "Here Comes the Sun",
    ]);
  });

  it("should keep the added order when no sort is chosen", async () => {
    await listTitles("/?sort=artist");
    assert.deepEqual(await listTitles("/"), addedOrder);
    assert.deepEqual(await listTitles("/?sort=nonsense"), addedOrder);
  });

  it("should offer a link that sorts and keeps the search", async () => {
    const page = await open("/?search=hey%20%26%20ya");
    const href = /<a [^>]*href="([^"]*)"[^>]*>\s*Sort by artist\s*<\/a>/.exec(
      page,
    )?.[1];
    assert.ok(href, "There is no link with the text Sort by artist");
    const link = new URL(href.replaceAll("&amp;", "&"), "http://local/");
    assert.equal(link.searchParams.get("sort"), "artist");
    assert.equal(link.searchParams.get("search"), "hey & ya");
  });
});
