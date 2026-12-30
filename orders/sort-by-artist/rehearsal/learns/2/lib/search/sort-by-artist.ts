import type { Song } from "../catalog/songs.ts";

const compare = new Intl.Collator("en", { sensitivity: "base" }).compare;
const sortName = (artist: string) => artist.replace(/^the\s+/i, "");

/** Lists songs by artist, then title, without changing the list it is given */
export function sortByArtist(songs: Song[]): Song[] {
  return songs.toSorted(
    (a, b) =>
      compare(sortName(a.artist), sortName(b.artist)) ||
      compare(a.title, b.title),
  );
}
