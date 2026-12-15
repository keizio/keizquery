import type { Dialect } from "./ipc";

export interface HistoryEntry {
  id: string;
  sql: string;
  connectionId: string;
  connectionName: string;
  database: string;
  at: number;
  durationMs: number;
  rows: number;
  ok: boolean;
  error?: string;
}

export interface LegacySnippet {
  id: string;
  name: string;
  sql: string;
  dialect: Dialect | "any";
  createdAt: number;
}

const HISTORY_KEY = "keizquery.history.v1";
const LEGACY_SNIPPETS_KEY = "keizquery.snippets.v1";
const SNIPPETS_MIGRATED_KEY = "keizquery.snippets.migrated.v1";
const PREFS_KEY = "keizquery.prefs.v1";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage can be full or unavailable; the UI keeps working in memory.
  }
}

export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function loadHistory(): HistoryEntry[] {
  const entries = read<HistoryEntry[]>(HISTORY_KEY, []);
  return Array.isArray(entries) ? entries.filter((e) => typeof e.sql === "string") : [];
}

export function pushHistory(entry: HistoryEntry): HistoryEntry[] {
  const entries = [entry, ...loadHistory()].slice(0, 100);
  write(HISTORY_KEY, entries);
  return entries;
}

export function clearHistory(): HistoryEntry[] {
  write(HISTORY_KEY, []);
  return [];
}

export function legacySnippets(): LegacySnippet[] {
  try {
    if (localStorage.getItem(SNIPPETS_MIGRATED_KEY)) return [];
    const raw = localStorage.getItem(LEGACY_SNIPPETS_KEY);
    if (!raw) return [];
    const entries = JSON.parse(raw) as LegacySnippet[];
    return Array.isArray(entries) ? entries.filter((entry) => typeof entry.sql === "string") : [];
  } catch {
    return [];
  }
}

export function finishLegacySnippetMigration(): void {
  try {
    localStorage.removeItem(LEGACY_SNIPPETS_KEY);
    localStorage.setItem(SNIPPETS_MIGRATED_KEY, "1");
  } catch {
    // Keep the key for the next launch if storage is unavailable.
  }
}

export interface Prefs {
  sidebarWidth: number;
  terminalHeight: number;
  pageSize: number;
  terminalOpen: boolean;
}

const DEFAULT_PREFS: Prefs = {
  sidebarWidth: 260,
  terminalHeight: 260,
  pageSize: 100,
  terminalOpen: false,
};

export function loadPrefs(): Prefs {
  const stored = read<Partial<Prefs>>(PREFS_KEY, {});
  return {
    sidebarWidth: clampNumber(stored.sidebarWidth, 200, 460, DEFAULT_PREFS.sidebarWidth),
    terminalHeight: clampNumber(stored.terminalHeight, 140, 640, DEFAULT_PREFS.terminalHeight),
    pageSize: [50, 100, 200, 500].includes(Number(stored.pageSize))
      ? Number(stored.pageSize)
      : DEFAULT_PREFS.pageSize,
    terminalOpen: stored.terminalOpen === true,
  };
}

export function savePrefs(prefs: Prefs): void {
  write(PREFS_KEY, prefs);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || Number.isNaN(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}
