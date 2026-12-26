import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FogBugzActiveXtTimer, type FogBugzConnection } from "@t3tools/contracts/fogbugz";
import { useAtomValue } from "@effect/atom-react";

import { useLocation, useNavigate } from "@tanstack/react-router";
import { useMessages, T, Var, useGT } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  CloudUploadIcon,
  LockIcon,
  PauseIcon,
  SquareIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { cn } from "../../lib/utils";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { ISSUES_PANEL_REF, useRightPanelStore } from "../../rightPanelStore";
import { fogbugzEnvironment } from "../../state/fogbugz";
import { environmentPresentations } from "../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

function formatMinutesHm(totalMinutes: number): string {
  const clamped = Math.max(0, Math.floor(totalMinutes));
  const hours = Math.floor(clamped / 60);
  const minutes = clamped % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}`;
}

function ActiveXtTimerBadge({
  environmentId,
  connection,
  timer,
  dataUpdatedAt,
  onBackdrop,
  onRefresh,
}: {
  environmentId: EnvironmentId;
  connection: FogBugzConnection;
  timer: FogBugzActiveXtTimer;
  dataUpdatedAt: number;
  onBackdrop: boolean;
  onRefresh: () => void;
}) {
  const messages = useMessages();
  const gt = useGT();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const activeThreadRef = useThreadRouteRef();
  const canStop = useAtomValue(fogbugzEnvironment.stopXtTimer.permissionAtom(environmentId));
  const stopXt = useAtomCommand(fogbugzEnvironment.stopXtTimer, { reportFailure: false });
  const [stoppingUuid, setStoppingUuid] = useState<string | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);

  const baseSeconds = timer.secondsActive ?? 0;
  const paused = timer.paused === true;
  const activeTimers = timer.activeTimers ?? 1;
  const isConflict = activeTimers > 1;
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances displayed timer minute and resyncs on tab visibility while running
  useEffect(() => {
    if (paused) return;
    const anchor = dataUpdatedAt > 0 ? dataUpdatedAt : Date.now();
    const activeMinuteAt = (timestampMs: number) =>
      Math.floor((baseSeconds + Math.max(0, Math.floor((timestampMs - anchor) / 1000))) / 60);
    const updateNow = () => {
      const current = Date.now();
      setNowMs((previous) =>
        activeMinuteAt(current) === activeMinuteAt(previous) ? previous : current,
      );
    };
    const interval = window.setInterval(updateNow, 1000);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") updateNow();
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [paused, baseSeconds, dataUpdatedAt]);

  const anchorMs = dataUpdatedAt > 0 ? dataUpdatedAt : nowMs;
  const elapsedExtraSeconds = paused ? 0 : Math.max(0, Math.floor((nowMs - anchorMs) / 1000));
  const liveSeconds = paused ? baseSeconds : baseSeconds + elapsedExtraSeconds;
  const durationLabel = formatMinutesHm(Math.floor(liveSeconds / 60));
  const minutesRolledOver = paused
    ? 0
    : Math.floor(liveSeconds / 60) - Math.floor(baseSeconds / 60);
  const todayLabel =
    timer.minutesToday !== undefined
      ? formatMinutesHm(timer.minutesToday + minutesRolledOver)
      : null;
  const projectDisplay =
    timer.clientName && timer.projectPath
      ? `${timer.clientName} > ${timer.projectPath}`
      : (timer.projectLabel ?? timer.projectPath ?? timer.clientName ?? "");

  const statusToneDot = isConflict ? "bg-destructive" : paused ? "bg-warning" : "bg-success";

  const statusText = isConflict
    ? gt`XT conflict: ${{ count: activeTimers }} running`
    : paused
      ? gt`XT paused`
      : gt`XT active`;

  const isStopping = stoppingUuid !== null && stoppingUuid === timer.uuidXtTime;
  const stopDisabled =
    !canStop || Boolean(timer.stopUnavailableReason) || !timer.uuidXtTime || isStopping;
  const stopDisabledReason = timer.stopUnavailableReason
    ? timer.stopUnavailableReason
    : !canStop
      ? gt`Insufficient permissions to stop XpertTimer`
      : gt`Stop XpertTimer`;

  const openTimerCase = () => {
    if (!timer.caseId) return;
    setPopoverOpen(false);
    const host = `fogbugz:${connection.baseUrl}`;
    const url = new URL(`default.asp?${timer.caseId}`, connection.baseUrl).href;
    const surface = {
      projectId: "",
      tracker: "fogbugz" as const,
      host,
      scope: "fogbugz",
      key: String(timer.caseId),
      url,
    };
    // Keep the user inside their active thread when inspecting the running timer's case.
    if (activeThreadRef !== null) {
      useRightPanelStore.getState().openIssue(activeThreadRef, {
        ...(activeThreadRef.environmentId === environmentId ? {} : { environmentId }),
        ...surface,
      });
      return;
    }
    useRightPanelStore.getState().openIssue(ISSUES_PANEL_REF, { ...surface, environmentId });
    const selection = {
      selectedEnvironmentId: environmentId,
      selectedProjectId: undefined,
      selectedHost: host,
      tracker: "fogbugz" as const,
      scope: "fogbugz",
      key: String(timer.caseId),
    };
    if (pathname === "/issues") {
      void navigate({
        from: "/issues",
        to: "/issues",
        search: (previous) => ({ ...previous, ...selection }),
      });
    } else {
      void navigate({ to: "/issues", search: { ...readIssueListPreferences(), ...selection } });
    }
  };

  const handleStop = async () => {
    if (stopDisabled || !timer.uuidXtTime) return;
    const targetUuid = timer.uuidXtTime;
    setStoppingUuid(targetUuid);
    const result = await stopXt({
      environmentId,
      input: {
        connectionId: connection.id,
        baseUrl: connection.baseUrl,
        personId: connection.personId,
        uuidXtTime: targetUuid,
      },
    });
    if (result._tag === "Failure") {
      setStoppingUuid(null);
      onRefresh();
      toastManager.add({
        type: "error",
        title: gt`Could not stop XpertTimer`,
        description: formatEnvironmentQueryError(result.cause, messages),
      });
    } else {
      setPopoverOpen(false);
    }
  };

  return (
    <div
      data-testid="sidebar-fogbugz-xt-timer"
      className={cn(
        "ml-auto flex min-w-0 shrink items-center gap-0.5 overflow-hidden rounded-md border px-1.5 py-0.5 text-2xs tabular-nums [-webkit-app-region:no-drag]",
        onBackdrop
          ? "border-white/30 bg-black/40 text-white"
          : "border-foreground/18 bg-card/80 text-foreground/90 dark:border-foreground/22 dark:bg-foreground/[0.06]",
      )}
    >
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <SharedTooltipTrigger
          disabled={popoverOpen}
          side="bottom"
          label={
            <div className="space-y-0.5 text-left text-xs">
              <div className="font-medium text-foreground">{statusText}</div>
              {projectDisplay && <div className="text-muted-foreground">{projectDisplay}</div>}
              {timer.caseId && (
                <div className="text-foreground/90">
                  #{timer.caseId}
                  {timer.caseTitle ? `: ${timer.caseTitle}` : ""}
                </div>
              )}
              <div className="text-muted-foreground tabular-nums">
                {durationLabel}
                {todayLabel !== null ? ` · Σ ${todayLabel}` : ""}
              </div>
            </div>
          }
          render={
            <PopoverTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`XpertTimer details (${{ duration: durationLabel }})`}
                  className={cn(
                    "inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-xs text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    onBackdrop
                      ? "text-white hover:text-white"
                      : "text-foreground/85 hover:text-foreground",
                  )}
                />
              }
            />
          }
        >
          <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${statusToneDot}`} />
          <span className="shrink-0 leading-none font-medium [text-box:trim-both_cap_alphabetic]">
            {durationLabel}
          </span>
          {timer.caseId && (
            <span
              className={cn(
                "ml-0.5 min-w-0 overflow-x-clip overflow-y-visible text-ellipsis whitespace-nowrap font-mono leading-none [text-box:trim-both_cap_alphabetic]",
                onBackdrop ? "text-white/80" : "text-foreground/70",
              )}
            >
              #{timer.caseId}
            </span>
          )}
        </SharedTooltipTrigger>
        <PopoverPopup align="start" side="bottom" width="sm" padding="compact">
          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold text-foreground/90">
                {isConflict ? (
                  <AlertTriangleIcon aria-hidden className="size-3.5 text-destructive" />
                ) : paused ? (
                  <PauseIcon aria-hidden className="size-3.5 text-warning" />
                ) : (
                  <span aria-hidden className="size-2 rounded-full bg-success" />
                )}
                {statusText}
              </span>
              {timer.syncConfirmed !== undefined && (
                <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground">
                  {timer.syncConfirmed ? (
                    <>
                      <CheckCircle2Icon aria-hidden className="size-3 text-success" />
                      <T>Synced</T>
                    </>
                  ) : (
                    <>
                      <CloudUploadIcon aria-hidden className="size-3 text-warning" />
                      <T>Sync pending</T>
                    </>
                  )}
                </span>
              )}
            </div>

            {projectDisplay && (
              <p className="wrap-anywhere text-muted-foreground">{projectDisplay}</p>
            )}

            {timer.caseId && (
              <button
                type="button"
                onClick={openTimerCase}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-sm border border-border/70 bg-muted/35 px-2 py-1 text-left text-foreground/90 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span className="shrink-0 font-mono text-fogbugz-link">#{timer.caseId}</span>
                {timer.caseTitle && (
                  <span className="min-w-0 flex-1 truncate">{timer.caseTitle}</span>
                )}
                <ArrowUpRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              </button>
            )}

            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2 tabular-nums">
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-foreground/90">{durationLabel}</div>
                {todayLabel !== null && (
                  <div className="text-2xs text-muted-foreground">
                    <T>
                      Today: Σ <Var>{todayLabel}</Var>
                    </T>
                  </div>
                )}
              </div>
              {timer.stopUnavailableReason ? (
                <span className="inline-flex max-w-36 items-start gap-1 text-2xs text-muted-foreground">
                  <LockIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
                  <span className="wrap-anywhere">{timer.stopUnavailableReason}</span>
                </span>
              ) : (
                <SharedTooltipTrigger
                  disabled={!stopDisabled}
                  side="bottom"
                  label={stopDisabledReason}
                  render={<span className="inline-flex" tabIndex={stopDisabled ? 0 : undefined} />}
                >
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    disabled={stopDisabled}
                    onClick={() => void handleStop()}
                  >
                    <SquareIcon aria-hidden className="size-2.5 fill-current" />
                    <T context="button to stop the running XpertTimer">Stop</T>
                  </Button>
                </SharedTooltipTrigger>
              )}
            </div>
          </div>
        </PopoverPopup>
      </Popover>

      {timer.stopUnavailableReason ? (
        <SharedTooltipTrigger
          side="bottom"
          label={timer.stopUnavailableReason}
          render={
            <span
              tabIndex={0}
              role="img"
              aria-label={timer.stopUnavailableReason}
              className={cn(
                "hidden shrink-0 items-center rounded-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @[14.5rem]/sidebar-header:inline-flex",
                onBackdrop ? "text-white/75" : "text-muted-foreground",
              )}
            />
          }
        >
          <LockIcon aria-hidden className="size-2.5" />
        </SharedTooltipTrigger>
      ) : (
        <SharedTooltipTrigger
          side="bottom"
          label={stopDisabledReason}
          render={
            <span
              className="hidden shrink-0 items-center @[14.5rem]/sidebar-header:inline-flex"
              tabIndex={stopDisabled ? 0 : undefined}
            />
          }
        >
          <Button
            size="icon-tiny"
            variant="ghost-destructive"
            disabled={stopDisabled}
            aria-label={gt`Stop XpertTimer`}
            onClick={() => void handleStop()}
          >
            <SquareIcon aria-hidden className="size-2.5 fill-current" />
          </Button>
        </SharedTooltipTrigger>
      )}
    </div>
  );
}

