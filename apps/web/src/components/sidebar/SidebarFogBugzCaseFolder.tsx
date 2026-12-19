import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { msg, T, useMessages, Var } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useUiStateStore } from "../../uiStateStore";
import { FogBugzCategoryIcon } from "../fogbugz/FogBugzCategoryIcon";
import {
  animateSidebarLayoutChanges,
  resolveSidebarFolderDot,
  resolveThreadLastVisitedAt,
  sidebarMarkerId,
} from "../Sidebar.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { RelativeTimeLabel, SIDEBAR_SORTABLE_DRAG_DISABLED } from "./SidebarThreadRow";
import type { FogBugzFallOrdnerOutline } from "./fogbugzCaseFolders";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg({ context: "project folder status, read after its name" })`, needs you`,
  failed: msg({ context: "project folder status, read after its name" })`, failed`,
  unread: msg({ context: "project folder status, read after its name" })`, done`,
  working: msg({ context: "project folder status, read after its name" })`, working`,
} as const;

function navigationParentForScope(scope: string): string | undefined {
  if (scope === "active" || scope === "pinned") return undefined;
  if (scope.startsWith("idle-project:")) return scope;
  return `shelf:${scope}`;
}

export function SidebarFogBugzCaseFolder(props: {
  readonly outline: FogBugzFallOrdnerOutline;
  readonly onToggle: () => void;
}) {
  const m = useMessages();
  const { outline } = props;
  const { fall, active, collapsed, members, id, scope } = outline;
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const dot = collapsed
    ? resolveSidebarFolderDot(
        members.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
            ],
          ),
        })),
      )
    : null;
  const { setNodeRef, transform, transition } = useSortable({
    id: sidebarMarkerId(`fogbugz-case:${id}`),
    disabled: SIDEBAR_SORTABLE_DRAG_DISABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  const cleanedStatus = fall.status.replace(/^\d+\s*[.:-]?\s*/, "");
  const tooltip = (
    <div className="flex max-w-72 flex-col gap-0.5 text-xs">
      <div className="font-medium break-words">
        #{fall.id} {fall.title}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground">
        {fall.projectName ? <span>{fall.projectName}</span> : null}
        {fall.priorityId !== undefined ? (
          <span>
            <T>
              Prio <Var>{fall.priorityId}</Var>
            </T>
          </span>
        ) : null}
        {cleanedStatus ? <span>{cleanedStatus}</span> : null}
        <RelativeTimeLabel timestamp={outline.latestActivityAt} />
      </div>
    </div>
  );
  return (
    <li
      ref={setNodeRef}
      data-thread-selection-safe
      className="group/fogbugz-case-folder relative flex h-9 shrink-0 list-none items-center pt-1"
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
        visibility: transform?.scaleY === 0 ? "hidden" : undefined,
      }}
    >
      <SharedTooltipTrigger
        side="right"
        label={tooltip}
        render={
          <button
            type="button"
            data-sidebar-row={id}
            data-sidebar-parent={navigationParentForScope(scope)}
            data-testid="sidebar-fogbugz-case-folder"
            data-fogbugz-case-id={fall.id}
            aria-expanded={!collapsed}
            onClick={props.onToggle}
            className={cn(
              "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md ps-1.5 pe-2.5 text-left text-sm font-medium outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              active
                ? "text-sidebar-foreground"
                : "text-sidebar-foreground/75 hover:text-sidebar-foreground",
            )}
          />
        }
      >
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-icon-muted transition-transform",
            collapsed && "-rotate-90",
          )}
        />
        <FogBugzCategoryIcon item={fall} />
        <span className="shrink-0 text-xs font-normal tabular-nums text-secondary-label">
          #{fall.id}
        </span>
        <span className="min-w-0 flex-1 truncate" dir={textDirection(fall.title)}>
          {fall.title}
        </span>
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        <span className="min-w-3 shrink-0 text-center text-xs font-normal text-secondary-label tabular-nums">
          {members.length}
          {outline.partial ? "+" : null}
        </span>
      </SharedTooltipTrigger>
    </li>
  );
}
