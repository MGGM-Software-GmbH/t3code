import { useAtomValue } from "@effect/atom-react";
import { useEffect, useId, useState } from "react";
import {
  BellIcon,
  CalendarIcon,
  CheckCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  LockIcon,
  MailIcon,
  PencilIcon,
  PinIcon,
  TagIcon,
  XIcon,
} from "lucide-react";
import type {
  EnvironmentId,
  ProjectId,
  FogBugzCaseEvent,
  FogBugzEditTarget,
  FogBugzOptionsInput,
  FogBugzThreadTarget,
  FogBugzUpdateInput,
} from "@t3tools/contracts";
import { T, Var, useGT } from "gt-react";
import { RefreshIcon } from "../ui/refresh-icon";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { useEnvironmentQuery, formatEnvironmentQueryError } from "~/state/query";
import { fogbugzEnvironment } from "~/state/fogbugz";
import { formatGermanTimestamp } from "~/timestampFormat";
import { FogBugzCategoryIcon } from "./FogBugzCategoryIcon";
import { FogBugzAufwand } from "./FogBugzAufwand";
import { FogBugzFallThreads } from "./FogBugzFallThreads";
import { FogBugzCaseLabelsBar } from "./FogBugzCaseLabelsBar";
import { FogBugzCaseHierarchy } from "./FogBugzCaseHierarchy";
import { FogBugzCaseAlerts } from "./FogBugzCaseAlerts";
import { FogBugzCaseEventCard } from "./FogBugzCaseEventCard";
import { IssueCommentForm } from "../issue/IssueCommentComposer";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useAtomCommand } from "~/state/use-atom-command";

