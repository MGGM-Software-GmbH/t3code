import { type FogBugzCase } from "@t3tools/contracts/fogbugz";
import type { ReactNode } from "react";
import { T, Var } from "gt-react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";

export function FogBugzThreadMetadata({
  item,
  trailing,
  className,
}: {
  item: FogBugzCase;
  trailing?: ReactNode | undefined;
  className?: string | undefined;
}) {
  const statusLabel = item.status.replace(/^\d+\s*[.:-]?\s*/, "");
  return (
    <div
      data-testid="fogbugz-thread-metadata"
      className={cn(
        "mt-1 flex h-5 min-w-0 items-center gap-1.5 text-xs text-secondary-label",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
        {item.projectName ? (
          <span className="min-w-0 shrink truncate">{item.projectName}</span>
        ) : null}
        {item.projectName && (item.priorityId !== undefined || statusLabel) ? (
          <span aria-hidden className="shrink-0 opacity-50">
            ·
          </span>
        ) : null}
        {item.priorityId !== undefined ? (
          <span className="shrink-0 tabular-nums">
            <T>
              Prio <Var>{item.priorityId}</Var>
            </T>
          </span>
        ) : null}
        {statusLabel ? (
          <span className="inline-flex min-w-0 shrink-[0.25] items-center">
            <Badge variant="secondary" size="sm" className="min-w-0 max-w-full">
              <span className="truncate">{statusLabel}</span>
            </Badge>
          </span>
        ) : null}
      </div>
      {trailing ? <div className="flex shrink-0 items-center gap-1.5">{trailing}</div> : null}
    </div>
  );
}
