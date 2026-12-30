import type { Song } from "../catalog/songs.ts";

const compare = new Intl.Collator("en", { sensitivity: "base" }).compare;
const sortName = (artist: string) => artist.replace(/^the\s+/i, "");

/** Lists songs by artist, then title */
export function sortByArtist(songs: Song[]): Song[] {
  return songs.sort(
    (a, b) =>
      compare(sortName(a.artist), sortName(b.artist)) ||
      compare(a.title, b.title),
  );
}
