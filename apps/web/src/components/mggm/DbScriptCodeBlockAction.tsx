import { createContext, use } from "react";
import { useGT } from "gt-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { FilePlusIcon } from "lucide-react";
import { useProject, useThreadShell } from "../../state/entities";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { openDbScriptDialog } from "./dbScriptDialogStore";
import { suggestDbScriptMetadata } from "./scriptSuggestions";

export const DbScriptCodeBlockContext = createContext<ScopedThreadRef | null>(null);

export function DbScriptCodeBlockAction(props: {
  code: string;
  language: string;
  fenceTitle: string | null;
  isStreaming: boolean;
}) {
  const gt = useGT();
  const ref = use(DbScriptCodeBlockContext);
  const thread = useThreadShell(ref);
  const project = useProject(
    ref && thread ? { environmentId: ref.environmentId, projectId: thread.projectId } : null,
  );
  if (
    !ref ||
    !thread ||
    !project ||
    props.isStreaming ||
    !props.code.trim() ||
    !/^(?:sql|pgsql|postgresql|tsql|mssql)$/i.test(props.language) ||
    !/^(?:OPS|OMS|KLIMM|PU)$/i.test(project.workspaceRoot.split(/[\\/]/).at(-1) ?? "")
  )
    return null;
  const label = gt("Update-Script erstellen");
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={label}
          onClick={() =>
            openDbScriptDialog({
              environmentId: ref.environmentId,
              projectId: project.id,
              threadId: ref.threadId,
              kind: "update",
              sql: props.code,
              ...suggestDbScriptMetadata({
                sql: props.code,
                ...(props.fenceTitle ? { sourcePath: props.fenceTitle } : {}),
                title: thread.title,
              }),
            })
          }
        />
      }
    >
      <FilePlusIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}
