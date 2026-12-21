import { test, expect } from "vitest";
import { canUpdate, compare } from "./version";
test("version order and stale protection", () => {
  expect(compare("2.10.0", "2.9.9")).toBe(1);
  expect(canUpdate("2.6.5", "2.6.6", false)).toBe(false);
  expect(canUpdate("2.6.5", "2.6.6", true)).toBe(true);
  expect(canUpdate("2.6.6", "2.6.6", true)).toBe(false);
  expect(canUpdate("", "2.6.6", true)).toBe(false);
});
