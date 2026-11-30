import type { EnvironmentId, ProjectId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import type { MouseEvent } from "react";
import { useGT } from "gt-react";
import { useProject, useThreadShell } from "../../state/entities";
import { readLocalApi } from "../../localApi";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { openDbScriptDialog } from "./dbScriptDialogStore";
import { suggestDbScriptMetadata } from "./scriptSuggestions";

type TextMenuTarget = {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  threadId?: ThreadId;
  profile: string;
  filename?: string;
  title?: string;
};

// Der SQL-Schnappschuss bleibt unabhängig von Fokuswechseln und späteren Editoränderungen.
export function useDbScriptTextMenu() {
  const gt = useGT();
  const { copyToClipboard } = useCopyToClipboard();
  return (event: MouseEvent<HTMLElement>, sql: string, target: TextMenuTarget) => {
    if (
      event.defaultPrevented ||
      !sql.trim() ||
      !["OPS", "OMS", "KLIMM", "PU"].includes(target.profile)
    )
      return;
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    event.stopPropagation();
    void api.contextMenu
      .show(
        [
          { id: "copy", label: gt("Copy") },
          { id: "update", label: gt("Update-Script erstellen") },
          ...(target.profile === "KLIMM" ? [] : [{ id: "hotfix", label: gt("Hotfix erstellen") }]),
        ],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      )
      .then((action) => {
        if (action === "copy") copyToClipboard(sql, undefined);
        if (action !== "update" && action !== "hotfix") return;
        openDbScriptDialog({
          environmentId: target.environmentId,
          projectId: target.projectId,
          ...(target.threadId ? { threadId: target.threadId } : {}),
          kind: action,
          sql,
          ...suggestDbScriptMetadata({
            sql,
            ...(target.filename ? { sourcePath: target.filename } : {}),
            ...(target.title ? { title: target.title } : {}),
          }),
        });
      });
  };
}

// Die Auswahl vor dem Öffnen des Menüs festhalten: dessen Fokuswechsel darf den SQL-Text nicht ersetzen.
export function useDbScriptSelectionMenu(ref: ScopedThreadRef | null) {
  const showTextMenu = useDbScriptTextMenu();
  const thread = useThreadShell(ref);
  const project = useProject(
    ref && thread ? { environmentId: ref.environmentId, projectId: thread.projectId } : null,
  );
  return (event: MouseEvent<HTMLElement>) => {
    if (event.defaultPrevented || !ref || !thread || !project) return;
    const profile = project.workspaceRoot.split(/[\\/]/).at(-1)?.toUpperCase();
    if (!profile || !["OPS", "OMS", "KLIMM", "PU"].includes(profile)) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
    const range = selection.getRangeAt(0);
    if (!event.currentTarget.contains(range.commonAncestorContainer)) return;
    const sql = selection.toString();
    showTextMenu(event, sql, { ...ref, projectId: project.id, profile, title: thread.title });
  };
}
