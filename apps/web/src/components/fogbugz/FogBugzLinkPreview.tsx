import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FogBugzCaseContext, type FogBugzConnection } from "@t3tools/contracts/fogbugz";
import type { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";

import { T, Var } from "gt-react";
import { BellIcon } from "lucide-react";
import { useRef, useState, type ComponentPropsWithoutRef, type ReactElement } from "react";

import { fogbugzEnvironment } from "~/state/fogbugz";
import { useEnvironmentQuery } from "~/state/query";

import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../ui/preview-card";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { FogBugzCategoryIcon } from "./FogBugzCategoryIcon";
import { FogBugzLabelPill } from "./FogBugzLabelPill";

export interface FogBugzLinkPreviewTarget {
  readonly environmentId: EnvironmentId;
  readonly caseId: number;
  readonly connection: FogBugzConnection;
}

export function FogBugzLinkPreview({
  link,
  originalUrl,
  target,
}: {
  link: ReactElement<ComponentPropsWithoutRef<"a">>;
  originalUrl: string;
  target: FogBugzLinkPreviewTarget;
}) {
  const [open, setOpen] = useState(false);
  const previewActionsRef = useRef<PreviewCardPrimitive.Root.Actions | null>(null);
  const detailQuery = useEnvironmentQuery(
    open
      ? fogbugzEnvironment.issueDetail({
          environmentId: target.environmentId,
          input: {
            caseId: target.caseId,
            connectionId: target.connection.id,
            baseUrl: target.connection.baseUrl,
            personId: target.connection.personId,
          },
        })
      : null,
  );
  const detail = detailQuery.data;
  const showUrlTooltip = open && detailQuery.error !== null && detail === null;

  return (
    <PreviewCard open={open} onOpenChange={setOpen} actionsRef={previewActionsRef}>
      <Tooltip
        open={showUrlTooltip}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && detail === null) previewActionsRef.current?.close();
        }}
      >
        <PreviewCardTrigger
          render={<TooltipTrigger render={link} />}
          delay={350}
          closeDelay={120}
        />
        <TooltipPopup side="top">{originalUrl}</TooltipPopup>
      </Tooltip>
      {detail === null ? null : (
        <PreviewCardPopup align="center" className="w-84 max-w-[calc(100vw-2rem)]">
          <div className="p-3">
            <FogBugzPreviewCardBody detail={detail} />
          </div>
        </PreviewCardPopup>
      )}
    </PreviewCard>
  );
}

function FogBugzPreviewCardBody({ detail }: { detail: FogBugzCaseContext }) {
  const item = detail.case;
  const labels = detail.labels ?? item.labels ?? [];
  const visibleLabels = labels.slice(0, 4);
  const extraLabels = labels.length - visibleLabels.length;
  const unreadCount =
    detail.notifications?.events.filter((notice) => notice.readAt === null).length ??
    detail.benachrichtigung?.anzahl ??
    0;

  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
        <span className="min-w-0 truncate">{item.projectName}</span>
        <span className="shrink-0 font-mono">#{item.id}</span>
        <span aria-hidden>·</span>
        <span className="shrink-0">{item.status}</span>
        {!item.open && (
          <>
            <span aria-hidden>·</span>
            <span className="shrink-0">
              <T>Closed</T>
            </span>
          </>
        )}
      </div>
      <p className="mt-1 flex items-start gap-1.5 text-sm font-medium leading-snug text-foreground text-pretty">
        <span className="mt-0.5 shrink-0">
          <FogBugzCategoryIcon item={item} />
        </span>
        <span className="min-w-0">{item.title}</span>
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {item.priorityId !== undefined && (
          <span>
            <T>
              Prio <Var>{item.priorityId}</Var>
            </T>
            {item.priority ? ` · ${item.priority}` : ""}
          </span>
        )}
        {item.assignedToName && (
          <>
            <span aria-hidden>·</span>
            <span className="min-w-0 truncate">{item.assignedToName}</span>
          </>
        )}
        {unreadCount > 0 && (
          <>
            <span aria-hidden>·</span>
            <span className="inline-flex items-center gap-1 text-warning">
              <BellIcon aria-hidden className="size-3" />
              {unreadCount}
            </span>
          </>
        )}
      </div>
      {visibleLabels.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {visibleLabels.map((label) => (
            <FogBugzLabelPill key={label.id ?? label.name} label={label} size="xs" />
          ))}
          {extraLabels > 0 && (
            <span className="text-2xs text-muted-foreground">+{extraLabels}</span>
          )}
        </div>
      )}
    </div>
  );
}
