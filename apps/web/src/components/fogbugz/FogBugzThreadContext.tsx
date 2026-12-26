import { FogBugzError, type FogBugzAufwand } from "@t3tools/contracts/fogbugz";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages, useGT, useLocale, T } from "gt-react";
import { useAtomValue } from "@effect/atom-react";

import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { ExternalLinkIcon, FolderGit2Icon, LinkIcon, UnlinkIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { cn } from "../../lib/utils";
import { fogbugzEnvironment } from "../../state/fogbugz";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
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
import { computeEffortBarSegments } from "./FogBugzAufwand";
import { FogBugzXtTimerButton, isXtTimerRunningForCase } from "./FogBugzXtTimerButton";
import { useRightPanelStore } from "../../rightPanelStore";

const isFogBugzError = Schema.is(FogBugzError);

function ThreadDetailsFogBugzEffortBars({ aufwand }: { aufwand: typeof FogBugzAufwand.Type }) {
  const gt = useGT();
  const locale = useLocale();
  const formatNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const formatHours = (value: number) => gt`${{ hours: formatNumber.format(value) }} h`;
  const scale = Math.max(
    aufwand.hrsBillableEst,
    aufwand.hrsCurrEst,
    aufwand.hrsXtTotal,
    aufwand.hrsXtBillable,
  );
  const percentOf = (value: number, basis: number) =>
    `${formatNumber.format(basis > 0 ? Math.round((value * 100) / basis) : 0)}%`;

  const rows = [
    {
      key: "approval",
      label: gt`Cust. approval`,
      fullLabel: gt`Customer approval`,
      bookedLabel: gt`Billable XT hours`,
      remainingLabel: gt`Remaining budget`,
      soll: aufwand.hrsBillableEst,
      ist: aufwand.hrsXtBillable,
      month: aufwand.hrsXtCurrentMonthBillable,
      includeBillableShare: true,
    },
    {
      key: "estimate",
      label: gt`Total estimate`,
      fullLabel: gt`Total estimate`,
      bookedLabel: gt`Total XT hours`,
      remainingLabel: gt`Remaining effort`,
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
        const segments = computeEffortBarSegments({
          target: row.soll,
          actual: row.ist,
          scale,
        });
        const { tone } = segments;
        const remaining = Math.max(0, row.soll - row.ist);
        const valueText = `${formatHours(row.ist)} / ${formatHours(row.soll)}`;
        return (
          <Tooltip key={row.key}>
            <TooltipTrigger
              render={
                <div
                  tabIndex={0}
                  aria-label={gt`${{ label: row.fullLabel }}: ${{ value: valueText }}`}
                  className="col-span-3 grid h-6 cursor-default grid-cols-subgrid items-center rounded-lg px-2.5 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]"
                />
              }
            >
              <span className="max-w-24 truncate text-muted-foreground">{row.label}</span>
              <span className="relative h-[3px] rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20">
                {segments.hasFill ? (
                  <span
                    className="absolute inset-y-0 left-0 flex overflow-hidden rounded-full"
                    style={{ width: `max(${segments.totalPercent}%, 6px)` }}
                  >
                    {segments.baseFillPercent > 0 ? (
                      <span
                        data-segment="base"
                        className="h-full shrink-0 bg-muted-foreground"
                        style={{ width: `${segments.baseFillPercent}%` }}
                      />
                    ) : null}
                    {segments.warningFillPercent > 0 ? (
                      <span
                        data-segment="warning"
                        className="h-full shrink-0 bg-warning"
                        style={{ width: `${segments.warningFillPercent}%` }}
                      />
                    ) : null}
                    {segments.errorFillPercent > 0 ? (
                      <span
                        data-segment="error"
                        className="h-full shrink-0 bg-error"
                        style={{ width: `${segments.errorFillPercent}%` }}
                      />
                    ) : null}
                  </span>
                ) : null}
                {segments.targetPercent !== null ? (
                  <span
                    aria-hidden
                    data-segment="target"
                    className="absolute -top-[3px] h-[9px] w-px bg-foreground/75"
                    style={{
                      right: `clamp(0px, ${100 - segments.targetPercent}%, calc(100% - 1px))`,
                    }}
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
                <dt>{gt`Of which this month`}</dt>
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
                    <dt>{gt`Over target`}</dt>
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
                    <dt>{gt`Billable share`}</dt>
                    <dd>{percentOf(row.ist, aufwand.hrsXtTotal)}</dd>
                  </>
                ) : null}
                {row.includeBillableShare && aufwand.sAbrechnungsregeln ? (
                  <>
                    <dt className="col-span-2 font-medium">{gt`Billing rules`}</dt>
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
  const messages = useMessages();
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
  const openCaseInNativeTab = useClientSettings(
    (settings) => settings.mggmFogBugzFallInNativemTabOeffnen,
  );
  const caseGitAvailable = status.data?.connection?.capabilities?.caseGit !== false;
  const showCaseGit = caseGitAvailable && linked.data?.caseGitEnabled === true;
  const [caseId, setCaseId] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preparedCase = useRef<number | null>(null);
  const connection = status.data?.connection;
  const canOpenNativeCase = Boolean(connection?.authenticated);
  const activeXtTimer = useEnvironmentQuery(
    display === "details" && linked.data && connection?.authenticated
      ? fogbugzEnvironment.activeXtTimer({ environmentId, input: {} })
      : null,
  );
  const xtStart = linked.data?.xtStart;
  const showXtTimerButton = Boolean(
    linked.data &&
    connection?.authenticated &&
    (xtStart?.show || isXtTimerRunningForCase(activeXtTimer.data, linked.data.caseId)),
  );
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
      const description = formatEnvironmentQueryError(result.cause, messages);
      if (display === "context") {
        toastManager.add({
          type: "error",
          title: uebersetzen`Unable to open FogBugz case`,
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
        title: uebersetzen`Unable to prepare FogBugz case files`,
        description: formatEnvironmentQueryError(result.cause, messages),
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
  const linkCaseLabel = uebersetzen`Link FogBugz case`;
  const unlinkCaseLabel = uebersetzen`Unlink FogBugz case`;
  async function unlinkCase() {
    if (!linked.data || !permission || busy) return;
    const confirmed =
      (await requestConfirmDialog(
        uebersetzen`Unlink FogBugz case #${{ caseId: String(linked.data.caseId) }}? You can link a FogBugz case again at any time.`,
        { variant: "destructive" },
      )) ?? false;
    if (!confirmed) return;
    setBusy(true);
    const result = await link({ environmentId, input: { threadId, caseId: null } });
    setBusy(false);
    setError(
      result._tag === "Failure" ? formatEnvironmentQueryError(result.cause, messages) : null,
    );
    if (result._tag === "Success") linked.refresh();
  }
  return (
    <ThreadDetailsSection
      headingId="thread-details-fogbugz-heading"
      title="FogBugz"
      actions={
        linked.data ? (
          showXtTimerButton && connection?.authenticated ? (
            <FogBugzXtTimerButton
              environmentId={environmentId}
              target={{
                connectionId: connection.id,
                baseUrl: connection.baseUrl,
                personId: connection.personId,
                caseId: linked.data.caseId,
              }}
              activeTimer={activeXtTimer.data}
              onRefreshActiveTimer={activeXtTimer.refresh}
              size="micro"
              showStart={xtStart?.show === true}
              canStart={xtStart?.canStart === true}
              startUnavailableReason={xtStart?.unavailableReason}
              projectName={xtStart?.projectName}
              onBeforeAction={() => setError(null)}
            />
          ) : undefined
        ) : (
          <Tooltip>
            <TooltipTrigger
              render={
                <ThreadDetailsControl
                  size="icon-xs"
                  variant="ghost"
                  part="icon"
                  tone="muted"
                  disabled={!permission}
                  aria-label={linkCaseLabel}
                  aria-expanded={editing}
                  onClick={() => setEditing(!editing)}
                >
                  <LinkIcon className="size-3.5" aria-hidden />
                </ThreadDetailsControl>
              }
            />
            <TooltipPopup>{linkCaseLabel}</TooltipPopup>
          </Tooltip>
        )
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
          <div className="flex min-w-0 items-center gap-1 pe-2.5">
            <ThreadDetailsControl
              className="w-auto flex-1"
              disabled={openCaseInNativeTab ? !canOpenNativeCase : !browserPermission}
              onClick={() => void openCase()}
            >
              <ExternalLinkIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
              <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
                <T>Open FogBugz case</T>
              </span>
            </ThreadDetailsControl>
            <Tooltip>
              <TooltipTrigger
                render={
                  <ThreadDetailsControl
                    size="icon-xs"
                    variant="ghost"
                    part="icon"
                    tone="muted"
                    disabled={!permission || busy}
                    aria-label={unlinkCaseLabel}
                    onClick={() => void unlinkCase()}
                  >
                    <UnlinkIcon className="size-3.5" aria-hidden />
                  </ThreadDetailsControl>
                }
              />
              <TooltipPopup>{unlinkCaseLabel}</TooltipPopup>
            </Tooltip>
          </div>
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
        </>
      ) : null}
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
            setError(
              result._tag === "Failure"
                ? formatEnvironmentQueryError(result.cause, messages)
                : null,
            );
            if (result._tag === "Success") {
              setEditing(false);
              linked.refresh();
            }
          }}
        >
          <div className="min-w-0 flex-1">
            <Input
              aria-label={uebersetzen`FogBugz case number`}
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
