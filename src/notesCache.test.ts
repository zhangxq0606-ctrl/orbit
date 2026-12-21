import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  clearNotesCache, countNotesCache, isFresh, noteKey, observeNotes,
  requestScope, summaryKey, summaryLifetime,
} from "./notesCache";

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

test("clearing invalidates outstanding summary and original requests immediately", () => {
  const old = requestScope();
  const notify = vi.fn();
  const unsubscribe = observeNotes(notify);
  expect(old.save(summaryKey("kimi"), [{}])).toBe(true);
  expect(clearNotesCache(["kimi"])).toBe(true);
  expect(old.save(summaryKey("kimi"), [{}])).toBe(false);
  expect(old.save(noteKey("kimi"), [{}])).toBe(false);
  expect(countNotesCache(["kimi"])).toBe(0);
  expect(notify).toHaveBeenCalledTimes(2);
  unsubscribe();
  const next = requestScope();
  expect(next.save(noteKey("kimi"), [{}])).toBe(true);
  next.close();
  expect(next.save(noteKey("kimi"), [{}, {}])).toBe(false);
  expect(countNotesCache(["kimi"])).toBe(1);
});

test("same-version summary expires and legacy or future timestamps revalidate", () => {
  const now = Date.now();
  expect(isFresh(now)).toBe(true);
  expect(isFresh(now - summaryLifetime)).toBe(false);
  expect(isFresh()).toBe(false);
  expect(isFresh(now + summaryLifetime)).toBe(false);
});

test("storage errors do not report a successful clear", () => {
  const before = requestScope();
  localStorage.removeItem = () => { throw Error("storage unavailable"); };
  expect(clearNotesCache(["kimi"])).toBe(false);
  expect(before.valid()).toBe(false);
});
