import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  ProjectId,
  ThreadId,
  MggmDbContext,
  MggmDbPreview,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { mggmDbScripts } from "../../state/mggmDbScripts";
import { useProjects } from "../../state/entities";
import { formatEnvironmentQueryError } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRightPanelStore } from "../../rightPanelStore";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import {
  openDbScriptDialog,
  useDbScriptDialog,
  type DbScriptDialogTarget,
} from "./dbScriptDialogStore";

export function DbScriptDialogHost() {
  const target = useDbScriptDialog((state) => state.target);
  return target ? (
    <DbScriptDialog
      key={`${target.environmentId}:${target.projectId}:${target.threadId ?? ""}:${target.kind}:${target.sourcePath ?? ""}`}
      target={target}
    />
  ) : null;
}

function DbScriptDialog({ target }: { target: DbScriptDialogTarget }) {
  const gt = useGT();
  const close = useDbScriptDialog((state) => state.close);
  const contextCommand = useAtomCommand(mggmDbScripts.context, { reportFailure: false });
  const readCommand = useAtomCommand(mggmDbScripts.readSource, { reportFailure: false });
  const previewCommand = useAtomCommand(mggmDbScripts.preview, { reportFailure: false });
  const createCommand = useAtomCommand(mggmDbScripts.create, { reportFailure: false });
  const canWrite = useAtomValue(mggmDbScripts.preview.permissionAtom(target.environmentId));
  const [context, setContext] = useState<typeof MggmDbContext.Type | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [sql, setSql] = useState("");
  const [sourcePath, setSourcePath] = useState(target.sourcePath ?? "");
  const [scriptName, setScriptName] = useState(
    (target.sourcePath?.split("/").at(-1) ?? "")
      .replace(/^update\d+_/i, "")
      .replace(/\.sql$/i, "")
      .toLowerCase(),
  );
  const [description, setDescription] = useState("");
  const [caseNumber, setCaseNumber] = useState("");
  const [author, setAuthor] = useLocalStorage("mggm-db-script-author", "", Schema.String);
  const [preview, setPreview] = useState<typeof MggmDbPreview.Type | null>(null);
  const [created, setCreated] = useState(false);
  const input = {
    projectId: target.projectId,
    ...(target.threadId ? { threadId: target.threadId } : {}),
  };
  const loadContext = useEffectEvent(() =>
    contextCommand({ environmentId: target.environmentId, input }),
  );

  // Der Dialog synchronisiert seinen Projektkontext mit dem ausgewählten Environment.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Externe RPC-Abfrage beim Öffnen; nach dem Schließen keine Zustandsänderung.
  useEffect(() => {
    let active = true;
    void loadContext().then((result) => {
      if (!active) return;
      if (result._tag === "Success") {
        setContext(result.value);
        setCaseNumber(result.value.caseId === null ? "" : String(result.value.caseId));
      } else setError(formatEnvironmentQueryError(result.cause));
      setBusy(false);
    });
    return () => {
      active = false;
    };
  }, []);

  async function request(action: "load" | "preview" | "create") {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (action === "load") {
        const result = await readCommand({
          environmentId: target.environmentId,
          input: { ...input, relativePath: sourcePath },
        });
        if (result._tag === "Success") {
          setSql(result.value.content);
          setPreview(null);
        } else setError(formatEnvironmentQueryError(result.cause));
      } else if (action === "preview" && target.kind !== "execute") {
        const result = await previewCommand({
          environmentId: target.environmentId,
          input: {
            ...input,
            kind: target.kind,
            sql,
            sourcePath,
            scriptName,
            description,
            author,
            caseNumber,
          },
        });
        if (result._tag === "Success") {
          setPreview(result.value);
          setCreated(false);
        } else setError(formatEnvironmentQueryError(result.cause));
      } else if (action === "create" && preview) {
        const result = await createCommand({
          environmentId: target.environmentId,
          input: { ...input, previewId: preview.id, hash: preview.hash },
        });
        if (result._tag === "Success") {
          setPreview(result.value);
          setCreated(true);
        } else {
          setError(formatEnvironmentQueryError(result.cause));
          setPreview(null);
        }
      }
    } catch {
      setError(gt("Die Anfrage konnte nicht abgeschlossen werden."));
    } finally {
      setBusy(false);
    }
  }
  function edit(change: () => void) {
    change();
    setPreview(null);
    setCreated(false);
  }
  const blocked =
    !context || !canWrite || (target.kind === "hotfix" && context.hotfixCreationReason !== null);
  const title =
    target.kind === "update"
      ? gt("Update-Script erstellen")
      : target.kind === "hotfix"
        ? gt("Hotfix erstellen")
        : gt("Mit hotfix.bat ausführen");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {gt(
              "MGGM SQL-Scripts: Erstellen und Ausführen sind getrennte Aktionen. Updates werden niemals ausgeführt.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {busy && <p role="status">{gt("Projekt oder Script wird geprüft…")}</p>}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {context && (
            <div className="space-y-1 text-sm">
              <p>
                {gt("Projekt")}: {context.projectName} ({context.dialect})
              </p>
              <p className="break-all text-muted-foreground">{context.root}</p>
            </div>
          )}
          {target.kind === "execute" ? (
            <div role="status" className="space-y-3 text-sm">
              <p>{context?.executionReason}</p>
              <p>
                {gt(
                  "Die vorhandene hotfix.bat legt sämtliche Ziele fest, gegebenenfalls auch Live-Systeme. In diesem lokalen Prüfstand wird kein echter Hotfix gestartet.",
                )}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {!canWrite && (
                <p role="alert">
                  {gt(
                    "Für die Erstellung werden Dateischreib- und Versionsverwaltungsrechte benötigt.",
                  )}
                </p>
              )}
              {target.kind === "hotfix" && context?.hotfixCreationReason && (
                <p role="alert">{context.hotfixCreationReason}</p>
              )}
              <label className="block space-y-1 text-sm">
                <span>{gt("SQL-Quelldatei (relativ zum Projekt)")}</span>
                <Input
                  value={sourcePath}
                  disabled={busy || created}
                  onChange={(event) => edit(() => setSourcePath(event.target.value))}
                  placeholder="database/Updates/update0001_beispiel.sql"
                />
              </label>
              <Button
                variant="outline"
                disabled={busy || !sourcePath || created}
                onClick={() => void request("load")}
              >
                {gt("Quelldatei anzeigen")}
              </Button>
              {target.kind === "update" && (
                <label className="block space-y-1 text-sm">
                  <span>{gt("SQL-Inhalt")}</span>
                  <Textarea
                    value={sql}
                    rows={6}
                    disabled={busy || created}
                    onChange={(event) =>
                      edit(() => {
                        setSql(event.target.value);
                        setSourcePath("");
                      })
                    }
                  />
                </label>
              )}
              {target.kind === "hotfix" && sql && (
                <pre className="max-h-40 overflow-auto whitespace-pre text-xs">{sql}</pre>
              )}
              <label className="block space-y-1 text-sm">
                <span>{gt("Scriptname")}</span>
                <Input
                  value={scriptName}
                  disabled={busy || created}
                  onChange={(event) => edit(() => setScriptName(event.target.value))}
                  placeholder="fix_beispiel"
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span>{gt("FogBugz-Fall (optional)")}</span>
                <Input
                  value={caseNumber}
                  inputMode="numeric"
                  disabled={busy || created}
                  onChange={(event) => edit(() => setCaseNumber(event.target.value))}
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span>{gt("Kurzbeschreibung")}</span>
                <Input
                  value={description}
                  maxLength={250}
                  disabled={busy || created}
                  onChange={(event) => edit(() => setDescription(event.target.value))}
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span>{gt("Autor")}</span>
                <Input
                  value={author}
                  maxLength={120}
                  disabled={busy || created}
                  onChange={(event) => edit(() => setAuthor(event.target.value))}
                />
              </label>
              {preview && (
                <section aria-label={gt("SQL-Vorschau")} className="space-y-2 text-sm">
                  <p className="break-all">{preview.relativePath}</p>
                  <pre className="max-h-64 overflow-auto whitespace-pre rounded bg-muted p-3 text-xs">
                    {preview.content}
                  </pre>
                  <p className="break-all text-xs text-muted-foreground">
                    {gt("SHA-256")}: {preview.hash}
                  </p>
                  {created && (
                    <div role="status" className="space-y-2">
                      <p>{gt("Datei erstellt. Es wurde kein SQL ausgeführt.")}</p>
                      {target.threadId && (
                        <Button
                          variant="outline"
                          onClick={() => {
                            useRightPanelStore
                              .getState()
                              .openFile(
                                scopeThreadRef(target.environmentId, target.threadId!),
                                preview.relativePath,
                              );
                            close();
                          }}
                        >
                          {gt("Datei in T3 öffnen")}
                        </Button>
                      )}
                      {target.kind === "update" && (
                        <Button
                          variant="outline"
                          onClick={() =>
                            openDbScriptDialog({
                              ...target,
                              kind: "hotfix",
                              sourcePath: preview.relativePath,
                            })
                          }
                        >
                          {gt("Hotfix daraus erstellen")}
                        </Button>
                      )}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {created || target.kind === "execute" ? gt("Schließen") : gt("Abbrechen")}
          </Button>
          {target.kind === "execute" && <Button disabled>{gt("Mit hotfix.bat ausführen")}</Button>}
          {target.kind !== "execute" && !created && (
            <>
              <Button
                variant="outline"
                disabled={busy || blocked}
                onClick={() => void request("preview")}
              >
                {gt("Vorschau aktualisieren")}
              </Button>
              <Button disabled={busy || blocked || !preview} onClick={() => void request("create")}>
                {gt("Datei erstellen")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function DbScriptActions(props: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  threadId?: ThreadId;
}) {
  const gt = useGT();
  const project = useProjects().find(
    (item) => item.environmentId === props.environmentId && item.id === props.projectId,
  );
  if (
    !project ||
    !["OPS", "OMS", "KLIMM", "PU"].includes(
      project.workspaceRoot.split(/[\\/]/).at(-1)?.toUpperCase() ?? "",
    )
  )
    return null;
  return (
    <div className="flex flex-wrap gap-2 px-3 py-2" aria-label={gt("SQL-Scripts")}>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => openDbScriptDialog({ ...props, kind: "update" })}
      >
        {gt("Update-Script erstellen")}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => openDbScriptDialog({ ...props, kind: "hotfix" })}
      >
        {gt("Hotfix erstellen")}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => openDbScriptDialog({ ...props, kind: "execute" })}
      >
        {gt("Hotfix-Ausführungsstatus")}
      </Button>
    </div>
  );
}
