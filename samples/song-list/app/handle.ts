import { songs } from "../lib/catalog/songs.ts";
import { filterSongs } from "../lib/search/filter-songs.ts";
import { renderPage } from "./render-page.ts";

/** Answers one web request */
export function handle(request: Request): Response {
  const url = new URL(request.url);
  if (url.pathname !== "/") return new Response("Not found", { status: 404 });
  const search = url.searchParams.get("search") ?? "";
  return new Response(renderPage(filterSongs(songs, search), search), {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}
