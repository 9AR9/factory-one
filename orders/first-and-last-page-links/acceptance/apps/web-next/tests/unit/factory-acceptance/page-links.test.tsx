import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PaginationNav } from "@/components/pagination-nav";
import { paginate } from "@/lib/dashboard/pagination";
import { listHref, parseListView } from "@/lib/lists/list-view";

const songCount = 240;
const names = ["First", "Previous", "Next", "Last"];

const view = parseListView(
  { q: "rock & roll", sort: "artist", dir: "desc" },
  { sort: "title", direction: "asc" },
  ["title", "artist"],
);

/** What a visitor reads, whatever tags the page uses */
const readText = (html: string) =>
  html
    .replace(/<!--.*?-->/g, "")
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();

/** The navigation on one page of a 240-song list, 50 to a page */
function showPage(page: number) {
  const html = renderToString(
    <PaginationNav
      hrefForPage={(target) => listHref("/lists/7", { ...view, page: target })}
      pagination={paginate(songCount, page, 50)}
      total={songCount}
      noun="songs"
    />,
  );
  const links = [
    ...html.matchAll(/<a\s[^>]*?href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g),
  ]
    .map(([, href = "", inside = ""]) => ({
      name: readText(inside),
      url: new URL(href.replaceAll("&amp;", "&"), "http://local"),
    }))
    .filter(({ name }) => names.includes(name));
  const find = (name: string) => {
    const link = links.find((candidate) => candidate.name === name);
    if (link === undefined) throw new Error(`There is no ${name} link`);
    return link.url;
  };
  return {
    text: readText(html),
    linkNames: links.map(({ name }) => name),
    find,
  };
}

/** The first page is the default, so its address leaves the number out */
const pageOf = (url: URL) => Number(url.searchParams.get("page") ?? 1);

describe("page links", () => {
  it("should offer first, previous, next and last in that order", () => {
    expect(showPage(3).linkNames).toEqual(names);
  });

  it("should go to the first and the last page", () => {
    const { find } = showPage(3);
    expect(pageOf(find("First"))).toBe(1);
    expect(pageOf(find("Previous"))).toBe(2);
    expect(pageOf(find("Next"))).toBe(4);
    expect(pageOf(find("Last"))).toBe(5);
  });

  it("should show first and previous without links on the first page", () => {
    const { linkNames, text } = showPage(1);
    expect(linkNames).toEqual(["Next", "Last"]);
    for (const name of names) expect(text).toContain(name);
  });

  it("should show next and last without links on the last page", () => {
    const { linkNames, text } = showPage(5);
    expect(linkNames).toEqual(["First", "Previous"]);
    for (const name of names) expect(text).toContain(name);
  });

  it("should keep the search and sort when jumping to either end", () => {
    const { find } = showPage(3);
    for (const name of ["First", "Last"]) {
      const { pathname, searchParams } = find(name);
      expect(pathname).toBe("/lists/7");
      expect(searchParams.get("q")).toBe("rock & roll");
      expect(searchParams.get("sort")).toBe("artist");
      expect(searchParams.get("dir")).toBe("desc");
    }
  });

  it("should still say which songs and which page are shown", () => {
    const { text } = showPage(2);
    expect(text).toContain("51–100 of 240 songs");
    expect(text).toContain("Page 2 of 5");
  });
});
