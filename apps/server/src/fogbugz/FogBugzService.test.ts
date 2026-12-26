import { EnvironmentId, ProjectId, ThreadId, CommandId } from "@t3tools/contracts/baseSchemas";
import { ServerSettingsError } from "@t3tools/contracts/settings";
import { ServerProvider } from "@t3tools/contracts/server";
import { UsageLimitSourceSnapshot } from "@t3tools/contracts/providerUsageLimits";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";
import * as Sqlite from "../persistence/Sqlite.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import * as KiStatistik from "./KiStatistik.ts";
import { FogBugzService, layer } from "./FogBugzService.ts";
import { createThread } from "./FogBugzThreads.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { liveThreadsLayer } from "../mcp/McpToolAccess.testkit.ts";
import * as OrchestratorHandlers from "../mcp/toolkits/orchestrator/handlers.ts";
import { OrchestratorToolkit } from "../mcp/toolkits/orchestrator/tools.ts";

const decodeServerProvider = Schema.decodeSync(ServerProvider);
const decodeUsageLimitSource = Schema.decodeSync(UsageLimitSourceSnapshot);
const projectId = ProjectId.make("project-fogbugz");
const threadId = ThreadId.make("thread-fogbugz");
const credentials = {
  baseUrl: "https://fogbugz.example/",
  username: "test@example.test",
  password: "private-password",
};
const caseXml = (
  id: number,
  project: number,
  assigned = 7,
  notified = "",
  updated = "2026-01-01T00:00:00Z",
  area = 1,
) =>
  `<case ixBug="${id}"><ixBug>${id}</ixBug><sTitle>Case ${id}</sTitle><ixProject>${project}</ixProject><ixArea>${area}</ixArea><sProject>Project ${project}</sProject><sStatus>1 ToDo</sStatus><fOpen>true</fOpen><ixPersonAssignedTo>${assigned}</ixPersonAssignedTo><sPersonAssignedTo>Person ${assigned}</sPersonAssignedTo><ixPriority>2</ixPriority><sPriority>Normal</sPriority><ixCategory>1</ixCategory><sCategory>Bug</sCategory><dtOpened>2025-12-01T00:00:00Z</dtOpened><dtCaseNotified>${notified}</dtCaseNotified><dtLastUpdated>${updated}</dtLastUpdated></case>`;

function fixture() {
  const secrets = new Map<string, Uint8Array>();
  const secretLayer = Layer.mock(ServerSecretStore)({
    get: (name) => Effect.succeed(Option.fromNullishOr(secrets.get(name))),
    set: (name, value) =>
      Effect.sync(() => {
        secrets.set(name, value);
      }),
    remove: (name) =>
      Effect.sync(() => {
        secrets.delete(name);
      }),
  });
  const requests: URLSearchParams[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const params = new URLSearchParams(String(init?.body));
    requests.push(params);
    const command = params.get("cmd");
    const content =
      command === "browserSession"
        ? params.has("token")
          ? "<session><ixPerson>7</ixPerson></session>"
          : '<error code="10">POST token required</error>'
        : command === "caseGitRepository" && params.get("ixBug") === "0"
          ? '<error code="13">No access to case files</error>'
          : command === "caseGitRepository"
            ? '<caseGit><![CDATA[{"repositoryId":"f3e37008-65d3-4cd5-8276-6cfdcc8b8901","canWrite":true,"limits":{"fileBytes":26214400,"groupBytes":104857600,"groupFiles":100,"repositoryBytes":524288000}}]]></caseGit>'
            : command === "logon"
              ? "<token>private-token</token>"
              : command === "viewPerson"
                ? "<person><ixPerson>7</ixPerson><sFullName>Test Person</sFullName></person>"
                : command === "listCaseReleases"
                  ? "<releaseResult><internal>true</internal></releaseResult>"
                  : command === "listProjects"
                    ? "<projects><project><ixProject>12</ixProject><sProject>Project 12</sProject></project></projects><projectGroups><membership><ixProject>12</ixProject><ixProjectGroup>3</ixProjectGroup><sProjectGroup>MGGM</sProjectGroup></membership></projectGroups>"
                    : command === "listCategories"
                      ? "<categories><category><ixCategory>1</ixCategory><nIconType>1</nIconType></category></categories>"
                      : command === "search"
                        ? params.get("cols")?.split(",").includes("events")
                          ? "<cases><case><ixBug>42</ixBug><events><event><ixBugEvent>501</ixBugEvent><sPerson>Test Person</sPerson><dt>2026-10-29T10:00:00Z</dt><s>Required behavior</s><sVerb>Edited</sVerb><sChanges>Priority changed</sChanges></event></events></case></cases>"
                          : `<cases>${params.get("q") === "42" ? caseXml(42, 12) : caseXml(42, 12) + caseXml(43, 99) + caseXml(44, 12, 8)}</cases>`
                        : "";
    return new Response(`<response>${content}</response>`, {
      headers:
        command === "browserSession" && params.has("token")
          ? { "set-cookie": "fbToken=test-session; HttpOnly" }
          : {},
    });
  });
  const dependencies = Layer.merge(Sqlite.layerMemory, secretLayer).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return {
    secrets,
    requests,
    fetch,
    dependencies,
    service: layer.pipe(Layer.provide(dependencies)),
  };
}

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at) VALUES (${projectId}, 'Test project', '/tmp/fogbugz-test', '[]', '2026-01-01', '2026-01-01')`;
  yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json) VALUES (${threadId}, ${projectId}, 'Existing thread', 'codex', 'full-access', 'default', '2026-01-01', '2026-01-01', '{}')`;
});

