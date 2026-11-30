import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as Redacted from "effect/Redacted";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ProcessRunner from "../processRunner.ts";
import * as DbScripts from "./MggmDbScriptService.ts";
import * as PdSecrets from "../environment/PdSecrets.ts";
import { PdSecretsError } from "@t3tools/contracts";

const credentials = Layer.mock(PdSecrets.PdSecrets, {
  svnCredentials: () =>
    Effect.succeed(Redacted.make({ username: "synthetic-user", password: "synthetic-password" })),
});

const runner = Layer.succeed(
  ProcessRunner.ProcessRunner,
  ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.sync(() => {
        expect(input.command).toBe("svn");
        expect(["update", "status"]).toContain(input.args[0]);
        if (input.args[0] === "update") {
          expect(input.args).toContain("--password-from-stdin");
          expect(input.args).toContain("--no-auth-cache");
          expect(input.args).not.toContain("synthetic-password");
          expect(input.stdin).toBe("synthetic-password\n");
        }
        return {
          stdout: "",
          stderr: "",
          code: 0 as ChildProcessSpawner.ExitCode,
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  }),
);
const testLayer = DbScripts.layer.pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provide(runner),
  Layer.provide(credentials),
  Layer.provideMerge(NodeServices.layer),
);
const setup = Effect.fn("setupDbScriptProject")(function* (profile = "OPS") {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-db-script-" });
  const root = path.join(parent, profile);
  yield* fs.makeDirectory(path.join(root, "database", "Updates"), { recursive: true });
  yield* fs.makeDirectory(path.join(root, "database", "hotfixes"), { recursive: true });
  yield* sql`CREATE TABLE IF NOT EXISTS projection_projects (project_id TEXT PRIMARY KEY, workspace_root TEXT, deleted_at TEXT)`;
  const projectId = ProjectId.make(root);
  yield* sql`INSERT INTO projection_projects(project_id, workspace_root) VALUES (${projectId}, ${root})`;
  const input = {
    projectId,
    kind: "update" as const,
    sql: "select 1;",
    sourcePath: "",
    scriptName: "test_example",
    description: "Änderung",
    author: "Test Entwickler",
    caseNumber: "",
  };
  return { root, input, fs, path, service: yield* DbScripts.MggmDbScriptService };
});

