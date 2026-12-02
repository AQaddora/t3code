import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const openDatabaseSync = vi.hoisted(() => vi.fn());

vi.mock("expo-sqlite", () => ({ openDatabaseSync }));

import * as MobileDatabase from "./mobile-database";
import {
  BOOT_SNAPSHOT_SCHEMA_VERSION,
  clearBootSnapshot,
  flushBootSnapshotSync,
  installBootSnapshotAppStateFlush,
  measuredRowHeightsKey,
  readBootSnapshotSync,
  resetBootSnapshotMemoryCacheForTests,
  updateBootSnapshot,
} from "./boot-snapshot";

async function mountSqliteDatabase() {
  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(":memory:");
  const getFirstSync = vi.fn((sql: string, ...args: Array<string | number>) =>
    sqlite.prepare(sql).get(...args),
  );
  const runSync = vi.fn((sql: string, ...args: Array<string | number>) =>
    sqlite.prepare(sql).run(...args),
  );
  const database = {
    execSync: (sql: string) => sqlite.exec(sql),
    getFirstSync,
    runSync,
    withTransactionSync: (task: () => void) => {
      sqlite.exec("BEGIN");
      task();
      sqlite.exec("COMMIT");
    },
    closeSync: () => sqlite.close(),
  };
  openDatabaseSync.mockReturnValue(database);
  return { sqlite, getFirstSync, runSync };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetBootSnapshotMemoryCacheForTests();
  MobileDatabase.resetSharedMobileDatabaseForTests();
  openDatabaseSync.mockReset();
});

afterEach(() => {
  resetBootSnapshotMemoryCacheForTests();
  MobileDatabase.resetSharedMobileDatabaseForTests();
  vi.useRealTimers();
});

describe("client_boot_snapshot", () => {
  it("reads once via getFirstSync, caches in memory, and fails safe on corrupt or mismatched rows", async () => {
    const { sqlite, getFirstSync } = await mountSqliteDatabase();

    // Empty table -> null, cached after first read.
    expect(readBootSnapshotSync()).toBeNull();
    const readsAfterEmpty = getFirstSync.mock.calls.filter(([sql]) =>
      sql.includes("client_boot_snapshot"),
    ).length;
    expect(readsAfterEmpty).toBe(1);
    expect(readBootSnapshotSync()).toBeNull();
    expect(
      getFirstSync.mock.calls.filter(([sql]) => sql.includes("client_boot_snapshot")).length,
    ).toBe(1);

    // Schema mismatch -> null.
    resetBootSnapshotMemoryCacheForTests();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO client_boot_snapshot (singleton, schema_version, payload, updated_at) VALUES (1, ?, ?, ?)",
      )
      .run(BOOT_SNAPSHOT_SCHEMA_VERSION + 1, JSON.stringify({ hasQueuedOutbox: true }), 1);
    expect(readBootSnapshotSync()).toBeNull();

    // Corrupt JSON -> null.
    resetBootSnapshotMemoryCacheForTests();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO client_boot_snapshot (singleton, schema_version, payload, updated_at) VALUES (1, ?, ?, ?)",
      )
      .run(BOOT_SNAPSHOT_SCHEMA_VERSION, "{not-json", 2);
    expect(readBootSnapshotSync()).toBeNull();

    // Valid snapshot -> parsed and cached.
    resetBootSnapshotMemoryCacheForTests();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO client_boot_snapshot (singleton, schema_version, payload, updated_at) VALUES (1, ?, ?, ?)",
      )
      .run(
        BOOT_SNAPSHOT_SCHEMA_VERSION,
        JSON.stringify({
          preferences: { themeMode: "dark", language: "es" },
          hasQueuedOutbox: false,
        }),
        3,
      );
    expect(readBootSnapshotSync()).toEqual({
      preferences: { themeMode: "dark", language: "es" },
      hasQueuedOutbox: false,
    });
  });

  it("merges sections, bounds Home preview rows, writes debounced, and flushes synchronously on background", async () => {
    const { sqlite, runSync } = await mountSqliteDatabase();
    const appStateListeners = new Set<(state: string) => void>();
    const disposeAppState = installBootSnapshotAppStateFlush({
      addEventListener: (_type, listener) => {
        appStateListeners.add(listener);
        return {
          remove: () => {
            appStateListeners.delete(listener);
          },
        };
      },
    });

    updateBootSnapshot({
      preferences: {
        themeMode: "dark",
        themeIds: { light: "t3-code", dark: "material-you" },
        fontId: "dm-sans",
        baseFontSize: 16,
        language: "fr",
        shelfPreferences: { workingShelfEnabled: true },
      },
    });
    updateBootSnapshot({
      preferences: {
        workspaceSelections: {
          threads: { environmentId: "env-1", threadId: "thread-1" },
        },
      },
      syncCursors: {
        "env-1": {
          shellSequence: 42,
          origin: { epoch: 1 },
          knownProjectIdentities: { "proj-1": "hash-1" },
          knownConfigDigest: "cfg-1",
          activeThreadId: "thread-1",
          threadSequence: 7,
        },
      },
      homeFirstScreen: {
        rows: Array.from({ length: 25 }, (_, i) => ({
          environmentId: "env-1",
          threadId: `thread-${i}`,
          title: `Thread ${i}`,
        })),
        shelfCounts: { working: 3, settled: 10 },
      },
      activeThreadTail: {
        environmentId: "env-1",
        threadId: "thread-1",
        measuredRowHeights: {
          [measuredRowHeightsKey("thread-1", 393.4)]: { "item-1": 84 },
        },
      },
    });

    // Not written to SQLite yet because debounce hasn't fired.
    expect(runSync).not.toHaveBeenCalled();

    // Backgrounding flushes synchronously right away.
    for (const listener of appStateListeners) listener("background");
    expect(runSync).toHaveBeenCalledTimes(1);

    // Cold reload reads the persisted merged snapshot back cleanly.
    resetBootSnapshotMemoryCacheForTests();
    const reloaded = readBootSnapshotSync();
    expect(reloaded?.preferences).toEqual({
      themeMode: "dark",
      themeIds: { light: "t3-code", dark: "material-you" },
      fontId: "dm-sans",
      baseFontSize: 16,
      language: "fr",
      shelfPreferences: { workingShelfEnabled: true },
      workspaceSelections: {
        threads: { environmentId: "env-1", threadId: "thread-1" },
      },
    });
    expect(reloaded?.syncCursors?.["env-1"]?.shellSequence).toBe(42);
    expect(reloaded?.homeFirstScreen?.rows).toHaveLength(20);
    expect(reloaded?.activeThreadTail?.measuredRowHeights?.["thread-1@393"]).toEqual({
      "item-1": 84,
    });

    // Debounced write also works on timer expiry.
    updateBootSnapshot({ hasQueuedOutbox: true });
    expect(runSync).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(250);
    expect(runSync).toHaveBeenCalledTimes(2);

    // Clear removes both memory cache and SQLite row.
    clearBootSnapshot();
    expect(readBootSnapshotSync()).toBeNull();
    expect(sqlite.prepare("SELECT COUNT(*) AS count FROM client_boot_snapshot").get()).toEqual({
      count: 0,
    });

    flushBootSnapshotSync();
    disposeAppState();
  });
});
