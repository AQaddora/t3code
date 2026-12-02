import {
  type EnvironmentId,
  type HostPressure,
  type HostPressureLevel,
  worstHostPressureLevel,
} from "@t3tools/contracts";

import type { SidebarThreadSummary } from "../../types";
import { resolveSidebarThreadStatus, type SidebarThreadStatus } from "../Sidebar.logic";

export type OverviewThreadInput = Pick<
  SidebarThreadSummary,
  | "environmentId"
  | "id"
  | "projectId"
  | "title"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingUserInputAt"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "runtime"
  | "blockedOnThreadWait"
  | "connectionPhase"
  | "remoteWorking"
  | "updatedAt"
  | "archivedAt"
  | "deletedAt"
>;

export type OverviewNeedsYouStatus = Extract<SidebarThreadStatus, "approval" | "input" | "request">;
export type OverviewWorkingStatus = Extract<
  SidebarThreadStatus,
  "preparing" | "working" | "waiting"
>;

export interface OverviewThread<T extends OverviewThreadInput, S extends SidebarThreadStatus> {
  readonly thread: T;
  readonly status: S;
  /** When it started waiting on you, or its last change while it works. */
  readonly since: string;
}

export interface OverviewMachineInput {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly pressure: HostPressure | undefined;
}

export interface OverviewMachine extends OverviewMachineInput {
  readonly needsYou: number;
  readonly working: number;
  /** Null while disconnected: the last sample is stale, not current. */
  readonly worstPressure: HostPressureLevel | null;
}

export interface Overview<T extends OverviewThreadInput> {
  readonly needsYou: ReadonlyArray<OverviewThread<T, OverviewNeedsYouStatus>>;
  readonly working: ReadonlyArray<OverviewThread<T, OverviewWorkingStatus>>;
  readonly machines: ReadonlyArray<OverviewMachine>;
}

const isNeedsYou = (status: SidebarThreadStatus): status is OverviewNeedsYouStatus =>
  status === "approval" || status === "input" || status === "request";

const isWorking = (status: SidebarThreadStatus): status is OverviewWorkingStatus =>
  status === "preparing" || status === "working" || status === "waiting";

const byTime = (left: string, right: string) => Date.parse(left) - Date.parse(right);

/** Every live thread on every environment, sorted into what waits on you and what is at work. */
export function buildOverview<T extends OverviewThreadInput>(
  threads: ReadonlyArray<T>,
  machines: ReadonlyArray<OverviewMachineInput>,
): Overview<T> {
  const needsYou: Array<OverviewThread<T, OverviewNeedsYouStatus>> = [];
  const working: Array<OverviewThread<T, OverviewWorkingStatus>> = [];
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    const status = resolveSidebarThreadStatus(thread);
    if (isNeedsYou(status)) {
      needsYou.push({ thread, status, since: thread.pendingUserInputAt ?? thread.updatedAt });
    } else if (isWorking(status)) {
      working.push({ thread, status, since: thread.updatedAt });
    }
  }
  // The longest wait first; the freshest work first.
  needsYou.sort((left, right) => byTime(left.since, right.since));
  working.sort((left, right) => byTime(right.since, left.since));

  const count = (rows: ReadonlyArray<OverviewThread<T, SidebarThreadStatus>>) => {
    const counts = new Map<EnvironmentId, number>();
    for (const { thread } of rows) {
      counts.set(thread.environmentId, (counts.get(thread.environmentId) ?? 0) + 1);
    }
    return counts;
  };
  const needsYouCounts = count(needsYou);
  const workingCounts = count(working);
  return {
    needsYou,
    working,
    machines: machines
      .map((machine) => ({
        ...machine,
        needsYou: needsYouCounts.get(machine.environmentId) ?? 0,
        working: workingCounts.get(machine.environmentId) ?? 0,
        worstPressure:
          machine.connected && machine.pressure !== undefined
            ? worstHostPressureLevel(machine.pressure)
            : null,
      }))
      .toSorted((left, right) => left.label.localeCompare(right.label)),
  };
}