it.layer(testLayer)("MGGM Scriptdateien", (it) => {
  it.effect(
    "erstellt Hotfixdateien aus SQL-Text und freien SQL-Dateien ohne die Quelle zu ändern",
    () =>
      Effect.gen(function* () {
        for (const profile of ["OPS", "OMS", "PU"]) {
          const { service, input, fs, root, path } = yield* setup(profile);
          const body = "-- Markierter Ausschnitt\nselect 2;";
          const fromText = yield* service.preview({ ...input, kind: "hotfix", sql: body }, "owner");
          expect(fromText.relativePath).toContain("database/hotfixes/hotfix0001_");
          expect(fromText.content).toContain("select 2;");
          expect(fromText.content).toContain("INSERT INTO global.t_dbhotfixes");
          const sourcePath = "draft.sql";
          yield* fs.writeFileString(path.join(root, sourcePath), body);
          const fromFile = yield* service.preview(
            { ...input, kind: "hotfix", sourcePath },
            "owner",
          );
          yield* service.create(
            { projectId: input.projectId, previewId: fromFile.id, hash: fromFile.hash },
            "owner",
          );
          expect(yield* fs.readFileString(path.join(root, sourcePath))).toBe(body);
          const invalid = yield* service
            .preview(
              {
                ...input,
                kind: "hotfix",
                sql: "insert into global.t_dbupdates(version, kommentar) values (1, 'test');",
              },
              "owner",
            )
            .pipe(Effect.flip);
          expect(invalid.code).toBe("REGISTRATION_IN_SOURCE");
        }
      }),
  );
  it.effect("verlangt die pd-secrets-Anmeldung ohne SVN oder Dateierstellung zu starten", () =>
    Effect.gen(function* () {
      const { input, fs, root, path } = yield* setup();
      const service = yield* DbScripts.MggmDbScriptService.pipe(
        Effect.provide(
          Layer.fresh(
            DbScripts.layer.pipe(
              Layer.provide(runner),
              Layer.provide(
                Layer.mock(PdSecrets.PdSecrets, {
                  svnCredentials: () =>
                    Effect.fail(new PdSecretsError({ reason: "svn_cache_disconnected" })),
                }),
              ),
            ),
          ),
        ),
      );
      const error = yield* service.preview(input, "owner").pipe(Effect.flip);
      expect(error.code).toBe("SVN_LOGIN_REQUIRED");
      expect(error.message).toContain("pd-secrets login");
      expect(yield* fs.readDirectory(path.join(root, "database", "Updates"))).toEqual([]);
    }),
  );
  it.effect("unterscheidet SVN-Fehler und gibt keine Prozessausgabe mit Zugangsdaten zurück", () =>
    Effect.gen(function* () {
      for (const [stderr, expected] of [
        ["E215004 synthetic-password", "SVN_AUTH_FAILED"],
        ["E155004", "SVN_WORKING_COPY_LOCKED"],
        ["E155007", "SVN_WORKING_COPY_INVALID"],
        ["E230001", "SVN_CERTIFICATE_FAILED"],
        ["E170013", "SVN_UPDATE_FAILED"],
      ]) {
        const { input } = yield* setup();
        const service = yield* DbScripts.MggmDbScriptService.pipe(
          Effect.provide(
            Layer.fresh(
              DbScripts.layer.pipe(
                Layer.provide(credentials),
                Layer.provide(
                  Layer.mock(ProcessRunner.ProcessRunner, {
                    run: () =>
                      Effect.succeed({
                        stdout: "",
                        stderr: stderr!,
                        code: 1 as ChildProcessSpawner.ExitCode,
                        timedOut: false,
                        stdoutTruncated: false,
                        stderrTruncated: false,
                        stdoutInvalidUtf8: false,
                        stderrInvalidUtf8: false,
                      }),
                  }),
                ),
              ),
            ),
          ),
        );
        const error = yield* service.preview(input, "owner").pipe(Effect.flip);
        expect(error.code).toBe(expected);
        expect(JSON.stringify(error)).not.toContain("synthetic-password");
      }
    }),
  );
  it.effect("sperrt bei Zeitüberschreitung, unvollständiger Ausgabe und SVN-Konflikten", () =>
    Effect.gen(function* () {
      for (const [mode, expected] of [
        ["timeout", "SVN_TIMEOUT"],
        ["truncated", "SVN_STATUS_FAILED"],
        ["conflict", "SVN_CONFLICT"],
      ]) {
        const { input } = yield* setup();
        const service = yield* DbScripts.MggmDbScriptService.pipe(
          Effect.provide(
            Layer.fresh(
              DbScripts.layer.pipe(
                Layer.provide(credentials),
                Layer.provide(
                  Layer.mock(ProcessRunner.ProcessRunner, {
                    run: (request) =>
                      Effect.succeed({
                        stdout:
                          request.args[0] === "status" && mode === "conflict"
                            ? '<status><wc-status item="conflicted"/></status>'
                            : "",
                        stderr: "",
                        code: 0 as ChildProcessSpawner.ExitCode,
                        timedOut: mode === "timeout",
                        stdoutTruncated: mode === "truncated",
                        stderrTruncated: false,
                        stdoutInvalidUtf8: false,
                        stderrInvalidUtf8: false,
                      }),
                  }),
                ),
              ),
            ),
          ),
        );
        expect((yield* service.preview(input, "owner").pipe(Effect.flip)).code).toBe(expected);
      }
    }),
  );
  it.effect(
    "meldet eine Zeitüberschreitung der SVN-Statusprüfung statt eines Dateizugriffsfehlers",
    () =>
      Effect.gen(function* () {
        const { input } = yield* setup();
        const service = yield* DbScripts.MggmDbScriptService.pipe(
          Effect.provide(
            Layer.fresh(
              DbScripts.layer.pipe(
                Layer.provide(credentials),
                Layer.provide(
                  Layer.mock(ProcessRunner.ProcessRunner, {
                    run: (request) =>
                      request.args[0] === "status"
                        ? Effect.fail(
                            new ProcessRunner.ProcessTimeoutError({
                              command: "svn",
                              argumentCount: request.args.length,
                              timeoutMs: 15000,
                            }),
                          )
                        : Effect.succeed({
                            stdout: "",
                            stderr: "",
                            code: 0 as ChildProcessSpawner.ExitCode,
                            timedOut: false,
                            stdoutTruncated: false,
                            stderrTruncated: false,
                            stdoutInvalidUtf8: false,
                            stderrInvalidUtf8: false,
                          }),
                  }),
                ),
              ),
            ),
          ),
        );
        expect((yield* service.preview(input, "owner").pipe(Effect.flip)).code).toBe(
          "SVN_STATUS_TIMEOUT",
        );
      }),
  );
  it.effect("erstellt Vorschau ohne Datei und schreibt danach genau einmal", () =>
    Effect.gen(function* () {
      const { service, input, fs, path, root } = yield* setup();
      const preview = yield* service.preview(input, "owner");
      expect(yield* fs.exists(path.join(root, preview.relativePath))).toBe(false);
      yield* service.create(
        { projectId: input.projectId, previewId: preview.id, hash: preview.hash },
        "owner",
      );
      const bytes = yield* fs.readFile(path.join(root, preview.relativePath));
      expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)).toBe(preview.content);
      const again = yield* service.create(
        { projectId: input.projectId, previewId: preview.id, hash: preview.hash },
        "owner",
      );
      expect(again.relativePath).toBe(preview.relativePath);
    }),
  );
  it.effect("bindet Bestätigung an Benutzer und Hash", () =>
    Effect.gen(function* () {
      const { service, input } = yield* setup();
      const preview = yield* service.preview(input, "owner");
      const rejected = yield* service
        .create({ projectId: input.projectId, previewId: preview.id, hash: preview.hash }, "other")
        .pipe(Effect.flip);
      expect(rejected.code).toBe("PREVIEW_STALE");
      const wrongHash = yield* service
        .create({ projectId: input.projectId, previewId: preview.id, hash: "wrong" }, "owner")
        .pipe(Effect.flip);
      expect(wrongHash.code).toBe("PREVIEW_STALE");
    }),
  );
  it.effect("weist eine abgelaufene Vorschau zurück", () =>
    Effect.gen(function* () {
      const { service, input } = yield* setup();
      const preview = yield* service.preview(input, "owner");
      yield* TestClock.adjust("16 minutes");
      expect(
        (yield* service
          .create(
            { projectId: input.projectId, previewId: preview.id, hash: preview.hash },
            "owner",
          )
          .pipe(Effect.flip)).code,
      ).toBe("PREVIEW_STALE");
    }),
  );
  it.effect("erkennt eine nach Vorschau ausgetauschte BOM als Inhaltsänderung", () =>
    Effect.gen(function* () {
      const { service, input, fs, path, root } = yield* setup();
      yield* fs.writeFileString(path.join(root, "source.sql"), "\uFEFFselect 1;");
      const preview = yield* service.preview({ ...input, sourcePath: "source.sql" }, "owner");
      yield* fs.writeFileString(path.join(root, "source.sql"), "select 1;");
      expect(
        (yield* service
          .create(
            { projectId: input.projectId, previewId: preview.id, hash: preview.hash },
            "owner",
          )
          .pipe(Effect.flip)).code,
      ).toBe("SOURCE_CHANGED");
    }),
  );
  it.effect("weist aus dem Projekt ausbrechende symbolische Links zurück", () =>
    Effect.gen(function* () {
      const { service, input, fs, path, root } = yield* setup();
      const outside = path.join(path.dirname(root), "outside.sql");
      yield* fs.writeFileString(outside, "select 1;");
      yield* fs.symlink(outside, path.join(root, "link.sql"));
      expect(
        (yield* service
          .readSource({ projectId: input.projectId, relativePath: "link.sql" })
          .pipe(Effect.flip)).code,
      ).toBe("INVALID_SOURCE");
    }),
  );
  it.effect("überschreibt keine zwischenzeitlich belegte Nummer", () =>
    Effect.gen(function* () {
      const { service, input, fs, path, root } = yield* setup();
      const preview = yield* service.preview(input, "owner");
      yield* fs.writeFileString(
        path.join(root, "database/Updates/update0001_concurrent.sql"),
        "original",
      );
      const rejected = yield* service
        .create({ projectId: input.projectId, previewId: preview.id, hash: preview.hash }, "owner")
        .pipe(Effect.flip);
      expect(rejected.code).toBe("PREVIEW_STALE");
      expect(yield* fs.exists(path.join(root, preview.relativePath))).toBe(false);
    }),
  );
  it.effect("zählt Verzeichnisse mit SQL-Dateinamen nicht als Scripts", () =>
    Effect.gen(function* () {
      const { service, input, fs, path, root } = yield* setup();
      yield* fs.makeDirectory(path.join(root, "database/Updates/update9999_directory.sql"));
      expect((yield* service.preview(input, "owner")).number).toBe(1);
    }),
  );
  it.effect("erkennt nach Vorschau geänderte Quelldatei", () =>
    Effect.gen(function* () {
      const { service, input, fs, path, root } = yield* setup();
      yield* fs.writeFileString(path.join(root, "source.sql"), "select 1;");
      const preview = yield* service.preview({ ...input, sourcePath: "source.sql" }, "owner");
      yield* fs.writeFileString(path.join(root, "source.sql"), "select 2;");
      expect(
        (yield* service
          .create(
            { projectId: input.projectId, previewId: preview.id, hash: preview.hash },
            "owner",
          )
          .pipe(Effect.flip)).code,
      ).toBe("SOURCE_CHANGED");
    }),
  );
  it.effect("verwirft während des erneuten SVN-Abgleichs geänderte Quellen vor dem Schreiben", () =>
    Effect.gen(function* () {
      const { input, fs, path, root } = yield* setup();
      const sourcePath = "database/Updates/source.sql";
      const source = path.join(root, sourcePath);
      yield* fs.writeFileString(source, "select 1;");
      let updates = 0;
      const controlledRunner = ProcessRunner.ProcessRunner.of({
        run: (request) =>
          Effect.gen(function* () {
            if (request.args[0] === "update" && ++updates === 2)
              yield* fs.writeFileString(source, "select 2;").pipe(Effect.orDie);
            return {
              stdout: "",
              stderr: "",
              code: 0 as ChildProcessSpawner.ExitCode,
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            };
          }),
      });
      const service = yield* DbScripts.MggmDbScriptService.pipe(
        Effect.provide(
          Layer.fresh(
            DbScripts.layer.pipe(
              Layer.provide(credentials),
              Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, controlledRunner)),
            ),
          ),
        ),
      );
      const preview = yield* service.preview({ ...input, sourcePath }, "owner");
      const result = yield* service
        .create({ projectId: input.projectId, previewId: preview.id, hash: preview.hash }, "owner")
        .pipe(Effect.flip);
      expect(result.code).toBe("SOURCE_CHANGED");
      expect(yield* fs.exists(path.join(root, preview.relativePath))).toBe(false);
    }),
  );
  it.effect("weist Traversal und absolute Quellen zurück", () =>
    Effect.gen(function* () {
      const { service, input } = yield* setup();
      for (const relativePath of ["../outside.sql", "/tmp/outside.sql", "..\\outside.sql"]) {
        expect(
          (yield* service
            .readSource({ projectId: input.projectId, relativePath })
            .pipe(Effect.flip)).code,
        ).toBe("INVALID_SOURCE");
      }
    }),
  );
  it.effect("übernimmt den verknüpften Fall nur vom zugeordneten Projektthread", () =>
    Effect.gen(function* () {
      const { service, input, root } = yield* setup();
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE IF NOT EXISTS orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY, project_id TEXT, deleted_at TEXT)`;
      yield* sql`CREATE TABLE IF NOT EXISTS fogbugz_threads(thread_id TEXT PRIMARY KEY, case_id INTEGER)`;
      const threadId = ThreadId.make(root);
      yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id, project_id) VALUES (${threadId}, ${input.projectId})`;
      yield* sql`INSERT INTO fogbugz_threads(thread_id, case_id) VALUES (${threadId}, 60321)`;
      expect((yield* service.context({ projectId: input.projectId, threadId })).caseId).toBe(60321);
      yield* sql`UPDATE orchestration_v2_projection_threads SET project_id = 'other-project' WHERE thread_id = ${threadId}`;
      expect(
        (yield* service.context({ projectId: input.projectId, threadId }).pipe(Effect.flip)).code,
      ).toBe("PROJECT_MISMATCH");
    }),
  );
  it.effect("weist ungültiges UTF-8 ausdrücklich zurück", () =>
    Effect.gen(function* () {
      const { service, input, fs, path, root } = yield* setup();
      yield* fs.writeFile(path.join(root, "invalid.sql"), new Uint8Array([0xe4]));
      expect(
        (yield* service
          .readSource({ projectId: input.projectId, relativePath: "invalid.sql" })
          .pipe(Effect.flip)).code,
      ).toBe("SOURCE_ENCODING_INVALID");
    }),
  );
  it.effect("begrenzt UTF-8-Dateibytes statt nur JavaScript-Zeichen", () =>
    Effect.gen(function* () {
      const { service, input } = yield* setup();
      const rejected = yield* service
        .preview({ ...input, sql: `select '${"ä".repeat(510_000)}';` }, "owner")
        .pipe(Effect.flip);
      expect(rejected.code).toBe("SCRIPT_TOO_LARGE");
    }),
  );
  it.effect("bietet unabhängig von Batchdateien ausschließlich Script-Erstellung an", () =>
    Effect.gen(function* () {
      const { service, input, fs, path, root } = yield* setup();
      const before = yield* service.context(input);
      yield* fs.writeFileString(
        path.join(root, "database/hotfix.bat"),
        "This fixture is never executed.",
      );
      const context = yield* service.context(input);
      expect(context).toEqual(before);
      expect(context).not.toHaveProperty("batchExists");
      expect(context).not.toHaveProperty("executionReason");
    }),
  );
  it.effect("erstellt einen Hotfix aus der gespeicherten Update-Datei ohne deren Änderung", () =>
    Effect.gen(function* () {
      const { service, input, fs, path, root } = yield* setup("OMS");
      const update = yield* service.preview(input, "owner");
      yield* service.create(
        { projectId: input.projectId, previewId: update.id, hash: update.hash },
        "owner",
      );
      for (const name of ["hotfix2522_first.sql", "hotfix2522_second.sql", "hotfix2527_last.sql"]) {
        yield* fs.writeFileString(path.join(root, "database/hotfixes", name), "select 1;");
      }
      const hotfix = yield* service.preview(
        { ...input, kind: "hotfix", sourcePath: update.relativePath },
        "owner",
      );
      expect(hotfix.content).toContain("hotfix_nummer, database_version");
      expect(hotfix.number).toBe(2528);
      expect(hotfix).toHaveProperty("duplicateNumbers", [2522]);
      const saved = yield* service.create(
        { projectId: input.projectId, previewId: hotfix.id, hash: hotfix.hash },
        "owner",
      );
      expect(saved.relativePath).toContain("hotfix2528_");
      expect(
        yield* fs.readFileString(path.join(root, "database/hotfixes/hotfix2522_first.sql")),
      ).toBe("select 1;");
      expect(
        new TextDecoder("utf-8", { ignoreBOM: true }).decode(
          yield* fs.readFile(path.join(root, update.relativePath)),
        ),
      ).toBe(update.content);
    }),
  );
  it.effect("erzeugt für KLIMM Updates und sperrt das unbelegte Hotfixformat", () =>
    Effect.gen(function* () {
      const { service, input } = yield* setup("KLIMM");
      expect((yield* service.preview(input, "owner")).content).toContain("t_dbupdates");
      expect(
        (yield* service.preview({ ...input, kind: "hotfix" }, "owner").pipe(Effect.flip)).code,
      ).toBe("SCRIPT_PROFILE_UNRESOLVED");
    }),
  );
});