describe("FogBugz integration persistence and access", () => {
  it.effect(
    "sends only MGGM measurements every fifteen minutes and isolates pending tokens by connection",
    () => {
      const test = fixture();
      const checkedAt = "2026-04-10T00:00:00.000Z";
      const providers = [
        "team@MGGM-SOFTWARE.DE",
        "private@example.org",
        "other@mggm-software.de.example",
        undefined,
      ].map((email, index) =>
        decodeServerProvider({
          instanceId: "codex-" + index,
          driver: "codex",
          enabled: true,
          installed: true,
          version: null,
          status: "ready",
          auth: { status: "authenticated", email },
          checkedAt,
          models: [],
          usageLimits: {
            checkedAt,
            credentialFingerprint: "private",
            windows: [{ id: "weekly", kind: "weekly", label: "Week", usedPercent: 21 }],
          },
        }),
      );
      const aktualisieren = vi.fn(() => Effect.void);
      const quelle = decodeUsageLimitSource({
        id: "hub",
        kind: "cliproxy",
        label: "Hub",
        checkedAt,
        accounts: ["team@mggm-software.de", "private@example.org"].map((email) => ({
          id: email,
          driver: "codex",
          email,
          usageLimits: {
            checkedAt,
            windows: [],
            resetCredits: { availableCount: 2, nextCreditId: "private" },
          },
        })),
      });
      const statistik = KiStatistik.layer.pipe(
        Layer.provide(
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed(providers),
            refreshUsageLimits: aktualisieren,
          }),
        ),
        Layer.provide(
          Layer.mock(UsageLimitSources.UsageLimitSources)({ current: Effect.succeed([quelle]) }),
        ),
        Layer.provideMerge(test.service),
      );
      return Effect.gen(function* () {
        using fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
        const service = yield* FogBugzService;
        const erfassung = yield* KiStatistik.KiStatistik;
        const erfassen = Effect.forEach(providers, (provider) =>
          erfassung.erfassen(provider.instanceId, {
            usageScope: "main_agent",
            hasSubagents: false,
            usageStatus: "complete",
            inputTokens: 25,
            cachedInputTokens: 20,
            outputTokens: 10,
            reasoningTokens: 5,
          }),
        );
        yield* erfassen;
        yield* TestClock.adjust("15 minutes");
        expect(fetch).not.toHaveBeenCalled();
        expect(aktualisieren).not.toHaveBeenCalled();
        yield* service.connect(credentials);
        yield* erfassen;
        fetch.mockClear();
        yield* TestClock.adjust("14 minutes");
        expect(fetch).not.toHaveBeenCalled();
        fetch.mockRejectedValueOnce(new Error("offline"));
        yield* TestClock.adjust("1 minute");
        const body = new URLSearchParams(String(fetch.mock.calls[0]![1]!.body));
        expect(aktualisieren.mock.calls).toEqual([[providers[0]!.instanceId]]);
        expect(body.get("cmd")).toBe("kiStatistik");
        expect(body.get("messungen")).not.toContain("private");
        expect(JSON.parse(body.get("messungen")!)).toEqual([
          expect.objectContaining({
            konto: "team@mggm-software.de",
            resets: 2,
            fenster: [{ id: "weekly", name: "Week", prozent: 21, reset: null }],
          }),
          expect.objectContaining({ konto: "team@mggm-software.de", eingang: 25, ausgang: 10 }),
        ]);
        fetch.mockResolvedValueOnce(
          new Response("<response><angenommen>2</angenommen></response>"),
        );
        yield* TestClock.adjust("15 minutes");
        expect(String(fetch.mock.calls[1]![1]!.body)).toBe(body.toString());
        yield* service.kiStatistikSenden([]);
        expect(fetch).toHaveBeenCalledTimes(2);
        yield* erfassen;
        yield* service.disconnect();
        yield* service.connect(credentials);
        fetch.mockClear();
        yield* service.kiStatistikSenden([]);
        expect(fetch).not.toHaveBeenCalled();
      }).pipe(Effect.provide(statistik));
    },
  );

  it.effect("registers the verified endpoint once in persistent environment MCP settings", () => {
    const test = fixture();
    const settingsLayer = ServerSettings.layer.pipe(
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fogbugz-mcp-" })),
    );
    return Effect.gen(function* () {
      using fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
      const service = yield* FogBugzService;
      const settings = yield* ServerSettings.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const saved = () => fs.readFileString(config.settingsPath);
      const login = { ...credentials, baseUrl: "https://fogbugz.example/team" };
      const manual = {
        enabled: false,
        transport: { type: "http", url: "https://other.example/mcp", headers: [] },
      } as const;
      yield* settings.updateSettings({ mcpServers: { fogbugz: manual } });
      const initial = yield* saved();
      fetch.mockResolvedValueOnce(
        new Response('<response><error code="3">Denied</error></response>'),
      );
      expect((yield* Effect.flip(service.connect(login, settings.ensureHttpMcpServer))).code).toBe(
        "authentication",
      );
      expect(yield* saved()).toBe(initial);
      // Settings-only sessions can still connect without creating a tool for agents.
      yield* service.connect(login);
      expect(yield* saved()).toBe(initial);
      yield* service.connect({ ...login, password: "" }, settings.ensureHttpMcpServer);
      const registered = yield* saved();
      expect(JSON.parse(registered).mcpServers).toEqual({
        fogbugz: manual,
        "fogbugz-2": {
          enabled: true,
          transport: { type: "http", url: "https://fogbugz.example/team/mcp", headers: [] },
        },
      });
      expect(registered).not.toContain(credentials.password);
      expect(registered).not.toContain("private-token");
      yield* service.connect(login, settings.ensureHttpMcpServer);
      expect(yield* saved()).toBe(registered);
      // A manually named server retains its opt-out and registered OAuth client.
      const existing = {
        enabled: false,
        transport: {
          type: "http",
          url: "https://fogbugz.mggm-software.de/mcp/",
          headers: [],
          oauth: { clientId: "existing-client" },
        },
      } as const;
      yield* settings.updateSettings({ mcpServers: { personal: existing } });
      const before = yield* saved();
      yield* service.connect(
        { ...login, baseUrl: "https://fogbugz.mggm-software.de" },
        settings.ensureHttpMcpServer,
      );
      expect(yield* saved()).toBe(before);
      yield* settings.updateSettings({ mcpServers: { personal: null } });
      yield* service.connect(
        { ...login, baseUrl: "https://fogbugz.mggm-software.de" },
        settings.ensureHttpMcpServer,
      );
      yield* service.connect(
        { ...login, baseUrl: "https://fogbugz-test.mggm-software.de" },
        settings.ensureHttpMcpServer,
      );
      expect(JSON.parse(yield* saved()).mcpServers).toEqual({
        fogbugz: manual,
        "fogbugz-2": {
          enabled: true,
          transport: { type: "http", url: "https://fogbugz.example/team/mcp", headers: [] },
        },
        "fogbugz-live": {
          enabled: true,
          transport: { type: "http", url: "https://fogbugz.mggm-software.de/mcp", headers: [] },
        },
        "fogbugz-test": {
          enabled: true,
          transport: {
            type: "http",
            url: "https://fogbugz-test.mggm-software.de/mcp",
            headers: [],
          },
        },
      });
    }).pipe(
      Effect.provide(
        Layer.merge(test.service, settingsLayer).pipe(Layer.provideMerge(test.dependencies)),
      ),
    );
  });

  it.effect(
    "backfills HTTP MCP server once for pre-update FogBugz connections without resurrecting deletions or elevating settings-only connects",
    () => {
      const test = fixture();
      const settingsLayer = ServerSettings.layer.pipe(
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provideMerge(
          ServerConfig.layerTest(process.cwd(), { prefix: "fogbugz-mcp-backfill-" }),
        ),
      );
      return Effect.gen(function* () {
        using fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
        const service = yield* FogBugzService;
        const settings = yield* ServerSettings.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const sql = yield* SqlClient.SqlClient;
        const secrets = yield* ServerSecretStore;
        const saved = () => fs.readFileString(config.settingsPath);

        // No saved connection is a no-op.
        expect(yield* service.ensureExistingMcpServer(settings.ensureHttpMcpServer)).toBe(false);

        // Simulate a legacy pre-update row lacking $.mcpRegistration.
        const legacyConnection = {
          id: "legacy-conn-1",
          baseUrl: "https://fogbugz.mggm-software.de/",
          username: "dev@example.com",
          personId: 7,
          personName: "Dev User",
          authenticated: true,
        };
        yield* sql`INSERT INTO fogbugz_connection (id, payload) VALUES (1, ${JSON.stringify(legacyConnection)})`;

        // Missing token in secret store skips registration.
        expect(yield* service.ensureExistingMcpServer(settings.ensureHttpMcpServer)).toBe(false);

        yield* secrets.set("fogbugz-legacy-conn-1", new TextEncoder().encode("private-token"));

        // Failed registration does not set the marker so a later startup retries.
        const failed = yield* Effect.flip(
          service.ensureExistingMcpServer(() =>
            Effect.fail(
              new ServerSettingsError({
                settingsPath: config.settingsPath,
                operation: "write-file",
                cause: new Error("disk read-only"),
              }),
            ),
          ),
        );
        expect(failed.code).toBe("mcp_registration");

        // First successful startup backfill registers fogbugz-live.
        expect(yield* service.ensureExistingMcpServer(settings.ensureHttpMcpServer)).toBe(true);
        expect(JSON.parse(yield* saved()).mcpServers).toEqual({
          "fogbugz-live": {
            enabled: true,
            transport: { type: "http", url: "https://fogbugz.mggm-software.de/mcp", headers: [] },
          },
        });

        // Public status never exposes internal mcpRegistration field.
        const status = yield* service.status();
        expect(status.connection).not.toHaveProperty("mcpRegistration");

        // Capability updates preserve the marker as well as JSON object shape for capabilities.
        yield* service.test();
        yield* settings.updateSettings({ mcpServers: { "fogbugz-live": null } });
        expect(yield* service.ensureExistingMcpServer(settings.ensureHttpMcpServer)).toBe(false);
        expect(JSON.parse(yield* saved()).mcpServers ?? {}).toEqual({});
        expect((yield* settings.getSettings).mcpServers).toEqual({});

        // Auth invalidation via json_set also preserves the marker.
        fetch.mockResolvedValueOnce(
          new Response('<response><error code="3">Not logged on</error></response>'),
        );
        expect((yield* Effect.flip(service.projects())).code).toBe("authentication");
        expect(yield* service.ensureExistingMcpServer(settings.ensureHttpMcpServer)).toBe(false);

        // Pre-update row with an existing disabled/custom-named MCP server keeps settings untouched.
        const disabledEntry = {
          enabled: false,
          transport: {
            type: "http",
            url: "https://fogbugz-test.mggm-software.de/mcp/",
            headers: [],
          },
        } as const;
        yield* settings.updateSettings({ mcpServers: { "custom-fb": disabledEntry } });
        const beforeExisting = yield* saved();
        yield* sql`UPDATE fogbugz_connection SET payload = ${JSON.stringify({
          ...legacyConnection,
          id: "legacy-conn-2",
          baseUrl: "https://fogbugz-test.mggm-software.de/",
        })} WHERE id = 1`;
        yield* secrets.set("fogbugz-legacy-conn-2", new TextEncoder().encode("private-token"));
        expect(yield* service.ensureExistingMcpServer(settings.ensureHttpMcpServer)).toBe(true);
        expect(yield* saved()).toBe(beforeExisting);

        // A settings:write-only connect (without registerMcp) writes "skipped" so restart never escalates.
        yield* service.connect({ ...credentials, baseUrl: "https://unprivileged.example" });
        expect(yield* service.ensureExistingMcpServer(settings.ensureHttpMcpServer)).toBe(false);
        expect(JSON.parse(yield* saved()).mcpServers).toEqual({ "custom-fb": disabledEntry });
      }).pipe(
        Effect.provide(
          Layer.merge(test.service, settingsLayer).pipe(Layer.provideMerge(test.dependencies)),
        ),
      );
    },
  );

  it.effect("retains the saved connection and credential when MCP registration fails", () => {
    const test = fixture();
    return Effect.gen(function* () {
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
      const service = yield* FogBugzService;
      const existing = yield* service.connect(credentials);
      const denied = () =>
        Effect.fail(new ServerSettingsError({ settingsPath: "test", operation: "write-file" }));
      for (const password of ["", credentials.password]) {
        expect(
          (yield* Effect.flip(service.connect({ ...credentials, password }, denied))).code,
        ).toBe("mcp_registration");
        expect((yield* service.status()).connection?.id).toBe(existing.id);
        expect([...test.secrets.keys()]).toEqual([`fogbugz-${existing.id}`]);
        expect(test.requests.some((params) => params.get("cmd") === "logoff")).toBe(false);
      }
    }).pipe(Effect.provide(test.service));
  });

  it.effect(
    "attaches active project threads from a case without replacing a concurrent link",
    () => {
      const test = fixture();
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
        yield* seed;
        const sql = yield* SqlClient.SqlClient;
        const service = yield* FogBugzService;
        const connection = yield* service.connect(credentials);
        yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
        const account = { connectionId: connection.id, personId: 7, baseUrl: connection.baseUrl };
        const fall = { projectId, caseId: 42, ...account };
        const link = (id: ThreadId) => service.linkThread({ threadId: id, fall });
        const context = () =>
          service.caseContext({ projectId, caseId: 42, account, mitFallkopf: true });
        expect((yield* context()).projektVerknuepfungen).toEqual([]);
        expect(
          (yield* service.caseContext({ projectId, caseId: 42 })).projektVerknuepfungen,
        ).toBeUndefined();
        expect(
          (yield* Effect.flip(service.linkThread({ threadId, fall: { ...fall, personId: 8 } })))
            .code,
        ).toBe("case_conflict");
        expect(
          (yield* Effect.flip(service.linkThread({ threadId, fall: { ...fall, caseId: 43 } })))
            .code,
        ).toBe("project");
        expect((yield* Effect.flip(link(ThreadId.make("missing")))).code).toBe(
          "thread_link_conflict",
        );
        const fremdesProjekt = ProjectId.make("other-project");
        yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at) VALUES (${fremdesProjekt}, 'Other project', '/tmp/other', '[]', '2026-01-01', '2026-01-01')`;
        const weitere = ThreadId.make("second-thread");
        const fremd = ThreadId.make("other-thread");
        for (const [id, projekt] of [
          [weitere, projectId],
          [fremd, fremdesProjekt],
        ] as const) {
          yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json) VALUES (${id}, ${projekt}, ${id}, 'codex', 'full-access', 'default', '2026-01-01', '2026-01-01', '{}')`;
        }
        expect((yield* Effect.flip(link(fremd))).code).toBe("thread_link_conflict");
        yield* service.linkThread({ threadId: fremd, caseId: 42 });
        yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = '2026-01-02' WHERE thread_id = ${threadId}`;
        expect((yield* Effect.flip(link(threadId))).code).toBe("thread_link_conflict");
        yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = NULL WHERE thread_id = ${threadId}`;
        yield* link(threadId);
        yield* link(threadId);
        yield* service.linkThread({ threadId: weitere, caseId: 44 });
        expect((yield* Effect.flip(link(weitere))).code).toBe("thread_link_conflict");
        expect((yield* service.thread(weitere))?.caseId).toBe(44);
        expect((yield* context()).projektVerknuepfungen).toEqual([
          { id: weitere, titel: null },
          { id: threadId, titel: "Existing thread" },
        ]);
        yield* service.linkThread({ threadId: weitere, caseId: null });
        yield* link(weitere);
        expect((yield* context()).projektVerknuepfungen?.map((row) => row.titel)).toEqual([
          weitere,
          "Existing thread",
        ]);
        yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = '2026-01-02' WHERE thread_id = ${weitere}`;
        expect((yield* context()).projektVerknuepfungen).toEqual([
          { id: threadId, titel: "Existing thread" },
        ]);
        yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = NULL WHERE thread_id = ${weitere}`;
        yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-01-02' WHERE thread_id = ${weitere}`;
        expect((yield* Effect.flip(link(weitere))).code).toBe("thread_link_conflict");
        expect((yield* context()).projektVerknuepfungen).toEqual([
          { id: threadId, titel: "Existing thread" },
        ]);
      }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
    },
  );

  it.effect(
    "writes native case actions against the displayed revision and checks access and workflow",
    () => {
      const test = fixture();
      let revision = 501;
      let statusId = 1;
      let assignee = 7;
      let open = true;
      let writable = true;
      let project = 12;
      let remoteConflict = false;
      let ignoreAssignment = false;
      let recordEvent = true;
      let internalActor = true;
      const writes: string[] = [];
      const statuses = [
        { id: 1, name: "To do" },
        { id: 2, name: "Testing" },
        { id: 6, name: "Verified", resolved: true },
        { id: 3, name: "Fixed", resolved: true },
        { id: 4, name: "Obsolete", deleted: true },
        { id: 5, name: "Other workflow", category: 2 },
      ];
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
          const params = new URLSearchParams(String(init?.body));
          const cmd = params.get("cmd");
          const response = (xml: string) => new Response("<response>" + xml + "</response>");
          if (
            cmd === "search" &&
            params.get("q") === "42" &&
            !params.get("cols")?.split(",").includes("events")
          ) {
            expect(params.get("cols")).toContain("ixBugEventLatest");
            const actions = writable
              ? open
                ? "edit,assign,resolve," + ([3, 6].includes(statusId) ? "reactivate,close," : "")
                : "edit,reopen,"
              : "";
            return response(
              "<cases>" +
                caseXml(42, project, assignee)
                  .replace("<case ", '<case operations="' + actions + 'remind" ')
                  .replace("<fOpen>true", "<fOpen>" + open)
                  .replace(
                    "</case>",
                    `<ixBugEventLatest>${revision}</ixBugEventLatest><ixStatus>${statusId}</ixStatus></case>`,
                  ) +
                "</cases>",
            );
          }
          if (cmd === "listStatuses") {
            expect(params.get("ixCategory")).toBe("1");
            return response(
              "<statuses>" +
                statuses
                  .map(
                    (status) =>
                      `<status><ixStatus>${status.id}</ixStatus><sStatus>${status.name}</sStatus><ixCategory>${status.category ?? 1}</ixCategory><iOrder>${status.id}</iOrder><fDeleted>${!!status.deleted}</fDeleted><fResolved>${!!status.resolved}</fResolved></status>`,
                  )
                  .join("") +
                "</statuses>",
            );
          }
          if (cmd === "listPeople")
            return response(
              `<people><person><ixPerson>9</ixPerson><fMGGMUser>true</fMGGMUser></person><person><ixPerson>8</ixPerson><fMGGMUser>false</fMGGMUser></person></people>`,
            );
          if (cmd === "listEligiblePeople") {
            expect([params.get("ixBug"), params.get("ixProject"), params.get("purpose")]).toEqual([
              "42",
              "12",
              "assign",
            ]);
            return response(
              `<fCanEditInternalFields>${internalActor}</fCanEditInternalFields><people><person><ixPerson>7</ixPerson><sFullName>Owner</sFullName></person><person><ixPerson>8</ixPerson><sFullName>Reviewer</sFullName></person></people>`,
            );
          }
          if (cmd && ["edit", "assign", "resolve", "reactivate", "close", "reopen"].includes(cmd)) {
            writes.push(cmd);
            expect(params.get("ixBugEvent")).toBe(String(revision));
            expect(params.get("ixBug")).toBe("42");
            if (remoteConflict) return response('<error code="9">Case changed</error>');
            if (params.has("sEvent")) expect(params.get("sEvent")).toBe("Reviewed & verified.");
            if (params.has("ixStatus")) statusId = Number(params.get("ixStatus"));
            if (params.has("ixPersonAssignedTo") && !ignoreAssignment)
              assignee = Number(params.get("ixPersonAssignedTo"));
            if (cmd === "close" || cmd === "reopen") open = cmd === "reopen";
            if (recordEvent) revision++;
            return response(
              `<case><ixBug>42</ixBug><ixBugEventLatest>${revision}</ixBugEventLatest><ixStatus>${statusId}</ixStatus><ixPersonAssignedTo>${assignee}</ixPersonAssignedTo><fOpen>${open}</fOpen></case>`,
            );
          }
          return test.fetch(url, init);
        });
        yield* seed;
        const service = yield* FogBugzService;
        const connection = yield* service.connect(credentials);
        yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
        const target = {
          projectId,
          caseId: 42,
          connectionId: connection.id,
          baseUrl: connection.baseUrl,
          personId: 7,
        };
        const comment = { kind: "comment", body: "Reviewed & verified." } as const;
        const update = (change: Parameters<typeof service.updateCase>[0]["change"]) =>
          service.updateCase({ ...target, latestEventId: revision, change });
        expect(
          (yield* service.caseOptions({ ...target, field: "status" })).map((status) => status.name),
        ).toEqual(["To do", "Testing", "Fixed", "Verified"]);
        expect(
          (yield* service
            .caseContext({
              ...target,
              account: { connectionId: "other", baseUrl: target.baseUrl, personId: 7 },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_conflict");
        for (const mismatch of [
          { latestEventId: 500 },
          { connectionId: "other" },
          { personId: 8 },
          { baseUrl: "https://another.example/" },
        ]) {
          expect(
            (yield* service
              .updateCase({ ...target, latestEventId: revision, change: comment, ...mismatch })
              .pipe(Effect.flip)).code,
          ).toBe("case_conflict");
        }
        project = 99;
        expect((yield* update(comment).pipe(Effect.flip)).code).toBe("project");
        project = 12;
        writable = false;
        expect(
          (yield* service.caseOptions({ ...target, field: "assignee" }).pipe(Effect.flip)).code,
        ).toBe("case_action");
        expect((yield* update(comment).pipe(Effect.flip)).code).toBe("case_action");
        writable = true;
        for (const change of [
          { kind: "assign", personId: 9 },
          { kind: "assign", personId: 7 },
          { kind: "status", statusId: 4 },
          { kind: "status", statusId: 5 },
          { kind: "close" },
          { kind: "comment", body: "   " },
        ] as const) {
          expect((yield* update(change).pipe(Effect.flip)).code).toBe("case_action");
        }
        assignee = 9;
        internalActor = false;
        expect(yield* service.caseOptions({ ...target, field: "assignee" })).toEqual([]);
        expect((yield* update({ kind: "assign", personId: 8 }).pipe(Effect.flip)).code).toBe(
          "case_action",
        );
        assignee = 7;
        internalActor = true;
        expect(writes).toEqual([]);
        recordEvent = false;
        expect((yield* update(comment).pipe(Effect.flip)).code).toBe("case_action");
        recordEvent = true;
        remoteConflict = true;
        expect((yield* update(comment).pipe(Effect.flip)).code).toBe("case_conflict");
        remoteConflict = false;
        ignoreAssignment = true;
        expect((yield* update({ kind: "assign", personId: 8 }).pipe(Effect.flip)).code).toBe(
          "case_action",
        );
        ignoreAssignment = false;
        yield* update(comment);
        yield* update({ kind: "assign", personId: 8 });
        yield* update({ kind: "status", statusId: 2 });
        yield* update({ kind: "status", statusId: 3 });
        yield* update({ kind: "status", statusId: 6 });
        yield* update({ kind: "status", statusId: 1 });
        yield* update({ kind: "status", statusId: 3 });
        yield* update({ kind: "close" });
        expect((yield* update({ kind: "status", statusId: 1 }).pipe(Effect.flip)).code).toBe(
          "case_action",
        );
        yield* update({ kind: "reopen" });
        expect(writes).toEqual([
          "edit",
          "edit",
          "assign",
          "edit",
          "assign",
          "edit",
          "resolve",
          "edit",
          "reactivate",
          "resolve",
          "close",
          "reopen",
        ]);
      }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
    },
  );

  it.effect("loads only the requested filter field once for overlapping project mappings", () => {
    const test = fixture();
    const secondProjectId = ProjectId.make("support");
    const commands: string[] = [];
    let labelsSupported = true;
    return Effect.gen(function* () {
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
        const parameters = new URLSearchParams(String(init?.body));
        const command = parameters.get("cmd")!;
        commands.push(command);
        if (command === "listLabels") {
          expect(parameters.get("ixProject")).toBe("12");
          return new Response(
            labelsSupported
              ? '<response><labels><label name="QA" color="abcdef" /></labels></response>'
              : '<response><error code="27">Unknown command</error></response>',
          );
        }
        if (command === "listPeople") {
          return new Response(
            "<response><people><person><ixPerson>7</ixPerson><sFullName>Reviewer</sFullName></person></people></response>",
          );
        }
        return test.fetch(url, init);
      });
      yield* seed;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at) VALUES (${secondProjectId}, 'Support', '/tmp/support', '[]', '2026-01-01', '2026-01-01')`;
      const service = yield* FogBugzService;
      yield* service.connect(credentials);
      for (const id of [projectId, secondProjectId])
        yield* service.linkProject({ projectId: id, fogbugzProjectId: 12 });
      yield* service.status();
      commands.length = 0;
      const labels = yield* service.issueCandidates(projectId, "labels", [secondProjectId]);
      expect(labels.labels.map((label) => label.name)).toEqual(["QA"]);
      expect(commands).toEqual(["listLabels"]);
      labelsSupported = false;
      expect((yield* service.issueCandidates(projectId, "labels").pipe(Effect.flip)).code).toBe(
        "unsupported",
      );
      const people = yield* service.issueCandidates(projectId, "assignees", [secondProjectId]);
      expect(people.assignees.map((person) => person.login)).toEqual(["Reviewer"]);
      expect((yield* service.status()).connection?.capabilities?.caseGit).toBe(true);
      expect(commands).toEqual(["listLabels", "listLabels", "listPeople"]);
    }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
  });

  it.effect(
    "restricts direct project links to a validated area across case access and automation",
    () => {
      const test = fixture();
      let area = 1;
      const queries: string[] = [];
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
          const parameters = new URLSearchParams(String(init?.body));
          if (parameters.get("cmd") === "listLabels") {
            expect(parameters.get("ixProject")).toBe("12");
            return new Response(
              '<response><labels><label name="QA" color="abcdef" description="Quality" /></labels></response>',
            );
          }
          if (parameters.get("cmd") === "listPeople") {
            return new Response(
              "<response><people><person><ixPerson>7</ixPerson><sFullName>Test Person</sFullName></person></people></response>",
            );
          }
          if (parameters.get("cmd") === "listAreas") {
            expect(parameters.get("ixProject")).toBe("12");
            return new Response(
              "<response><areas><area><ixArea>1</ixArea><sArea>General</sArea><ixProject>12</ixProject></area><area><ixArea>2</ixArea><sArea>Support</sArea><ixProject>12</ixProject></area></areas></response>",
            );
          }
          if (parameters.get("cmd") === "listStatuses")
            return new Response("<response><statuses/></response>");
          if (
            parameters.get("cmd") === "search" &&
            !parameters.get("cols")?.split(",").includes("events")
          ) {
            queries.push(parameters.get("q")!);
            const content = parameters.get("cols")?.startsWith("ixBug,ixProject,ixArea,ixStatus,")
              ? [42, 45]
                  .map(
                    (id) =>
                      `<case><ixBug>${id}</ixBug><ixProject>12</ixProject><ixArea>${id === 42 ? area : 2}</ixArea><ixStatus>1</ixStatus><fOpen>true</fOpen><ixPersonAssignedTo>7</ixPersonAssignedTo><ixBugEventLatest>${id}</ixBugEventLatest><dtOpened>2026-11-14T08:00:00Z</dtOpened></case>`,
                  )
                  .join("")
              : (parameters.get("q") === "45"
                  ? ""
                  : caseXml(42, 12, 7, "", "2026-01-01T00:00:00Z", area)) +
                caseXml(45, 12, 7, "", "2026-01-01T00:00:00Z", 2);
            // Return both areas even for a scoped query to exercise the local access checks.
            return new Response(`<response><cases>${content}</cases></response>`);
          }
          return test.fetch(url, init);
        });
        yield* seed;
        const sql = yield* SqlClient.SqlClient;
        const service = yield* FogBugzService;
        yield* service.connect(credentials);
        expect(yield* service.areas(12)).toEqual([
          { id: 1, name: "General" },
          { id: 2, name: "Support" },
        ]);
        yield* service.linkProject({ projectId, fogbugzProjectId: 12, fogbugzAreaId: 1 });
        expect((yield* service.status()).projects).toEqual([
          { projectId, fogbugzProjectId: 12, fogbugzProjectGroupId: null, fogbugzAreaId: 1 },
        ]);
        expect(yield* sql`SELECT fogbugz_area_id FROM fogbugz_projects`).toEqual([
          { fogbugz_area_id: 1 },
        ]);
        yield* service.linkThread({ threadId, caseId: 42 });
        for (const input of [
          { projectId, fogbugzProjectId: null, fogbugzAreaId: 1 },
          { projectId, fogbugzProjectId: null, fogbugzProjectGroupId: 3, fogbugzAreaId: 1 },
          { projectId, fogbugzProjectId: 12, fogbugzAreaId: 999 },
        ])
          expect((yield* service.linkProject(input).pipe(Effect.flip)).code).toBe("area");
        expect((yield* service.thread(threadId))?.caseId).toBe(42);
        const input = { query: "", state: "open" as const, assignedToMe: true, projectId };
        expect((yield* service.cases(input)).cases.map((item) => item.id)).toEqual([42]);
        expect(queries.at(-1)).toContain("(project:=12 area:=1)");
        expect(yield* service.issueCandidates(projectId)).toEqual({
          labels: [{ name: "QA", color: "abcdef", description: "Quality" }],
          assignees: [{ login: "Test Person", name: null, id: "7", avatarUrl: null }],
          truncated: false,
        });
        const issueFilters = {
          involvement: "authored" as const,
          sort: "created" as const,
          labels: ["QA", "UI bug"],
          assignee: "Test Person",
        };
        const issues = yield* service.cases({ ...input, query: " #42 ", issueFilters });
        expect(issues.cases.map((item) => item.id)).toEqual([42]);
        expect(issues.cases[0]?.openedAt).toBe("2025-12-01T00:00:00.000Z");
        expect(queries.at(-1)).toBe(
          '((project:=12 area:=1)) status:open assignedto:me openedby:me (assignedto:=7) label:"QA" label:"UI bug" case:42 orderby:"-10"',
        );
        yield* service.cases({
          ...input,
          state: "closed",
          assignedToMe: false,
          query: "delivery",
          issueFilters: { involvement: "mentioned", sort: "updated" },
        });
        expect(queries.at(-1)).toBe(
          '((project:=12 area:=1)) -status:open notified:* "delivery" orderby:"lastupdated"',
        );
        yield* service.cases({
          ...input,
          assignedToMe: false,
          query: "Error: timeout (URL)",
          issueFilters: { involvement: "assigned", sort: "updated", labels: ["OPS\\Service"] },
        });
        expect(queries.at(-1)).toContain(
          'assignedto:me label:"OPS\\Service" "Error:" "timeout" "(URL)"',
        );
        yield* service.cases({ ...input, query: "#98765432109", issueFilters });
        expect(queries.at(-1)).toContain('"#98765432109"');
        const searched = queries.length;
        expect(
          (yield* service
            .cases({ ...input, issueFilters: { ...issueFilters, labels: ["A OR label:B"] } })
            .pipe(Effect.flip)).code,
        ).toBe("invalid_query");
        expect(
          (yield* service.cases({
            ...input,
            issueFilters: { ...issueFilters, assignee: "unrelated-tracker-login" },
          })).cases,
        ).toEqual([]);
        expect(
          (yield* service.cases({
            ...input,
            issueFilters: { ...issueFilters, excludeProjectIds: [projectId] },
          })).cases,
        ).toEqual([]);
        expect(queries).toHaveLength(searched);
        expect((yield* service.cases({ ...input, query: "45" })).cases).toEqual([]);
        expect((yield* service.caseContext({ projectId, caseId: 45 }).pipe(Effect.flip)).code).toBe(
          "case_area",
        );
        yield* service.linkThread({ threadId, caseId: 45 });
        expect((yield* service.threadCases()).map((item) => item.case.id)).toEqual([45]);
        yield* service.linkThread({ threadId, caseId: 42 });
        expect(
          (yield* service
            .prepareThread({ projectId, threadId: ThreadId.make("outside-area"), caseId: 45 })
            .pipe(Effect.flip)).code,
        ).toBe("case_area");
        expect((yield* service.assignmentEvents(projectId, 45).pipe(Effect.flip)).code).toBe(
          "case_area",
        );
        expect((yield* service.threadCases()).map((item) => item.case.id)).toEqual([42]);
        const snapshot = yield* service.automationSnapshot(projectId);
        expect(snapshot.mapping).toBe("12:1");
        expect(snapshot.cases.map((item) => item.id)).toEqual([42]);
        expect(queries.at(-1)).toContain("(project:=12 area:=1)");
        area = 2;
        expect((yield* service.threadCases()).map((item) => item.case.id)).toEqual([42]);
        const movedSnapshot = yield* service.automationSnapshot(projectId);
        expect(movedSnapshot.cases).toEqual([]);
        expect(movedSnapshot.linkedCases.map((item) => item.id)).toEqual([42]);
        expect((yield* service.caseGitRepository(threadId)).caseId).toBe(42);
        yield* sql`INSERT INTO fogbugz_automation (project_id, payload) VALUES (${projectId}, '{}')`;
        yield* service.linkProject({ projectId, fogbugzProjectId: 12, fogbugzAreaId: 2 });
        expect((yield* service.thread(threadId))?.caseId).toBe(42);
        expect(yield* sql`SELECT project_id FROM fogbugz_automation`).toEqual([]);
        expect((yield* service.automationSnapshot(projectId)).mapping).toBe("12:2");
        area = 1;
        expect((yield* service.thread(threadId))?.caseId).toBe(42);
        expect((yield* service.cases(input)).cases.map((item) => item.id)).toEqual([45]);
        yield* service.linkProject({ projectId, fogbugzProjectId: 12, fogbugzAreaId: null });
        expect((yield* service.thread(threadId))?.caseId).toBe(42);
        expect((yield* service.automationSnapshot(projectId)).mapping).toBe("12");
        expect((yield* service.cases(input)).cases.map((item) => item.id)).toEqual([45, 42]);
        yield* service.linkProject({ projectId, fogbugzProjectId: null, fogbugzProjectGroupId: 3 });
        expect((yield* service.thread(threadId))?.caseId).toBe(42);
        expect((yield* service.status()).projects[0]?.fogbugzAreaId).toBeNull();
        expect((yield* service.cases(input)).cases.map((item) => item.id)).toEqual([45, 42]);
      }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
    },
  );
  it.effect(
    "keeps links and sign-in when optional extensions disappear and rechecks after an update",
    () => {
      const test = fixture();
      let legacy = false;
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
          const parameters = new URLSearchParams(String(init?.body));
          if (legacy && parameters.get("cmd") === "listProjects")
            return new Response(
              "<response><projects><project><ixProject>12</ixProject><sProject>Project 12</sProject></project></projects></response>",
            );
          if (legacy && parameters.get("cmd") === "browserSession")
            return new Response('<response><error code="3">Not logged on</error></response>');
          if (legacy && parameters.get("cmd") === "caseGitRepository")
            return new Response('<response><error code="27">Unknown command</error></response>');
          return test.fetch(url, init);
        });
        yield* seed;
        const service = yield* FogBugzService;
        yield* service.connect(credentials);
        yield* service.linkProject({ projectId, fogbugzProjectId: null, fogbugzProjectGroupId: 3 });
        yield* service.linkThread({ threadId, caseId: 42 });
        legacy = true;
        expect(
          (yield* service.cases({ query: "", state: "open", assignedToMe: true }).pipe(Effect.flip))
            .code,
        ).toBe("project_groups_unsupported");
        expect((yield* service.status()).connection?.capabilities?.projectGroups).toBe(false);
        const checked = yield* service.test();
        expect(checked.authenticated).toBe(true);
        expect(checked.capabilities).toEqual({
          projectGroups: false,
          browserSession: false,
          caseGit: false,
        });
        expect((yield* service.status()).projects).toEqual([
          { projectId, fogbugzProjectId: null, fogbugzProjectGroupId: 3, fogbugzAreaId: null },
        ]);
        expect(
          (yield* service.cases({ query: "", state: "open", assignedToMe: true }).pipe(Effect.flip))
            .code,
        ).toBe("project_groups_unsupported");
        expect((yield* service.thread(threadId))?.caseId).toBe(42);
        const sql = yield* SqlClient.SqlClient;
        const directProject = ProjectId.make("direct-project");
        yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at) VALUES (${directProject}, 'Direct project', '/tmp/direct-project', '[]', '2026-01-01', '2026-01-01')`;
        yield* service.linkProject({
          projectId: directProject,
          fogbugzProjectId: 12,
          fogbugzAreaId: null,
        });
        const partial = yield* service.cases({ query: "", state: "open", assignedToMe: true });
        expect(partial.cases.map((item) => item.id)).toEqual([42]);
        expect(partial.projects).toEqual([
          { projectId: directProject, fogbugzProjectId: 12, fogbugzAreaId: null },
        ]);
        legacy = false;
        expect((yield* service.test()).capabilities).toEqual({
          projectGroups: true,
          browserSession: true,
          caseGit: true,
        });
        expect(
          (yield* service.cases({ query: "", state: "open", assignedToMe: true })).cases,
        ).toHaveLength(1);
      }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
    },
  );
  it.effect(
    "requires a persisted accessible thread link before preparing a case repository",
    () => {
      const test = fixture();
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
        yield* seed;
        const service = yield* FogBugzService;
        yield* service.connect(credentials);
        yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
        expect((yield* service.caseGitRepository(threadId).pipe(Effect.flip)).code).toBe("thread");
        expect(test.requests.some((request) => request.get("cmd") === "caseGitRepository")).toBe(
          false,
        );
        yield* service.linkThread({ threadId, caseId: 42 });
        const repository = yield* service.caseGitRepository(threadId);
        expect(repository).toMatchObject({
          caseId: 42,
          personId: 7,
          remoteUrl: "https://fogbugz.example/case-git/42.git",
          token: "private-token",
        });
        const request = test.requests.find((item) => item.get("cmd") === "caseGitRepository")!;
        expect(request.get("token")).toBe("private-token");
        expect(request.get("ixBug")).toBe("42");
        yield* service.linkThread({ threadId, caseId: null });
        expect((yield* service.caseGitRepository(threadId).pipe(Effect.flip)).code).toBe("thread");
      }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
    },
  );
  it.effect("pages automation candidates without truncating at 200 cases", () => {
    const test = fixture();
    const queries: string[] = [];
    return Effect.gen(function* () {
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
        const parameters = new URLSearchParams(String(init?.body));
        if (parameters.get("cmd") === "listStatuses") {
          queries.push("listStatuses");
          return new Response(
            "<response><statuses><status><ixStatus>9</ixStatus></status></statuses></response>",
          );
        }
        if (parameters.get("cols")?.startsWith("ixBug,ixProject,ixArea,ixStatus,")) {
          const query = parameters.get("q")!;
          queries.push(query);
          const ids = query.includes("case:1..300")
            ? [300]
            : Array.from({ length: 201 }, (_, index) => 500 - index);
          return new Response(
            `<response><cases>${ids.map((id) => `<case><ixBug>${id}</ixBug><ixProject>12</ixProject><ixArea>1</ixArea><ixStatus>1</ixStatus><fOpen>true</fOpen><ixPersonAssignedTo>7</ixPersonAssignedTo><ixBugEventLatest>${id}</ixBugEventLatest><dtOpened>2026-10-30T12:00:00Z</dtOpened></case>`).join("")}</cases></response>`,
          );
        }
        return test.fetch(url, init);
      });
      yield* seed;
      const service = yield* FogBugzService;
      yield* service.connect(credentials);
      yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
      const snapshot = yield* service.automationSnapshot(projectId);
      expect(snapshot.cases).toHaveLength(201);
      expect(new Set(snapshot.cases.map((item) => item.id)).size).toBe(201);
      expect(queries).toEqual([
        "listStatuses",
        '(project:=12) status:open assignedto:me case:1..2147483647 orderby:"-ixBug"',
        '(project:=12) status:open assignedto:me case:1..300 orderby:"-ixBug"',
      ]);
    }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
  });
  it.effect(
    "returns linked case states for unmapped projects and skips assigned scans when auto-analyze is off",
    () => {
      const test = fixture();
      const queries: string[] = [];
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
          const parameters = new URLSearchParams(String(init?.body));
          if (parameters.get("cmd") === "listStatuses") {
            return new Response(
              "<response><statuses><status><ixStatus>9</ixStatus></status></statuses></response>",
            );
          }
          if (parameters.get("cols")?.startsWith("ixBug,ixProject,ixArea,ixStatus,")) {
            queries.push(parameters.get("q")!);
            return new Response(
              "<response><cases><case><ixBug>42</ixBug><ixProject>12</ixProject><ixArea>1</ixArea><ixStatus>1</ixStatus><fOpen>true</fOpen><ixPersonAssignedTo>7</ixPersonAssignedTo><ixBugEventLatest>2</ixBugEventLatest><dtOpened>2026-10-30T12:00:00Z</dtOpened></case></cases></response>",
            );
          }
          return test.fetch(url, init);
        });
        yield* seed;
        const service = yield* FogBugzService;
        yield* service.connect(credentials);
        yield* service.linkThread({ threadId, caseId: 42 });
        expect(yield* service.automationProjectIds()).toEqual([projectId]);
        const snapshot = yield* service.automationSnapshot(projectId, { includeAssigned: false });
        expect(snapshot.cases).toEqual([]);
        expect(snapshot.linkedCases.map((item) => item.id)).toEqual([42]);
        expect(snapshot.threads.map((thread) => thread.threadId)).toEqual([threadId]);
        expect(queries).toEqual(["(case:42)"]);
      }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
    },
  );
  it.effect("preserves linked case states when project groups become unsupported", () => {
    const test = fixture();
    let legacy = false;
    return Effect.gen(function* () {
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
        const parameters = new URLSearchParams(String(init?.body));
        if (legacy && parameters.get("cmd") === "listProjects") {
          return new Response(
            "<response><projects><project><ixProject>12</ixProject><sProject>Project 12</sProject></project></projects></response>",
          );
        }
        if (parameters.get("cmd") === "listStatuses") {
          return new Response(
            "<response><statuses><status><ixStatus>9</ixStatus></status></statuses></response>",
          );
        }
        if (parameters.get("cols")?.startsWith("ixBug,ixProject,ixArea,ixStatus,")) {
          return new Response(
            "<response><cases><case><ixBug>42</ixBug><ixProject>12</ixProject><ixArea>1</ixArea><ixStatus>1</ixStatus><fOpen>true</fOpen><ixPersonAssignedTo>7</ixPersonAssignedTo><ixBugEventLatest>2</ixBugEventLatest><dtOpened>2026-10-30T12:00:00Z</dtOpened></case></cases></response>",
          );
        }
        return test.fetch(url, init);
      });
      yield* seed;
      const service = yield* FogBugzService;
      yield* service.connect(credentials);
      yield* service.linkProject({ projectId, fogbugzProjectId: null, fogbugzProjectGroupId: 3 });
      yield* service.linkThread({ threadId, caseId: 42 });
      legacy = true;
      for (const includeAssigned of [false, true]) {
        const single = yield* service.automationSnapshot(projectId, { includeAssigned });
        expect(single.cases).toEqual([]);
        expect(single.linkedCases.map((item) => item.id)).toEqual([42]);
        expect(single.threads.map((thread) => thread.threadId)).toEqual([threadId]);

        const batched = yield* service.automationSnapshots([
          { projectId, includeAssigned, includeLinked: true },
        ]);
        const entry = batched.get(projectId);
        expect(entry).toBeDefined();
        expect("_tag" in entry!).toBe(false);
        if (entry && !("_tag" in entry)) {
          expect(entry.cases).toEqual([]);
          expect(entry.linkedCases.map((item) => item.id)).toEqual([42]);
          expect(entry.threads.map((thread) => thread.threadId)).toEqual([threadId]);
        }
      }
    }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
  });
  it.effect("batches accessible linked cases even after a project move", () => {
    const test = fixture();
    return Effect.gen(function* () {
      using fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
      yield* seed;
      const service = yield* FogBugzService;
      expect(yield* service.threadCases()).toEqual([]);
      yield* service.connect(credentials);
      yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
      yield* service.linkThread({ threadId, caseId: 42 });
      expect(yield* service.threadCases()).toMatchObject([
        {
          threadId,
          case: { id: 42, projectName: "Project 12", priorityId: 2, categoryIconType: 1 },
        },
      ]);
      const requestCount = test.requests.length;
      expect(yield* service.caseThreadIds(42)).toEqual([threadId]);
      expect(yield* service.caseThreadIds(43)).toEqual([]);
      expect(test.requests).toHaveLength(requestCount);
      expect(test.requests.at(-1)?.get("q")).toBe("(case:42)");
      let visible = true;
      fetch.mockImplementation(async (_url, init) => {
        const parameters = new URLSearchParams(String(init?.body));
        return parameters.get("cmd") === "search"
          ? new Response(`<response><cases>${visible ? caseXml(42, 99) : ""}</cases></response>`)
          : test.fetch(_url, init);
      });
      expect(yield* service.threadCases()).toMatchObject([
        { threadId, case: { id: 42, projectId: 99 } },
      ]);
      visible = false;
      expect(yield* service.threadCases()).toEqual([]);
      expect((yield* Effect.flip(service.caseGitRepository(threadId))).code).toBe("access");
      expect((yield* Effect.flip(service.browserSession(threadId))).code).toBe("access");
      fetch.mockResolvedValueOnce(
        new Response('<response><error code="3">Expired</error></response>'),
      );
      expect((yield* Effect.flip(service.threadCases())).code).toBe("authentication");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-10-31T00:00:00Z' WHERE thread_id = ${threadId}`;
      expect(yield* service.caseThreadIds(42)).toEqual([]);
    }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
  });
  it.effect(
    "loads context only for a case in the thread's linked project without changing its association",
    () => {
      const test = fixture();
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
        yield* seed;
        const service = yield* FogBugzService;
        yield* service.connect(credentials);
        yield* service.linkProject({ projectId, fogbugzProjectId: null, fogbugzProjectGroupId: 3 });
        const context = yield* service.caseContext({ threadId, caseId: 42 });
        expect(context.case.id).toBe(42);
        expect(context.url).toBe("https://fogbugz.example/default.asp?42");
        expect(context.events).toEqual([
          {
            id: 501,
            author: "Test Person",
            createdAt: "2026-10-29T10:00:00.000Z",
            text: "Required behavior",
            verb: "Edited",
            changes: "Priority changed",
          },
        ]);
        expect(yield* service.thread(threadId)).toBeNull();
        const eventRequests = () =>
          test.requests.filter((request) => request.get("cols")?.split(",").includes("events"))
            .length;
        expect(eventRequests()).toBe(1);
        expect((yield* Effect.flip(service.caseContext({ threadId, caseId: 43 }))).code).toBe(
          "project",
        );
        expect(
          (yield* Effect.flip(
            service.caseContext({ threadId: ThreadId.make("missing"), caseId: 42 }),
          )).code,
        ).toBe("thread");
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-10-29' WHERE thread_id = ${threadId}`;
        expect((yield* Effect.flip(service.caseContext({ threadId, caseId: 42 }))).code).toBe(
          "thread",
        );
        expect(eventRequests()).toBe(1);
        expect(yield* service.caseContext({ projectId, caseId: 42 })).toEqual(context);
        expect((yield* Effect.flip(service.caseContext({ projectId, caseId: 43 }))).code).toBe(
          "project",
        );
        expect(
          (yield* Effect.flip(
            service.caseContext({ projectId: ProjectId.make("missing"), caseId: 42 }),
          )).code,
        ).toBe("project");
        yield* sql`UPDATE projection_projects SET deleted_at = '2026-10-29' WHERE project_id = ${projectId}`;
        expect((yield* Effect.flip(service.caseContext({ projectId, caseId: 42 }))).code).toBe(
          "project",
        );
        expect(eventRequests()).toBe(2);
      }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
    },
  );
  it.effect(
    "merges the newest notifications and edits across the FogBugz result limit for readable group members",
    () => {
      const test = fixture();
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
        yield* seed;
        const service = yield* FogBugzService;
        yield* service.connect(credentials);
        yield* service.linkProject({ projectId, fogbugzProjectId: null, fogbugzProjectGroupId: 3 });
        expect((yield* service.status()).projects).toEqual([
          { projectId, fogbugzProjectId: null, fogbugzProjectGroupId: 3, fogbugzAreaId: null },
        ]);
        expect(
          (yield* Effect.flip(
            service.linkProject({ projectId, fogbugzProjectId: 12, fogbugzProjectGroupId: 3 }),
          )).code,
        ).toBe("project");
        expect(
          (yield* Effect.flip(
            service.linkProject({ projectId, fogbugzProjectId: null, fogbugzProjectGroupId: 99 }),
          )).code,
        ).toBe("access");
        const originalFetch = test.fetch.getMockImplementation()!;
        test.fetch.mockImplementation(async (url, init) => {
          const params = new URLSearchParams(String(init?.body));
          if (params.get("cmd") === "listProjects")
            return new Response(
              "<response><projects><project><ixProject>12</ixProject><sProject>Project 12</sProject></project><project><ixProject>13</ixProject><sProject>New project</sProject></project></projects><projectGroups><membership><ixProject>13</ixProject><ixProjectGroup>3</ixProjectGroup><sProjectGroup>MGGM</sProjectGroup></membership></projectGroups></response>",
            );
          if (params.get("cmd") === "search") {
            const abfrage = params.get("q");
            const benachrichtigt = [
              caseXml(43, 13, 7, "2026-10-21T00:00:00Z", "2026-10-22T00:00:00Z"),
              caseXml(42, 13, 7, "2026-10-21T00:00:00Z", "2026-10-20T00:00:00Z"),
              caseXml(41, 13, 7, "2026-10-20T00:00:00Z", "2026-10-28T00:00:00Z"),
            ];
            if (abfrage === "43" || abfrage?.endsWith(' notified:* orderby:"-notified,lastedited"'))
              return new Response(`<response><cases>${benachrichtigt.join("")}</cases></response>`);
            const ohneBenachrichtigung = [
              caseXml(40, 13, 7, "", "2026-10-28T00:00:00Z"),
              caseXml(44, 12),
              ...Array.from({ length: 199 }, (_, index) => caseXml(300 - index, 13)),
            ];
            return new Response(
              `<response><cases>${ohneBenachrichtigung.join("")}</cases></response>`,
            );
          }
          return originalFetch(url, init);
        });
        const result = yield* service.cases({ query: "", state: "open", assignedToMe: true });
        const suchen = test.fetch.mock.calls
          .map(([, init]) => new URLSearchParams(String(init?.body)))
          .filter((params) => params.get("cmd") === "search")
          .map((params) => params.get("q"));
        expect(suchen).toEqual([
          '(project:=13) status:open assignedto:me notified:* orderby:"-notified,lastedited"',
          '(project:=13) status:open assignedto:me -notified:* orderby:"lastedited"',
        ]);
        expect(result.projects).toEqual([{ projectId, fogbugzProjectId: 13, fogbugzAreaId: null }]);
        expect(result.cases.map((item) => item.id)).toEqual([
          40,
          43,
          42,
          41,
          ...Array.from({ length: 196 }, (_, index) => 300 - index),
        ]);
        expect(result.truncated).toBe(true);
        yield* service.linkThread({ threadId, caseId: 43 });
        yield* service.linkProject({ projectId, fogbugzProjectId: null, fogbugzProjectGroupId: 3 });
        expect((yield* service.thread(threadId))?.caseId).toBe(43);
        yield* service.linkProject({ projectId, fogbugzProjectId: null });
        expect((yield* service.status()).projects).toEqual([]);
        expect((yield* service.thread(threadId))?.caseId).toBe(43);
      }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
    },
  );
  it.effect(
    "keeps tokens out of metadata, filters projects and assignees, and persists links across service reconstruction",
    () => {
      const test = fixture();
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
        yield* seed;
        yield* Effect.gen(function* () {
          const service = yield* FogBugzService;
          yield* service.connect(credentials);
          yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
          yield* service.linkThread({ threadId, caseId: 42 });
          yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
          expect((yield* service.thread(threadId))?.caseId).toBe(42);
          expect(
            (yield* Effect.result(service.prepareThread({ threadId, projectId, caseId: 44 })))._tag,
          ).toBe("Failure");
          expect((yield* service.thread(threadId))?.caseId).toBe(42);
          const result = yield* service.cases({ query: "", state: "open", assignedToMe: true });
          expect(result.cases.map((item) => item.id)).toEqual([42]);
          expect(result.threads.map((item) => item.threadId)).toEqual([threadId]);
          expect(result.threads[0]?.title).toBe("Existing thread");
          expect(test.requests.at(-1)?.get("q")).toContain("project:=12");
          expect(test.secrets.size).toBe(1);
          expect(JSON.stringify(yield* service.status())).not.toContain("private-");
          yield* service.linkProject({
            projectId,
            fogbugzProjectId: null,
            fogbugzProjectGroupId: 3,
          });
          yield* service.linkThread({ threadId, caseId: 42 });
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO fogbugz_automation (project_id, payload) VALUES (${projectId}, '{"cursor":42}')`;
          const previous = (yield* service.status()).connection!;
          const updated = yield* service.connect({
            ...credentials,
            baseUrl: "http://192.168.2.159:18080",
            password: "",
          });
          expect(updated.id).toBe(previous.id);
          expect(updated.baseUrl).toBe("http://192.168.2.159:18080/");
          expect(test.requests.filter((request) => request.get("cmd") === "logon")).toHaveLength(1);
          expect((yield* service.status()).projects).toEqual([
            { projectId, fogbugzProjectId: null, fogbugzProjectGroupId: 3, fogbugzAreaId: null },
          ]);
          expect(yield* sql`SELECT payload FROM fogbugz_automation`).toEqual([
            { payload: '{"cursor":42}' },
          ]);
          expect((yield* service.thread(threadId))?.caseId).toBe(42);
          yield* service.connect({ ...credentials, baseUrl: updated.baseUrl });
          expect((yield* service.thread(threadId))?.caseId).toBe(42);
          expect((yield* service.status()).projects[0]?.fogbugzProjectGroupId).toBe(3);
          expect(yield* sql`SELECT payload FROM fogbugz_automation`).toEqual([
            { payload: '{"cursor":42}' },
          ]);
        }).pipe(Effect.provide(test.service));
        yield* Effect.gen(function* () {
          const restored = yield* FogBugzService;
          expect((yield* restored.thread(threadId))?.url).toBe(
            "http://192.168.2.159:18080/default.asp?pg=pgEditBug&command=view&ixBug=42",
          );
          yield* restored.linkThread({ threadId, caseId: null });
          expect(yield* restored.thread(threadId)).toBeNull();
          yield* restored.disconnect();
          expect(yield* restored.status()).toEqual({ connection: null, projects: [] });
          expect(test.secrets.size).toBe(0);
          const sql = yield* SqlClient.SqlClient;
          expect(
            (yield* sql`SELECT thread_id FROM orchestration_v2_projection_threads`).length,
          ).toBe(1);
        }).pipe(Effect.provide(layer.pipe(Layer.provide(test.dependencies))));
      }).pipe(
        Effect.provide(
          test.dependencies.pipe(
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      );
    },
  );

  it.effect(
    "preserves the connection and links when a new address rejects the saved identity",
    () => {
      const test = fixture();
      return Effect.gen(function* () {
        using fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
        yield* seed;
        const service = yield* FogBugzService;
        expect((yield* Effect.flip(service.connect({ ...credentials, password: "" }))).code).toBe(
          "authentication",
        );
        expect(test.requests).toHaveLength(0);
        yield* service.connect(credentials);
        yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
        yield* service.linkThread({ threadId, caseId: 42 });
        const previous = yield* service.status();
        for (const [response, code] of [
          [new Response('<response><error code="3">Expired</error></response>'), "authentication"],
          [
            new Response(
              "<response><person><ixPerson>8</ixPerson><sFullName>Other Person</sFullName></person></response>",
            ),
            "authentication",
          ],
          [new Response("Unavailable", { status: 503 }), "network"],
        ] as const) {
          fetch.mockResolvedValueOnce(response);
          expect(
            (yield* Effect.flip(
              service.connect({ ...credentials, baseUrl: "https://other.example/", password: "" }),
            )).code,
          ).toBe(code);
          expect(yield* service.status()).toEqual(previous);
          expect((yield* service.thread(threadId))?.caseId).toBe(42);
          expect(test.secrets.size).toBe(1);
        }
      }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
    },
  );

  it.effect("links the calling MCP thread using only a FogBugz case number", () => {
    const test = fixture();
    return Effect.gen(function* () {
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
      yield* seed;
      const service = yield* FogBugzService;
      yield* service.connect(credentials);
      const toolkit = yield* OrchestratorToolkit.pipe(
        Effect.provide(McpToolAccess.HandlersLayer.layer(OrchestratorHandlers.layer)),
      );
      const call = (
        input: { readonly caseId: number; readonly replace?: boolean },
        capabilities: McpInvocationContext.McpInvocationScope["capabilities"],
      ) =>
        toolkit.handle("link_fogbugz_case", input).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            environmentId: EnvironmentId.make("test"),
            requestNamespace: "test",
            issuedAt: 0,
            thread: {
              threadId,
              providerInstanceId: ProviderInstanceId.make("codex"),
              providerSessionId: "test",
            },
            client: undefined,
            capabilities,
          }),
          Effect.provide(liveThreadsLayer),
        );
      const start = test.requests.length;
      const denied = yield* call({ caseId: 42 }, new Set());
      expect(denied.at(-1)).toMatchObject({
        isFailure: true,
        result: { _tag: "McpCapabilityUnavailableError", capability: "orchestration" },
      });
      expect(test.requests).toHaveLength(start);
      const allowed = new Set(["orchestration"] as const);
      expect((yield* call({ caseId: 42 }, allowed)).at(-1)?.result).toEqual({
        status: "linked",
        threadId,
        caseId: 42,
      });
      expect(yield* service.thread(threadId)).toMatchObject({ caseId: 42, title: "Case 42" });

      const requestCountAfterLink = test.requests.length;
      expect((yield* call({ caseId: 42 }, allowed)).at(-1)?.result).toEqual({
        status: "already_linked",
        threadId,
        caseId: 42,
      });
      expect((yield* call({ caseId: 43 }, allowed)).at(-1)?.result).toEqual({
        status: "skipped_existing",
        threadId,
        caseId: 42,
        requestedCaseId: 43,
      });
      expect(test.requests).toHaveLength(requestCountAfterLink);
      expect(yield* service.thread(threadId)).toMatchObject({ caseId: 42, title: "Case 42" });

      expect((yield* call({ caseId: 43, replace: true }, allowed)).at(-1)?.result).toMatchObject({
        status: "linked",
        threadId,
        caseId: 43,
        previousCaseId: 42,
      });
      expect(yield* service.thread(threadId)).toMatchObject({ caseId: 43, title: "Case 43" });

      const missing = yield* call({ caseId: 999, replace: true }, allowed);
      expect(missing.at(-1)).toMatchObject({
        isFailure: true,
        result: { message: "The FogBugz case or project is not accessible to this account." },
      });
      expect((yield* service.thread(threadId))?.caseId).toBe(43);
      expect(new Set(test.requests.slice(start).map((request) => request.get("cmd")))).toEqual(
        new Set(["listCategories", "search"]),
      );
    }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
  });

  it.effect(
    "auto-links a single prompt reference without overwriting links or re-linking after manual unlink",
    () => {
      const test = fixture();
      const secondThreadId = ThreadId.make("thread-fogbugz-second");
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
        yield* seed;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json) VALUES (${secondThreadId}, ${projectId}, 'Second thread', 'codex', 'full-access', 'default', '2026-01-01', '2026-01-01', '{}')`;
        const service = yield* FogBugzService;

        expect(
          yield* service.prepareTurnLink({
            threadId,
            promptText: "Bitte Fall 42 zusammenfassen",
            autoLink: true,
          }),
        ).toEqual({
          authenticated: false,
          linkedCase: null,
          autoLink: true,
          suppressed: false,
        });

        yield* service.connect(credentials);
        const nextRefresh = yield* service.subscribeThreadLinkRefreshes.pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;

        const linked = yield* service.prepareTurnLink({
          threadId,
          promptText: "Bitte Fall 42 zusammenfassen",
          autoLink: true,
        });
        expect(linked).toMatchObject({
          authenticated: true,
          linkedCase: { caseId: 42, title: "Case 42" },
          autoLink: true,
          suppressed: false,
        });
        expect([...(yield* Fiber.join(nextRefresh))].length).toBe(1);
        expect(yield* service.threadCases()).toContainEqual(
          expect.objectContaining({ threadId, case: expect.objectContaining({ id: 42 }) }),
        );

        // Existing links stay unchanged when a later turn mentions a different single case.
        const preserved = yield* service.prepareTurnLink({
          threadId,
          promptText: "Vergleiche mit Fall 43",
          autoLink: true,
        });
        expect(preserved.linkedCase).toMatchObject({ caseId: 42, title: "Case 42" });

        // Manual unlink suppresses further automatic linking until an explicit link clears it.
        yield* service.linkThread({ threadId, caseId: null });
        const suppressed = yield* service.prepareTurnLink({
          threadId,
          promptText: "Bitte Fall 43 analysieren",
          autoLink: true,
        });
        expect(suppressed).toEqual({
          authenticated: true,
          linkedCase: null,
          autoLink: true,
          suppressed: true,
        });
        expect(yield* service.thread(threadId)).toBeNull();

        // Disconnect and reconnect preserve manual unlink suppression until an explicit link clears it.
        yield* service.disconnect();
        yield* service.connect(credentials);
        expect(
          yield* service.prepareTurnLink({
            threadId,
            promptText: "Bitte Fall 43 analysieren",
            autoLink: true,
          }),
        ).toEqual({
          authenticated: true,
          linkedCase: null,
          autoLink: true,
          suppressed: true,
        });
        expect(yield* service.thread(threadId)).toBeNull();

        expect(yield* service.linkThreadFromAgent({ threadId, caseId: 43 })).toEqual({
          status: "linked",
          threadId,
          caseId: 43,
        });
        expect(yield* service.thread(threadId)).toMatchObject({ caseId: 43, title: "Case 43" });

        // Disabled auto-link, ambiguous references, and inaccessible cases leave threads unlinked.
        for (const attempt of [
          { promptText: "Fall 42 prüfen", autoLink: false },
          { promptText: "Fall 42 und Fall 43 vergleichen", autoLink: true },
          { promptText: "Fall 999 prüfen", autoLink: true },
        ]) {
          const result = yield* service.prepareTurnLink({
            threadId: secondThreadId,
            ...attempt,
          });
          expect(result.linkedCase).toBeNull();
        }
        // A later turn on the still-unlinked thread links once a single accessible case is named.
        const secondTurn = yield* service.prepareTurnLink({
          threadId: secondThreadId,
          promptText: "Analysiere FB-42",
          autoLink: true,
        });
        expect(secondTurn.linkedCase).toMatchObject({ caseId: 42, title: "Case 42" });
      }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
    },
  );

  it.effect(
    "skips inserting an auto-link when the connection disconnects or switches during lookup",
    () => {
      const test = fixture();
      let markStarted: (() => void) | null = null;
      let releaseLookup: (() => void) | null = null;
      let lookupGate: Promise<void> | null = null;
      const armGate = () => {
        const started = new Promise<void>((resolve) => {
          markStarted = resolve;
        });
        lookupGate = new Promise<void>((resolve) => {
          releaseLookup = resolve;
        });
        return started;
      };
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
          const parameters = new URLSearchParams(String(init?.body));
          if (parameters.get("cmd") === "search" && lookupGate !== null) {
            const gate = lookupGate;
            lookupGate = null;
            markStarted?.();
            markStarted = null;
            await gate;
          }
          return test.fetch(url, init);
        });
        yield* seed;
        const service = yield* FogBugzService;
        yield* service.connect(credentials);

        const disconnectStarted = armGate();
        const disconnectFiber = yield* service
          .prepareTurnLink({
            threadId,
            promptText: "Bitte Fall 42 prüfen",
            autoLink: true,
          })
          .pipe(Effect.forkChild);
        yield* Effect.promise(() => disconnectStarted);
        yield* service.disconnect();
        yield* Effect.sync(() => releaseLookup?.());
        expect(yield* Fiber.join(disconnectFiber)).toEqual({
          authenticated: false,
          linkedCase: null,
          autoLink: true,
          suppressed: false,
        });
        expect(yield* service.thread(threadId)).toBeNull();

        yield* service.connect(credentials);
        const switchStarted = armGate();
        const switchFiber = yield* service
          .prepareTurnLink({
            threadId,
            promptText: "Bitte Fall 42 prüfen",
            autoLink: true,
          })
          .pipe(Effect.forkChild);
        yield* Effect.promise(() => switchStarted);
        yield* service.connect({
          ...credentials,
          baseUrl: "https://other.fogbugz.example/",
        });
        yield* Effect.sync(() => releaseLookup?.());
        expect(yield* Fiber.join(switchFiber)).toEqual({
          authenticated: true,
          linkedCase: null,
          autoLink: true,
          suppressed: false,
        });
        expect(yield* service.thread(threadId)).toBeNull();
      }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
    },
  );

  it.effect("links accessible cases by number independently of the project mapping", () => {
    const test = fixture();
    return Effect.gen(function* () {
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
      yield* seed;
      const service = yield* FogBugzService;
      yield* service.connect(credentials);
      expect(
        (yield* Effect.flip(service.linkProject({ projectId, fogbugzProjectId: 99 }))).code,
      ).toBe("access");
      yield* service.linkThread({ threadId, caseId: 42 });
      expect((yield* service.caseContext({ threadId, caseId: 42 })).case.id).toBe(42);
      expect((yield* service.browserSession(threadId)).url).toContain("ixBug=42");
      expect((yield* service.status()).projects).toEqual([]);
      yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
      expect((yield* service.thread(threadId))?.caseId).toBe(42);
      yield* service.linkThread({ threadId, caseId: 43 });
      expect((yield* service.thread(threadId))?.caseId).toBe(43);
      expect((yield* Effect.flip(service.linkThread({ threadId, caseId: 999 }))).code).toBe(
        "access",
      );
      expect((yield* service.thread(threadId))?.caseId).toBe(43);
    }).pipe(
      Effect.provide(
        test.service.pipe(
          Layer.provideMerge(test.dependencies),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  });

  it.effect(
    "stops further API calls after authentication is rejected and allows an explicit reconnect",
    () => {
      const test = fixture();
      return Effect.gen(function* () {
        using fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
        const service = yield* FogBugzService;
        yield* service.connect(credentials);
        fetch.mockResolvedValueOnce(
          new Response('<response><error code="3">Private rejection</error></response>'),
        );
        expect((yield* Effect.flip(service.projects())).code).toBe("authentication");
        const count = fetch.mock.calls.length;
        expect((yield* Effect.flip(service.projects())).code).toBe("authentication");
        expect(fetch.mock.calls).toHaveLength(count);
        yield* service.connect(credentials);
        expect((yield* service.status()).connection?.authenticated).toBe(true);
      }).pipe(
        Effect.provide(
          test.service.pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
        ),
      );
    },
  );

  it.effect("creates a linked thread without sending a provider turn", () => {
    const test = fixture();
    const commands: unknown[] = [];
    const threads = Layer.mock(ThreadManagementService)({
      dispatch: (command) =>
        Effect.sync(() => {
          commands.push(command);
          return {} as never;
        }),
    });
    return Effect.gen(function* () {
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
      yield* seed;
      const service = yield* FogBugzService;
      yield* service.connect(credentials);
      yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
      const createdId = ThreadId.make("new-fogbugz-thread");
      const input = {
        commandId: CommandId.make("create-fogbugz-thread"),
        threadId: createdId,
        projectId,
        caseId: 42,
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "test-model",
        },
      };
      expect(yield* createThread(input)).toBe(createdId);
      expect(commands).toEqual([
        expect.objectContaining({
          type: "thread.create",
          threadId: createdId,
          title: "#42 Case 42",
        }),
      ]);
      expect(commands[0]).not.toHaveProperty("initialMessage");
      const sql = yield* SqlClient.SqlClient;
      expect(
        (yield* sql`SELECT case_id FROM fogbugz_threads WHERE thread_id = ${createdId}`)[0]
          ?.case_id,
      ).toBe(42);
    }).pipe(
      Effect.provide(
        Layer.merge(test.service, threads).pipe(
          Layer.provideMerge(test.dependencies),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  });

  it.effect(
    "loads readable cases without a scoped projectId and dispatches direct event/label/notification updates",
    () => {
      const test = fixture();
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
          const params = new URLSearchParams(String(init?.body));
          const command = params.get("cmd");
          if (
            [
              "addLabelsToCase",
              "removeLabelsFromCase",
              "editBugEvent",
              "toggleBugEventReaction",
              "toggleBugEventPin",
              "toggleBugEventInternal",
              "confirmCaseNotification",
              "restoreCaseNotification",
            ].includes(command ?? "")
          ) {
            test.requests.push(params);
            return new Response("<response><ok/></response>");
          }
          if (command === "edit") {
            test.requests.push(params);
            return new Response(
              "<response><case><ixBug>42</ixBug><ixBugEventLatest>502</ixBugEventLatest><ixStatus>1</ixStatus><ixPersonAssignedTo>7</ixPersonAssignedTo><fOpen>true</fOpen></case></response>",
            );
          }
          if (
            command === "search" &&
            params.get("q") === "42" &&
            !params.get("cols")?.includes("events")
          ) {
            test.requests.push(params);
            return new Response(
              '<response><cases><case ixBug="42" operations="edit,assign,resolve,close"><ixBug>42</ixBug><ixBugEventLatest>501</ixBugEventLatest><ixStatus>1</ixStatus><sTitle>Case 42</sTitle><ixProject>12</ixProject><ixArea>1</ixArea><sProject>Project 12</sProject><sStatus>1 ToDo</sStatus><fOpen>true</fOpen><ixPersonAssignedTo>7</ixPersonAssignedTo><sPersonAssignedTo>Person 7</sPersonAssignedTo><ixPriority>2</ixPriority><sPriority>Normal</sPriority><ixCategory>1</ixCategory><sCategory>Bug</sCategory><dtOpened>2025-12-01T00:00:00Z</dtOpened><dtCaseNotified></dtCaseNotified><dtLastUpdated>2026-01-01T00:00:00Z</dtLastUpdated></case></cases></response>',
            );
          }
          return test.fetch(url, init);
        });
        yield* seed;
        const service = yield* FogBugzService;
        const connection = yield* service.connect(credentials);
        yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
        const account = {
          connectionId: connection.id,
          baseUrl: connection.baseUrl,
          personId: connection.personId,
        };
        const context = yield* service.caseContext({
          caseId: 42,
          account,
          mitFallkopf: true,
        });
        expect(context.case.id).toBe(42);
        expect(context.linkedProjectId).toBe(projectId);

        const target = { caseId: 42, ...account };
        yield* service.updateCase({ ...target, change: { kind: "addLabel", labelId: 7 } });
        yield* service.updateCase({ ...target, change: { kind: "removeLabel", labelId: 7 } });
        yield* service.updateCase({
          ...target,
          change: {
            kind: "editEvent",
            eventId: 501,
            body: "Edited text",
            ixEdit: -1,
            ohneMail: true,
          },
        });
        yield* service.updateCase({
          ...target,
          change: { kind: "toggleReaction", eventId: 501, reaction: "+1" },
        });
        yield* service.updateCase({
          ...target,
          change: { kind: "togglePin", eventId: 501, pinned: true },
        });
        yield* service.updateCase({
          ...target,
          change: { kind: "toggleInternal", eventId: 501, intern: true },
        });
        yield* service.updateCase({
          ...target,
          change: { kind: "confirmNotification", eventId: 0, snapshot: "snap-1" },
        });
        yield* service.updateCase({
          ...target,
          change: { kind: "restoreNotification", eventId: 501, snapshot: "snap-2" },
        });
        yield* service.updateCase({
          ...target,
          latestEventId: 501,
          change: {
            kind: "applyMetadata",
            title: "Suggested title",
            categoryId: 2,
            addLabelIds: [7],
          },
        });
        const cmds = test.requests.map((r) => r.get("cmd"));
        expect(cmds).toEqual(
          expect.arrayContaining([
            "addLabelsToCase",
            "removeLabelsFromCase",
            "editBugEvent",
            "toggleBugEventReaction",
            "toggleBugEventPin",
            "toggleBugEventInternal",
            "confirmCaseNotification",
            "restoreCaseNotification",
            "edit",
          ]),
        );
      }).pipe(
        Effect.provide(
          test.service.pipe(
            Layer.provideMerge(test.dependencies),
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      );
    },
  );

  it.effect(
    "submits staged changes atomically with attachments, handles XT timer RPCs, and enriches thread links with aufwand",
    () => {
      const test = fixture();
      const recorded: Array<{
        cmd: string | null;
        isFormData: boolean;
        fields: Record<string, string>;
      }> = [];
      test.fetch.mockImplementation(async (_url, init) => {
        const fields: Record<string, string> = {};
        let isFormData = false;
        if (init?.body instanceof FormData) {
          isFormData = true;
          for (const [key, val] of init.body.entries()) {
            if (typeof val === "string") fields[key] = val;
            else fields[key] = val.name;
          }
        } else {
          for (const [key, val] of new URLSearchParams(String(init?.body)).entries()) {
            fields[key] = val;
          }
        }
        const cmd = fields.cmd ?? null;
        recorded.push({ cmd, isFormData, fields });
        if (cmd === "logon")
          return new Response("<response><token>private-token</token></response>");
        if (cmd === "viewPerson")
          return new Response(
            "<response><person><ixPerson>7</ixPerson><sFullName>Test Person</sFullName></person></response>",
          );
        if (cmd === "listProjects")
          return new Response(
            "<response><projects><project><ixProject>12</ixProject><sProject>Project 12</sProject></project></projects><projectGroups/></response>",
          );
        if (cmd === "listCategories")
          return new Response(
            "<response><categories><category><ixCategory>1</ixCategory><nIconType>1</nIconType></category></categories></response>",
          );
        if (cmd === "listStatuses")
          return new Response(
            "<response><statuses><status><ixStatus>1</ixStatus><sStatus>1 ToDo</sStatus><ixCategory>1</ixCategory><fDeleted>false</fDeleted><fResolved>false</fResolved><iOrder>1</iOrder></status><status><ixStatus>9</ixStatus><sStatus>Resolved</sStatus><ixCategory>1</ixCategory><fDeleted>false</fDeleted><fResolved>true</fResolved><iOrder>2</iOrder></status></statuses></response>",
          );
        if (cmd === "listEligiblePeople") {
          if (fields.purpose === "notify" && fields.fInternalEvent === "1") {
            return new Response(
              "<response><fCanEditInternalFields>true</fCanEditInternalFields><people><person><ixPerson>7</ixPerson><sFullName>Person 7</sFullName><fMGGMUser>true</fMGGMUser></person></people></response>",
            );
          }
          return new Response(
            "<response><fCanEditInternalFields>true</fCanEditInternalFields><people><person><ixPerson>7</ixPerson><sFullName>Person 7</sFullName><fMGGMUser>true</fMGGMUser></person><person><ixPerson>8</ixPerson><sFullName>Person 8</sFullName><fMGGMUser>false</fMGGMUser></person></people></response>",
          );
        }
        if (cmd === "search" && fields.cols === "ixBug,fallaufwand,falldetail")
          return new Response(
            `<response><cases><case><ixBug>42</ixBug><fallaufwand><hrsBillableEst>8</hrsBillableEst><hrsCurrEst>10</hrsCurrEst><hrsXtTotal>4</hrsXtTotal><hrsXtBillable>3</hrsXtBillable><hrsXtCurrentMonthTotal>1</hrsXtCurrentMonthTotal><hrsXtCurrentMonthBillable>1</hrsXtCurrentMonthBillable></fallaufwand><falldetail><![CDATA[${JSON.stringify(
              {
                fMggmView: true,
                fCaseFilesEnabled: true,
                uuidEffectiveXtProject: "{XT-42}",
                sEffectiveXtProject: "Client -> Main",
                fShowXtStartButton: true,
                fCanStartXtTimer: true,
              },
            )}]]></falldetail></case></cases></response>`,
          );
        if (cmd === "search")
          return new Response(
            `<response><cases><case ixBug="42" operations="edit,assign,resolve,close"><ixBug>42</ixBug><ixBugEventLatest>501</ixBugEventLatest><ixStatus>1</ixStatus><sTitle>Case 42</sTitle><ixProject>12</ixProject><ixArea>1</ixArea><sProject>Project 12</sProject><sStatus>1 ToDo</sStatus><fOpen>true</fOpen><ixPersonAssignedTo>7</ixPersonAssignedTo><sPersonAssignedTo>Person 7</sPersonAssignedTo><ixPriority>2</ixPriority><sPriority>Normal</sPriority><ixCategory>1</ixCategory><sCategory>Bug</sCategory><dtOpened>2025-12-01T00:00:00Z</dtOpened><dtCaseNotified></dtCaseNotified><dtLastUpdated>2026-01-01T00:00:00Z</dtLastUpdated></case></cases></response>`,
          );
        if (cmd === "assign" || cmd === "edit")
          return new Response(
            `<response><case><ixBug>42</ixBug><ixBugEventLatest>502</ixBugEventLatest><ixStatus>${fields.ixStatus ?? "1"}</ixStatus><ixPersonAssignedTo>${fields.ixPersonAssignedTo ?? "7"}</ixPersonAssignedTo><fOpen>true</fOpen></case></response>`,
          );
        if (cmd === "getActiveXtTimer")
          return new Response(
            `<response><activeXtTimer><![CDATA[${JSON.stringify({
              active: true,
              serverNow: "2026-12-05T20:00:00Z",
              uuidXtTime: "{TIME-42}",
              caseId: 42,
              caseTitle: "Case 42",
              secondsActive: 45,
              minutesToday: 60,
            })}]]></activeXtTimer></response>`,
          );
        if (cmd === "startXtTimer")
          return new Response("<response><xtMutation>{}</xtMutation></response>");
        if (cmd === "stopActiveXtTimer")
          return new Response(
            '<response><stoppedXtTimer stoppedCount="1" discardedShort="1" /></response>',
          );
        return new Response("<response/>");
      });
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
        yield* seed;
        const service = yield* FogBugzService;

        // Disconnected activeXtTimer returns inactive instead of failing.
        expect((yield* service.activeXtTimer()).active).toBe(false);

        const connection = yield* service.connect(credentials);
        yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
        yield* service.linkThread({ threadId, caseId: 42 });

        // thread() without includeAufwand performs zero remote HTTP calls.
        const countBeforeLocalThread = recorded.length;
        const localLinked = yield* service.thread(threadId);
        expect(localLinked?.caseId).toBe(42);
        expect(localLinked?.aufwand).toBeUndefined();
        expect(recorded.length).toBe(countBeforeLocalThread);

        // thread(..., { includeAufwand: true }) fetches fallaufwand, xtStart, and caseGitEnabled.
        const linked = yield* service.thread(threadId, { includeAufwand: true });
        expect(linked?.aufwand).toMatchObject({ hrsBillableEst: 8, hrsXtBillable: 3 });
        expect(linked?.xtStart).toEqual({
          show: true,
          canStart: true,
          projectName: "Client -> Main",
        });
        expect(linked?.caseGitEnabled).toBe(true);

        const target = {
          caseId: 42,
          connectionId: connection.id,
          baseUrl: connection.baseUrl,
          personId: connection.personId,
        };

        // Invalid combinations are rejected before hitting FogBugz.
        const emptyResult = yield* service
          .updateCase({ ...target, latestEventId: 501, change: { kind: "submitChanges" } })
          .pipe(Effect.flip);
        expect(emptyResult.code).toBe("case_action");

        const resolveInternalResult = yield* service
          .updateCase({
            ...target,
            latestEventId: 501,
            change: { kind: "submitChanges", statusId: 9, intern: true },
          })
          .pipe(Effect.flip);
        expect(resolveInternalResult.code).toBe("case_action");

        const xtConflictResult = yield* service
          .updateCase({
            ...target,
            latestEventId: 501,
            change: { kind: "submitChanges", xtFallId: 77, xtProjectUuid: "{XT-1}" },
          })
          .pipe(Effect.flip);
        expect(xtConflictResult.code).toBe("case_action");

        // Atomic multi-field + comment + attachment submission.
        yield* service.updateCase({
          ...target,
          latestEventId: 501,
          change: {
            kind: "submitChanges",
            title: "Updated title",
            priorityId: 1,
            personId: 8,
            xtFallId: 77,
            body: "Batch comment",
            intern: true,
            ohneMail: true,
            attachments: [
              {
                name: "report.txt",
                mimeType: "text/plain",
                contentBase64: Buffer.from("content", "utf8").toString("base64"),
              },
            ],
          },
        });
        const submitCall = recorded.find((entry) => entry.cmd === "assign");
        expect(submitCall?.isFormData).toBe(true);
        expect(submitCall?.fields).toMatchObject({
          sTitle: "Updated title",
          ixPriority: "1",
          ixPersonAssignedTo: "8",
          ixXtFall: "77",
          sEvent: "Batch comment",
          fInternalEvent: "1",
          fSuppressNotificationEmails: "1",
          nFileCount: "1",
          File1: "report.txt",
        });

        // XT timer query, start, and stop RPCs.
        const active = yield* service.activeXtTimer();
        expect(active).toMatchObject({ active: true, uuidXtTime: "{TIME-42}", caseId: 42 });
        yield* service.startXtTimer({ ...target, requestId: "req-42" });
        // startXtTimer generates a UUID when requestId is omitted.
        yield* service.startXtTimer(target);
        expect(recorded.at(-1)?.fields.requestId).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        );
        // startXtTimer and stopXtTimer reject mismatched account bindings.
        const startConflict = yield* service
          .startXtTimer({ ...target, connectionId: "other-connection" })
          .pipe(Effect.flip);
        expect(startConflict.code).toBe("case_conflict");
        const stopConflict = yield* service
          .stopXtTimer({
            connectionId: "other-connection",
            baseUrl: connection.baseUrl,
            personId: connection.personId,
            uuidXtTime: "{TIME-42}",
          })
          .pipe(Effect.flip);
        expect(stopConflict.code).toBe("case_conflict");

        yield* service.stopXtTimer({
          connectionId: connection.id,
          baseUrl: connection.baseUrl,
          personId: connection.personId,
          uuidXtTime: "{TIME-42}",
        });
        expect(recorded.at(-1)?.cmd).toBe("stopActiveXtTimer");
      }).pipe(
        Effect.provide(
          test.service.pipe(
            Layer.provideMerge(test.dependencies),
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      );
    },
  );

  it.effect(
    "enforces submitChanges guards for category+status, resolved cases, close/reopen, closed cases, attachments, and thread aufwand auth errors",
    () => {
      const test = fixture();
      let caseState: "open" | "resolved" | "closed" = "open";
      let aufwandMode: "ok" | "http503" | "authError" = "ok";
      let timerAuthError = false;
      const recorded: Array<{
        cmd: string | null;
        isFormData: boolean;
        fields: Record<string, string>;
      }> = [];
      test.fetch.mockImplementation(async (_url, init) => {
        const fields: Record<string, string> = {};
        let isFormData = false;
        if (init?.body instanceof FormData) {
          isFormData = true;
          for (const [key, val] of init.body.entries()) {
            fields[key] = typeof val === "string" ? val : val.name;
          }
        } else {
          for (const [key, val] of new URLSearchParams(String(init?.body)).entries()) {
            fields[key] = val;
          }
        }
        const cmd = fields.cmd ?? null;
        recorded.push({ cmd, isFormData, fields });
        if (cmd === "logon")
          return new Response("<response><token>private-token</token></response>");
        if (cmd === "viewPerson")
          return new Response(
            "<response><person><ixPerson>7</ixPerson><sFullName>Test Person</sFullName></person></response>",
          );
        if (cmd === "listProjects")
          return new Response(
            "<response><projects><project><ixProject>12</ixProject><sProject>Project 12</sProject></project></projects><projectGroups/></response>",
          );
        if (cmd === "listCategories")
          return new Response(
            "<response><categories><category><ixCategory>1</ixCategory><nIconType>1</nIconType></category><category><ixCategory>2</ixCategory><nIconType>2</nIconType></category></categories></response>",
          );
        if (cmd === "listStatuses") {
          if (fields.ixCategory === "2") {
            return new Response(
              `<response><statuses>
                <status><ixStatus>20</ixStatus><sStatus>Feature Open</sStatus><ixCategory>2</ixCategory><fDeleted>false</fDeleted><fResolved>false</fResolved><iOrder>1</iOrder></status>
                <status><ixStatus>21</ixStatus><sStatus>Feature Done</sStatus><ixCategory>2</ixCategory><fDeleted>false</fDeleted><fResolved>true</fResolved><iOrder>2</iOrder></status>
              </statuses></response>`,
            );
          }
          return new Response(
            `<response><statuses>
              <status><ixStatus>1</ixStatus><sStatus>Active</sStatus><ixCategory>1</ixCategory><fDeleted>false</fDeleted><fResolved>false</fResolved><iOrder>1</iOrder></status>
              <status><ixStatus>9</ixStatus><sStatus>Resolved (Fixed)</sStatus><ixCategory>1</ixCategory><fDeleted>false</fDeleted><fResolved>true</fResolved><iOrder>2</iOrder></status>
              <status><ixStatus>10</ixStatus><sStatus>Resolved (Wont Fix)</sStatus><ixCategory>1</ixCategory><fDeleted>false</fDeleted><fResolved>true</fResolved><iOrder>3</iOrder></status>
            </statuses></response>`,
          );
        }
        if (cmd === "listEligiblePeople") {
          if (fields.purpose === "notify" && fields.fInternalEvent === "1") {
            return new Response(
              "<response><fCanEditInternalFields>true</fCanEditInternalFields><people><person><ixPerson>7</ixPerson><sFullName>Person 7</sFullName><fMGGMUser>true</fMGGMUser></person></people></response>",
            );
          }
          return new Response(
            "<response><fCanEditInternalFields>true</fCanEditInternalFields><people><person><ixPerson>7</ixPerson><sFullName>Person 7</sFullName><fMGGMUser>true</fMGGMUser></person><person><ixPerson>8</ixPerson><sFullName>Person 8</sFullName><fMGGMUser>false</fMGGMUser></person></people></response>",
          );
        }
        if (cmd === "search" && fields.cols === "ixBug,fallaufwand,falldetail") {
          if (aufwandMode === "http503") return new Response("Unavailable", { status: 503 });
          if (aufwandMode === "authError")
            return new Response('<response><error code="3">Not logged on</error></response>');
          return new Response(
            "<response><cases><case><ixBug>42</ixBug><fallaufwand><hrsBillableEst>8</hrsBillableEst><hrsCurrEst>10</hrsCurrEst><hrsXtTotal>4</hrsXtTotal><hrsXtBillable>3</hrsXtBillable><hrsXtCurrentMonthTotal>1</hrsXtCurrentMonthTotal><hrsXtCurrentMonthBillable>1</hrsXtCurrentMonthBillable></fallaufwand></case></cases></response>",
          );
        }
        if (cmd === "search") {
          const ops =
            caseState === "open"
              ? "edit,assign,resolve,close"
              : caseState === "resolved"
                ? "edit,assign,reactivate,close"
                : "edit,reopen";
          const fOpen = caseState === "closed" ? "false" : "true";
          const ixStatus = caseState === "resolved" ? "9" : "1";
          return new Response(
            `<response><cases><case ixBug="42" operations="${ops}"><ixBug>42</ixBug><ixBugEventLatest>501</ixBugEventLatest><ixStatus>${ixStatus}</ixStatus><sTitle>Case 42</sTitle><ixProject>12</ixProject><ixArea>1</ixArea><sProject>Project 12</sProject><sStatus>Status</sStatus><fOpen>${fOpen}</fOpen><ixPersonAssignedTo>7</ixPersonAssignedTo><sPersonAssignedTo>Person 7</sPersonAssignedTo><ixPriority>2</ixPriority><sPriority>Normal</sPriority><ixCategory>1</ixCategory><sCategory>Bug</sCategory><dtOpened>2025-12-01T00:00:00Z</dtOpened><dtCaseNotified></dtCaseNotified><dtLastUpdated>2026-01-01T00:00:00Z</dtLastUpdated></case></cases></response>`,
          );
        }
        if (
          cmd === "edit" ||
          cmd === "assign" ||
          cmd === "resolve" ||
          cmd === "reactivate" ||
          cmd === "close" ||
          cmd === "reopen"
        ) {
          const fOpen = cmd === "close" ? "false" : "true";
          return new Response(
            `<response><case><ixBug>42</ixBug><ixBugEventLatest>502</ixBugEventLatest><ixStatus>${fields.ixStatus ?? (caseState === "resolved" ? "9" : "1")}</ixStatus><ixPersonAssignedTo>${fields.ixPersonAssignedTo ?? "7"}</ixPersonAssignedTo><fOpen>${fOpen}</fOpen></case></response>`,
          );
        }
        if (cmd === "getActiveXtTimer") {
          if (timerAuthError) {
            return new Response('<response><error code="3">Not logged on</error></response>');
          }
          return new Response(
            `<response><activeXtTimer><![CDATA[{"active":false,"serverNow":"2026-12-05T20:00:00Z"}]]></activeXtTimer></response>`,
          );
        }
        return new Response("<response/>");
      });
      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
        yield* seed;
        const service = yield* FogBugzService;
        const connection = yield* service.connect(credentials);
        yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
        yield* service.linkThread({ threadId, caseId: 42 });
        const target = {
          caseId: 42,
          connectionId: connection.id,
          baseUrl: connection.baseUrl,
          personId: connection.personId,
        };
        const validFile = {
          name: "log.txt",
          mimeType: "text/plain",
          contentBase64: Buffer.from("ok", "utf8").toString("base64"),
        };

        // Invalid Base64 is rejected BEFORE any remote call.
        const countBeforeBadFile = recorded.length;
        expect(
          (yield* service
            .updateCase({
              ...target,
              latestEventId: 501,
              change: {
                kind: "submitChanges",
                attachments: [{ name: "bad.txt", mimeType: "text/plain", contentBase64: "YQ=" }],
              },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_action");
        expect(recorded.length).toBe(countBeforeBadFile);

        // Attachments-only submit succeeds; whitespace body with flags only is rejected.
        yield* service.updateCase({
          ...target,
          latestEventId: 501,
          change: { kind: "submitChanges", attachments: [validFile] },
        });
        expect(recorded.at(-1)).toMatchObject({ cmd: "edit", isFormData: true });

        expect(
          (yield* service
            .updateCase({
              ...target,
              latestEventId: 501,
              change: { kind: "submitChanges", body: "   ", intern: true, ohneMail: true },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_action");

        // Category + status switch uses target category's statuses; old-category status is rejected.
        yield* service.updateCase({
          ...target,
          latestEventId: 501,
          change: { kind: "submitChanges", categoryId: 2, statusId: 20 },
        });
        expect(recorded.at(-1)?.fields).toMatchObject({ ixCategory: "2", ixStatus: "20" });

        expect(
          (yield* service
            .updateCase({
              ...target,
              latestEventId: 501,
              change: { kind: "submitChanges", categoryId: 2, statusId: 1 },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_action");

        // Resolve with explicit personId equal to current assignee still sends ixPersonAssignedTo.
        yield* service.updateCase({
          ...target,
          latestEventId: 501,
          change: { kind: "submitChanges", statusId: 9, personId: 7 },
        });
        expect(recorded.at(-1)?.cmd).toBe("resolve");
        expect(recorded.at(-1)?.fields).toMatchObject({ ixStatus: "9", ixPersonAssignedTo: "7" });

        // Additional notify recipients: options expose mggmUser, intern filters external users, ohneMail + notify is rejected, valid IDs deduplicate.
        const publicNotifyOptions = yield* service.caseOptions({
          ...target,
          field: "notify",
          latestEventId: 501,
        });
        expect(publicNotifyOptions).toEqual([
          { id: 7, name: "Person 7", mggmUser: true },
          { id: 8, name: "Person 8", mggmUser: false },
        ]);
        const internalNotifyOptions = yield* service.caseOptions({
          ...target,
          field: "notify",
          latestEventId: 501,
          intern: true,
        });
        expect(internalNotifyOptions).toEqual([{ id: 7, name: "Person 7", mggmUser: true }]);

        expect(
          (yield* service
            .updateCase({
              ...target,
              latestEventId: 501,
              change: {
                kind: "submitChanges",
                body: "No mail",
                ohneMail: true,
                notifyPersonIds: [8],
              },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_action");
        expect(
          (yield* service
            .updateCase({
              ...target,
              latestEventId: 501,
              change: {
                kind: "submitChanges",
                body: "Internal",
                intern: true,
                notifyPersonIds: [8],
              },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_action");
        expect(
          (yield* service
            .updateCase({
              ...target,
              latestEventId: 501,
              change: { kind: "submitChanges", notifyPersonIds: [999] },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_action");

        yield* service.updateCase({
          ...target,
          latestEventId: 501,
          change: { kind: "submitChanges", notifyPersonIds: [8, 7, 8] },
        });
        expect(recorded.at(-1)?.cmd).toBe("edit");
        expect(recorded.at(-1)?.fields).toMatchObject({ ixPersonNotify: "8,7" });

        // xtFallId: null + xtProjectUuid is valid; xtFallId: 77 + xtProjectUuid: null is rejected.
        yield* service.updateCase({
          ...target,
          latestEventId: 501,
          change: { kind: "submitChanges", xtFallId: null, xtProjectUuid: "{XT-1}" },
        });
        expect(recorded.at(-1)?.fields).toMatchObject({ ixXtFall: "0", uuidXtProject: "{XT-1}" });

        expect(
          (yield* service
            .updateCase({
              ...target,
              latestEventId: 501,
              change: { kind: "submitChanges", xtFallId: 77, xtProjectUuid: null },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_action");

        // Close rejects intern and metadata fields, allows comment + attachment.
        expect(
          (yield* service
            .updateCase({
              ...target,
              latestEventId: 501,
              change: { kind: "submitChanges", operation: "close", title: "Nope" },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_action");
        expect(
          (yield* service
            .updateCase({
              ...target,
              latestEventId: 501,
              change: { kind: "submitChanges", operation: "close", intern: true },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_action");
        yield* service.updateCase({
          ...target,
          latestEventId: 501,
          change: {
            kind: "submitChanges",
            operation: "close",
            body: "Done",
            attachments: [validFile],
          },
        });
        expect(recorded.at(-1)).toMatchObject({ cmd: "close", isFormData: true });

        // Already-resolved case (without "resolve" in operations): switch between resolved statuses works, reactivate + intern fails.
        caseState = "resolved";
        yield* service.updateCase({
          ...target,
          latestEventId: 501,
          change: { kind: "submitChanges", statusId: 10 },
        });
        expect(recorded.at(-1)?.cmd).toBe("edit");
        expect(recorded.at(-1)?.fields.ixStatus).toBe("10");

        expect(
          (yield* service
            .updateCase({
              ...target,
              latestEventId: 501,
              change: { kind: "submitChanges", statusId: 1, intern: true },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_action");

        // Closed case: open-only metadata rejected, xtProject + comment allowed, reopen + intern allowed, reopen + metadata rejected.
        caseState = "closed";
        expect(
          (yield* service
            .updateCase({
              ...target,
              latestEventId: 501,
              change: { kind: "submitChanges", title: "Blocked on closed" },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_action");
        expect(
          (yield* service
            .updateCase({
              ...target,
              latestEventId: 501,
              change: { kind: "submitChanges", xtFallId: 77 },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_action");
        yield* service.updateCase({
          ...target,
          latestEventId: 501,
          change: { kind: "submitChanges", body: "Closed note", xtProjectUuid: "{XT-2}" },
        });
        expect(recorded.at(-1)?.fields).toMatchObject({
          sEvent: "Closed note",
          uuidXtProject: "{XT-2}",
        });
        expect(
          (yield* service
            .updateCase({
              ...target,
              latestEventId: 501,
              change: { kind: "submitChanges", operation: "reopen", personId: 8 },
            })
            .pipe(Effect.flip)).code,
        ).toBe("case_action");
        yield* service.updateCase({
          ...target,
          latestEventId: 501,
          change: { kind: "submitChanges", operation: "reopen", body: "Reopening", intern: true },
        });
        expect(recorded.at(-1)?.cmd).toBe("reopen");
        expect(recorded.at(-1)?.fields).toMatchObject({ sEvent: "Reopening", fInternalEvent: "1" });

        // thread({ includeAufwand: true }): HTTP 503 preserves authenticated: true; code 3 marks authenticated: false.
        aufwandMode = "http503";
        const after503 = yield* service.thread(threadId, { includeAufwand: true });
        expect(after503?.aufwand).toBeUndefined();
        expect((yield* service.status()).connection?.authenticated).toBe(true);

        aufwandMode = "authError";
        const afterAuthErr = yield* service.thread(threadId, { includeAufwand: true });
        expect(afterAuthErr?.aufwand).toBeUndefined();
        expect((yield* service.status()).connection?.authenticated).toBe(false);

        // activeXtTimer returns inactive when connection is unauthenticated (no HTTP call).
        const countBeforeUnauthTimer = recorded.length;
        expect((yield* service.activeXtTimer()).active).toBe(false);
        expect(recorded.length).toBe(countBeforeUnauthTimer);

        // Reconnect and verify activeXtTimer code 3 flips authenticated to false.
        yield* service.connect(credentials);
        timerAuthError = true;
        expect((yield* service.activeXtTimer().pipe(Effect.flip)).code).toBe("authentication");
        expect((yield* service.status()).connection?.authenticated).toBe(false);
      }).pipe(
        Effect.provide(
          test.service.pipe(
            Layer.provideMerge(test.dependencies),
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      );
    },
  );

  it.effect(
    "caches browserSession cookies for attachment downloads, retries once on expiry, and invalidates on disconnect or code 3",
    () => {
      const pngBytes = Uint8Array.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      ]);
      let sessionCount = 0;
      let activeCookie = "";
      let sessionAuthError = false;
      const seenCookies: Array<string | null> = [];
      const test = fixture();
      test.fetch.mockImplementation(async (input, init) => {
        const target = String(input);
        if (target.endsWith("/default.asp") || target.includes("/default.asp?")) {
          const cookie = new Headers(init?.headers).get("cookie");
          seenCookies.push(cookie);
          if (cookie !== `fbToken=${activeCookie}`) {
            // FogBugz returns blank HTTP 200 without Content-Disposition when session cookie expired.
            return new Response(" ", { status: 200, headers: { "content-type": "text/html" } });
          }
          return new Response(pngBytes, {
            status: 200,
            headers: {
              "content-type": "image/png",
              "content-disposition": 'inline; filename="shot.png"',
            },
          });
        }
        const params = new URLSearchParams(String(init?.body ?? ""));
        const cmd = params.get("cmd");
        if (cmd === "logon") return new Response("<response><token>tok-att</token></response>");
        if (cmd === "viewPerson") {
          return new Response(
            "<response><person><ixPerson>7</ixPerson><sFullName>Dev</sFullName></person></response>",
          );
        }
        if (cmd === "listProjects") {
          return new Response("<response><projects/><projectGroups/></response>");
        }
        if (cmd === "browserSession") {
          if (!params.has("token")) {
            return new Response(
              '<response><error code="10">POST token required</error></response>',
            );
          }
          if (sessionAuthError) {
            return new Response('<response><error code="3">Not logged on</error></response>');
          }
          sessionCount += 1;
          activeCookie = `cookie-${sessionCount}`;
          return new Response("<response><session><ixPerson>7</ixPerson></session></response>", {
            headers: { "set-cookie": `fbToken=${activeCookie}; HttpOnly; Path=/` },
          });
        }
        return new Response("<response/>");
      });

      return Effect.gen(function* () {
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
        yield* seed;
        const service = yield* FogBugzService;
        expect(yield* service.attachmentBaseUrl()).toBeNull();

        const conn = yield* service.connect(credentials);
        expect(yield* service.attachmentBaseUrl()).toBe(conn.baseUrl);
        const attachmentUrl = `${conn.baseUrl}default.asp?pg=pgDownload&pgType=pgFile&ixAttachment=9&sFileName=shot.png`;

        // Two sequential downloads reuse a single browserSession cookie.
        const first = yield* service.downloadAttachment(attachmentUrl);
        const second = yield* service.downloadAttachment(attachmentUrl);
        expect(first.kind).toBe("ok");
        expect(second.kind).toBe("ok");
        expect(sessionCount).toBe(1);
        expect(seenCookies).toEqual(["fbToken=cookie-1", "fbToken=cookie-1"]);

        // Server invalidates the old cookie: download retries once with a newly minted cookie.
        activeCookie = "rotated-on-server";
        const third = yield* service.downloadAttachment(attachmentUrl);
        expect(third.kind).toBe("ok");
        expect(sessionCount).toBe(2);
        expect(seenCookies.slice(-2)).toEqual(["fbToken=cookie-1", "fbToken=cookie-2"]);

        // Invalid cross-origin URL returns invalid without touching FogBugz.
        const beforeInvalid = seenCookies.length;
        expect(
          yield* service.downloadAttachment(
            "https://foreign.example/default.asp?pg=pgDownload&pgType=pgFile&ixAttachment=9",
          ),
        ).toEqual({ kind: "invalid" });
        expect(seenCookies.length).toBe(beforeInvalid);

        // Disconnect clears cached session and attachmentBaseUrl.
        yield* service.disconnect();
        expect(yield* service.attachmentBaseUrl()).toBeNull();

        // Reconnect and verify code 3 from browserSession flips authenticated to false.
        yield* service.connect(credentials);
        sessionAuthError = true;
        expect((yield* service.downloadAttachment(attachmentUrl).pipe(Effect.flip)).code).toBe(
          "authentication",
        );
        expect(yield* service.attachmentBaseUrl()).toBeNull();
      }).pipe(
        Effect.provide(
          test.service.pipe(
            Layer.provideMerge(test.dependencies),
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      );
    },
  );
  it.effect(
    "bundles automationSnapshots across multiple projects into one status lookup, one assigned search, and one deduplicated linked batch while preserving scoping",
    () => {
      const test = fixture();
      const projectA = ProjectId.make("bundle-project-a");
      const projectB = ProjectId.make("bundle-project-b");
      const projectC = ProjectId.make("bundle-project-c");
      const threadA1 = ThreadId.make("bundle-thread-a1");
      const threadA2 = ThreadId.make("bundle-thread-a2");
      const threadArchived = ThreadId.make("bundle-thread-archived");
      const threadB1 = ThreadId.make("bundle-thread-b1");
      const threadB2 = ThreadId.make("bundle-thread-b2");
      const threadC1 = ThreadId.make("bundle-thread-c1");
      const threadC2 = ThreadId.make("bundle-thread-c2");
      const commands: string[] = [];
      let statusCalls = 0;
      const caseStateXml = (
        caseId: number,
        fogbugzProjectId: number,
        areaId: number,
        statusId = 1,
        assignedTo = 7,
      ) =>
        `<case><ixBug>${caseId}</ixBug><ixProject>${fogbugzProjectId}</ixProject><ixArea>${areaId}</ixArea><ixStatus>${statusId}</ixStatus><fOpen>true</fOpen><ixPersonAssignedTo>${assignedTo}</ixPersonAssignedTo><ixBugEventLatest>${caseId * 10}</ixBugEventLatest><dtOpened>2026-10-30T12:00:00Z</dtOpened></case>`;
      return Effect.gen(function* () {
        let nonMonotonic = false;
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
          const parameters = new URLSearchParams(String(init?.body));
          if (parameters.get("cmd") === "listStatuses") {
            statusCalls += 1;
            commands.push("listStatuses");
            return new Response(
              "<response><statuses><status><ixStatus>9</ixStatus></status></statuses></response>",
            );
          }
          if (parameters.get("cols")?.startsWith("ixBug,ixProject,ixArea,ixStatus,")) {
            const query = parameters.get("q")!;
            commands.push(query);
            if (nonMonotonic) {
              const items = Array.from({ length: 201 }, (_, index) =>
                caseStateXml(index === 10 ? 500 : 600 - index, 12, 1),
              );
              return new Response(`<response><cases>${items.join("")}</cases></response>`);
            }
            if (query.includes("assignedto:me")) {
              return new Response(
                `<response><cases>${[
                  caseStateXml(42, 12, 1),
                  caseStateXml(43, 12, 2),
                  caseStateXml(44, 13, 5),
                  caseStateXml(45, 99, 1),
                ].join("")}</cases></response>`,
              );
            }
            return new Response(
              `<response><cases>${[
                caseStateXml(100, 50, 1, 9, 8),
                caseStateXml(101, 51, 1, 1, 8),
                caseStateXml(102, 52, 1, 9, 8),
              ].join("")}</cases></response>`,
            );
          }
          if (parameters.get("cmd") === "listAreas") {
            return new Response(
              "<response><areas><area><ixArea>1</ixArea><ixProject>12</ixProject><sArea>Area 1</sArea></area></areas></response>",
            );
          }
          if (parameters.get("cmd") === "listProjects") {
            return new Response(
              "<response><projects><project><ixProject>12</ixProject><sProject>Project 12</sProject></project><project><ixProject>13</ixProject><sProject>Project 13</sProject></project></projects></response>",
            );
          }
          if (parameters.get("cmd") === "search" && /^\d+$/.test(parameters.get("q") ?? "")) {
            const requestedId = Number(parameters.get("q"));
            return new Response(`<response><cases>${caseXml(requestedId, 12)}</cases></response>`);
          }
          return test.fetch(url, init);
        });
        const sql = yield* SqlClient.SqlClient;
        for (const id of [projectA, projectB, projectC]) {
          yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at) VALUES (${id}, ${id}, ${`/tmp/${id}`}, '[]', '2026-01-01', '2026-01-01')`;
        }
        for (const [id, owner, archivedAt] of [
          [threadA1, projectA, null],
          [threadA2, projectA, null],
          [threadArchived, projectA, "2026-02-01T00:00:00Z"],
          [threadB1, projectB, null],
          [threadB2, projectB, null],
          [threadC1, projectC, null],
          [threadC2, projectC, null],
        ] as const) {
          yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, archived_at, payload_json) VALUES (${id}, ${owner}, ${id}, 'codex', 'full-access', 'default', '2026-01-01', '2026-01-01', ${archivedAt}, '{}')`;
        }
        const service = yield* FogBugzService;
        yield* service.connect(credentials);
        yield* service.linkProject({ projectId: projectA, fogbugzProjectId: 12, fogbugzAreaId: 1 });
        yield* service.linkProject({ projectId: projectB, fogbugzProjectId: 13 });
        yield* service.linkThread({ threadId: threadA1, caseId: 42 });
        yield* service.linkThread({ threadId: threadA2, caseId: 100 });
        yield* service.linkThread({ threadId: threadArchived, caseId: 103 });
        yield* service.linkThread({ threadId: threadB1, caseId: 100 });
        yield* service.linkThread({ threadId: threadB2, caseId: 101 });
        yield* service.linkThread({ threadId: threadC1, caseId: 101 });
        yield* service.linkThread({ threadId: threadC2, caseId: 102 });

        const snapshots = yield* service.automationSnapshots([
          { projectId: projectA, includeAssigned: true, includeLinked: true },
          { projectId: projectB, includeAssigned: true, includeLinked: true },
          { projectId: projectC, includeAssigned: false, includeLinked: true },
        ]);

        expect(statusCalls).toBe(1);
        expect(commands).toEqual([
          "listStatuses",
          'status:open assignedto:me case:1..2147483647 orderby:"-ixBug"',
          "(case:100 OR case:101 OR case:102)",
        ]);

        const snapA = snapshots.get(projectA)!;
        const snapB = snapshots.get(projectB)!;
        const snapC = snapshots.get(projectC)!;
        expect("_tag" in snapA).toBe(false);
        expect("_tag" in snapB).toBe(false);
        expect("_tag" in snapC).toBe(false);
        if ("cases" in snapA && "cases" in snapB && "cases" in snapC) {
          expect(snapA.mapping).toBe("12:1");
          expect(snapA.cases.map((item) => item.id)).toEqual([42]);
          expect(snapA.linkedCases.map((item) => item.id)).toEqual([42, 100]);
          expect(snapB.mapping).toBe("13");
          expect(snapB.cases.map((item) => item.id)).toEqual([44]);
          expect(snapB.linkedCases.map((item) => item.id)).toEqual([100, 101]);
          expect(snapC.mapping).toBe("");
          expect(snapC.cases).toEqual([]);
          expect(snapC.linkedCases.map((item) => item.id)).toEqual([101, 102]);
          expect(snapC.linkedCases.find((item) => item.id === 102)?.resolved).toBe(true);
        }

        // Unmapped project requesting assigned only with no linked lookup issues no search requests.
        commands.length = 0;
        const emptySnapshots = yield* service.automationSnapshots([
          { projectId: projectC, includeAssigned: true, includeLinked: false },
        ]);
        expect(commands).toEqual([]);
        const emptyC = emptySnapshots.get(projectC)!;
        expect("cases" in emptyC && emptyC.cases).toEqual([]);

        // Non-monotonic descending pagination still fails closed with response error.
        nonMonotonic = true;
        const error = yield* service
          .automationSnapshots([
            { projectId: projectA, includeAssigned: true, includeLinked: false },
          ])
          .pipe(Effect.flip);
        expect(error.code).toBe("response");
      }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
    },
  );
  it.effect(
    "caches resolvedStatusIds for 30 minutes per connection and invalidates on expiry, token change, disconnect, and authentication errors",
    () => {
      const test = fixture();
      let statusCalls = 0;
      let resolvedId = 9;
      let rejectAuth = false;
      return Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-11T12:00:00Z"));
        using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
          const parameters = new URLSearchParams(String(init?.body));
          if (rejectAuth) {
            return new Response('<response><error code="3">Not logged on</error></response>');
          }
          if (parameters.get("cmd") === "listStatuses") {
            statusCalls += 1;
            return new Response(
              `<response><statuses><status><ixStatus>${resolvedId}</ixStatus></status></statuses></response>`,
            );
          }
          if (parameters.get("cols")?.startsWith("ixBug,ixProject,ixArea,ixStatus,")) {
            return new Response(
              "<response><cases><case><ixBug>42</ixBug><ixProject>12</ixProject><ixArea>1</ixArea><ixStatus>10</ixStatus><fOpen>true</fOpen><ixPersonAssignedTo>7</ixPersonAssignedTo><ixBugEventLatest>2</ixBugEventLatest><dtOpened>2026-10-30T12:00:00Z</dtOpened></case></cases></response>",
            );
          }
          return test.fetch(url, init);
        });
        yield* seed;
        const service = yield* FogBugzService;
        const connected = yield* service.connect(credentials);
        yield* service.linkProject({ projectId, fogbugzProjectId: 12 });

        const first = yield* service.automationSnapshots([
          { projectId, includeAssigned: true, includeLinked: false },
        ]);
        expect(statusCalls).toBe(1);
        const firstEntry = first.get(projectId);
        expect(firstEntry !== undefined && "cases" in firstEntry).toBe(true);
        if (firstEntry !== undefined && "cases" in firstEntry) {
          expect(firstEntry.cases[0]?.resolved).toBe(false);
        }

        // Within the 30-minute TTL, listStatuses is reused from memory.
        yield* TestClock.adjust("29 minutes");
        yield* service.automationSnapshots([
          { projectId, includeAssigned: true, includeLinked: false },
        ]);
        expect(statusCalls).toBe(1);

        // At expiry (30 minutes), listStatuses refreshes.
        resolvedId = 10;
        yield* TestClock.adjust("1 minute");
        const refreshed = yield* service.automationSnapshots([
          { projectId, includeAssigned: true, includeLinked: false },
        ]);
        expect(statusCalls).toBe(2);
        const refreshedEntry = refreshed.get(projectId);
        expect(refreshedEntry !== undefined && "cases" in refreshedEntry).toBe(true);
        if (refreshedEntry !== undefined && "cases" in refreshedEntry) {
          expect(refreshedEntry.cases[0]?.resolved).toBe(true);
        }

        // Rotating the stored token invalidates the cached statuses immediately.
        test.secrets.set(`fogbugz-${connected.id}`, new TextEncoder().encode("rotated-token"));
        yield* service.automationSnapshots([
          { projectId, includeAssigned: true, includeLinked: false },
        ]);
        expect(statusCalls).toBe(3);

        // Explicit invalidation (used on SSE 401/403) drops the cached entry.
        yield* service.invalidateResolvedStatuses();
        yield* service.automationSnapshots([
          { projectId, includeAssigned: true, includeLinked: false },
        ]);
        expect(statusCalls).toBe(4);

        // Disconnect clears the cache before the next connection.
        yield* service.disconnect();
        yield* service.connect(credentials);
        yield* service.linkProject({ projectId, fogbugzProjectId: 12 });
        yield* service.automationSnapshots([
          { projectId, includeAssigned: true, includeLinked: false },
        ]);
        expect(statusCalls).toBe(5);

        // An API authentication failure invalidates the cache and marks the connection signed out.
        rejectAuth = true;
        const authFailure = yield* service
          .automationSnapshots([{ projectId, includeAssigned: true, includeLinked: false }])
          .pipe(Effect.flip);
        expect(authFailure.code).toBe("authentication");
        rejectAuth = false;
        yield* service.connect(credentials);
        yield* service.automationSnapshots([
          { projectId, includeAssigned: true, includeLinked: false },
        ]);
        expect(statusCalls).toBe(6);
      }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
    },
  );
  it.effect("tracks active XT timer stream subscribers and broadcasts refresh revisions", () => {
    const test = fixture();
    return Effect.gen(function* () {
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
      yield* seed;
      const service = yield* FogBugzService;
      expect(yield* service.xtTimerSubscriberCount()).toBe(0);
      const fiber = yield* service.subscribeXtTimerRefreshes.pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      expect(yield* service.xtTimerSubscriberCount()).toBe(1);
      yield* service.notifyXtTimerChanged();
      const revisions = [...(yield* Fiber.join(fiber))];
      expect(revisions).toEqual([1]);
      yield* Effect.yieldNow;
      expect(yield* service.xtTimerSubscriberCount()).toBe(0);
    }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
  });
  it.effect("tracks active thread-case stream subscribers and broadcasts refresh revisions", () => {
    const test = fixture();
    return Effect.gen(function* () {
      using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(test.fetch);
      yield* seed;
      const service = yield* FogBugzService;
      expect(yield* service.threadCaseSubscriberCount()).toBe(0);
      const fiber = yield* service.subscribeThreadCaseRefreshes.pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      expect(yield* service.threadCaseSubscriberCount()).toBe(1);
      yield* service.notifyThreadCasesChanged();
      const revisions = [...(yield* Fiber.join(fiber))];
      expect(revisions).toEqual([1]);
      yield* Effect.yieldNow;
      expect(yield* service.threadCaseSubscriberCount()).toBe(0);
    }).pipe(Effect.provide(test.service.pipe(Layer.provideMerge(test.dependencies))));
  });
});
