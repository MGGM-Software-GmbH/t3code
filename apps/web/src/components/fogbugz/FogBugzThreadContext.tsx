import { useGT, useLocale, T } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { FogBugzError, type FogBugzAufwand, type ScopedThreadRef } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { ExternalLinkIcon, FolderGit2Icon, LinkIcon, PlayIcon, UnlinkIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { cn } from "../../lib/utils";
import { fogbugzEnvironment } from "../../state/fogbugz";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "../chat/threadDetailsPanelStyles";
import { useClientSettings } from "../../hooks/useSettings";
import { useFogBugzCasePreview } from "./useFogBugzCasePreview";
import { useRightPanelStore } from "../../rightPanelStore";

const isFogBugzError = Schema.is(FogBugzError);

function ThreadDetailsFogBugzEffortBars({ aufwand }: { aufwand: typeof FogBugzAufwand.Type }) {
  const gt = useGT();
  const locale = useLocale();
  const formatNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const formatHours = (value: number) => gt("{hours} h", { hours: formatNumber.format(value) });
  const scale = Math.max(
    aufwand.hrsBillableEst,
    aufwand.hrsCurrEst,
    aufwand.hrsXtTotal,
    aufwand.hrsXtBillable,
  );
  const percentOfScale = (value: number) =>
    scale > 0 ? Math.min(100, Math.max(0, (value * 100) / scale)) : 0;
  const percentOf = (value: number, basis: number) =>
    `${formatNumber.format(basis > 0 ? Math.round((value * 100) / basis) : 0)}%`;

  const rows = [
    {
      key: "approval",
      label: gt("Cust. approval"),
      fullLabel: gt("Customer approval"),
      bookedLabel: gt("Billable XT hours"),
      remainingLabel: gt("Remaining budget"),
      soll: aufwand.hrsBillableEst,
      ist: aufwand.hrsXtBillable,
      month: aufwand.hrsXtCurrentMonthBillable,
      includeBillableShare: true,
    },
    {
      key: "estimate",
      label: gt("Total estimate"),
      fullLabel: gt("Total estimate"),
      bookedLabel: gt("Total XT hours"),
      remainingLabel: gt("Remaining effort"),
      soll: aufwand.hrsCurrEst,
      ist: aufwand.hrsXtTotal,
      month: aufwand.hrsXtCurrentMonthTotal,
      includeBillableShare: false,
    },
  ];

  return (
    <div
      data-testid="thread-details-fogbugz-effort"
      className="my-1 grid grid-cols-[minmax(0,auto)_minmax(1.5rem,1fr)_auto] gap-x-1.5 text-xs"
    >
      {rows.map((row) => {
        const fillPercent = percentOfScale(row.ist);
        const tick = row.soll > 0 ? percentOfScale(row.soll) : null;
        const tone =
          row.soll > 0 && row.ist > row.soll * 1.15
            ? "error"
            : row.soll > 0 && row.ist > row.soll
              ? "warning"
              : null;
        const remaining = Math.max(0, row.soll - row.ist);
        const valueText = `${formatHours(row.ist)} / ${formatHours(row.soll)}`;
        return (
          <Tooltip key={row.key}>
            <TooltipTrigger
              render={
                <div
                  tabIndex={0}
                  aria-label={gt("{label}: {value}", { label: row.fullLabel, value: valueText })}
                  className="col-span-3 grid h-6 cursor-default grid-cols-subgrid items-center rounded-lg px-2.5 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]"
                />
              }
            >
              <span className="max-w-24 truncate text-muted-foreground">{row.label}</span>
              <span className="relative h-[3px] rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20">
                {row.ist > 0 ? (
                  <span
                    className={cn(
                      "absolute inset-y-0 left-0 rounded-full",
                      tone === "error"
                        ? "bg-error"
                        : tone === "warning"
                          ? "bg-warning"
                          : "bg-muted-foreground",
                    )}
                    style={{ width: `max(${fillPercent}%, 6px)` }}
                  />
                ) : null}
                {tick !== null ? (
                  <span
                    aria-hidden
                    className="absolute -top-[3px] h-[9px] w-px -translate-x-1/2 bg-foreground/75"
                    style={{ left: `clamp(0.5px, ${tick}%, calc(100% - 0.5px))` }}
                  />
                ) : null}
              </span>
              <span
                className={cn(
                  "whitespace-nowrap text-end font-medium tabular-nums",
                  tone === "error"
                    ? "text-error-foreground"
                    : tone === "warning"
                      ? "text-warning-foreground"
                      : "text-foreground/80",
                )}
              >
                {valueText}
              </span>
            </TooltipTrigger>
            <TooltipPopup side="left" sideOffset={16}>
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-left text-xs tabular-nums">
                <dt>{row.fullLabel}</dt>
                <dd>{formatHours(row.soll)}</dd>
                <dt>{row.bookedLabel}</dt>
                <dd>{formatHours(row.ist)}</dd>
                <dt>{gt("Of which this month")}</dt>
                <dd>{formatHours(row.month)}</dd>
                <dt>{row.remainingLabel}</dt>
                <dd>
                  {formatHours(remaining)}
                  {!row.includeBillableShare && remaining > 0 && row.soll > 0
                    ? ` (${percentOf(remaining, row.soll)})`
                    : ""}
                </dd>
                {row.ist > row.soll ? (
                  <>
                    <dt>{gt("Over target")}</dt>
                    <dd
                      className={
                        tone === "error"
                          ? "text-error-foreground"
                          : tone === "warning"
                            ? "text-warning-foreground"
                            : undefined
                      }
                    >
                      {formatHours(row.ist - row.soll)}
                      {row.soll > 0 ? ` (${percentOf(row.ist - row.soll, row.soll)})` : ""}
                    </dd>
                  </>
                ) : null}
                {row.includeBillableShare ? (
                  <>
                    <dt>{gt("Billable share")}</dt>
                    <dd>{percentOf(row.ist, aufwand.hrsXtTotal)}</dd>
                  </>
                ) : null}
                {row.includeBillableShare && aufwand.sAbrechnungsregeln ? (
                  <>
                    <dt className="col-span-2 font-medium">{gt("Billing rules")}</dt>
                    <dd className="col-span-2 whitespace-pre-wrap wrap-anywhere">
                      {aufwand.sAbrechnungsregeln}
                    </dd>
                  </>
                ) : null}
              </dl>
            </TooltipPopup>
          </Tooltip>
        );
      })}
    </div>
  );
}

export function FogBugzThreadContext({
  threadRef,
  display = "context",
}: {
  threadRef: ScopedThreadRef;
  display?: "context" | "details";
}) {
  const uebersetzen = useGT();
  const { environmentId, threadId } = threadRef;
  const status = useEnvironmentQuery(fogbugzEnvironment.status({ environmentId, input: {} }));
  const linked = useEnvironmentQuery(
    fogbugzEnvironment.thread({
      environmentId,
      input: display === "details" ? { threadId, includeAufwand: true } : { threadId },
    }),
  );
  const link = useAtomCommand(fogbugzEnvironment.linkThread);
  const openPreview = useFogBugzCasePreview();
  const permission = useAtomValue(fogbugzEnvironment.linkThread.permissionAtom(environmentId));
  const browserPermission = useAtomValue(fogbugzEnvironment.openCase.permissionAtom(environmentId));
  const prepareCaseGit = useAtomCommand(fogbugzEnvironment.ensureCaseGit, { reportFailure: false });
  const caseGitPermission = useAtomValue(
    fogbugzEnvironment.ensureCaseGit.permissionAtom(environmentId),
  );
  const startXt = useAtomCommand(fogbugzEnvironment.startXtTimer, { reportFailure: false });
  const canStartXt = useAtomValue(fogbugzEnvironment.startXtTimer.permissionAtom(environmentId));
  const openCaseInNativeTab = useClientSettings(
    (settings) => settings.mggmFogBugzFallInNativemTabOeffnen,
  );
  const caseGitAvailable = status.data?.connection?.capabilities?.caseGit !== false;
  const showCaseGit = caseGitAvailable && linked.data?.caseGitEnabled === true;
  const [caseId, setCaseId] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [startingXt, setStartingXt] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preparedCase = useRef<number | null>(null);
  const connection = status.data?.connection;
  const canOpenNativeCase = Boolean(connection?.authenticated);
  const xtStart = linked.data?.xtStart;
  const showXtStart = Boolean(linked.data && connection?.authenticated && xtStart?.show);
  const xtStartDisabled =
    !canStartXt || !xtStart?.canStart || Boolean(xtStart?.unavailableReason) || startingXt;
  const xtStartTooltip =
    xtStart?.unavailableReason ??
    (!canStartXt
      ? uebersetzen("Insufficient permissions to start XpertTimer")
      : !xtStart?.canStart
        ? uebersetzen("XpertTimer cannot be started for this case right now")
        : xtStart.projectName
          ? `${uebersetzen("Start XpertTimer for this case")} (${xtStart.projectName})`
          : uebersetzen("Start XpertTimer for this case"));
  async function handleStartXtTimer() {
    if (!linked.data || !connection?.authenticated || xtStartDisabled) return;
    setStartingXt(true);
    setError(null);
    const result = await startXt({
      environmentId,
      input: {
        connectionId: connection.id,
        baseUrl: connection.baseUrl,
        personId: connection.personId,
        caseId: linked.data.caseId,
      },
    });
    setStartingXt(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: uebersetzen("Could not start XpertTimer"),
        description: formatEnvironmentQueryError(result.cause),
      });
    }
  }
  async function openCase() {
    if (!linked.data) return;
    if (openCaseInNativeTab) {
      if (!connection?.authenticated) return;
      const panels = useRightPanelStore.getState();
      panels.openIssue(threadRef, {
        projectId: "",
        tracker: "fogbugz",
        host: `fogbugz:${connection.baseUrl}`,
        scope: "fogbugz",
        key: String(linked.data.caseId),
        url: linked.data.url,
      });
      panels.setThreadPanelOpen(threadRef, "popover", false);
      setError(null);
      return;
    }
    const result = await openPreview(threadRef, linked.data.url);
    if (result._tag === "Failure") {
      const description = formatEnvironmentQueryError(result.cause);
      if (display === "context") {
        toastManager.add({
          type: "error",
          title: uebersetzen("Unable to open FogBugz case"),
          description,
        });
      } else {
        setError(description);
      }
    } else {
      setError(null);
    }
  }
  const prepareOnArrival = useEffectEvent(async () => {
    const result = await prepareCaseGit({ environmentId, input: { threadId } });
    if (result._tag === "Failure") {
      const error = Cause.squash(result.cause);
      if (isFogBugzError(error) && error.code === "case_git_unavailable") return;
      toastManager.add({
        type: "error",
        title: uebersetzen("Unable to prepare FogBugz case files"),
        description: formatEnvironmentQueryError(result.cause),
      });
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Provision the linked thread's external case checkout on arrival.
  useEffect(() => {
    if (display !== "context" || status.isPending || !caseGitAvailable) return;
    if (!linked.data) preparedCase.current = null;
    if (linked.data && caseGitPermission && preparedCase.current !== linked.data.caseId) {
      preparedCase.current = linked.data.caseId;
      void prepareOnArrival();
    }
  }, [linked.data, caseGitPermission, display, status.isPending, caseGitAvailable]);

  if (display === "context") return null;
  if (!status.data?.connection && !linked.data) return null;
  return (
    <ThreadDetailsSection
      headingId="thread-details-fogbugz-heading"
      title="FogBugz"
      actions={
        showXtStart ? (
          <SharedTooltipTrigger
            label={xtStartTooltip}
            render={<span className="inline-flex" tabIndex={xtStartDisabled ? 0 : undefined} />}
          >
            <Button
              variant="outline"
              size="micro"
              disabled={xtStartDisabled}
              onClick={() => void handleStartXtTimer()}
            >
              <PlayIcon aria-hidden className="size-2.5" />
              <T>XT-Start</T>
            </Button>
          </SharedTooltipTrigger>
        ) : undefined
      }
    >
      {linked.data ? (
        <>
          <p className="mb-1 px-2.5 text-xs break-words text-muted-foreground">
            #{linked.data.caseId}: {linked.data.title}
          </p>
          {linked.data.aufwand ? (
            <ThreadDetailsFogBugzEffortBars aufwand={linked.data.aufwand} />
          ) : null}
          <ThreadDetailsControl
            disabled={openCaseInNativeTab ? !canOpenNativeCase : !browserPermission}
            onClick={() => void openCase()}
          >
            <ExternalLinkIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
            <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
              <T>Open FogBugz case</T>
            </span>
          </ThreadDetailsControl>
          {showCaseGit ? (
            <ThreadDetailsControl
              disabled={!caseGitPermission}
              onClick={() => {
                const panels = useRightPanelStore.getState();
                panels.open(threadRef, "fogbugz-case-git");
                panels.setThreadPanelOpen(threadRef, "popover", false);
              }}
            >
              <FolderGit2Icon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
              <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
                <T>FogBugz-Case-Git</T>
              </span>
            </ThreadDetailsControl>
          ) : null}
          <ThreadDetailsControl
            disabled={!permission || busy}
            onClick={async () => {
              setBusy(true);
              const result = await link({ environmentId, input: { threadId, caseId: null } });
              setBusy(false);
              setError(
                result._tag === "Failure" ? formatEnvironmentQueryError(result.cause) : null,
              );
              if (result._tag === "Success") linked.refresh();
            }}
          >
            <UnlinkIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
            <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
              <T>Unlink FogBugz case</T>
            </span>
          </ThreadDetailsControl>
        </>
      ) : (
        <ThreadDetailsControl
          disabled={!permission}
          onClick={() => setEditing(!editing)}
          aria-expanded={editing}
        >
          <LinkIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
            <T>Link FogBugz case</T>
          </span>
        </ThreadDetailsControl>
      )}
      {editing && !linked.data ? (
        <form
          className="mt-1 flex items-center gap-2 px-2.5"
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            const result = await link({
              environmentId,
              input: { threadId, caseId: Number(caseId) },
            });
            setBusy(false);
            setError(result._tag === "Failure" ? formatEnvironmentQueryError(result.cause) : null);
            if (result._tag === "Success") {
              setEditing(false);
              linked.refresh();
            }
          }}
        >
          <div className="min-w-0 flex-1">
            <Input
              aria-label={uebersetzen("FogBugz case number")}
              type="number"
              min={1}
              step={1}
              required
              value={caseId}
              onChange={(event) => setCaseId(event.target.value)}
            />
          </div>
          <Button type="submit" size="sm" variant="outline" disabled={busy}>
            <T>Link case</T>
          </Button>
        </form>
      ) : null}
      {error || linked.error ? (
        <p role="alert" className="mt-1 px-2.5 text-xs break-words text-destructive">
          {error ?? linked.error}
        </p>
      ) : null}
    </ThreadDetailsSection>
  );
}
