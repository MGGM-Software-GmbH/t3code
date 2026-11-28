// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchrone Prüfsummen und zufällige Vorschaukennungen ohne Dateisystemzugriff.
import * as NodeCrypto from "node:crypto";
import {
  MggmDbScriptError,
  type MggmDbContext,
  type MggmDbCreateInput,
  type MggmDbPreview,
  type MggmDbPreviewInput,
  type MggmDbProjectInput,
  type MggmDbReadInput,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Redacted from "effect/Redacted";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProcessRunner from "../processRunner.ts";
import * as PdSecrets from "../environment/PdSecrets.ts";
import { nextNumber, renderScript, updateBody, type ScriptProfile } from "./scriptFormat.ts";

type ProjectInput = typeof MggmDbProjectInput.Type;
type PreviewInput = typeof MggmDbPreviewInput.Type;
type Preview = typeof MggmDbPreview.Type;
type DbContext = typeof MggmDbContext.Type;

export class MggmDbScriptService extends Context.Service<
  MggmDbScriptService,
  {
    context: (input: ProjectInput) => Effect.Effect<DbContext, MggmDbScriptError>;
    readSource: (
      input: typeof MggmDbReadInput.Type,
    ) => Effect.Effect<{ content: string }, MggmDbScriptError>;
    preview: (input: PreviewInput, owner: string) => Effect.Effect<Preview, MggmDbScriptError>;
    create: (
      input: typeof MggmDbCreateInput.Type,
      owner: string,
    ) => Effect.Effect<Preview, MggmDbScriptError>;
  }
>()("t3/mggmDbScripts/MggmDbScriptService") {}

const digest = (content: string) => NodeCrypto.createHash("sha256").update(content).digest("hex");
const failure = (code: string, message: string) => new MggmDbScriptError({ code, message });
const isScriptError = Schema.is(MggmDbScriptError);
const mapFailure = (cause: unknown) =>
  isScriptError(cause)
    ? cause
    : failure(
        "SCRIPT_IO_FAILED",
        "Die Scriptdatei konnte nicht vorbereitet werden. Projektpfad und Dateizugriff prüfen.",
      );

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const runner = yield* ProcessRunner.ProcessRunner;
  const pdSecrets = yield* PdSecrets.PdSecrets;
  const lock = yield* Semaphore.make(1);
  const previews = new Map<
    string,
    {
      result: Preview;
      input: PreviewInput;
      root: string;
      owner: string;
      expires: number;
      sourceHash: string | null;
      directory: string;
    }
  >();
  const created = new Map<
    string,
    { result: Preview; root: string; owner: string; expires: number }
  >();
  const readSql = Effect.fn("MggmDbScriptService.readSql")(function* (file: string) {
    const bytes = yield* fs.readFile(file);
    return yield* Effect.try({
      // Die BOM gehört zur Prüfsumme. Der normale Textdecoder des Dateisystemdienstes entfernt sie.
      try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
      catch: () =>
        failure(
          "SOURCE_ENCODING_INVALID",
          "Die SQL-Quelle muss als UTF-8 vorliegen. Es erfolgt keine automatische Umcodierung.",
        ),
    });
  });

  const inside = (root: string, target: string) => {
    const relative = path.relative(root, target);
    return (
      relative !== "" &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  };
  const resolveFile = Effect.fn("MggmDbScriptService.resolveFile")(function* (
    root: string,
    relative: string,
  ) {
    if (
      !relative ||
      relative.includes("\\") ||
      path.isAbsolute(relative) ||
      !/\.sql$/i.test(relative)
    ) {
      return yield* failure(
        "INVALID_SOURCE",
        "Eine projektbezogene relative SQL-Datei ist erforderlich.",
      );
    }
    const lexical = path.resolve(root, relative);
    if (!inside(root, lexical))
      return yield* failure("INVALID_SOURCE", "Datei liegt außerhalb des Projekts.");
    const real = yield* fs.realPath(lexical);
    const stat = yield* fs.stat(real);
    if (!inside(root, real) || stat.type !== "File" || Number(stat.size) > 1_000_000) {
      return yield* failure("INVALID_SOURCE", "SQL-Datei ist nicht zulässig oder größer als 1 MB.");
    }
    return real;
  });
  const directory = Effect.fn("MggmDbScriptService.directory")(function* (
    root: string,
    parent: string,
    name: string,
  ) {
    const candidates = (yield* fs.readDirectory(parent)).filter(
      (entry) => entry.toLowerCase() === name,
    );
    if (candidates.length !== 1)
      return yield* failure(
        "DIRECTORY_MISSING",
        `Projektverzeichnis ${name} fehlt oder ist mehrdeutig.`,
      );
    const real = yield* fs.realPath(path.join(parent, candidates[0]!));
    if (!inside(root, real) || (yield* fs.stat(real)).type !== "Directory") {
      return yield* failure("INVALID_DIRECTORY", "Scriptverzeichnis liegt außerhalb des Projekts.");
    }
    return real;
  });
  const context = Effect.fn("MggmDbScriptService.context")(function* (input: ProjectInput) {
    const projects = yield* sql<{
      root: string;
    }>`SELECT workspace_root AS root FROM projection_projects WHERE project_id = ${input.projectId} AND deleted_at IS NULL`;
    if (!projects[0])
      return yield* failure("PROJECT_REQUIRED", "Das zugeordnete Projekt wurde nicht gefunden.");
    let caseId: number | null = null;
    if (input.threadId) {
      const threads = yield* sql<{
        projectId: string;
        caseId: number | null;
      }>`SELECT thread.project_id AS projectId, link.case_id AS caseId FROM orchestration_v2_projection_threads thread LEFT JOIN fogbugz_threads link ON link.thread_id = thread.thread_id WHERE thread.thread_id = ${input.threadId} AND thread.deleted_at IS NULL`;
      if (!threads[0] || threads[0].projectId !== input.projectId)
        return yield* failure("PROJECT_MISMATCH", "Thread und Projekt stimmen nicht überein.");
      caseId = threads[0].caseId;
    }
    const root = yield* fs.realPath(projects[0].root);
    const projectName = path.basename(root).toUpperCase();
    if (!["OPS", "OMS", "KLIMM", "PU"].includes(projectName)) {
      return yield* failure(
        "PROJECT_UNSUPPORTED",
        "SQL-Scriptprofile bestehen für OPS, OMS, KLIMM und PU.",
      );
    }
    const database = yield* directory(root, root, "database");
    const updates = yield* directory(root, database, "updates");
    const hotfixes = yield* directory(root, database, "hotfixes");
    return {
      projectName,
      root,
      dialect:
        projectName === "OMS" || projectName === "PU"
          ? ("mssql" as const)
          : ("postgresql" as const),
      updateDirectory: path.relative(root, updates).replaceAll(path.sep, "/"),
      hotfixDirectory: path.relative(root, hotfixes).replaceAll(path.sep, "/"),
      hotfixCreationReason:
        projectName === "KLIMM"
          ? "Das SQL-Hotfixformat für KLIMM ist noch nicht belegt. Die Hotfixdatei kann deshalb nicht erstellt werden."
          : null,
      caseId,
    };
  }, Effect.mapError(mapFailure));

  const readSource = Effect.fn("MggmDbScriptService.readSource")(function* (
    input: typeof MggmDbReadInput.Type,
  ) {
    const project = yield* context(input);
    const file = yield* resolveFile(project.root, input.relativePath);
    const content = yield* readSql(file);
    return { content: content.replace(/^\uFEFF/, "") };
  }, Effect.mapError(mapFailure));

  const runSvnUpdate = Effect.fn("MggmDbScriptService.svnUpdate")(function* (target: string) {
    const credentials = Redacted.value(
      yield* pdSecrets
        .svnCredentials()
        .pipe(
          Effect.mapError((cause) =>
            failure(
              cause.reason === "svn_cache_disconnected"
                ? "SVN_LOGIN_REQUIRED"
                : "SVN_CREDENTIALS_UNAVAILABLE",
              cause.reason === "svn_cache_disconnected"
                ? "SVN-Zugang benötigt eine pd-secrets-Anmeldung. Mit pd-secrets login im T3-Terminal anmelden und die Vorschau erneut anfordern."
                : "SVN-Zugangsdaten sind über pd-secrets nicht verfügbar. Installation, Cache und die Zuordnungen SVN_USERNAME/SVN_PASSWORD prüfen.",
            ),
          ),
        ),
    );
    return yield* runner
      .run({
        command: "svn",
        args: [
          "update",
          "--depth",
          "immediates",
          "--non-interactive",
          "--no-auth-cache",
          "--username",
          credentials.username,
          "--password-from-stdin",
          "--",
          target,
        ],
        stdin: credentials.password + "\n",
        cwd: target,
        timeout: "30 seconds",
        maxOutputBytes: 64_000,
      })
      .pipe(
        Effect.mapError((cause) =>
          failure(
            cause._tag === "ProcessTimeoutError" ? "SVN_TIMEOUT" : "SVN_START_FAILED",
            cause._tag === "ProcessTimeoutError"
              ? "Zeitüberschreitung bei SVN. Serververbindung prüfen und eine neue Vorschau anfordern."
              : "SVN konnte nicht gestartet oder seine Ausgabe nicht sicher gelesen werden. SVN-Installation und Arbeitskopie prüfen.",
          ),
        ),
      );
  });
  const readSvnStatus = Effect.fn("MggmDbScriptService.svnStatus")(function* (target: string) {
    return yield* runner
      .run({
        command: "svn",
        args: ["status", "--xml", "--depth", "immediates", "--", target],
        cwd: target,
        timeout: "30 seconds",
        maxOutputBytes: 128_000,
      })
      .pipe(
        Effect.mapError((cause) =>
          failure(
            cause._tag === "ProcessTimeoutError" ? "SVN_STATUS_TIMEOUT" : "SVN_STATUS_FAILED",
            cause._tag === "ProcessTimeoutError"
              ? "Die SVN-Statusprüfung hat das Zeitlimit erreicht. Eine neue Vorschau anfordern; ohne geprüften Status wird keine Datei erstellt."
              : "Der SVN-Status konnte nicht gelesen werden. SVN-Zugang und Arbeitskopie prüfen.",
          ),
        ),
      );
  });
  const updateSvn = Effect.fn("MggmDbScriptService.updateSvn")(function* (target: string) {
    // Nur direkte Scriptdateien gehören zum Nummernkreis, nicht historische Archiv-Unterverzeichnisse.
    const result = yield* runSvnUpdate(target);
    if (result.timedOut)
      return yield* failure(
        "SVN_TIMEOUT",
        "Zeitüberschreitung bei SVN. Es wurde keine Scriptdatei erstellt.",
      );
    if (result.code !== 0) {
      // Nur bekannte Fehlercodes auswerten; SVN-Ausgaben können sensible Verbindungsangaben enthalten.
      const codes = Array.from(result.stderr.match(/\bE\d{6}\b/g) ?? []);
      if (codes.some((code) => ["E215004", "E170001"].includes(code)))
        return yield* failure(
          "SVN_AUTH_FAILED",
          "SVN-Anmeldung fehlgeschlagen. SVN-Zugang in Password Depot prüfen, den pd-secrets-Cache erneuern und die Vorschau erneut anfordern.",
        );
      if (codes.includes("E155004"))
        return yield* failure(
          "SVN_WORKING_COPY_LOCKED",
          "Die SVN-Arbeitskopie ist gesperrt. Laufende SVN-Vorgänge und den Arbeitskopiestatus prüfen; keine automatische Bereinigung.",
        );
      if (codes.some((code) => ["E155007", "E155036"].includes(code)))
        return yield* failure(
          "SVN_WORKING_COPY_INVALID",
          "Das Scriptverzeichnis ist keine unterstützte SVN-Arbeitskopie. Zuordnung und SVN-Clientversion prüfen.",
        );
      if (codes.includes("E230001"))
        return yield* failure(
          "SVN_CERTIFICATE_FAILED",
          "Das Zertifikat des SVN-Servers konnte nicht geprüft werden. Zertifikatsvertrauen prüfen; die Prüfung wird nicht umgangen.",
        );
      return yield* failure(
        "SVN_UPDATE_FAILED",
        "SVN-Aktualisierung fehlgeschlagen. Serververbindung und Arbeitskopie prüfen. Keine Fortsetzung ohne aktuellen Stand.",
      );
    }
    // Unmittelbare Unterverzeichnisse werden auf eigene Konflikte geprüft, nicht deren Archivinhalt.
    const status = yield* readSvnStatus(target);
    if (
      result.stdoutTruncated ||
      result.stderrTruncated ||
      result.stdoutInvalidUtf8 ||
      result.stderrInvalidUtf8 ||
      status.code !== 0 ||
      status.stdoutTruncated ||
      status.stdoutInvalidUtf8
    )
      return yield* failure(
        "SVN_STATUS_FAILED",
        "Der SVN-Status konnte nicht sicher geprüft werden. Keine Nummernvergabe ohne geprüften Stand.",
      );
    if (/item="conflicted"|tree-conflicted="true"/.test(status.stdout)) {
      return yield* failure(
        "SVN_CONFLICT",
        "SVN-Konflikt im Scriptverzeichnis. Konflikt vor der Nummernvergabe auflösen.",
      );
    }
  });
  const scriptNames = Effect.fn("MggmDbScriptService.scriptNames")(function* (target: string) {
    const entries = yield* fs.readDirectory(target);
    const files = yield* Effect.forEach(
      entries.filter((entry) => /^(?:update|hotfix)\d+_.*\.sql$/i.test(entry)),
      Effect.fnUntraced(function* (entry) {
        return (yield* fs.stat(path.join(target, entry))).type === "File" ? entry : null;
      }),
      { concurrency: 16 },
    );
    return files.filter((entry): entry is string => entry !== null);
  });

  const preview = Effect.fn("MggmDbScriptService.preview")(
    function* (input: PreviewInput, owner: string) {
      const project = yield* context(input);
      if (input.kind === "hotfix" && project.hotfixCreationReason) {
        return yield* failure("SCRIPT_PROFILE_UNRESOLVED", project.hotfixCreationReason);
      }
      let body = input.sql;
      let sourceHash: string | null = null;
      if (input.sourcePath) {
        const file = yield* resolveFile(project.root, input.sourcePath);
        const source = yield* readSql(file);
        sourceHash = digest(source);
        if (
          input.kind === "hotfix" &&
          !inside(path.join(project.root, project.updateDirectory), file)
        ) {
          return yield* failure(
            "INVALID_UPDATE_SOURCE",
            "Hotfixes können nur aus Dateien des Update-Verzeichnisses erstellt werden.",
          );
        }
        body = yield* Effect.try({
          try: () =>
            input.kind === "hotfix"
              ? updateBody(source, path.basename(file), project.projectName as ScriptProfile)
              : source.replace(/^\uFEFF/, ""),
          catch: mapFailure,
        });
      } else if (input.kind === "hotfix") {
        return yield* failure(
          "INVALID_UPDATE_SOURCE",
          "Für einen Hotfix muss eine gespeicherte Update-Datei ausgewählt werden.",
        );
      }
      const target = path.join(
        project.root,
        input.kind === "update" ? project.updateDirectory : project.hotfixDirectory,
      );
      const now = yield* Clock.currentTimeMillis;
      // Vor SVN-Zugriff sämtliche Inhalte prüfen; ungültige Eingaben dürfen keine Arbeitskopie ändern.
      yield* Effect.try({
        try: () =>
          renderScript({
            ...input,
            profile: project.projectName as ScriptProfile,
            body,
            label: "0000",
            date: "01.01.2000",
            metadata: input,
          }),
        catch: mapFailure,
      });
      yield* updateSvn(target);
      const names = yield* scriptNames(target);
      const actual = yield* Effect.try({
        try: () => nextNumber(names, input.kind),
        catch: mapFailure,
      });
      const date = DateTime.format(DateTime.makeUnsafe(now), {
        locale: "de-DE",
        timeZone: "Europe/Berlin",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      });
      const rendered = yield* Effect.try({
        try: () =>
          renderScript({
            ...input,
            profile: project.projectName as ScriptProfile,
            body,
            label: actual.label,
            date,
            metadata: input,
          }),
        catch: mapFailure,
      });
      if (new TextEncoder().encode(rendered.content).byteLength > 1_000_000)
        return yield* failure("SCRIPT_TOO_LARGE", "Das erzeugte Script überschreitet 1 MB.");
      const result: Preview = {
        id: NodeCrypto.randomBytes(24).toString("hex"),
        number: actual.number,
        relativePath: `${path.relative(project.root, target).replaceAll(path.sep, "/")}/${rendered.filename}`,
        content: rendered.content,
        hash: digest(rendered.content),
        duplicateNumbers: actual.duplicateNumbers,
      };
      for (const [id, item] of previews) {
        if (
          item.expires < now ||
          (item.owner === owner && item.root === project.root && item.input.kind === input.kind)
        )
          previews.delete(id);
      }
      for (const [id, item] of created) if (item.expires < now) created.delete(id);
      if (previews.size >= 32)
        return yield* failure(
          "PREVIEW_LIMIT",
          "Zu viele offene Vorschauen. Vorhandene Vorschau bestätigen oder später erneut versuchen.",
        );
      previews.set(result.id, {
        result,
        input,
        root: project.root,
        owner,
        expires: now + 15 * 60_000,
        sourceHash,
        directory: target,
      });
      return result;
    },
    lock.withPermits(1),
    Effect.mapError(mapFailure),
  );

  const validatePreviewFiles = Effect.fn("MggmDbScriptService.validatePreviewFiles")(function* (
    project: DbContext,
    item: { directory: string; input: PreviewInput; sourceHash: string | null },
  ) {
    const currentDirectory = yield* fs.realPath(
      path.join(
        project.root,
        item.input.kind === "update" ? project.updateDirectory : project.hotfixDirectory,
      ),
    );
    if (currentDirectory !== item.directory)
      return yield* failure("PREVIEW_STALE", "Das Zielverzeichnis wurde geändert.");
    if (item.input.sourcePath) {
      const file = yield* resolveFile(project.root, item.input.sourcePath);
      if (digest(yield* readSql(file)) !== item.sourceHash)
        return yield* failure(
          "SOURCE_CHANGED",
          "Die SQL-Quelldatei wurde seit der Vorschau geändert.",
        );
    }
  });

  const create = Effect.fn("MggmDbScriptService.create")(
    function* (input: typeof MggmDbCreateInput.Type, owner: string) {
      const project = yield* context(input);
      const now = yield* Clock.currentTimeMillis;
      const previous = created.get(input.previewId);
      if (
        previous &&
        previous.owner === owner &&
        previous.root === project.root &&
        previous.expires >= now &&
        previous.result.hash === input.hash
      ) {
        const content = yield* readSql(
          yield* resolveFile(project.root, previous.result.relativePath),
        );
        if (digest(content) !== input.hash)
          return yield* failure("SOURCE_CHANGED", "Die bereits erzeugte Datei wurde geändert.");
        return previous.result;
      }
      const item = previews.get(input.previewId);
      if (
        !item ||
        item.owner !== owner ||
        item.root !== project.root ||
        item.result.hash !== input.hash ||
        item.expires < now
      ) {
        return yield* failure(
          "PREVIEW_STALE",
          "Vorschau fehlt, ist abgelaufen oder gehört zu einem anderen Kontext. Bitte aktualisieren.",
        );
      }
      yield* validatePreviewFiles(project, item);
      yield* updateSvn(item.directory);
      const names = yield* scriptNames(item.directory);
      const next = yield* Effect.try({
        try: () => nextNumber(names, item.input.kind),
        catch: mapFailure,
      });
      if (next.number !== item.result.number)
        return yield* failure(
          "PREVIEW_STALE",
          "Die nächste Scriptnummer hat sich geändert. Vorschau aktualisieren.",
        );
      // SVN und die Bestandsprüfung können die Quelle ändern; unmittelbar vor dem Schreiben erneut prüfen.
      yield* validatePreviewFiles(project, item);
      yield* fs
        .writeFileString(path.join(project.root, item.result.relativePath), item.result.content, {
          flag: "wx",
        })
        .pipe(
          Effect.mapError(() =>
            failure(
              "FILE_EXISTS",
              "Datei konnte nicht exklusiv erstellt werden. Vorhandene Dateien werden nicht überschrieben.",
            ),
          ),
        );
      previews.delete(input.previewId);
      created.set(input.previewId, {
        result: item.result,
        root: item.root,
        owner,
        expires: now + 15 * 60_000,
      });
      return item.result;
    },
    lock.withPermits(1),
    Effect.mapError(mapFailure),
  );

  return MggmDbScriptService.of({ context, readSource, preview, create });
});

export const layer = Layer.effect(MggmDbScriptService, make);
