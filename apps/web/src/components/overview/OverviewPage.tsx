import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type HostPressureLevel, worstHostPressureLevel } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, plural, part, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { isElectron } from "~/env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useProjects, useServerConfigs, useVisibleThreadShells } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import type { SidebarThreadSummary } from "../../types";
import { Badge } from "../ui/badge";
import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  buildOverview,
  type OverviewMachine,
  type OverviewNeedsYouStatus,
  type OverviewThread,
  type OverviewWorkingStatus,
} from "./overview.logic";

type GT = ReturnType<typeof useGT>;
type Row = OverviewThread<SidebarThreadSummary, OverviewNeedsYouStatus | OverviewWorkingStatus>;

/** Every connected environment at once: what waits on you, what is at work, and how each machine is holding up. */
export function OverviewPage() {
  const gt = useGT();
  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const configs = useServerConfigs();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const nowMs = Date.parse(`${useNowMinute()}:00Z`);

  const overview = buildOverview(
    threads,
    [...configs].map(([environmentId, config]) => ({
      environmentId,
      label: config.environment.label,
      connected: presentations.get(environmentId)?.connection.phase === "connected",
      pressure: config.hostPressure,
    })),
  );
  const projectTitles = new Map(
    projects.map((project) => [`${project.environmentId}\u0000${project.id}`, project.title]),
  );
  const machineLabels = new Map(
    overview.machines.map((machine) => [machine.environmentId, machine.label]),
  );
  const showMachine = overview.machines.length > 1;
  const renderRow = (row: Row) => (
    <ThreadRow
      key={`${row.thread.environmentId}\u0000${row.thread.id}`}
      row={row}
      projectTitle={projectTitles.get(`${row.thread.environmentId}\u0000${row.thread.projectId}`)}
      machineLabel={showMachine ? machineLabels.get(row.thread.environmentId) : undefined}
      nowMs={nowMs}
    />
  );

  return (
    <SidebarInset
      {...workspaceAreaProps("overview", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border">
          <WorkspaceBreadcrumb ariaLabel={gt`Overview breadcrumb`}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T context="page title, every environment at a glance">Overview</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>

        <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="expanded" className="min-h-full gap-8 py-6">
            <Section
              title={<T context="overview section: threads waiting on the user">Needs you</T>}
              count={overview.needsYou.length}
            >
              {overview.needsYou.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>
                    Nothing needs you. Threads that wait for an approval, an answer or a guest show
                    up here.
                  </T>
                </p>
              ) : (
                <ul className="flex flex-col gap-1">{overview.needsYou.map(renderRow)}</ul>
              )}
            </Section>

            <Section title={<T context="overview section: connected machines">Machines</T>}>
              {overview.machines.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>No environments are connected.</T>
                </p>
              ) : (
                <ul className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3">
                  {overview.machines.map((machine) => (
                    <MachineCard key={machine.environmentId} machine={machine} />
                  ))}
                </ul>
              )}
            </Section>

            {overview.working.length > 0 ? (
              <Section
                title={
                  <T context="overview section: threads an agent is working on">Working now</T>
                }
                count={overview.working.length}
              >
                <ul className="flex flex-col gap-1">{overview.working.map(renderRow)}</ul>
              </Section>
            ) : null}
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}

function Section(props: {
  readonly title: ReactNode;
  readonly count?: number;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-sm font-medium">
        {props.title}
        {props.count === undefined || props.count === 0 ? null : (
          <Badge variant="secondary" size="sm">
            {props.count}
          </Badge>
        )}
      </h2>
      {props.children}
    </section>
  );
}

function ThreadRow(props: {
  readonly row: Row;
  readonly projectTitle: string | undefined;
  readonly machineLabel: string | undefined;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { thread, status, since } = props.row;
  return (
    <li>
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id))}
        className="flex min-w-0 items-center gap-3 rounded-md px-3 py-2 text-sm hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <Badge variant={statusVariant(status)} className="w-20 shrink-0">
          {statusLabel(gt, status)}
        </Badge>
        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
        {props.projectTitle === undefined ? null : (
          <span className="hidden max-w-48 truncate text-xs text-muted-foreground sm:inline">
            {props.projectTitle}
          </span>
        )}
        {props.machineLabel === undefined ? null : (
          <span className="hidden max-w-36 truncate text-xs text-muted-foreground md:inline">
            {props.machineLabel}
          </span>
        )}
        <time
          dateTime={since}
          className="w-16 shrink-0 text-right text-xs text-muted-foreground tabular-nums"
        >
          {formatRelativeTimeLabel(since, props.nowMs, messages)}
        </time>
      </Link>
    </li>
  );
}

