import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { decodeHTML } from "entities";
import type {
  EnvironmentId,
  ProjectId,
  FogBugzEditTarget,
  FogBugzOptionsInput,
  FogBugzUpdateInput,
} from "@t3tools/contracts";
import { T, Var, useGT } from "gt-react";
import { RefreshIcon } from "../ui/refresh-icon";
import { Button } from "../ui/button";
import { useEnvironmentQuery, formatEnvironmentQueryError } from "~/state/query";
import { fogbugzEnvironment } from "~/state/fogbugz";
import { formatGermanTimestamp } from "~/timestampFormat";
import { FogBugzCategoryIcon } from "./FogBugzCategoryIcon";
import { IssueCommentForm } from "../issue/IssueCommentComposer";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../ui/menu";
import { useAtomCommand } from "~/state/use-atom-command";

function CaseField({
  environmentId,
  target,
  field,
  latestEventId,
  refreshCase,
  label,
  current,
  disabled,
  select,
}: {
  environmentId: EnvironmentId;
  target: typeof FogBugzEditTarget.Type;
  field: typeof FogBugzOptionsInput.Type.field;
  label: string;
  latestEventId: number;
  refreshCase: () => void;
  current: number;
  disabled: boolean;
  select: (id: number) => void;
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
        {choices?.length === 0 && (
          <MenuItem disabled>
            <T>No options available</T>
          </MenuItem>
        )}
        {choices?.map((option) => (
          <MenuItem
            key={option.id}
            disabled={current === option.id}
            onClick={() => select(option.id)}
          >
            {option.name}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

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
  const status = useEnvironmentQuery(fogbugzEnvironment.status({ environmentId, input: {} }));
  const connection = status.data?.connection;
  const accessible =
    connection?.authenticated &&
    host === `fogbugz:${connection.baseUrl}` &&
    status.data?.projects.some((link) => link.projectId === projectId) &&
    Number.isSafeInteger(caseId) &&
    caseId > 0;
  const target = accessible
    ? {
        projectId,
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
    />
  );
}

function ConnectedCase({
  environmentId,
  target,
  refreshStatus,
}: {
  environmentId: EnvironmentId;
  target: typeof FogBugzEditTarget.Type;
  refreshStatus: () => void;
}) {
  const { caseId, projectId } = target;
  const gt = useGT();
  const canWrite = useAtomValue(fogbugzEnvironment.updateCase.permissionAtom(environmentId));
  const update = useAtomCommand(fogbugzEnvironment.updateCase, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  const locked = busy || detail.isPending || !!detail.error;
  const submit = async (latestEventId: number, change: typeof FogBugzUpdateInput.Type.change) => {
    setBusy(true);
    setError(null);
    const result = await update({
      environmentId,
      input: { ...target, latestEventId, change },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      refreshStatus();
      detail.refresh();
    }
    return result;
  };
  const changeField = async (change: typeof FogBugzUpdateInput.Type.change) => {
    if (!editing) return;
    const result = await submit(editing.latestEventId, change);
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause));
  };
  return (
    <>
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
            <h2 className="mt-2 flex items-start gap-2 text-base font-semibold">
              <FogBugzCategoryIcon item={context.case} />
              {context.case.title}
            </h2>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              {context.case.priorityId !== undefined && (
                <span className="text-muted-foreground">
                  <T>
                    Prio <Var>{context.case.priorityId}</Var>
                  </T>
                </span>
              )}
              {context.case.open && operations.includes("edit") && editing ? (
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
                <span>{context.case.status}</span>
              )}
              {!context.case.open && (
                <span>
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
                <span className="text-muted-foreground">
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
            {error && (
              <p role="alert" className="mt-2 text-sm text-destructive">
                {error}
              </p>
            )}
            <ol className="mt-4 space-y-2.5">
              {context.events.map((event) => (
                <li
                  key={event.id}
                  className="rounded-sm border border-fogbugz-event-border bg-fogbugz-event-header text-foreground"
                >
                  <div className="px-3 py-2">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                      <strong className="wrap-anywhere text-sm font-semibold">
                        {event.evtDescription
                          ? decodeHTML(event.evtDescription)
                          : [event.verb, event.author].filter(Boolean).join(" · ")}
                      </strong>
                      {event.createdAt && (
                        <time
                          dateTime={event.createdAt}
                          className="text-xs text-foreground/75 tabular-nums"
                        >
                          {formatGermanTimestamp(event.createdAt, { includeWeekday: false })}
                        </time>
                      )}
                    </div>
                    {event.changes && (
                      <p className="mt-1 whitespace-pre-wrap wrap-anywhere text-xs leading-relaxed text-foreground/85">
                        {event.changes}
                      </p>
                    )}
                  </div>
                  {event.text && (
                    <p className="rounded-b-sm border-t border-dotted border-fogbugz-event-border bg-fogbugz-event-body px-3 py-2.5 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">
                      {event.text}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          </>
        )}
      </section>
      {editing && operations.includes("edit") && (
        <IssueCommentForm
          key={JSON.stringify(target)}
          environmentId={environmentId}
          projectId={projectId}
          ownerKey={JSON.stringify(["fogbugz-comment", environmentId, target])}
          blocked={detail.error ?? (locked ? gt("Please wait") : null)}
          post={(body) => submit(editing.latestEventId, { kind: "comment", body })}
        />
      )}
    </>
  );
}
