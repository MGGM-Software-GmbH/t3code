import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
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
  PlayIcon,
  SlidersHorizontalIcon,
  TagIcon,
  XIcon,
} from "lucide-react";
import type {
  EnvironmentId,
  ProjectId,
  FogBugzCaseContext,
  FogBugzCaseEvent,
  FogBugzEditTarget,
  FogBugzOption,
  FogBugzOptionsInput,
  FogBugzThreadTarget,
  FogBugzUpdateInput,
} from "@t3tools/contracts";
import { T, Var, useGT } from "gt-react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { RefreshIcon } from "../ui/refresh-icon";
import { Button } from "../ui/button";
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
import { FogBugzCommentComposer, type StagedCaseChangeChip } from "./FogBugzCommentComposer";
import type { SelectedNotifyPerson } from "./FogBugzNotifyPicker";
import { FogBugzXtCasePicker, type SelectedXtCaseOption } from "./FogBugzXtCasePicker";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { useAtomCommand } from "~/state/use-atom-command";

const TIDY_STORAGE_KEY = "t3.fogbugz.tidyCaseEvents";
const TidyPreferenceSchema = Schema.Union([Schema.Boolean, Schema.Literals([0, 1])]);

// Mirrors FogBugz TidyCaseEvents.EventHider: hide empty edit events without attachments or pins.
function isTidyHiddenEvent(event: FogBugzCaseEvent): boolean {
  return (
    event.eventType === 2 &&
    event.text.trim().length === 0 &&
    !(event.attachments && event.attachments.length > 0) &&
    !event.angepinnt
  );
}

interface StagedCaseChanges {
  readonly title?: string | undefined;
  readonly category?: { readonly id: number; readonly name: string } | undefined;
  readonly priority?: { readonly id: number; readonly name: string } | undefined;
  readonly status?:
    | { readonly id: number; readonly name: string; readonly resolved?: boolean | undefined }
    | undefined;
  readonly assignee?: { readonly id: number; readonly name: string } | undefined;
  readonly area?: { readonly id: number; readonly name: string } | undefined;
  readonly milestone?: { readonly id: number; readonly name: string } | undefined;
  readonly xtProject?: { readonly uuid: string | null; readonly name: string } | undefined;
  readonly xtCase?:
    | {
        readonly id: number | null;
        readonly name?: string | undefined;
        readonly xtProjectUuid?: string | undefined;
        readonly xtProjectName?: string | undefined;
      }
    | undefined;
  readonly operation?: "close" | "reopen" | undefined;
  readonly notify?: ReadonlyArray<SelectedNotifyPerson> | undefined;
}

function reconcileStagedChanges(
  staged: StagedCaseChanges,
  context: FogBugzCaseContext | null,
  operations: ReadonlyArray<string>,
): StagedCaseChanges {
  if (!context) return staged;
  const operation =
    staged.operation !== undefined && operations.includes(staged.operation)
      ? staged.operation
      : undefined;
  const isOpen = context.case.open;
  const title =
    isOpen && staged.title !== undefined && staged.title !== context.case.title
      ? staged.title
      : undefined;
  const category =
    isOpen && staged.category !== undefined && staged.category.id !== context.case.categoryId
      ? staged.category
      : undefined;
  const priority =
    isOpen && staged.priority !== undefined && staged.priority.id !== context.case.priorityId
      ? staged.priority
      : undefined;
  const status =
    isOpen &&
    staged.status !== undefined &&
    (staged.status.id !== context.case.editing?.statusId || category !== undefined)
      ? staged.status
      : undefined;
  const assignee =
    isOpen &&
    operations.includes("assign") &&
    staged.assignee !== undefined &&
    staged.assignee.id !== context.case.assignedTo
      ? staged.assignee
      : undefined;
  const area =
    isOpen && staged.area !== undefined && staged.area.id !== context.case.areaId
      ? staged.area
      : undefined;
  const milestone =
    isOpen && staged.milestone !== undefined && staged.milestone.id !== (context.milestoneId ?? 1)
      ? staged.milestone
      : undefined;
  const currentXtFallId = context.xtFallId ?? null;
  const xtCase =
    isOpen && staged.xtCase !== undefined && staged.xtCase.id !== currentXtFallId
      ? staged.xtCase
      : undefined;
  const effectiveXtFallId = xtCase !== undefined ? xtCase.id : currentXtFallId;
  const currentXtProjectId = context.xtProjectId ?? null;
  const xtProjectMatchesCurrent =
    staged.xtProject === undefined
      ? true
      : staged.xtProject.uuid === null
        ? currentXtProjectId === null
        : currentXtProjectId !== null &&
          staged.xtProject.uuid.toLowerCase() === currentXtProjectId.toLowerCase();
  const xtProject =
    effectiveXtFallId === null && staged.xtProject !== undefined && !xtProjectMatchesCurrent
      ? staged.xtProject
      : undefined;
  const canNotifyAction = operations.some(
    (op) =>
      op === "edit" ||
      op === "assign" ||
      op === "resolve" ||
      op === "reactivate" ||
      op === "close" ||
      op === "reopen",
  );
  const notify =
    canNotifyAction && staged.notify && staged.notify.length > 0 ? staged.notify : undefined;
  return {
    title,
    category,
    priority,
    status,
    assignee,
    area,
    milestone,
    xtProject,
    xtCase,
    operation,
    notify,
  };
}