function MachineCard(props: { readonly machine: OverviewMachine }) {
  const gt = useGT();
  const { machine } = props;
  const pressure = machine.connected ? machine.pressure : undefined;
  const loads =
    pressure === undefined
      ? []
      : [
          {
            label: gt({ context: "machine load row label" })`CPU`,
            // Storage stalls slow agents down like a busy CPU, as in a thread's machine load.
            level: worstHostPressureLevel({ ...pressure, memory: "none", disk: "none" }),
          },
          { label: gt({ context: "machine load row label" })`Memory`, level: pressure.memory },
          { label: gt({ context: "machine load row label" })`Disk`, level: pressure.disk },
        ].filter((load) => load.level !== "none");
  return (
    <li
      className={cn(
        "flex flex-col gap-2 rounded-lg border border-border p-3 text-sm",
        !machine.connected && "text-muted-foreground",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">{machine.label}</span>
        <Badge variant={levelVariant(machine.worstPressure)}>
          {!machine.connected
            ? gt({ context: "machine state" })`Offline`
            : machine.worstPressure === "severe"
              ? gt({ context: "machine state" })`Strained`
              : machine.worstPressure === "elevated"
                ? gt({ context: "machine state" })`Busy`
                : machine.worstPressure === "none"
                  ? gt({ context: "machine state" })`Healthy`
                  : gt({ context: "machine state" })`Connected`}
        </Badge>
      </div>
      <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        <span>
          {gt`${plural(
            { count: machine.needsYou },
            {
              one: part`${{ count: machine.needsYou }} needs you`,
              other: part`${{ count: machine.needsYou }} need you`,
            },
          )}`}
        </span>
        <span>{gt({
          context: "count of threads an agent is working on",
        })`${{ count: machine.working }} working`}</span>
      </p>
      {loads.length > 0 || pressure?.diskFreeBytes != null ? (
        <div className="flex flex-wrap items-center gap-1">
          {loads.map((load) => (
            <Badge key={load.label} variant={levelVariant(load.level)} size="sm">
              {load.label}
            </Badge>
          ))}
          {pressure?.diskFreeBytes == null ? null : (
            <span className="text-xs text-muted-foreground">
              {gt`${{ free: formatBytes(pressure.diskFreeBytes) }} free`}
            </span>
          )}
        </div>
      ) : null}
    </li>
  );
}

function statusLabel(gt: GT, status: Row["status"]) {
  switch (status) {
    case "approval":
      return gt({ context: "thread status: needs approval" })`Approval`;
    case "input":
      return gt({ context: "thread status: needs user input" })`Input`;
    case "request":
      return gt({ context: "thread status: guest request" })`Request`;
    case "preparing":
      return gt`Setting up`;
    case "working":
      return gt({ context: "thread status" })`Working`;
    case "waiting":
      return gt({ context: "thread status" })`Waiting`;
  }
}

function statusVariant(status: Row["status"]) {
  switch (status) {
    case "approval":
      return "warning";
    case "input":
    case "request":
      return "info";
    case "preparing":
    case "working":
      return "secondary";
    case "waiting":
      return "outline";
  }
}

/** Null is offline or not yet sampled: neither earns a color. */
function levelVariant(level: HostPressureLevel | null) {
  return level === null
    ? "outline"
    : level === "severe"
      ? "error"
      : level === "elevated"
        ? "warning"
        : "success";
}
