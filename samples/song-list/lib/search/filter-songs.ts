import type { Song } from "../catalog/songs.ts";

/** Keeps the songs whose title or artist contains the search text */
export function filterSongs(songs: Song[], search: string): Song[] {
  const wanted = search.trim().toLowerCase();
  if (wanted === "") return songs;
  return songs.filter(({ title, artist }) =>
    `${title} ${artist}`.toLowerCase().includes(wanted),
  );
}
