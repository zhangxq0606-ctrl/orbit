import { test, expect } from "vitest";
import { canUpdate, compare, isMultiVersionGap } from "./version";
test("version order and stale protection", () => {
  expect(compare("2.10.0", "2.9.9")).toBe(1);
  expect(canUpdate("2.6.5", "2.6.6", false)).toBe(false);
  expect(canUpdate("2.6.5", "2.6.6", true)).toBe(true);
  expect(canUpdate("2.6.6", "2.6.6", true)).toBe(false);
  expect(canUpdate("", "2.6.6", true)).toBe(false);
});

test("isMultiVersionGap flags skipped intermediate releases without false positives", () => {
  expect(isMultiVersionGap("1.6.5", "1.6.6")).toBe(false);
  expect(isMultiVersionGap("2.1.40", "2.2.0")).toBe(false);
  expect(isMultiVersionGap("0.181.0", "0.182.0")).toBe(false);
  expect(isMultiVersionGap("1.9.0", "2.0.0")).toBe(false);
  expect(isMultiVersionGap("2.6.6", "2.6.6")).toBe(false);
  expect(isMultiVersionGap("2.6.7", "2.6.6")).toBe(false);

  expect(isMultiVersionGap("2.6.5", "2.6.8")).toBe(true);
  expect(isMultiVersionGap("1.5.2", "1.6.1")).toBe(true);
  expect(isMultiVersionGap("0.31.1", "0.35.0")).toBe(true);
  expect(isMultiVersionGap("1.8.0", "2.1.0")).toBe(true);
  expect(isMultiVersionGap("1.0.0", "3.0.0")).toBe(true);
});