function CaseField({
  environmentId,
  target,
  field,
  latestEventId,
  categoryId,
  refreshCase,
  label,
  current,
  currentValue,
  staged = false,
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
  categoryId?: number | undefined;
  refreshCase: () => void;
  current?: number | undefined;
  currentValue?: string | undefined;
  staged?: boolean;
  allowClear?: boolean;
  clearLabel?: string | undefined;
  disabled: boolean;
  select?: ((option: typeof FogBugzOption.Type) => void) | undefined;
  selectValue?:
    | ((option: { readonly value: string | null; readonly name: string }) => void)
    | undefined;
}) {
  const [open, setOpen] = useState(false);
  const options = useEnvironmentQuery(
    open
      ? fogbugzEnvironment.caseOptions({
          environmentId,
          input: {
            ...target,
            field,
            latestEventId,
            ...(categoryId !== undefined ? { categoryId } : {}),
          },
        })
      : null,
  );
  const choices = options.isPending || options.error ? null : options.data;
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
        disabled={disabled}
        render={<Button size="sm" variant="outline" className="max-w-full" />}
      >
        {staged && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-fogbugz-link" />}
        <span className="truncate">{label}</span>
        <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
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
          <MenuItem onClick={() => selectValue({ value: null, name: "" })}>
            {clearLabel ?? <T>Clear</T>}
          </MenuItem>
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
                if (selectValue !== undefined) {
                  selectValue({ value: option.value ?? null, name: option.name });
                } else {
                  select?.(option);
                }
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
  onOpenCase?: ((caseId: number, projectId?: ProjectId, eventId?: number) => void) | undefined;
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
  onOpenCase?: ((caseId: number, projectId?: ProjectId, eventId?: number) => void) | undefined;
}) {
  const { caseId } = target;
  const gt = useGT();
  const instanceId = useId();
  const canWrite = useAtomValue(fogbugzEnvironment.updateCase.permissionAtom(environmentId));
  const canStartXt = useAtomValue(fogbugzEnvironment.startXtTimer.permissionAtom(environmentId));
  const update = useAtomCommand(fogbugzEnvironment.updateCase, { reportFailure: false });
  const startXt = useAtomCommand(fogbugzEnvironment.startXtTimer, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [startingXt, setStartingXt] = useState(false);
  const [tidyStored, setTidyStored] = useLocalStorage(TIDY_STORAGE_KEY, true, TidyPreferenceSchema);
  const tidyEnabled = tidyStored === true || tidyStored === 1;
  const [revealedEventIds, setRevealedEventIds] = useState<ReadonlySet<number>>(() =>
    initialEventId !== undefined ? new Set([initialEventId]) : new Set(),
  );
  const [error, setError] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [editingHeaderFields, setEditingHeaderFields] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [staged, setStaged] = useState<StagedCaseChanges>({});
  const [commentInternal, setCommentInternal] = useState(false);
  const [commentNoEmail, setCommentNoEmail] = useState(false);
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [highlightedEventId, setHighlightedEventId] = useState<number | null>(
    initialEventId ?? null,
  );
  const sectionRef = useRef<HTMLElement>(null);
  const scrollAnchorRef = useRef<{
    readonly eventId: number | null;
    readonly pinned: boolean;
    readonly offsetTop: number;
    readonly scrollTop: number;
  } | null>(null);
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
  const canSubmitComposer =
    editing !== undefined &&
    (operations.includes("edit") ||
      operations.includes("close") ||
      operations.includes("reopen") ||
      (context?.case.open === true && operations.includes("assign")));
  const locked = busy || detail.isPending || !!detail.error;
  const mggmView = context?.mggmView === true;
  const allowEventReactions = context?.allowEventReactions === true;
  const canChangeLabels = canWrite && context?.canChangeLabels === true;
  const canEditHeaderFields =
    canEdit ||
    canChangeLabels ||
    (context?.case.open === true && editing !== undefined && operations.includes("assign")) ||
    (mggmView && editing !== undefined && operations.includes("edit")) ||
    operations.includes("close") ||
    operations.includes("reopen");
  const showHeaderControls = canEditHeaderFields && editingHeaderFields;
  const canNotify =
    editing !== undefined &&
    operations.some(
      (op) =>
        op === "edit" ||
        op === "assign" ||
        op === "resolve" ||
        op === "reactivate" ||
        op === "close" ||
        op === "reopen",
    );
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
    const hiddenByTidy =
      tidyEnabled &&
      !revealedEventIds.has(eventId) &&
      (context?.events.some((ev) => ev.id === eventId && isTidyHiddenEvent(ev)) ?? false);
    if (hiddenByTidy) {
      setRevealedEventIds((current) => new Set([...current, eventId]));
      window.requestAnimationFrame(() => {
        const el =
          document.getElementById(eventDomId(eventId, pinned)) ??
          document.getElementById(eventDomId(eventId, !pinned));
        el?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- preserves DOM scrollTop anchor across mutation refetches
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    const scroller = sectionRef.current;
    if (!anchor || !scroller || !context) return;
    if (anchor.eventId !== null) {
      const el =
        document.getElementById(
          `${instanceId}-${anchor.pinned ? "pinned" : "event"}-${anchor.eventId}`,
        ) ??
        document.getElementById(
          `${instanceId}-${anchor.pinned ? "event" : "pinned"}-${anchor.eventId}`,
        );
      if (el) {
        const delta = el.getBoundingClientRect().top - anchor.offsetTop;
        if (Math.abs(delta) > 0.5) {
          scroller.scrollTop += delta;
        }
      }
    } else if (Math.abs(scroller.scrollTop - anchor.scrollTop) > 0.5) {
      scroller.scrollTop = anchor.scrollTop;
    }
    if (!busy && !detail.isPending) {
      scrollAnchorRef.current = null;
    }
  }, [busy, context, detail.isPending, instanceId]);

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

  const runDirectAction = async (
    change: typeof FogBugzUpdateInput.Type.change,
    anchor?: { readonly eventId: number; readonly pinned?: boolean },
  ) => {
    const scroller = sectionRef.current;
    if (scroller) {
      const anchorPinned = anchor?.pinned === true;
      const anchorEl = anchor
        ? (document.getElementById(eventDomId(anchor.eventId, anchorPinned)) ??
          document.getElementById(eventDomId(anchor.eventId, !anchorPinned)))
        : null;
      scrollAnchorRef.current = {
        eventId: anchorEl ? anchor!.eventId : null,
        pinned: anchorPinned,
        offsetTop: anchorEl ? anchorEl.getBoundingClientRect().top : 0,
        scrollTop: scroller.scrollTop,
      };
      // Move focus to a stable non-disabled element in this panel before buttons disable/unmount
      // so workspaceFocus recovery never pulls focus and scroll back to the top link.
      const focusTarget = anchorEl ?? scroller;
      if (document.activeElement !== focusTarget) {
        focusTarget.focus({ preventScroll: true });
      }
    }
    const result = await submit(undefined, change);
    if (result._tag === "Failure") {
      const description = formatEnvironmentQueryError(result.cause);
      setError(description);
      if (change.kind === "editEvent") {
        toastManager.add({
          type: "error",
          title: gt("Could not save entry"),
          description,
        });
      }
      return false;
    }
    return true;
  };

  const applyMetadataChange = async (
    change: Extract<typeof FogBugzUpdateInput.Type.change, { kind: "applyMetadata" }>,
  ) => {
    const ok = await changeField(change);
    if (!ok) return;
    setStaged((current) => ({
      ...current,
      ...(change.title !== undefined ? { title: undefined } : {}),
      ...(change.categoryId !== undefined ? { category: undefined, status: undefined } : {}),
      ...(change.areaId !== undefined ? { area: undefined } : {}),
      ...(change.priorityId !== undefined ? { priority: undefined } : {}),
      ...(change.xtProjectUuid !== undefined ? { xtProject: undefined } : {}),
    }));
  };

  const stageTitle = () => {
    const trimmed = titleDraft.trim();
    if (!trimmed || !context) {
      setEditingTitle(false);
      return;
    }
    if (trimmed === context.case.title && staged.title === undefined) {
      setEditingTitle(false);
      return;
    }
    setStaged((current) => ({
      ...current,
      operation: undefined,
      title: trimmed === context.case.title ? undefined : trimmed,
    }));
    setEditingTitle(false);
  };

  const startTitleEdit = () => {
    if (!context) return;
    setTitleDraft(staged.title ?? context.case.title);
    setEditingTitle(true);
  };

  const stageCategory = (option: typeof FogBugzOption.Type) => {
    if (!context) return;
    setStaged((current) => ({
      ...current,
      operation: undefined,
      category:
        option.id === context.case.categoryId ? undefined : { id: option.id, name: option.name },
      status: undefined,
    }));
  };

  const stagePriority = (option: typeof FogBugzOption.Type) => {
    if (!context) return;
    setStaged((current) => ({
      ...current,
      operation: undefined,
      priority:
        option.id === context.case.priorityId ? undefined : { id: option.id, name: option.name },
    }));
  };

  const stageStatus = (option: typeof FogBugzOption.Type) => {
    if (!editing) return;
    setStaged((current) => ({
      ...current,
      operation: undefined,
      status:
        option.id === editing.statusId && current.category === undefined
          ? undefined
          : { id: option.id, name: option.name, resolved: option.resolved },
    }));
  };

  const stageAssignee = (option: typeof FogBugzOption.Type) => {
    if (!context) return;
    setStaged((current) => ({
      ...current,
      operation: undefined,
      assignee:
        option.id === context.case.assignedTo ? undefined : { id: option.id, name: option.name },
    }));
  };

  const stageArea = (option: typeof FogBugzOption.Type) => {
    if (!context) return;
    setStaged((current) => ({
      ...current,
      operation: undefined,
      area: option.id === context.case.areaId ? undefined : { id: option.id, name: option.name },
    }));
  };

  const stageMilestone = (option: typeof FogBugzOption.Type) => {
    if (!context) return;
    setStaged((current) => ({
      ...current,
      operation: undefined,
      milestone:
        option.id === (context.milestoneId ?? 1) ? undefined : { id: option.id, name: option.name },
    }));
  };

  const stageXtProject = (option: { readonly value: string | null; readonly name: string }) => {
    if (!context) return;
    const currentUuid = context.xtProjectId ?? null;
    const matchesCurrent =
      option.value === null
        ? currentUuid === null
        : currentUuid !== null && option.value.toLowerCase() === currentUuid.toLowerCase();
    setStaged((current) => ({
      ...current,
      operation: undefined,
      xtProject: matchesCurrent ? undefined : { uuid: option.value, name: option.name },
    }));
  };

  const stageXtCase = (option: SelectedXtCaseOption | null) => {
    if (!context) return;
    if (option === null) {
      setStaged((current) => ({
        ...current,
        operation: undefined,
        xtCase: context.xtFallId !== undefined ? { id: null } : undefined,
      }));
      return;
    }
    setStaged((current) => ({
      ...current,
      operation: undefined,
      xtProject: undefined,
      xtCase:
        option.id === context.xtFallId
          ? undefined
          : {
              id: option.id,
              name: option.name,
              xtProjectUuid: option.xtProjectUuid,
              xtProjectName: option.xtProjectName,
            },
    }));
  };

  const toggleStagedOperation = (operation: "close" | "reopen") => {
    setStaged((current) => (current.operation === operation ? {} : { operation }));
  };

  const handleToggleTidy = (checked: boolean) => {
    setTidyStored(checked);
  };

  const handleStartXtTimer = async () => {
    if (!context || startingXt) return;
    setStartingXt(true);
    setError(null);
    const result = await startXt({
      environmentId,
      input: { ...target },
    });
    setStartingXt(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt("Could not start XpertTimer"),
        description: formatEnvironmentQueryError(result.cause),
      });
    }
  };

  const allEvents = context?.events ?? [];
  const pinnedEvents = allEvents.filter((ev) => ev.angepinnt).toSorted(comparePinnedEvents);
  const pinnedIds = new Set(pinnedEvents.map((ev) => ev.id));
  const orderedEvents = context?.mostRecentEventFirst
    ? allEvents.toSorted((left, right) => right.id - left.id)
    : allEvents.toSorted((left, right) => left.id - right.id);
  const chronologicalEvents = tidyEnabled
    ? orderedEvents.filter((ev) => !isTidyHiddenEvent(ev) || revealedEventIds.has(ev.id))
    : orderedEvents;

  const notificationEvents = context?.notifications?.events ?? [];
  const notificationByEventId = new Map(
    notificationEvents.map((notice) => [notice.eventId, notice]),
  );
  const unreadNotifications = notificationEvents.filter((notice) => notice.readAt === null);
  const latestUnread = unreadNotifications[0];
  const oldestUnread = unreadNotifications.at(-1);
  const caseSnapshot = context?.notifications?.caseSnapshot;

  const caseLabels = context?.labels ?? context?.case.labels ?? [];
  const openLinkedCase = (nextId: number, eventId?: number) => {
    if (nextId === caseId && eventId !== undefined) {
      scrollToEvent(eventId);
      return;
    }
    onOpenCase?.(nextId, undefined, eventId);
  };
  const activeStaged = reconcileStagedChanges(staged, context, operations);

  const effectiveTitle = activeStaged.title ?? context?.case.title ?? "";
  const effectiveCategoryId = activeStaged.category?.id ?? context?.case.categoryId;
  const effectiveCategoryName = activeStaged.category?.name ?? context?.case.categoryName ?? "";
  const effectivePriorityId = activeStaged.priority?.id ?? context?.case.priorityId;
  const effectivePriorityLabel = activeStaged.priority
    ? activeStaged.priority.name
    : context?.case.priorityId !== undefined
      ? context.case.priority
        ? gt("Prio {id} · {name}", { id: context.case.priorityId, name: context.case.priority })
        : gt("Prio {id}", { id: context.case.priorityId })
      : "";
  const effectiveStatusId = activeStaged.status?.id ?? editing?.statusId;
  const effectiveStatusName = activeStaged.status?.name ?? context?.case.status ?? "";
  const effectiveAssigneeId = activeStaged.assignee?.id ?? context?.case.assignedTo;
  const effectiveAssigneeName = activeStaged.assignee?.name ?? context?.case.assignedToName ?? "";
  const effectiveAreaId = activeStaged.area?.id ?? context?.case.areaId;
  const effectiveAreaName = activeStaged.area?.name ?? context?.bereich ?? "";
  const effectiveMilestoneId = activeStaged.milestone?.id ?? context?.milestoneId ?? 1;
  const effectiveMilestoneName =
    activeStaged.milestone?.name ?? context?.teilprojekt ?? gt("Undecided");
  const effectiveXtFallId =
    activeStaged.xtCase !== undefined ? activeStaged.xtCase.id : (context?.xtFallId ?? null);
  const effectiveXtFallTitle =
    activeStaged.xtCase !== undefined ? activeStaged.xtCase.name : context?.xtFallTitle;
  const effectiveXtProjectId =
    activeStaged.xtProject !== undefined
      ? (activeStaged.xtProject.uuid ?? undefined)
      : context?.xtProjectId;
  const effectiveXtProjectDisplayName =
    effectiveXtFallId !== null
      ? activeStaged.xtCase !== undefined
        ? (activeStaged.xtCase.xtProjectName ?? gt("None"))
        : (context?.effectiveXtProjectName ?? gt("None"))
      : activeStaged.xtProject !== undefined
        ? activeStaged.xtProject.uuid === null
          ? gt("None")
          : activeStaged.xtProject.name
        : (context?.xtProjectName ?? gt("None"));

  const stagedXtWarning =
    activeStaged.xtCase?.id !== undefined &&
    activeStaged.xtCase.id !== null &&
    !activeStaged.xtCase.xtProjectUuid
      ? gt("Linked XT case #{id} has no XT project assigned.", { id: activeStaged.xtCase.id })
      : null;

  const wasResolved = operations.includes("reactivate");
  const internalDisabledReason =
    activeStaged.operation === "close"
      ? gt("Internal comments cannot be combined with closing a case.")
      : activeStaged.status !== undefined &&
          activeStaged.status.resolved !== undefined &&
          activeStaged.status.resolved !== wasResolved
        ? gt("Internal comments cannot be combined with resolving or reactivating a case.")
        : null;

  const stagedChips: StagedCaseChangeChip[] = [];
  if (activeStaged.title !== undefined) {
    stagedChips.push({
      key: "title",
      label: gt("Title: {value}", { value: activeStaged.title }),
      onRemove: () => setStaged((current) => ({ ...current, title: undefined })),
    });
  }
  if (activeStaged.category !== undefined) {
    stagedChips.push({
      key: "category",
      label: gt("Category: {value}", { value: activeStaged.category.name }),
      onRemove: () =>
        setStaged((current) => ({ ...current, category: undefined, status: undefined })),
    });
  }
  if (activeStaged.priority !== undefined) {
    stagedChips.push({
      key: "priority",
      label: gt("Priority: {value}", { value: activeStaged.priority.name }),
      onRemove: () => setStaged((current) => ({ ...current, priority: undefined })),
    });
  }
  if (activeStaged.status !== undefined) {
    stagedChips.push({
      key: "status",
      label: gt("Status: {value}", { value: activeStaged.status.name }),
      onRemove: () => setStaged((current) => ({ ...current, status: undefined })),
    });
  }
  if (activeStaged.assignee !== undefined) {
    stagedChips.push({
      key: "assignee",
      label: gt("Assigned: {value}", { value: activeStaged.assignee.name }),
      onRemove: () => setStaged((current) => ({ ...current, assignee: undefined })),
    });
  }
  if (activeStaged.area !== undefined) {
    stagedChips.push({
      key: "area",
      label: gt("Area: {value}", { value: activeStaged.area.name }),
      onRemove: () => setStaged((current) => ({ ...current, area: undefined })),
    });
  }
  if (activeStaged.milestone !== undefined) {
    stagedChips.push({
      key: "milestone",
      label: gt("Milestone: {value}", { value: activeStaged.milestone.name }),
      onRemove: () => setStaged((current) => ({ ...current, milestone: undefined })),
    });
  }
  if (activeStaged.xtProject !== undefined) {
    stagedChips.push({
      key: "xtProject",
      label:
        activeStaged.xtProject.uuid === null
          ? gt("XT project: {value}", { value: gt("None") })
          : gt("XT project: {value}", { value: activeStaged.xtProject.name }),
      onRemove: () => setStaged((current) => ({ ...current, xtProject: undefined })),
    });
  }
  if (activeStaged.xtCase !== undefined) {
    stagedChips.push({
      key: "xtCase",
      label:
        activeStaged.xtCase.id === null
          ? gt("XT case: {value}", { value: gt("None") })
          : gt("XT case: #{id}", { id: activeStaged.xtCase.id }),
      onRemove: () =>
        setStaged((current) => ({
          ...current,
          xtCase: undefined,
          // Restoring a bound XT case removes any direct XT project staged while unbound.
          ...(context?.xtFallId !== undefined ? { xtProject: undefined } : {}),
        })),
    });
  }
  if (activeStaged.operation === "close") {
    stagedChips.push({
      key: "operation",
      label: gt("Action: Close case"),
      onRemove: () => setStaged((current) => ({ ...current, operation: undefined })),
    });
  } else if (activeStaged.operation === "reopen") {
    stagedChips.push({
      key: "operation",
      label: gt("Action: Reopen case"),
      onRemove: () => setStaged((current) => ({ ...current, operation: undefined })),
    });
  }

  const activeNotify = activeStaged.notify ?? [];
  for (const person of activeNotify) {
    stagedChips.push({
      key: `notify-${person.id}`,
      kind: "notify",
      label: gt("Notify: {name}", { name: person.name }),
      onRemove: () =>
        setStaged((current) => {
          const next = (current.notify ?? []).filter((item) => item.id !== person.id);
          return { ...current, notify: next.length > 0 ? next : undefined };
        }),
    });
  }

  const toggleNotifyPerson = (person: SelectedNotifyPerson) => {
    setStaged((current) => {
      const existing = current.notify ?? [];
      const next = existing.some((item) => item.id === person.id)
        ? existing.filter((item) => item.id !== person.id)
        : [...existing, person];
      return { ...current, notify: next.length > 0 ? next : undefined };
    });
  };

  const handleNoEmailChange = (checked: boolean) => {
    setCommentNoEmail(checked);
    if (checked && (staged.notify?.length ?? 0) > 0) {
      setStaged((current) => ({ ...current, notify: undefined }));
      toastManager.add({
        type: "info",
        title: gt("Additional notifications cleared"),
        description: gt("Email notifications are suppressed for this update."),
      });
    }
  };

  const handleInternalChange = (checked: boolean) => {
    setCommentInternal(checked);
    if (checked && (staged.notify?.length ?? 0) > 0) {
      const currentNotify = staged.notify ?? [];
      const filtered = currentNotify.filter((person) => person.mggmUser !== false);
      if (filtered.length !== currentNotify.length) {
        setStaged((current) => ({
          ...current,
          notify: filtered.length > 0 ? filtered : undefined,
        }));
        toastManager.add({
          type: "info",
          title: gt("External recipients removed"),
          description: gt("Internal entries can only notify internal MGGM users."),
        });
      }
    }
  };

  const xtStartDisabled =
    !canStartXt ||
    !context?.canStartXtTimer ||
    Boolean(context?.xtStartUnavailableReason) ||
    locked ||
    startingXt;
  const xtStartTooltip =
    context?.xtStartUnavailableReason ??
    (!canStartXt
      ? gt("Insufficient permissions to start XpertTimer")
      : !context?.canStartXtTimer
        ? gt("XpertTimer cannot be started for this case right now")
        : gt("Start XpertTimer for this case"));

  const readOnlyXtProjectName =
    context?.xtFallId !== undefined
      ? context.effectiveXtProjectName
      : (context?.effectiveXtProjectName ?? context?.xtProjectName);

  return (
    <>
      <section
        ref={sectionRef}
        tabIndex={-1}
        className="@container min-h-0 flex-1 overflow-y-auto p-4 outline-none"
      >
        <div
          data-slot="fogbugz-header-top"
          className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5"
        >
          {context && (
            <a
              className="min-w-44 basis-44 grow-[999] truncate text-sm text-muted-foreground hover:underline"
              href={context.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {context.case.projectName} #{caseId}
            </a>
          )}
          <div
            data-slot="fogbugz-header-actions"
            className="ml-auto flex min-w-0 max-w-full grow flex-wrap items-center gap-2"
          >
            {context && mggmView && context.showXtStartButton && (
              <SharedTooltipTrigger
                label={xtStartTooltip}
                render={<span className="inline-flex" tabIndex={xtStartDisabled ? 0 : undefined} />}
              >
                <Button
                  variant="outline"
                  size="xs"
                  disabled={xtStartDisabled}
                  onClick={() => void handleStartXtTimer()}
                >
                  <PlayIcon aria-hidden className="size-3" />
                  <T>XT-Start</T>
                </Button>
              </SharedTooltipTrigger>
            )}
            <div
              data-slot="fogbugz-header-right-actions"
              className="ml-auto flex items-center gap-2"
            >
              <SharedTooltipTrigger
                label={gt("Hide empty edit events without comments, attachments, or pins")}
                render={
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground" />
                }
              >
                <Switch
                  size="sm"
                  checked={tidyEnabled}
                  onCheckedChange={handleToggleTidy}
                  aria-label={gt("Tidy", {
                    $context: "FogBugz filter toggle to hide empty metadata-only edits",
                  })}
                />
                <span>
                  <T context="FogBugz filter toggle to hide empty metadata-only edits">Tidy</T>
                </span>
              </SharedTooltipTrigger>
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
          </div>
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
                    maxLength={512}
                    value={titleDraft}
                    onChange={(event) => setTitleDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") stageTitle();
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
                  onClick={stageTitle}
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
                <h2 className="flex min-w-0 flex-1 items-start gap-2 text-base leading-6 font-semibold text-foreground/90">
                  <FogBugzCategoryIcon item={context.case} className="h-6" />
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    {activeStaged.title !== undefined && (
                      <span
                        aria-hidden
                        className="mr-1.5 inline-block size-1.5 rounded-full bg-fogbugz-link align-middle"
                      />
                    )}
                    {effectiveTitle}
                  </span>
                </h2>
                {(canEdit || canEditHeaderFields) && (
                  <div className="flex shrink-0 items-center gap-0.5">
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
                    {canEditHeaderFields && (
                      <SharedTooltipTrigger
                        label={
                          showHeaderControls
                            ? gt("Show compact case details")
                            : gt("Edit case fields")
                        }
                        render={
                          <Button
                            variant={showHeaderControls ? "secondary" : "ghost"}
                            size="icon-xs"
                            aria-label={gt("Edit case fields")}
                            aria-pressed={showHeaderControls}
                            onClick={() => setEditingHeaderFields((current) => !current)}
                          />
                        }
                      >
                        <SlidersHorizontalIcon aria-hidden className="size-3.5" />
                      </SharedTooltipTrigger>
                    )}
                  </div>
                )}
              </div>
            )}

            <FogBugzCaseLabelsBar
              environmentId={environmentId}
              target={target}
              labels={caseLabels}
              canChangeLabels={canChangeLabels && showHeaderControls}
              disabled={locked}
              onAddLabel={(labelId) => void runDirectAction({ kind: "addLabel", labelId })}
              onRemoveLabel={(labelId) => void runDirectAction({ kind: "removeLabel", labelId })}
            />

            {showHeaderControls ? (
              <div
                data-slot="fogbugz-header-metadata"
                data-mode="edit"
                className="mt-2 flex flex-wrap items-center gap-1.5 rounded-sm border border-border/70 bg-muted/20 p-2.5 text-xs text-muted-foreground"
              >
                {canEdit ? (
                  <CaseField
                    environmentId={environmentId}
                    target={target}
                    field="category"
                    latestEventId={editing.latestEventId}
                    refreshCase={refreshCase}
                    label={effectiveCategoryName}
                    current={effectiveCategoryId}
                    staged={activeStaged.category !== undefined}
                    disabled={locked}
                    select={stageCategory}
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
                      label={effectivePriorityLabel}
                      current={effectivePriorityId}
                      staged={activeStaged.priority !== undefined}
                      disabled={locked}
                      select={stagePriority}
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
                    categoryId={activeStaged.category?.id}
                    refreshCase={refreshCase}
                    label={effectiveStatusName}
                    current={
                      activeStaged.category !== undefined
                        ? activeStaged.status?.id
                        : effectiveStatusId
                    }
                    staged={activeStaged.status !== undefined}
                    disabled={locked}
                    select={stageStatus}
                  />
                ) : (
                  <span className="text-foreground/85">{context.case.status}</span>
                )}

                {!context.case.open && (
                  <span className="font-medium text-foreground/85">
                    <T>Closed</T>
                  </span>
                )}

                {context.case.open && editing && operations.includes("assign") ? (
                  <CaseField
                    environmentId={environmentId}
                    target={target}
                    field="assignee"
                    latestEventId={editing.latestEventId}
                    refreshCase={refreshCase}
                    label={gt("Assigned to {name}", { name: effectiveAssigneeName })}
                    current={effectiveAssigneeId}
                    staged={activeStaged.assignee !== undefined}
                    disabled={locked}
                    select={stageAssignee}
                  />
                ) : (
                  <span>
                    <T>Assigned to</T> · {context.case.assignedToName}
                  </span>
                )}

                {context.bereich &&
                  (canEdit ? (
                    <CaseField
                      environmentId={environmentId}
                      target={target}
                      field="area"
                      latestEventId={editing.latestEventId}
                      refreshCase={refreshCase}
                      label={gt("Area: {area}", { area: effectiveAreaName })}
                      current={effectiveAreaId}
                      staged={activeStaged.area !== undefined}
                      disabled={locked}
                      select={stageArea}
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
                        milestone: effectiveMilestoneName,
                      })}
                      current={effectiveMilestoneId}
                      staged={activeStaged.milestone !== undefined}
                      disabled={locked}
                      select={stageMilestone}
                    />
                  ) : context.teilprojekt ? (
                    <span>{gt("Milestone: {milestone}", { milestone: context.teilprojekt })}</span>
                  ) : null)}

                {mggmView &&
                  (canEdit || (editing !== undefined && operations.includes("edit")) ? (
                    effectiveXtFallId !== null ? (
                      <SharedTooltipTrigger
                        label={gt("Controlled by linked XT case #{id}", {
                          id: effectiveXtFallId,
                        })}
                        render={<span className="inline-flex max-w-full" tabIndex={0} />}
                      >
                        <Button size="sm" variant="outline" disabled className="max-w-full">
                          <span className="truncate">
                            {gt("XT: {project}", {
                              project: effectiveXtProjectDisplayName,
                            })}
                          </span>
                        </Button>
                      </SharedTooltipTrigger>
                    ) : (
                      <CaseField
                        environmentId={environmentId}
                        target={target}
                        field="xtProject"
                        latestEventId={editing!.latestEventId}
                        refreshCase={refreshCase}
                        label={gt("XT: {project}", {
                          project: effectiveXtProjectDisplayName,
                        })}
                        currentValue={effectiveXtProjectId}
                        staged={activeStaged.xtProject !== undefined}
                        allowClear
                        clearLabel={gt("Remove XT project")}
                        disabled={locked}
                        selectValue={stageXtProject}
                      />
                    )
                  ) : readOnlyXtProjectName ? (
                    <span>
                      {gt("XT: {project}", {
                        project: readOnlyXtProjectName,
                      })}
                    </span>
                  ) : null)}

                {mggmView &&
                  (canEdit ? (
                    <FogBugzXtCasePicker
                      environmentId={environmentId}
                      target={target}
                      latestEventId={editing.latestEventId}
                      currentId={effectiveXtFallId}
                      currentTitle={effectiveXtFallTitle}
                      staged={activeStaged.xtCase !== undefined}
                      disabled={locked}
                      refreshCase={refreshCase}
                      onSelect={stageXtCase}
                    />
                  ) : context.xtFallId ? (
                    <span>
                      {gt("XT case:")}{" "}
                      {onOpenCase ? (
                        <SharedTooltipTrigger
                          label={
                            context.xtFallTitle
                              ? gt("Open XT case #{id}: {title}", {
                                  id: context.xtFallId,
                                  title: context.xtFallTitle,
                                })
                              : gt("Open XT case #{id}", { id: context.xtFallId })
                          }
                          render={
                            <button
                              type="button"
                              onClick={() => openLinkedCase(context.xtFallId!)}
                              className="cursor-pointer font-mono text-foreground/90 hover:underline"
                            />
                          }
                        >
                          #{context.xtFallId}
                        </SharedTooltipTrigger>
                      ) : (
                        <span className="font-mono">#{context.xtFallId}</span>
                      )}
                    </span>
                  ) : null)}

                {mggmView && canEdit && effectiveXtFallId !== null && onOpenCase && (
                  <SharedTooltipTrigger
                    label={
                      effectiveXtFallTitle
                        ? gt("Open XT case #{id}: {title}", {
                            id: effectiveXtFallId,
                            title: effectiveXtFallTitle,
                          })
                        : gt("Open XT case #{id}", { id: effectiveXtFallId })
                    }
                    render={
                      <button
                        type="button"
                        onClick={() => openLinkedCase(effectiveXtFallId)}
                        className="cursor-pointer font-mono text-fogbugz-link hover:underline"
                      />
                    }
                  >
                    #{effectiveXtFallId}
                  </SharedTooltipTrigger>
                )}

                {operations.includes("close") && (
                  <Button
                    variant={activeStaged.operation === "close" ? "secondary" : "outline"}
                    size="sm"
                    disabled={locked}
                    onClick={() => toggleStagedOperation("close")}
                  >
                    {activeStaged.operation === "close" && (
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 rounded-full bg-fogbugz-link"
                      />
                    )}
                    <T>Close case</T>
                  </Button>
                )}
                {operations.includes("reopen") && (
                  <Button
                    variant={activeStaged.operation === "reopen" ? "secondary" : "outline"}
                    size="sm"
                    disabled={locked}
                    onClick={() => toggleStagedOperation("reopen")}
                  >
                    {activeStaged.operation === "reopen" && (
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 rounded-full bg-fogbugz-link"
                      />
                    )}
                    <T>Reopen case</T>
                  </Button>
                )}

                {context.intern && (
                  <span className="inline-flex h-5.5 items-center gap-1 rounded-sm bg-fogbugz-event-internal-header px-1.5 leading-none font-semibold text-foreground/90">
                    <LockIcon aria-hidden className="size-3" />
                    <span className="[text-box:trim-both_cap_alphabetic]">
                      {gt("Internal case")}
                    </span>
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
            ) : (
              <div
                data-slot="fogbugz-header-metadata"
                data-mode="readonly"
                className="mt-2 rounded-sm border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs"
              >
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-4 text-muted-foreground">
                  <span className="inline-flex items-center gap-1 text-foreground/90">
                    {activeStaged.category !== undefined && (
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 rounded-full bg-fogbugz-link"
                      />
                    )}
                    {effectiveCategoryName}
                  </span>
                  {context.case.priorityId !== undefined && (
                    <>
                      <span aria-hidden>·</span>
                      <span className="inline-flex items-center gap-1">
                        {activeStaged.priority !== undefined && (
                          <span
                            aria-hidden
                            className="size-1.5 shrink-0 rounded-full bg-fogbugz-link"
                          />
                        )}
                        {effectivePriorityLabel}
                      </span>
                    </>
                  )}
                  <span aria-hidden>·</span>
                  <span className="inline-flex items-center gap-1 font-medium text-foreground/90">
                    {activeStaged.status !== undefined && (
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 rounded-full bg-fogbugz-link"
                      />
                    )}
                    {effectiveStatusName}
                  </span>
                  {!context.case.open && (
                    <>
                      <span aria-hidden>·</span>
                      <span className="font-medium text-foreground/85">
                        <T>Closed</T>
                      </span>
                    </>
                  )}
                  {activeStaged.operation === "close" && (
                    <span className="inline-flex items-center gap-1 font-medium text-fogbugz-link">
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 rounded-full bg-fogbugz-link"
                      />
                      <T>Close case</T>
                    </span>
                  )}
                  {activeStaged.operation === "reopen" && (
                    <span className="inline-flex items-center gap-1 font-medium text-fogbugz-link">
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 rounded-full bg-fogbugz-link"
                      />
                      <T>Reopen case</T>
                    </span>
                  )}
                  {context.intern && (
                    <span className="inline-flex h-4.5 items-center gap-1 rounded-sm bg-fogbugz-event-internal-header px-1.5 leading-none font-semibold text-foreground/90">
                      <LockIcon aria-hidden className="size-3" />
                      <span className="[text-box:trim-both_cap_alphabetic]">
                        {gt("Internal case")}
                      </span>
                    </span>
                  )}
                </div>

                <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-px leading-4 @lg:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)] @lg:gap-x-4">
                  <dt className="whitespace-nowrap text-muted-foreground">
                    <T>Assigned</T>
                  </dt>
                  <dd className="flex min-w-0 items-center gap-1 text-foreground/90">
                    {activeStaged.assignee !== undefined && (
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 rounded-full bg-fogbugz-link"
                      />
                    )}
                    <span className="truncate">{effectiveAssigneeName}</span>
                  </dd>
                  {(context.bereich || activeStaged.area !== undefined) && (
                    <>
                      <dt className="whitespace-nowrap text-muted-foreground">
                        <T>Area</T>
                      </dt>
                      <dd className="flex min-w-0 items-center gap-1 text-foreground/90">
                        {activeStaged.area !== undefined && (
                          <span
                            aria-hidden
                            className="size-1.5 shrink-0 rounded-full bg-fogbugz-link"
                          />
                        )}
                        <span className="truncate">{effectiveAreaName}</span>
                      </dd>
                    </>
                  )}
                  {(context.teilprojekt || activeStaged.milestone !== undefined) && (
                    <>
                      <dt className="whitespace-nowrap text-muted-foreground">
                        <T>Milestone</T>
                      </dt>
                      <dd className="flex min-w-0 items-center gap-1 text-foreground/90">
                        {activeStaged.milestone !== undefined && (
                          <span
                            aria-hidden
                            className="size-1.5 shrink-0 rounded-full bg-fogbugz-link"
                          />
                        )}
                        <span className="truncate">{effectiveMilestoneName}</span>
                      </dd>
                    </>
                  )}
                  {mggmView &&
                    (readOnlyXtProjectName ||
                      activeStaged.xtProject !== undefined ||
                      activeStaged.xtCase !== undefined ||
                      effectiveXtFallId !== null) && (
                      <>
                        <dt className="whitespace-nowrap text-muted-foreground">XT</dt>
                        <dd className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-foreground/90">
                          {(activeStaged.xtProject !== undefined ||
                            activeStaged.xtCase !== undefined) && (
                            <span
                              aria-hidden
                              className="size-1.5 shrink-0 rounded-full bg-fogbugz-link"
                            />
                          )}
                          <span className="wrap-anywhere">
                            {canEdit || (editing !== undefined && operations.includes("edit"))
                              ? effectiveXtProjectDisplayName
                              : (readOnlyXtProjectName ?? gt("None"))}
                          </span>
                          {effectiveXtFallId !== null &&
                            (onOpenCase ? (
                              <SharedTooltipTrigger
                                label={
                                  effectiveXtFallTitle
                                    ? gt("Open XT case #{id}: {title}", {
                                        id: effectiveXtFallId,
                                        title: effectiveXtFallTitle,
                                      })
                                    : gt("Open XT case #{id}", { id: effectiveXtFallId })
                                }
                                render={
                                  <button
                                    type="button"
                                    onClick={() => openLinkedCase(effectiveXtFallId)}
                                    className="cursor-pointer font-mono text-fogbugz-link hover:underline"
                                  />
                                }
                              >
                                #{effectiveXtFallId}
                              </SharedTooltipTrigger>
                            ) : (
                              <span className="font-mono">#{effectiveXtFallId}</span>
                            ))}
                        </dd>
                      </>
                    )}
                  {context.dueAt && (
                    <>
                      <dt className="whitespace-nowrap text-muted-foreground">
                        <T>Due</T>
                      </dt>
                      <dd className="flex min-w-0 items-center gap-1 text-foreground/90">
                        <CalendarIcon
                          aria-hidden
                          className="size-3 shrink-0 text-muted-foreground"
                        />
                        <span className="truncate">
                          {formatGermanTimestamp(context.dueAt, { includeWeekday: false })}
                        </span>
                      </dd>
                    </>
                  )}
                  {context.correspondent && (
                    <>
                      <dt className="whitespace-nowrap text-muted-foreground">
                        <T>Correspondent</T>
                      </dt>
                      <dd className="flex min-w-0 items-center gap-1 text-foreground/90">
                        <MailIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                        <span className="truncate">{context.correspondent}</span>
                      </dd>
                    </>
                  )}
                  {context.version && (
                    <>
                      <dt className="whitespace-nowrap text-muted-foreground">
                        {context.custom1Name ?? <T>Version</T>}
                      </dt>
                      <dd className="min-w-0 truncate text-foreground/90">{context.version}</dd>
                    </>
                  )}
                  {context.computer && (
                    <>
                      <dt className="whitespace-nowrap text-muted-foreground">
                        {context.custom2Name ?? <T>Computer</T>}
                      </dt>
                      <dd className="min-w-0 truncate text-foreground/90">{context.computer}</dd>
                    </>
                  )}
                  {context.tags && context.tags.length > 0 && (
                    <>
                      <dt className="whitespace-nowrap text-muted-foreground">
                        <T>Tags</T>
                      </dt>
                      <dd className="flex min-w-0 items-center gap-1 text-foreground/90">
                        <TagIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                        <span className="wrap-anywhere">{context.tags.join(", ")}</span>
                      </dd>
                    </>
                  )}
                </dl>
              </div>
            )}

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
              stagedXtWarning={stagedXtWarning}
              onApplyMetadata={(change) => void applyMetadataChange(change)}
            />

            <FogBugzCaseHierarchy
              baseUrl={target.baseUrl}
              parent={context.parent}
              subcases={context.subcases}
              related={context.related}
              duplicates={context.duplicates}
              duplicateOf={context.duplicateOf}
              onOpenCase={onOpenCase ? (nextId) => openLinkedCase(nextId) : undefined}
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
                      environmentId={environmentId}
                      variant="pinned"
                      highlighted={highlightedEventId === event.id}
                      canWrite={canWrite}
                      mggmView={mggmView}
                      allowEventReactions={allowEventReactions}
                      notification={notificationByEventId.get(event.id)}
                      disabled={locked}
                      onOpenCase={openLinkedCase}
                      onEditEvent={(body, ohneMail) =>
                        runDirectAction(
                          {
                            kind: "editEvent",
                            eventId: event.id,
                            body,
                            ...(event.ixEdit !== undefined ? { ixEdit: event.ixEdit } : {}),
                            ...(ohneMail ? { ohneMail: true } : {}),
                          },
                          { eventId: event.id, pinned: true },
                        )
                      }
                      onToggleReaction={(reaction) =>
                        void runDirectAction(
                          {
                            kind: "toggleReaction",
                            eventId: event.id,
                            reaction,
                          },
                          { eventId: event.id, pinned: true },
                        )
                      }
                      onTogglePin={(pinned) =>
                        void runDirectAction(
                          { kind: "togglePin", eventId: event.id, pinned },
                          { eventId: event.id, pinned: true },
                        )
                      }
                      onToggleInternal={(intern) =>
                        void runDirectAction(
                          { kind: "toggleInternal", eventId: event.id, intern },
                          { eventId: event.id, pinned: true },
                        )
                      }
                      onConfirmNotification={(snapshot) =>
                        void runDirectAction(
                          {
                            kind: "confirmNotification",
                            eventId: event.id,
                            snapshot,
                          },
                          { eventId: event.id, pinned: true },
                        )
                      }
                      onRestoreNotification={(snapshot) =>
                        void runDirectAction(
                          {
                            kind: "restoreNotification",
                            eventId: event.id,
                            snapshot,
                          },
                          { eventId: event.id, pinned: true },
                        )
                      }
                    />
                  ))}
                </ol>
              </div>
            )}

            {chronologicalEvents.length === 0 && orderedEvents.length > 0 && tidyEnabled ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-sm border border-dashed border-border/75 bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
                <span>
                  <T>Empty metadata edits are hidden by Tidy.</T>
                </span>
                <Button size="xs" variant="ghost" onClick={() => handleToggleTidy(false)}>
                  <T>Show all</T>
                </Button>
              </div>
            ) : (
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
                      environmentId={environmentId}
                      highlighted={highlightedEventId === event.id}
                      canWrite={canWrite}
                      mggmView={mggmView}
                      allowEventReactions={allowEventReactions}
                      notification={notificationByEventId.get(event.id)}
                      disabled={locked}
                      onOpenCase={openLinkedCase}
                      onEditEvent={(body, ohneMail) =>
                        runDirectAction(
                          {
                            kind: "editEvent",
                            eventId: event.id,
                            body,
                            ...(event.ixEdit !== undefined ? { ixEdit: event.ixEdit } : {}),
                            ...(ohneMail ? { ohneMail: true } : {}),
                          },
                          { eventId: event.id, pinned: false },
                        )
                      }
                      onToggleReaction={(reaction) =>
                        void runDirectAction(
                          {
                            kind: "toggleReaction",
                            eventId: event.id,
                            reaction,
                          },
                          { eventId: event.id, pinned: false },
                        )
                      }
                      onTogglePin={(pinned) =>
                        void runDirectAction(
                          { kind: "togglePin", eventId: event.id, pinned },
                          { eventId: event.id, pinned: false },
                        )
                      }
                      onToggleInternal={(intern) =>
                        void runDirectAction(
                          { kind: "toggleInternal", eventId: event.id, intern },
                          { eventId: event.id, pinned: false },
                        )
                      }
                      onConfirmNotification={(snapshot) =>
                        void runDirectAction(
                          {
                            kind: "confirmNotification",
                            eventId: event.id,
                            snapshot,
                          },
                          { eventId: event.id, pinned: false },
                        )
                      }
                      onRestoreNotification={(snapshot) =>
                        void runDirectAction(
                          {
                            kind: "restoreNotification",
                            eventId: event.id,
                            snapshot,
                          },
                          { eventId: event.id, pinned: false },
                        )
                      }
                    />
                  ),
                )}
              </ol>
            )}
          </>
        )}
      </section>

      {canSubmitComposer && (
        <div className="border-t">
          <FogBugzCommentComposer
            key={JSON.stringify(target)}
            environmentId={environmentId}
            projectId={effectiveProjectId}
            target={target}
            latestEventId={editing.latestEventId}
            baseUrl={target.baseUrl}
            ownerKey={`fogbugz-comment:${environmentId}:${JSON.stringify(target)}`}
            blocked={locked ? gt("Refreshing case…") : null}
            mggmView={mggmView}
            canComment={operations.includes("edit") || activeStaged.operation !== undefined}
            canNotify={canNotify}
            notifyRecipients={activeNotify}
            onToggleNotify={toggleNotifyPerson}
            stagedChips={stagedChips}
            internalChecked={commentInternal}
            internalDisabledReason={internalDisabledReason}
            onInternalChange={handleInternalChange}
            noEmailChecked={commentNoEmail}
            onNoEmailChange={handleNoEmailChange}
            post={async ({ body, attachments }) => {
              const effectiveInternal = commentInternal && internalDisabledReason === null;
              const notifyPersonIds =
                !commentNoEmail && activeNotify.length > 0
                  ? activeNotify.map((person) => person.id)
                  : [];
              const result = await submit(editing.latestEventId, {
                kind: "submitChanges",
                ...(body.trim().length > 0 ? { body } : {}),
                ...(effectiveInternal ? { intern: true } : {}),
                ...(commentNoEmail ? { ohneMail: true } : {}),
                ...(notifyPersonIds.length > 0 ? { notifyPersonIds } : {}),
                ...(attachments.length > 0 ? { attachments } : {}),
                ...(activeStaged.title !== undefined ? { title: activeStaged.title } : {}),
                ...(activeStaged.category !== undefined
                  ? { categoryId: activeStaged.category.id }
                  : {}),
                ...(activeStaged.priority !== undefined
                  ? { priorityId: activeStaged.priority.id }
                  : {}),
                ...(activeStaged.status !== undefined ? { statusId: activeStaged.status.id } : {}),
                ...(activeStaged.assignee !== undefined
                  ? { personId: activeStaged.assignee.id }
                  : {}),
                ...(activeStaged.area !== undefined ? { areaId: activeStaged.area.id } : {}),
                ...(activeStaged.milestone !== undefined
                  ? { milestoneId: activeStaged.milestone.id }
                  : {}),
                ...(activeStaged.xtProject !== undefined
                  ? { xtProjectUuid: activeStaged.xtProject.uuid }
                  : {}),
                ...(activeStaged.xtCase !== undefined ? { xtFallId: activeStaged.xtCase.id } : {}),
                ...(activeStaged.operation !== undefined
                  ? { operation: activeStaged.operation }
                  : {}),
              });
              if (result._tag === "Success") {
                setStaged({});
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
          <DialogPopup
            finalFocus={() => {
              sectionRef.current?.focus({ preventScroll: true });
              return false;
            }}
          >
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
