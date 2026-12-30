import type { Song } from "../lib/catalog/songs.ts";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderPage(songs: Song[], search: string): string {
  const items = songs.map(
    ({ title, artist }) =>
      `<li>${escapeHtml(title)} <span>${escapeHtml(artist)}</span></li>`,
  );
  return `<!doctype html>
<html lang="en">
<title>Songs</title>
<h1>Songs</h1>
<form>
<label>Search <input name="search" value="${escapeHtml(search)}"></label>
</form>
<ul>
${items.join("\n")}
</ul>
</html>
`;
}

export { escapeHtml, renderPage };