it.live("prüft die Erstellung gegen ein echtes isoliertes SVN-Testrepository", () =>
  Effect.gen(function* () {
    const { input, path, root, fs } = yield* setup();
    const actualRunner = yield* ProcessRunner.ProcessRunner.pipe(
      Effect.provide(ProcessRunner.layer),
    );
    const repository = path.join(path.dirname(root), "repository");
    const archive = path.join(root, "database/Updates/Archiv/example.sql");
    yield* fs.makeDirectory(path.dirname(archive), { recursive: true });
    yield* fs.writeFileString(archive, "select 1;");
    for (const invocation of [
      { command: "svnadmin", args: ["create", repository] },
      {
        command: "svn",
        args: ["import", root, `file://${repository}`, "-m", "Isolierte Testfixture"],
      },
      { command: "svn", args: ["checkout", `file://${repository}`, root, "--force"] },
    ]) {
      expect((yield* actualRunner.run(invocation)).code).toBe(0);
    }
    const peer = path.join(path.dirname(root), "peer");
    expect(
      (yield* actualRunner.run({
        command: "svn",
        args: ["checkout", `file://${repository}`, peer],
      })).code,
    ).toBe(0);
    const incoming = path.join(peer, "database/Updates/update0041_existing.sql");
    yield* fs.writeFileString(incoming, "select 1;");
    yield* fs.writeFileString(path.join(peer, "database/Updates/Archiv/example.sql"), "select 2;");
    expect((yield* actualRunner.run({ command: "svn", args: ["add", incoming] })).code).toBe(0);
    expect(
      (yield* actualRunner.run({
        command: "svn",
        args: ["commit", peer, "-m", "Nur lokales SVN-Testrepository"],
      })).code,
    ).toBe(0);
    const service = yield* DbScripts.MggmDbScriptService.pipe(
      Effect.provide(
        Layer.fresh(
          DbScripts.layer.pipe(Layer.provide(ProcessRunner.layer), Layer.provide(credentials)),
        ),
      ),
    );
    const preview = yield* service.preview(input, "owner");
    expect(preview.number).toBe(42);
    expect(yield* fs.readFileString(archive)).toBe("select 1;");
    const result = yield* service.create(
      { projectId: input.projectId, previewId: preview.id, hash: preview.hash },
      "owner",
    );
    expect(result.relativePath).toContain("update0042_test_example.sql");
    expect(yield* fs.readFileString(archive)).toBe("select 1;");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
