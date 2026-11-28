import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  ProjectId,
  ThreadId,
  MggmDbContext,
  MggmDbPreview,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useClientSettings } from "../../hooks/useSettings";
import { suggestDbScriptMetadata } from "./scriptSuggestions";
import { mggmDbScripts } from "../../state/mggmDbScripts";
import { useProjects } from "../../state/entities";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { fogbugzEnvironment } from "../../state/fogbugz";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRightPanelStore } from "../../rightPanelStore";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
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
  const errorRef = useRef<HTMLParagraphElement>(null);
  // Nach einem fehlgeschlagenen Request den Hinweis auch in gescrollten Dialogen sichtbar machen.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronisiert die DOM-Scrollposition mit dem aktuellen Requestfehler.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  const [busy, setBusy] = useState(true);
  const [operation, setOperation] = useState<"load" | "preview" | "create" | null>(null);
  const [sql, setSql] = useState(target.sql ?? "");
  const [sourcePath, setSourcePath] = useState(target.sourcePath ?? "");
  const suggestions = suggestDbScriptMetadata({
    sql: target.sql ?? "",
    ...(target.sourcePath ? { sourcePath: target.sourcePath } : {}),
  });
  const [scriptName, setScriptName] = useState(target.scriptName ?? suggestions.scriptName);
  const [description, setDescription] = useState(target.description ?? suggestions.description);
  const [caseNumber, setCaseNumber] = useState(target.caseNumber ?? "");
  const configuredAuthor = useClientSettings((settings) => settings.mggmSqlScriptAuthor);
  const fogbugzStatus = useEnvironmentQuery(
    configuredAuthor.trim()
      ? null
      : fogbugzEnvironment.status({ environmentId: target.environmentId, input: {} }),
  );
  const [authorOverride, setAuthor] = useState<string | null>(target.author ?? null);
  const author =
    authorOverride ?? (configuredAuthor.trim() || fogbugzStatus.data?.connection?.username || "");
  const [preview, setPreview] = useState<typeof MggmDbPreview.Type | null>(null);
  const [created, setCreated] = useState(false);
  const input = {
    projectId: target.projectId,
    ...(target.threadId ? { threadId: target.threadId } : {}),
  };
  const loadContext = useEffectEvent(() =>
    contextCommand({ environmentId: target.environmentId, input }),
  );
  const loadSelectedSource = useEffectEvent(() =>
    target.sourcePath
      ? readCommand({
          environmentId: target.environmentId,
          input: { ...input, relativePath: target.sourcePath },
        })
      : Promise.resolve(null),
  );

  // Der Dialog synchronisiert seinen Projektkontext mit dem ausgewählten Environment.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Externe RPC-Abfrage beim Öffnen; nach dem Schließen keine Zustandsänderung.
  useEffect(() => {
    let active = true;
    void loadContext().then(async (result) => {
      if (!active) return;
      if (result._tag === "Success") {
        setContext(result.value);
        setCaseNumber(
          target.caseNumber ?? (result.value.caseId === null ? "" : String(result.value.caseId)),
        );
        const source = await loadSelectedSource();
        if (!active) return;
        if (source?._tag === "Success") setSql(source.value.content);
        else if (source) setError(formatEnvironmentQueryError(source.cause));
      } else setError(formatEnvironmentQueryError(result.cause));
      setBusy(false);
    });
    return () => {
      active = false;
    };
  }, [target.caseNumber]);

  async function request(action: "load" | "preview" | "create") {
    if (busy) return;
    setOperation(action);
    setBusy(true);
    setError(null);
    if (action === "preview" || action === "load") setPreview(null);
    try {
      if (action === "load") {
        const result = await readCommand({
          environmentId: target.environmentId,
          input: { ...input, relativePath: sourcePath },
        });
        if (result._tag === "Success") {
          setSql(result.value.content);
          const suggested = suggestDbScriptMetadata({ sql: result.value.content, sourcePath });
          if (!scriptName) setScriptName(suggested.scriptName);
          if (!description) setDescription(suggested.description);
          setPreview(null);
        } else setError(formatEnvironmentQueryError(result.cause));
      } else if (action === "preview") {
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
      setOperation(null);
    }
  }
  function edit(change: () => void) {
    change();
    setPreview(null);
    setCreated(false);
  }
  const blocked =
    !context || !canWrite || (target.kind === "hotfix" && context.hotfixCreationReason !== null);
  const title = target.kind === "update" ? gt("Update-Script erstellen") : gt("Hotfix erstellen");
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
            {gt("SQL-Datei mit fortlaufender Nummer und Metadaten erstellen.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel aria-busy={busy}>
          {error && (
            <p ref={errorRef} role="alert" className="text-sm text-destructive">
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
          {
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
              {target.kind === "hotfix" && !target.sourcePath && (
                <>
                  <label className="block space-y-1 text-sm">
                    <span>{gt("Update-Datei (relativ zum Projekt)")}</span>
                    <Input
                      value={sourcePath}
                      disabled={busy || created}
                      onChange={(event) => edit(() => setSourcePath(event.target.value))}
                      placeholder={gt("Relativer Pfad zur gespeicherten Update-Datei")}
                    />
                  </label>
                  <Button
                    variant="outline"
                    disabled={busy || !sourcePath || created}
                    onClick={() => void request("load")}
                  >
                    {gt("Update-Datei laden")}
                  </Button>
                </>
              )}
              {sourcePath && (target.kind === "update" || target.sourcePath) && (
                <p className="break-all text-sm text-muted-foreground">
                  {gt("Quelle")}: {sourcePath}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {gt(
                  "Zielnummer und Zieldateiname erscheinen nach erfolgreicher SVN-Aktualisierung in der Vorschau.",
                )}
              </p>
              {target.kind === "update" && (
                <label className="block space-y-1 text-sm">
                  <span>{gt("SQL-Inhalt")}</span>
                  <Textarea
                    value={sql}
                    rows={6}
                    onBlur={() => {
                      const suggested = suggestDbScriptMetadata({ sql });
                      if (!scriptName) setScriptName(suggested.scriptName);
                      if (!description) setDescription(suggested.description);
                    }}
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
                  {preview.duplicateNumbers.length > 0 && (
                    <p>
                      {target.kind === "hotfix"
                        ? gt(
                            "Achtung (informativ): Es bestehen in alten Hotfixes Nummerndubletten. Diese haben auf die aktuelle Erstellung keine Auswirkung: {numbers}",
                            {
                              numbers: preview.duplicateNumbers.join(", "),
                            },
                          )
                        : gt(
                            "Achtung (informativ): Es bestehen in alten Update-Scripts Nummerndubletten. Diese haben auf die aktuelle Erstellung keine Auswirkung: {numbers}",
                            {
                              numbers: preview.duplicateNumbers.join(", "),
                            },
                          )}
                    </p>
                  )}
                  <pre className="max-h-64 overflow-auto whitespace-pre rounded bg-muted p-3 text-xs">
                    {preview.content}
                  </pre>
                  <p className="break-all text-xs text-muted-foreground">
                    {gt("SHA-256")}: {preview.hash}
                  </p>
                  {created && (
                    <div className="space-y-2">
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
                              scriptName,
                              description,
                              author,
                              caseNumber,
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
          }
        </DialogPanel>
        <DialogFooter>
          <div className="flex w-full flex-col gap-3">
            {preview && preview.duplicateNumbers.length > 0 && (
              <p role="status" className="text-sm">
                {gt(
                  "Informativ: {count} Nummerndubletten im Altbestand. Die aktuelle Erstellung ist davon nicht betroffen.",
                  {
                    count: preview.duplicateNumbers.length,
                  },
                )}
              </p>
            )}
            {(busy || created) && (
              <div
                role="status"
                aria-label={gt("Scriptstatus")}
                aria-live="polite"
                className="flex items-center gap-2 text-sm"
              >
                {busy && <Spinner size="sm" aria-hidden="true" />}
                <span>
                  {created
                    ? gt("Datei erstellt.")
                    : operation === "preview"
                      ? gt("Vorschau wird erstellt. SVN-Abgleich und Nummernprüfung laufen…")
                      : operation === "create"
                        ? gt(
                            "SVN wird erneut abgeglichen und geprüft. Anschließend wird die Datei gespeichert…",
                          )
                        : operation === "load"
                          ? gt("Update-Datei wird geladen…")
                          : gt("Projekt wird geladen…")}
                </span>
              </div>
            )}
            {!busy && !preview && !created && (
              <p className="text-xs text-muted-foreground">
                {gt("Vor dem Erstellen ist eine gültige Vorschau erforderlich.")}
              </p>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="outline" onClick={close}>
                {created ? gt("Schließen") : gt("Abbrechen")}
              </Button>
              {!created && (
                <>
                  <Button
                    variant={!busy && !blocked && !preview ? "default" : "outline"}
                    disabled={busy || blocked}
                    onClick={() => void request("preview")}
                  >
                    {operation === "preview"
                      ? gt("Vorschau wird erstellt…")
                      : gt("Vorschau aktualisieren")}
                  </Button>
                  <Button
                    variant={!busy && !blocked && preview ? "default" : "outline"}
                    disabled={busy || blocked || !preview}
                    onClick={() => void request("create")}
                  >
                    {gt("Datei erstellen")}
                  </Button>
                </>
              )}
            </div>
          </div>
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
    </div>
  );
}
