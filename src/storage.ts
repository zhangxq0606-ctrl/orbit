import type { ToolId } from "./tools";

export type HistoryEntry = {
  time: number;
  from: string;
  target: string;
  result: string;
  ok?: boolean;
};

const EVICTABLE_PREFIXES = ["notes:", "summary:"];

export function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function evictOneCacheEntry(): boolean {
  try {
    const len = localStorage.length;
    for (let i = 0; i < len; i++) {
      const k = localStorage.key(i);
      if (k && EVICTABLE_PREFIXES.some((p) => k.startsWith(p))) {
        localStorage.removeItem(k);
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function storageSet(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    // If quota is exceeded by large markdown/summary caches, evict cache entries and retry once.
    for (let i = 0; i < 6; i++) {
      if (!evictOneCacheEntry()) break;
      try {
        localStorage.setItem(key, value);
        return true;
      } catch {
        // Keep evicting until space is freed or cache is empty.
      }
    }
    console.warn("无法保存本地记录", key);
    return false;
  }
}

export function loadOrder(allIds: readonly ToolId[]): ToolId[] {
  const raw = storageGet("order");
  if (!raw) return [...allIds];
  const saved = raw.split(",").filter((id): id is ToolId => allIds.includes(id as ToolId));
  const unique = Array.from(new Set(saved));
  // Preserve user order and append newly introduced tools instead of resetting preferences.
  for (const id of allIds) {
    if (!unique.includes(id)) unique.push(id);
  }
  return unique;
}

export function loadHistory(id: ToolId): HistoryEntry[] {
  try {
    const parsed = JSON.parse(storageGet("history:" + id) || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is HistoryEntry =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof item.time === "number" &&
          Number.isFinite(item.time) &&
          typeof item.from === "string" &&
          typeof item.target === "string" &&
          typeof item.result === "string",
      )
      .slice(0, 12);
  } catch {
    return [];
  }
}
