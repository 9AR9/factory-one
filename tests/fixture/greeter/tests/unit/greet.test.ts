import { expect, it } from "vitest";
import { greet } from "../../src/greet.ts";

it("should say hello by name", () => {
  expect(greet(" Ada ")).toBe("Hello, Ada!");
});
