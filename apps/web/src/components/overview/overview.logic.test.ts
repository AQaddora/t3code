import {
  CALM_HOST_PRESSURE,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { buildOverview, type OverviewThreadInput } from "./overview.logic";

const laptop = EnvironmentId.make("environment-laptop");
const runner = EnvironmentId.make("environment-runner");

const runtime = (status: "running" | "idle" | "preparing" | "failed") => ({
  status,
  activeRunId: null,
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerName: "Codex",
  lastError: null,
  updatedAt: "2026-12-01T10:00:00.000Z",
});

function thread(id: string, overrides: Partial<OverviewThreadInput> = {}): OverviewThreadInput {
  return {
    environmentId: laptop,
    id: ThreadId.make(id),
    projectId: ProjectId.make("project-1"),
    title: id,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: null,
    updatedAt: "2026-12-01T10:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

const ids = (rows: ReadonlyArray<{ readonly thread: OverviewThreadInput }>) =>
  rows.map((row) => row.thread.id);

describe("buildOverview", () => {
  it("puts approvals, questions and guest requests under Needs you, the longest wait first", () => {
    const overview = buildOverview(
      [
        thread("approval", { hasPendingApprovals: true, updatedAt: "2026-12-01T10:05:00.000Z" }),
        thread("question", {
          hasPendingUserInput: true,
          pendingUserInputAt: "2026-12-01T09:00:00.000Z",
          updatedAt: "2026-12-01T10:30:00.000Z",
        }),
        thread("guest", { pendingGuestMessageCount: 2, updatedAt: "2026-12-01T09:30:00.000Z" }),
        thread("subagent", {
          pendingSubagentRequest: "approval",
          runtime: runtime("running"),
          updatedAt: "2026-12-01T09:45:00.000Z",
        }),
      ],
      [],
    );
    expect(ids(overview.needsYou)).toEqual(["question", "guest", "subagent", "approval"]);
    expect(overview.needsYou.map((row) => row.status)).toEqual([
      "input",
      "request",
      "approval",
      "approval",
    ]);
    // A question dates from when it was asked, not from the thread's last change.
    expect(overview.needsYou[0]!.since).toBe("2026-12-01T09:00:00.000Z");
    expect(overview.working).toEqual([]);
  });

  it("lists running work newest first and leaves out settled, archived and deleted threads", () => {
    const overview = buildOverview(
      [
        thread("older", { runtime: runtime("running"), updatedAt: "2026-12-01T09:00:00.000Z" }),
        thread("newer", { runtime: runtime("preparing"), updatedAt: "2026-12-01T11:00:00.000Z" }),
        thread("idle-session", { runtime: runtime("idle"), updatedAt: "2026-12-01T08:00:00.000Z" }),
        thread("done"),
        thread("failed", { runtime: runtime("failed") }),
        thread("archived", {
          hasPendingApprovals: true,
          archivedAt: "2026-12-01T10:00:00.000Z",
        }),
        thread("deleted", { runtime: runtime("running"), deletedAt: "2026-12-01T10:00:00.000Z" }),
      ],
      [],
    );
    expect(ids(overview.working)).toEqual(["newer", "older", "idle-session"]);
    expect(overview.working.map((row) => row.status)).toEqual(["preparing", "working", "waiting"]);
    expect(overview.needsYou).toEqual([]);
  });

  it("counts each machine's threads and reports pressure only while it is connected", () => {
    const strained = { ...CALM_HOST_PRESSURE, memory: "severe" as const, cpu: "elevated" as const };
    const overview = buildOverview(
      [
        thread("laptop-question", { hasPendingUserInput: true }),
        thread("laptop-work", { runtime: runtime("running") }),
        thread("runner-work", { environmentId: runner, runtime: runtime("running") }),
        thread("runner-more", { environmentId: runner, runtime: runtime("running") }),
      ],
      [
        { environmentId: runner, label: "runner", connected: false, pressure: strained },
        { environmentId: laptop, label: "laptop", connected: true, pressure: strained },
      ],
    );
    expect(
      overview.machines.map(({ label, needsYou, working, worstPressure }) => ({
        label,
        needsYou,
        working,
        worstPressure,
      })),
    ).toEqual([
      { label: "laptop", needsYou: 1, working: 1, worstPressure: "severe" },
      // Its last sample is stale while it is offline.
      { label: "runner", needsYou: 0, working: 2, worstPressure: null },
    ]);
  });

  it("shows a connected machine without a pressure sample as unknown, not healthy", () => {
    const overview = buildOverview(
      [],
      [{ environmentId: laptop, label: "laptop", connected: true, pressure: undefined }],
    );
    expect(overview.machines[0]!.worstPressure).toBeNull();
  });
});