export function SidebarFogBugzXtTimer({ onBackdrop = false }: { onBackdrop?: boolean }) {
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const supportsFogBugz = (candidateId: EnvironmentId | null): boolean => {
    if (candidateId === null) return false;
    const presentation = presentations.get(candidateId);
    return (
      presentation?.connection.phase === "connected" &&
      presentation.serverConfig?.environment.capabilities.fogbugzIssues === true
    );
  };
  let environmentId: EnvironmentId | null = supportsFogBugz(primaryEnvironmentId)
    ? primaryEnvironmentId
    : null;
  if (environmentId === null) {
    for (const [candidateId] of presentations) {
      if (supportsFogBugz(candidateId)) {
        environmentId = candidateId;
        break;
      }
    }
  }
  const status = useEnvironmentQuery(
    environmentId ? fogbugzEnvironment.status({ environmentId, input: {} }) : null,
  );
  const connection = status.data?.connection;
  const activeTimer = useEnvironmentQuery(
    environmentId && connection?.authenticated
      ? fogbugzEnvironment.activeXtTimer({ environmentId, input: {} })
      : null,
  );
  if (!environmentId || !connection?.authenticated || !activeTimer.data?.active) {
    return null;
  }
  return (
    <ActiveXtTimerBadge
      environmentId={environmentId}
      connection={connection}
      timer={activeTimer.data}
      dataUpdatedAt={activeTimer.dataUpdatedAt}
      onBackdrop={onBackdrop}
      onRefresh={activeTimer.refresh}
    />
  );
}
