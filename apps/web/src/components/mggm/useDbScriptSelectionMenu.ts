import type { ScopedThreadRef } from "@t3tools/contracts";
import type { MouseEvent } from "react";
import { useGT } from "gt-react";
import { useProject, useThreadShell } from "../../state/entities";
import { readLocalApi } from "../../localApi";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { openDbScriptDialog } from "./dbScriptDialogStore";
import { suggestDbScriptMetadata } from "./scriptSuggestions";

// Die Auswahl vor dem Öffnen des Menüs festhalten: dessen Fokuswechsel darf den SQL-Text nicht ersetzen.
export function useDbScriptSelectionMenu(ref: ScopedThreadRef | null) {
  const gt = useGT();
  const thread = useThreadShell(ref);
  const project = useProject(
    ref && thread ? { environmentId: ref.environmentId, projectId: thread.projectId } : null,
  );
  const { copyToClipboard } = useCopyToClipboard();
  return (event: MouseEvent<HTMLElement>) => {
    if (event.defaultPrevented || !ref || !thread || !project) return;
    const profile = project.workspaceRoot.split(/[\\/]/).at(-1)?.toUpperCase();
    if (!profile || !["OPS", "OMS", "KLIMM", "PU"].includes(profile)) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
    const range = selection.getRangeAt(0);
    if (!event.currentTarget.contains(range.commonAncestorContainer)) return;
    const sql = selection.toString();
    const api = readLocalApi();
    if (!sql.trim() || !api) return;
    event.preventDefault();
    event.stopPropagation();
    void api.contextMenu
      .show(
        [
          { id: "copy", label: gt("Copy") },
          { id: "update", label: gt("Update-Script erstellen") },
          ...(profile === "KLIMM" ? [] : [{ id: "hotfix", label: gt("Hotfix erstellen") }]),
        ],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      )
      .then((action) => {
        if (action === "copy") copyToClipboard(sql, undefined);
        if (action !== "update" && action !== "hotfix") return;
        openDbScriptDialog({
          environmentId: ref.environmentId,
          projectId: project.id,
          threadId: ref.threadId,
          kind: action,
          sql,
          ...suggestDbScriptMetadata({ sql, title: thread.title }),
        });
      });
  };
}
