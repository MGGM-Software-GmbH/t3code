import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FogBugzActiveXtTimer, type FogBugzEditTarget } from "@t3tools/contracts/fogbugz";
import { useAtomValue } from "@effect/atom-react";

import { useMessages, T, useGT } from "gt-react";
import { PlayIcon, SquareIcon } from "lucide-react";
import { useState } from "react";
import { fogbugzEnvironment } from "~/state/fogbugz";
import { formatEnvironmentQueryError } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

export function isXtTimerRunningForCase(
  timer: FogBugzActiveXtTimer | null | undefined,
  caseId: number,
): boolean {
  return timer?.active === true && timer.caseId === caseId;
}

export function FogBugzXtTimerButton({
  environmentId,
  target,
  activeTimer,
  onRefreshActiveTimer,
  size,
  showStart,
  canStart,
  startUnavailableReason,
  projectName,
  locked = false,
  onBeforeAction,
}: {
  environmentId: EnvironmentId;
  target: typeof FogBugzEditTarget.Type;
  activeTimer: FogBugzActiveXtTimer | null | undefined;
  onRefreshActiveTimer: () => void;
  size: "xs" | "micro";
  showStart: boolean;
  canStart: boolean;
  startUnavailableReason?: string | null | undefined;
  projectName?: string | null | undefined;
  locked?: boolean;
  onBeforeAction?: () => void;
}) {
  const messages = useMessages();
  const gt = useGT();
  const canStartXt = useAtomValue(fogbugzEnvironment.startXtTimer.permissionAtom(environmentId));
  const canStopXt = useAtomValue(fogbugzEnvironment.stopXtTimer.permissionAtom(environmentId));
  const startXt = useAtomCommand(fogbugzEnvironment.startXtTimer, { reportFailure: false });
  const stopXt = useAtomCommand(fogbugzEnvironment.stopXtTimer, { reportFailure: false });
  const [busy, setBusy] = useState(false);

  const running = isXtTimerRunningForCase(activeTimer, target.caseId);
  if (!running && !showStart) return null;

  const stopUuid = running ? activeTimer?.uuidXtTime : undefined;
  const stopDisabled =
    !canStopXt || Boolean(activeTimer?.stopUnavailableReason) || !stopUuid || locked || busy;
  const stopTooltip =
    activeTimer?.stopUnavailableReason ??
    (!canStopXt ? gt`Insufficient permissions to stop XpertTimer` : gt`Stop XpertTimer`);

  const startDisabled =
    !canStartXt || !canStart || Boolean(startUnavailableReason) || locked || busy;
  const startTooltip =
    startUnavailableReason ??
    (!canStartXt
      ? gt`Insufficient permissions to start XpertTimer`
      : !canStart
        ? gt`XpertTimer cannot be started for this case right now`
        : projectName
          ? `${gt`Start XpertTimer for this case`} (${projectName})`
          : gt`Start XpertTimer for this case`);

  const handleStart = async () => {
    if (startDisabled) return;
    setBusy(true);
    onBeforeAction?.();
    const result = await startXt({
      environmentId,
      input: { ...target },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      onRefreshActiveTimer();
      toastManager.add({
        type: "error",
        title: gt`Could not start XpertTimer`,
        description: formatEnvironmentQueryError(result.cause, messages),
      });
    }
  };

  const handleStop = async () => {
    if (stopDisabled || !stopUuid) return;
    setBusy(true);
    onBeforeAction?.();
    const result = await stopXt({
      environmentId,
      input: {
        connectionId: target.connectionId,
        baseUrl: target.baseUrl,
        personId: target.personId,
        uuidXtTime: stopUuid,
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      onRefreshActiveTimer();
      toastManager.add({
        type: "error",
        title: gt`Could not stop XpertTimer`,
        description: formatEnvironmentQueryError(result.cause, messages),
      });
    }
  };

  if (running) {
    return (
      <SharedTooltipTrigger
        label={stopTooltip}
        render={<span className="inline-flex" tabIndex={stopDisabled ? 0 : undefined} />}
      >
        <Button
          variant="destructive-outline"
          size={size}
          disabled={stopDisabled}
          onClick={() => void handleStop()}
        >
          <SquareIcon
            aria-hidden
            className={size === "micro" ? "size-2 fill-current" : "size-2.5 fill-current"}
          />
          <T>XT-Stop</T>
        </Button>
      </SharedTooltipTrigger>
    );
  }

  return (
    <SharedTooltipTrigger
      label={startTooltip}
      render={<span className="inline-flex" tabIndex={startDisabled ? 0 : undefined} />}
    >
      <Button
        variant="outline"
        size={size}
        disabled={startDisabled}
        onClick={() => void handleStart()}
      >
        <PlayIcon aria-hidden className={size === "micro" ? "size-2.5" : "size-3"} />
        <T>XT-Start</T>
      </Button>
    </SharedTooltipTrigger>
  );
}
