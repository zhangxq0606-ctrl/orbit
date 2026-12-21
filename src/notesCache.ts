import type { Id } from "./library";

export const noteKey = (tool: Id) => "notes:" + tool;
export const summaryKey = (tool: Id) => "summaries:" + tool;
export const summaryLifetime = 2 * 60 * 60 * 1000;
export const retryDelay = 5 * 60 * 1000;

let generation = 0;
const listeners = new Set<() => void>();

export function observeNotes(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function isFresh(checkedAt?: number) {
  const age = Date.now() - (checkedAt ?? 0);
  return !!checkedAt && age >= 0 && age < summaryLifetime;
}

// A clear invalidates outstanding requests immediately, before React renders.
export function requestScope() {
  const started = generation;
  let open = true;
  const valid = () => open && started === generation;
  return {
    valid,
    close: () => { open = false; },
    save(key: string, records: unknown[]) {
      if (!valid()) return false;
      try {
        localStorage.setItem(key, JSON.stringify(records));
      } catch {
        return false;
      }
      listeners.forEach((notify) => notify());
      return true;
    },
  };
}

function keys(ids: readonly Id[]) {
  return ids.flatMap((id) => [noteKey(id), summaryKey(id)]);
}

export function clearNotesCache(ids: readonly Id[]) {
  generation++;
  let success = true;
  for (const key of keys(ids)) {
    try {
      localStorage.removeItem(key);
    } catch {
      success = false;
    }
  }
  listeners.forEach((notify) => notify());
  return success;
}

export function countNotesCache(ids: readonly Id[]) {
  let count = 0;
  for (const key of keys(ids)) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      count += Array.isArray(parsed) ? parsed.length : 1;
    } catch {
      // A malformed entry should still be removable from Settings.
      count++;
    }
  }
  return count;
}
