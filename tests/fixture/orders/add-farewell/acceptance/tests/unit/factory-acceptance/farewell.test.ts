import { expect, it } from "vitest";
import { sayGoodbye } from "../../../src/say-goodbye.ts";

it("should say goodbye by name", () => {
  expect(sayGoodbye("Ada")).toBe("Goodbye, Ada!");
});

it("should leave out spaces around the name", () => {
  expect(sayGoodbye(" Ada ")).toBe("Goodbye, Ada!");
});