function CaseField({
  environmentId,
  target,
  field,
  latestEventId,
  refreshCase,
  label,
  current,
  currentValue,
  allowClear = false,
  clearLabel,
  disabled,
  select,
  selectValue,
}: {
  environmentId: EnvironmentId;
  target: typeof FogBugzEditTarget.Type;
  field: typeof FogBugzOptionsInput.Type.field;
  label: string;
  latestEventId: number;
  refreshCase: () => void;
  current?: number | undefined;
  currentValue?: string | undefined;
  allowClear?: boolean;
  clearLabel?: string | undefined;
  disabled: boolean;
  select?: ((id: number) => void) | undefined;
  selectValue?: ((value: string | null) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const options = useEnvironmentQuery(
    open
      ? fogbugzEnvironment.caseOptions({
          environmentId,
          input: { ...target, field, latestEventId },
        })
      : null,
  );
  const choices = options.isPending || options.error ? null : options.data;
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger disabled={disabled} render={<Button size="sm" variant="outline" />}>
        {label}
        <ChevronDownIcon aria-hidden className="size-3" />
      </MenuTrigger>
      <MenuPopup align="start">
        {options.error ? (
          <MenuItem
            closeOnClick={false}
            onClick={() => {
              refreshCase();
              options.refresh();
            }}
          >
            {options.error} · <T>Retry</T>
          </MenuItem>
        ) : options.isPending ? (
          <MenuItem disabled>
            <T>Loading…</T>
          </MenuItem>
        ) : null}
        {allowClear && selectValue && currentValue && (
          <MenuItem onClick={() => selectValue(null)}>{clearLabel ?? <T>Clear</T>}</MenuItem>
        )}
        {choices?.length === 0 && (
          <MenuItem disabled>
            <T>No options available</T>
          </MenuItem>
        )}
        {choices?.map((option) => {
          const isCurrent =
            selectValue !== undefined
              ? option.value !== undefined &&
                currentValue !== undefined &&
                option.value.toLowerCase() === currentValue.toLowerCase()
              : current === option.id;
          return (
            <MenuItem
              key={option.value ?? option.id}
              disabled={isCurrent}
              onClick={() => {
                if (selectValue !== undefined) selectValue(option.value ?? null);
                else select?.(option.id);
              }}
            >
              {option.name}
            </MenuItem>
          );
        })}
      </MenuPopup>
    </Menu>
  );
}

function comparePinnedEvents(left: FogBugzCaseEvent, right: FogBugzCaseEvent): number {
  const orderDiff = (left.pinOrder ?? 0) - (right.pinOrder ?? 0);
  if (orderDiff !== 0) return orderDiff;
  const dateDiff = (left.pinnedAt ?? "").localeCompare(right.pinnedAt ?? "");
  if (dateDiff !== 0) return dateDiff;
  return left.id - right.id;
}

export function FogBugzIssueDetail({
  environmentId,
  projectId,
  caseId,
  host,
  initialEventId,
  onOpenCase,
}: {
  environmentId: EnvironmentId;
  projectId?: ProjectId | undefined;
  caseId: number;
  host: string | undefined;
  initialEventId?: number | undefined;
  onOpenCase?: ((caseId: number, projectId?: ProjectId) => void) | undefined;
}) {
  const status = useEnvironmentQuery(fogbugzEnvironment.status({ environmentId, input: {} }));
  const connection = status.data?.connection;
  const linkedProject =
    projectId !== undefined && status.data?.projects.some((link) => link.projectId === projectId)
      ? projectId
      : undefined;
  const accessible =
    connection?.authenticated &&
    host === `fogbugz:${connection.baseUrl}` &&
    (projectId === undefined || linkedProject !== undefined) &&
    Number.isSafeInteger(caseId) &&
    caseId > 0;
  const target: typeof FogBugzEditTarget.Type | null = accessible
    ? {
        ...(linkedProject !== undefined ? { projectId: linkedProject } : {}),
        caseId,
        connectionId: connection.id,
        baseUrl: connection.baseUrl,
        personId: connection.personId,
      }
    : null;
  if (!status.data && status.isPending)
    return (
      <p role="status" className="p-4 text-sm">
        <T>Loading case…</T>
      </p>
    );
  if (status.error)
    return (
      <p role="alert" className="p-4 text-sm text-destructive">
        {status.error}
      </p>
    );
  if (!target)
    return (
      <p className="p-4 text-sm">
        <T>This case is unavailable for the current FogBugz account or project.</T>
      </p>
    );
  return (
    <ConnectedCase
      key={JSON.stringify(target)}
      target={target}
      environmentId={environmentId}
      refreshStatus={status.refresh}
      initialEventId={initialEventId}
      onOpenCase={onOpenCase}
    />
  );
}

function ConnectedCase({
  environmentId,
  target,
  refreshStatus,
  initialEventId,
  onOpenCase,
}: {
  environmentId: EnvironmentId;
  target: typeof FogBugzEditTarget.Type;
  refreshStatus: () => void;
  initialEventId?: number | undefined;
  onOpenCase?: ((caseId: number, projectId?: ProjectId) => void) | undefined;
}) {
  const { caseId } = target;
  const gt = useGT();
  const instanceId = useId();
  const canWrite = useAtomValue(fogbugzEnvironment.updateCase.permissionAtom(environmentId));
  const update = useAtomCommand(fogbugzEnvironment.updateCase, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [commentInternal, setCommentInternal] = useState(false);
  const [commentNoEmail, setCommentNoEmail] = useState(false);
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [highlightedEventId, setHighlightedEventId] = useState<number | null>(
    initialEventId ?? null,
  );
  const detail = useEnvironmentQuery(
    fogbugzEnvironment.issueDetail({ environmentId, input: target }),
  );
  const refreshCase = () => {
    setError(null);
    refreshStatus();
    detail.refresh();
  };
  const context = detail.data;
  const editing = context?.case.editing;
  const operations = canWrite ? (editing?.operations ?? []) : [];
  const canEdit =
    context?.case.open === true && operations.includes("edit") && editing !== undefined;
  const locked = busy || detail.isPending || !!detail.error;
  const mggmView = context?.mggmView === true;
  const allowEventReactions = context?.allowEventReactions === true;
  const effectiveProjectId = target.projectId ?? context?.linkedProjectId;
  const threadTarget: typeof FogBugzThreadTarget.Type | null =
    effectiveProjectId !== undefined
      ? {
          projectId: effectiveProjectId,
          caseId: target.caseId,
          connectionId: target.connectionId,
          baseUrl: target.baseUrl,
          personId: target.personId,
        }
      : null;

  const eventDomId = (eventId: number, pinned = false) =>
    `${instanceId}-${pinned ? "pinned" : "event"}-${eventId}`;

  const scrollToEvent = (eventId: number, pinned = false) => {
    setHighlightedEventId(eventId);
    const el =
      document.getElementById(eventDomId(eventId, pinned)) ??
      document.getElementById(eventDomId(eventId, !pinned));
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  // Scroll once into view when opened with an explicit #BugEvent.<id> fragment.
  const hasLoadedContext = context !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls DOM target into view after case events load
  useEffect(() => {
    if (!initialEventId || !hasLoadedContext) return;
    const el =
      document.getElementById(`${instanceId}-event-${initialEventId}`) ??
      document.getElementById(`${instanceId}-pinned-${initialEventId}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [hasLoadedContext, initialEventId, instanceId]);

  const submit = async (
    latestEventId: number | undefined,
    change: typeof FogBugzUpdateInput.Type.change,
  ) => {
    setBusy(true);
    setError(null);
    const result = await update({
      environmentId,
      input: {
        ...target,
        ...(latestEventId !== undefined ? { latestEventId } : {}),
        change,
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      refreshStatus();
      detail.refresh();
    }
    return result;
  };

  const changeField = async (change: typeof FogBugzUpdateInput.Type.change) => {
    if (!editing) return false;
    const result = await submit(editing.latestEventId, change);
    if (result._tag === "Failure") {
      setError(formatEnvironmentQueryError(result.cause));
      return false;
    }
    return true;
  };

  const runDirectAction = async (change: typeof FogBugzUpdateInput.Type.change) => {
    const result = await submit(undefined, change);
    if (result._tag === "Failure") {
      setError(formatEnvironmentQueryError(result.cause));
      return false;
    }
    return true;
  };

  const startTitleEdit = () => {
    if (!context) return;
    setTitleDraft(context.case.title);
    setEditingTitle(true);
  };

  const saveTitleEdit = async () => {
    const trimmed = titleDraft.trim();
    if (!trimmed || !context || trimmed === context.case.title) {
      setEditingTitle(false);
      return;
    }
    const ok = await changeField({ kind: "title", title: trimmed });
    if (ok) setEditingTitle(false);
  };

  const allEvents = context?.events ?? [];
  const pinnedEvents = allEvents.filter((ev) => ev.angepinnt).toSorted(comparePinnedEvents);
  const pinnedIds = new Set(pinnedEvents.map((ev) => ev.id));
  const chronologicalEvents = context?.mostRecentEventFirst
    ? allEvents.toSorted((left, right) => right.id - left.id)
    : allEvents.toSorted((left, right) => left.id - right.id);

  const notificationEvents = context?.notifications?.events ?? [];
  const notificationByEventId = new Map(
    notificationEvents.map((notice) => [notice.eventId, notice]),
  );
  const unreadNotifications = notificationEvents.filter((notice) => notice.readAt === null);
  const latestUnread = unreadNotifications[0];
  const oldestUnread = unreadNotifications.at(-1);
  const caseSnapshot = context?.notifications?.caseSnapshot;

  const caseLabels = context?.labels ?? context?.case.labels ?? [];
  const openLinkedCase = onOpenCase ? (nextId: number) => onOpenCase(nextId) : undefined;

  return (
    <>
      <section className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex items-center justify-between gap-2">
          {context && (
            <a
              className="min-w-0 flex-1 truncate text-sm text-muted-foreground hover:underline"
              href={context.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {context.case.projectName} #{caseId}
            </a>
          )}
          {context?.projektVerknuepfungen && threadTarget && (
            <FogBugzFallThreads
              environmentId={environmentId}
              target={threadTarget}
              verknuepfungen={context.projektVerknuepfungen}
              refresh={refreshCase}
            />
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt("Refresh case")}
            onClick={refreshCase}
            disabled={detail.isPending}
          >
            <RefreshIcon size="sm" refreshing={detail.isPending} />
          </Button>
        </div>

        {detail.error && (
          <p role="alert" className="text-sm text-destructive">
            {detail.error}
          </p>
        )}
        {!context && detail.isPending && (
          <p role="status">
            <T>Loading case…</T>
          </p>
        )}

        {context && (
          <>
            {editingTitle ? (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <div className="min-w-0 flex-1">
                  <Input
                    size="sm"
                    value={titleDraft}
                    onChange={(event) => setTitleDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void saveTitleEdit();
                      if (event.key === "Escape") setEditingTitle(false);
                    }}
                    disabled={locked}
                    aria-label={gt("Case title")}
                  />
                </div>
                <Button
                  size="icon-xs"
                  aria-label={gt("Save title")}
                  disabled={locked}
                  onClick={() => void saveTitleEdit()}
                >
                  <CheckIcon aria-hidden className="size-3.5" />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt("Cancel title edit")}
                  disabled={locked}
                  onClick={() => setEditingTitle(false)}
                >
                  <XIcon aria-hidden className="size-3.5" />
                </Button>
              </div>
            ) : (
              <div className="mt-2 flex items-start gap-2">
                <h2 className="flex min-w-0 flex-1 items-start gap-2 text-base font-semibold">
                  <FogBugzCategoryIcon item={context.case} />
                  <span className="min-w-0 flex-1 wrap-anywhere">{context.case.title}</span>
                </h2>
                {canEdit && (
                  <SharedTooltipTrigger
                    label={gt("Edit title")}
                    render={
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={locked}
                        aria-label={gt("Edit title")}
                        onClick={startTitleEdit}
                      />
                    }
                  >
                    <PencilIcon aria-hidden className="size-3.5" />
                  </SharedTooltipTrigger>
                )}
              </div>
            )}

            <FogBugzCaseLabelsBar
              environmentId={environmentId}
              target={target}
              labels={caseLabels}
              canChangeLabels={canWrite && context.canChangeLabels === true}
              disabled={locked}
              onAddLabel={(labelId) => void runDirectAction({ kind: "addLabel", labelId })}
              onRemoveLabel={(labelId) => void runDirectAction({ kind: "removeLabel", labelId })}
            />

            <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {canEdit ? (
                <CaseField
                  environmentId={environmentId}
                  target={target}
                  field="category"
                  latestEventId={editing.latestEventId}
                  refreshCase={refreshCase}
                  label={context.case.categoryName}
                  current={context.case.categoryId}
                  disabled={locked}
                  select={(categoryId) => void changeField({ kind: "category", categoryId })}
                />
              ) : (
                <span>{context.case.categoryName}</span>
              )}

              {context.case.priorityId !== undefined &&
                (canEdit ? (
                  <CaseField
                    environmentId={environmentId}
                    target={target}
                    field="priority"
                    latestEventId={editing.latestEventId}
                    refreshCase={refreshCase}
                    label={
                      context.case.priority
                        ? gt("Prio {id} · {name}", {
                            id: context.case.priorityId,
                            name: context.case.priority,
                          })
                        : gt("Prio {id}", { id: context.case.priorityId })
                    }
                    current={context.case.priorityId}
                    disabled={locked}
                    select={(priorityId) => void changeField({ kind: "priority", priorityId })}
                  />
                ) : (
                  <span>
                    <T>
                      Prio <Var>{context.case.priorityId}</Var>
                    </T>
                    {context.case.priority && <> · {context.case.priority}</>}
                  </span>
                ))}

              {canEdit ? (
                <CaseField
                  environmentId={environmentId}
                  target={target}
                  field="status"
                  latestEventId={editing.latestEventId}
                  refreshCase={refreshCase}
                  label={context.case.status}
                  current={editing.statusId}
                  disabled={locked}
                  select={(statusId) => void changeField({ kind: "status", statusId })}
                />
              ) : (
                <span className="text-foreground">{context.case.status}</span>
              )}

              {!context.case.open && (
                <span className="font-medium text-foreground">
                  <T>Closed</T>
                </span>
              )}

              {editing && operations.includes("assign") ? (
                <CaseField
                  environmentId={environmentId}
                  target={target}
                  field="assignee"
                  latestEventId={editing.latestEventId}
                  refreshCase={refreshCase}
                  label={gt("Assigned to {name}", { name: context.case.assignedToName })}
                  current={context.case.assignedTo}
                  disabled={locked}
                  select={(personId) => void changeField({ kind: "assign", personId })}
                />
              ) : (
                <span>
                  <T>Assigned to</T> · {context.case.assignedToName}
                </span>
              )}

              {operations.includes("close") && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={locked}
                  onClick={() => void changeField({ kind: "close" })}
                >
                  <T>Close case</T>
                </Button>
              )}
              {operations.includes("reopen") && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={locked}
                  onClick={() => void changeField({ kind: "reopen" })}
                >
                  <T>Reopen case</T>
                </Button>
              )}
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-muted-foreground">
              {context.bereich &&
                (canEdit ? (
                  <CaseField
                    environmentId={environmentId}
                    target={target}
                    field="area"
                    latestEventId={editing.latestEventId}
                    refreshCase={refreshCase}
                    label={gt("Area: {area}", { area: context.bereich })}
                    current={context.case.areaId}
                    disabled={locked}
                    select={(areaId) => void changeField({ kind: "area", areaId })}
                  />
                ) : (
                  <span>{gt("Area: {area}", { area: context.bereich })}</span>
                ))}

              {(context.teilprojekt || canEdit) &&
                (canEdit ? (
                  <CaseField
                    environmentId={environmentId}
                    target={target}
                    field="milestone"
                    latestEventId={editing.latestEventId}
                    refreshCase={refreshCase}
                    label={gt("Milestone: {milestone}", {
                      milestone: context.teilprojekt ?? gt("Undecided"),
                    })}
                    current={context.milestoneId ?? 1}
                    disabled={locked}
                    select={(milestoneId) => void changeField({ kind: "milestone", milestoneId })}
                  />
                ) : context.teilprojekt ? (
                  <span>{gt("Milestone: {milestone}", { milestone: context.teilprojekt })}</span>
                ) : null)}

              {mggmView &&
                (canEdit ? (
                  <CaseField
                    environmentId={environmentId}
                    target={target}
                    field="xtProject"
                    latestEventId={editing.latestEventId}
                    refreshCase={refreshCase}
                    label={gt("XT: {project}", {
                      project: context.xtProjectName ?? gt("None"),
                    })}
                    currentValue={context.xtProjectId}
                    allowClear
                    clearLabel={gt("Remove XT project")}
                    disabled={locked}
                    selectValue={(uuid) => void changeField({ kind: "xtProject", uuid })}
                  />
                ) : context.xtProjectName ? (
                  <span>{gt("XT: {project}", { project: context.xtProjectName })}</span>
                ) : null)}

              {context.xtFallId && (
                <span>
                  {gt("XT case:")}{" "}
                  {openLinkedCase ? (
                    <button
                      type="button"
                      onClick={() => openLinkedCase(context.xtFallId!)}
                      className="cursor-pointer font-mono text-foreground hover:underline"
                    >
                      #{context.xtFallId}
                    </button>
                  ) : (
                    <span className="font-mono">#{context.xtFallId}</span>
                  )}
                </span>
              )}

              {context.intern && (
                <span className="inline-flex items-center gap-1 rounded-sm bg-fogbugz-event-internal-header px-1.5 py-0.5 font-semibold text-foreground">
                  <LockIcon aria-hidden className="size-3" />
                  {gt("Internal case")}
                </span>
              )}

              {context.dueAt && (
                <span className="inline-flex items-center gap-1">
                  <CalendarIcon aria-hidden className="size-3" />
                  {gt("Due: {date}", {
                    date: formatGermanTimestamp(context.dueAt, { includeWeekday: false }),
                  })}
                </span>
              )}

              {context.correspondent && (
                <span className="inline-flex items-center gap-1">
                  <MailIcon aria-hidden className="size-3" />
                  {context.correspondent}
                </span>
              )}

              {context.version && (
                <span>
                  {context.custom1Name ? `${context.custom1Name}: ` : ""}
                  {context.version}
                </span>
              )}

              {context.computer && (
                <span>
                  {context.custom2Name ? `${context.custom2Name}: ` : ""}
                  {context.computer}
                </span>
              )}

              {context.tags && context.tags.length > 0 && (
                <span className="inline-flex items-center gap-1">
                  <TagIcon aria-hidden className="size-3" />
                  {context.tags.join(", ")}
                </span>
              )}
            </div>

            {unreadNotifications.length > 0 ? (
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-sm border border-fogbugz-notice-unread-border bg-fogbugz-notice-unread-bg px-3 py-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    if (latestUnread) scrollToEvent(latestUnread.eventId);
                  }}
                  className="inline-flex min-w-0 cursor-pointer flex-wrap items-center gap-x-1.5 gap-y-0.5 text-left text-foreground hover:underline"
                >
                  <BellIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
                  <span className="font-medium">
                    {gt("Unread notifications: {count} · {date}", {
                      count: unreadNotifications.length,
                      date: formatGermanTimestamp(latestUnread!.notifiedAt, {
                        includeWeekday: false,
                      }),
                    })}
                  </span>
                  {unreadNotifications.length > 1 && oldestUnread && (
                    <span className="text-muted-foreground">
                      ·{" "}
                      {gt("Since {date}", {
                        date: formatGermanTimestamp(oldestUnread.notifiedAt, {
                          includeWeekday: false,
                        }),
                      })}
                    </span>
                  )}
                </button>
                {canWrite &&
                  (unreadNotifications.length > 1 && caseSnapshot ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={locked}
                      onClick={() => setBulkConfirmOpen(true)}
                    >
                      <CheckCheckIcon aria-hidden className="size-3.5 text-success" />
                      <T>Confirm all</T>
                    </Button>
                  ) : latestUnread?.snapshot ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={locked}
                      onClick={() =>
                        void runDirectAction({
                          kind: "confirmNotification",
                          eventId: latestUnread.eventId,
                          snapshot: latestUnread.snapshot!,
                        })
                      }
                    >
                      <CheckIcon aria-hidden className="size-3.5 text-success" />
                      <T>Confirm</T>
                    </Button>
                  ) : null)}
              </div>
            ) : context.benachrichtigung ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {gt("Unread notifications: {count} · {date}", {
                  count: context.benachrichtigung.anzahl,
                  date: formatGermanTimestamp(context.benachrichtigung.datum),
                })}
                {context.benachrichtigung.anzahl > 1 && context.benachrichtigung.seit && (
                  <>
                    {" "}
                    ·{" "}
                    {gt("Since {date}", {
                      date: formatGermanTimestamp(context.benachrichtigung.seit),
                    })}
                  </>
                )}
              </p>
            ) : null}

            <FogBugzCaseAlerts
              context={context}
              canEdit={canEdit}
              disabled={locked}
              onApplyMetadata={(change) => void changeField(change)}
            />

            <FogBugzCaseHierarchy
              baseUrl={target.baseUrl}
              parent={context.parent}
              subcases={context.subcases}
              related={context.related}
              duplicates={context.duplicates}
              duplicateOf={context.duplicateOf}
              onOpenCase={openLinkedCase}
            />

            {context.releases?.map((release) => (
              <details key={release.name} className="mt-2 text-xs text-muted-foreground">
                <summary className="w-fit cursor-pointer font-medium">
                  {gt("Release: {name}", { name: release.name })}
                </summary>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                  <span>{gt("Test release: {date}", { date: release.testDatum })}</span>
                  <span>
                    {gt("Live release: {date}", { date: release.live || gt("Unpublished") })}
                  </span>
                  {release.intern && (
                    <>
                      <span>
                        {gt("Risk: {risk}", {
                          risk:
                            [gt("Unrated"), gt("Low"), gt("Medium"), gt("High"), gt("Critical")][
                              release.intern.risiko
                            ] ?? release.intern.risiko,
                        })}
                      </span>
                      <span>
                        {gt("Test status: {status}", {
                          status:
                            [
                              gt("Untested"),
                              gt("In testing"),
                              gt("Passed"),
                              gt("Failed"),
                              gt("Intentionally untested"),
                            ][release.intern.teststand] ?? release.intern.teststand,
                        })}
                      </span>
                      <span>
                        {gt("Test owner: {name}", {
                          name: release.intern.verantwortlich || gt("Unassigned"),
                        })}
                      </span>
                    </>
                  )}
                </div>
              </details>
            ))}
            {context.releaseFehler && (
              <p className="mt-1 text-xs text-destructive">
                {gt("Release details could not be loaded.")}
              </p>
            )}

            {context.aufwand && <FogBugzAufwand aufwand={context.aufwand} />}

            {error && (
              <p role="alert" className="mt-2 text-sm text-destructive">
                {error}
              </p>
            )}

            {pinnedEvents.length > 0 && (
              <div className="mt-4 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <PinIcon aria-hidden className="size-3.5" />
                  <T>Pinned entries</T>
                </div>
                <ol className="space-y-2.5">
                  {pinnedEvents.map((event) => (
                    <FogBugzCaseEventCard
                      key={`pinned-${event.id}`}
                      domId={eventDomId(event.id, true)}
                      event={event}
                      caseUrl={context.url}
                      baseUrl={target.baseUrl}
                      variant="pinned"
                      highlighted={highlightedEventId === event.id}
                      canWrite={canWrite}
                      mggmView={mggmView}
                      allowEventReactions={allowEventReactions}
                      notification={notificationByEventId.get(event.id)}
                      disabled={locked}
                      onOpenCase={openLinkedCase}
                      onEditEvent={(body, ohneMail) =>
                        runDirectAction({
                          kind: "editEvent",
                          eventId: event.id,
                          body,
                          ...(event.ixEdit !== undefined ? { ixEdit: event.ixEdit } : {}),
                          ...(ohneMail ? { ohneMail: true } : {}),
                        })
                      }
                      onToggleReaction={(reaction) =>
                        void runDirectAction({
                          kind: "toggleReaction",
                          eventId: event.id,
                          reaction,
                        })
                      }
                      onTogglePin={(pinned) =>
                        void runDirectAction({ kind: "togglePin", eventId: event.id, pinned })
                      }
                      onToggleInternal={(intern) =>
                        void runDirectAction({ kind: "toggleInternal", eventId: event.id, intern })
                      }
                      onConfirmNotification={(snapshot) =>
                        void runDirectAction({
                          kind: "confirmNotification",
                          eventId: event.id,
                          snapshot,
                        })
                      }
                      onRestoreNotification={(snapshot) =>
                        void runDirectAction({
                          kind: "restoreNotification",
                          eventId: event.id,
                          snapshot,
                        })
                      }
                    />
                  ))}
                </ol>
              </div>
            )}

            <ol className="mt-4 space-y-2.5">
              {chronologicalEvents.map((event) =>
                pinnedIds.has(event.id) ? (
                  <li
                    key={event.id}
                    id={eventDomId(event.id, false)}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-dashed border-fogbugz-event-pinned-border bg-fogbugz-event-pinned-header/45 px-3 py-1.5 text-xs text-muted-foreground"
                  >
                    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                      <PinIcon aria-hidden className="size-3 shrink-0 text-fogbugz-link" />
                      <strong className="font-medium text-foreground">{event.author}</strong>
                      {event.createdAt && (
                        <time dateTime={event.createdAt} className="tabular-nums">
                          {formatGermanTimestamp(event.createdAt, { includeWeekday: false })}
                        </time>
                      )}
                      <span>· {gt("Pinned at top")}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => scrollToEvent(event.id, true)}
                      className="cursor-pointer font-medium text-fogbugz-link hover:underline"
                    >
                      <T>Jump to pinned entry</T>
                    </button>
                  </li>
                ) : (
                  <FogBugzCaseEventCard
                    key={event.id}
                    domId={eventDomId(event.id, false)}
                    event={event}
                    caseUrl={context.url}
                    baseUrl={target.baseUrl}
                    highlighted={highlightedEventId === event.id}
                    canWrite={canWrite}
                    mggmView={mggmView}
                    allowEventReactions={allowEventReactions}
                    notification={notificationByEventId.get(event.id)}
                    disabled={locked}
                    onOpenCase={openLinkedCase}
                    onEditEvent={(body, ohneMail) =>
                      runDirectAction({
                        kind: "editEvent",
                        eventId: event.id,
                        body,
                        ...(event.ixEdit !== undefined ? { ixEdit: event.ixEdit } : {}),
                        ...(ohneMail ? { ohneMail: true } : {}),
                      })
                    }
                    onToggleReaction={(reaction) =>
                      void runDirectAction({
                        kind: "toggleReaction",
                        eventId: event.id,
                        reaction,
                      })
                    }
                    onTogglePin={(pinned) =>
                      void runDirectAction({ kind: "togglePin", eventId: event.id, pinned })
                    }
                    onToggleInternal={(intern) =>
                      void runDirectAction({ kind: "toggleInternal", eventId: event.id, intern })
                    }
                    onConfirmNotification={(snapshot) =>
                      void runDirectAction({
                        kind: "confirmNotification",
                        eventId: event.id,
                        snapshot,
                      })
                    }
                    onRestoreNotification={(snapshot) =>
                      void runDirectAction({
                        kind: "restoreNotification",
                        eventId: event.id,
                        snapshot,
                      })
                    }
                  />
                ),
              )}
            </ol>
          </>
        )}
      </section>

      {editing && operations.includes("edit") && (
        <div className="border-t">
          {mggmView && (
            <div className="flex flex-wrap items-center gap-4 px-4 pt-2 text-xs text-muted-foreground">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <Checkbox
                  checked={commentInternal}
                  onCheckedChange={(checked) => setCommentInternal(checked === true)}
                  disabled={locked}
                />
                <T>Internal</T>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <Checkbox
                  checked={commentNoEmail}
                  onCheckedChange={(checked) => setCommentNoEmail(checked === true)}
                  disabled={locked}
                />
                <T>No email</T>
              </label>
            </div>
          )}
          <IssueCommentForm
            key={JSON.stringify(target)}
            environmentId={environmentId}
            projectId={effectiveProjectId}
            ownerKey={`fogbugz-comment:${environmentId}:${JSON.stringify(target)}`}
            blocked={locked ? gt("Refreshing case…") : null}
            post={async (body) => {
              const result = await submit(editing.latestEventId, {
                kind: "comment",
                body,
                ...(commentInternal ? { intern: true } : {}),
                ...(commentNoEmail ? { ohneMail: true } : {}),
              });
              if (result._tag === "Success") {
                setCommentInternal(false);
                setCommentNoEmail(false);
              }
              return result;
            }}
          />
        </div>
      )}

      {bulkConfirmOpen && caseSnapshot && (
        <Dialog open onOpenChange={setBulkConfirmOpen}>
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>
                <T>Confirm all notifications?</T>
              </DialogTitle>
              <DialogDescription>
                <T>
                  Mark all <Var>{unreadNotifications.length}</Var> unread notifications for case #
                  <Var>{caseId}</Var> as confirmed?
                </T>
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setBulkConfirmOpen(false)}>
                <T>Cancel</T>
              </Button>
              <Button
                disabled={locked}
                onClick={() => {
                  setBulkConfirmOpen(false);
                  void runDirectAction({
                    kind: "confirmNotification",
                    eventId: 0,
                    snapshot: caseSnapshot,
                  });
                }}
              >
                <T>Confirm all</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
