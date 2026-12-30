import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handle } from "../app/handle.ts";

const open = (path: string) => handle(new Request(`http://local${path}`));

describe("songs page", () => {
  it("should list every song", async () => {
    const page = await open("/").text();
    assert.equal(page.match(/<li>/g)?.length, 12);
  });

  it("should find songs by title or artist, whatever the capital letters", async () => {
    const page = await open("/?search=fleetwood").text();
    assert.equal(page.match(/<li>/g)?.length, 2);
    assert.match(page, /Dreams/);
  });

  it("should show search text without running it", async () => {
    const page = await open("/?search=%22%3E%3Cscript%3E").text();
    assert.doesNotMatch(page, /<script>/);
  });

  it("should say when a page does not exist", () => {
    assert.equal(open("/nowhere").status, 404);
  });
});
