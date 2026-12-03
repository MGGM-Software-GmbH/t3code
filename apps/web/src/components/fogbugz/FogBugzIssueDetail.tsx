import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { RefreshIcon } from "../ui/refresh-icon";
import { Button } from "../ui/button";
import { useEnvironmentQuery } from "~/state/query";
import { fogbugzEnvironment } from "~/state/fogbugz";
import { formatGermanTimestamp } from "~/timestampFormat";
import { FogBugzCategoryIcon } from "./FogBugzCategoryIcon";
import { FogBugzThreadMetadata } from "./FogBugzThreadMetadata";

export function FogBugzIssueDetail({
  environmentId,
  projectId,
  caseId,
  host,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  caseId: number;
  host: string | undefined;
}) {
  const gt = useGT();
  const status = useEnvironmentQuery(fogbugzEnvironment.status({ environmentId, input: {} }));
  const connection = status.data?.connection;
  const accessible =
    connection?.authenticated &&
    host === `fogbugz:${connection.baseUrl}` &&
    status.data?.projects.some((link) => link.projectId === projectId) &&
    Number.isSafeInteger(caseId) &&
    caseId > 0;
  const detail = useEnvironmentQuery(
    accessible
      ? fogbugzEnvironment.issueDetail({
          environmentId,
          input: { projectId, caseId, connectionId: connection.id, personId: connection.personId },
        })
      : null,
  );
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
  if (!accessible)
    return (
      <p className="p-4 text-sm">
        <T>This case is unavailable for the current FogBugz account or project.</T>
      </p>
    );
  const context = detail.data;
  return (
    <section className="min-h-0 flex-1 overflow-y-auto p-4">
      <div className="flex items-center justify-between gap-2">
        {context && (
          <a
            className="text-sm text-muted-foreground hover:underline"
            href={context.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {context.case.projectName} #{caseId}
          </a>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt("Refresh case")}
          onClick={detail.refresh}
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
          <h2 className="mt-2 flex items-start gap-2 text-base font-semibold">
            <FogBugzCategoryIcon item={context.case} />
            {context.case.title}
          </h2>
          <FogBugzThreadMetadata item={context.case} />
          <p className="mt-2 text-sm text-muted-foreground">
            <T>Assigned to</T> · {context.case.assignedToName}
          </p>
          <ol className="mt-4 divide-y divide-border border-y">
            {context.events.map((event) => (
              <li key={event.id} className="py-3">
                <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                  <strong>{event.author}</strong>
                  {event.verb}
                  <span className="text-xs text-muted-foreground">
                    {event.createdAt &&
                      formatGermanTimestamp(event.createdAt, { includeWeekday: false })}
                  </span>
                </div>
                {event.changes && (
                  <p className="mt-1 whitespace-pre-wrap break-words text-xs text-muted-foreground">
                    {event.changes}
                  </p>
                )}
                {event.text && (
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm">{event.text}</p>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
