import {
  FogBugzConnection,
  FogBugzError,
  FogBugzStatus,
  FogBugzCaseList,
  FogBugzProject,
  FogBugzArea,
  FogBugzThreadLink,
  type FogBugzActiveXtTimer,
  type FogBugzStartXtTimerInput,
  type FogBugzStopXtTimerInput,
  type FogBugzThreadCase,
  type FogBugzConnectInput,
  type FogBugzCasesInput,
  type FogBugzLinkThreadInput,
  type FogBugzCase,
  type FogBugzCaseContext,
  type FogBugzCaseContextInput,
  type FogBugzEditTarget,
  type FogBugzUpdateInput,
  type FogBugzOptionsInput,
  type FogBugzOption,
} from "@t3tools/contracts/fogbugz";
import { type IssueCandidates } from "@t3tools/contracts/issue";
import { type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { KiLimit, KiToken } from "./KiStatistik.ts";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { extractSingleFogBugzCaseId } from "@t3tools/shared/fogbugzCaseReference";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import type { ServerSettingsService } from "../serverSettings.ts";
import {
  decodeFogBugzAttachments,
  FogBugzApi,
  normalizeFogBugzAttachmentUrl,
  normalizeFogBugzUrl,
  type FogBugzCaseState,
} from "./FogBugzApi.ts";

export type FogBugzAttachmentDownloadResult =
  | {
      readonly kind: "ok";
      readonly bytes: Uint8Array;
      readonly contentType: string;
      readonly fileName?: string;
    }
  | { readonly kind: "invalid" | "not_found" | "too_large" | "upstream_error" };

const BROWSER_SESSION_CACHE_TTL_MS = 10 * 60 * 1000;
const RESOLVED_STATUS_CACHE_TTL_MS = 30 * 60 * 1000;

export interface FogBugzAutomationProjectRequest {
  readonly projectId: ProjectId;
  readonly includeAssigned: boolean;
  readonly includeLinked: boolean;
}

export interface FogBugzAutomationProjectSnapshot {
  readonly connection: FogBugzConnection;
  readonly mapping: string;
  readonly cases: ReadonlyArray<FogBugzCaseState>;
  readonly linkedCases: ReadonlyArray<FogBugzCaseState>;
  readonly threads: ReadonlyArray<typeof FogBugzThreadLink.Type>;
}

export interface FogBugzEventStreamCredentials {
  readonly connectionId: string;
  readonly baseUrl: string;
  readonly personId: number;
  readonly token: string;
}

export class FogBugzService extends Context.Service<
  FogBugzService,
  {
    kiStatistikAktiv: () => Effect.Effect<boolean, FogBugzError>;
    kiTokenErfassen: (messung: KiToken) => Effect.Effect<void, FogBugzError>;
    kiStatistikSenden: (limits: readonly KiLimit[]) => Effect.Effect<void, FogBugzError>;
    status: () => Effect.Effect<typeof FogBugzStatus.Type, FogBugzError>;
    threadCases: () => Effect.Effect<ReadonlyArray<typeof FogBugzThreadCase.Type>, FogBugzError>;
    caseThreadIds: (caseId: number) => Effect.Effect<ReadonlyArray<ThreadId>, FogBugzError>;
    automationProjectIds: () => Effect.Effect<ReadonlyArray<ProjectId>, FogBugzError>;
    automationSnapshot: (
      projectId: ProjectId,
      options?: { readonly includeAssigned?: boolean; readonly includeLinked?: boolean },
    ) => Effect.Effect<FogBugzAutomationProjectSnapshot, FogBugzError>;
    automationSnapshots: (
      requests: ReadonlyArray<FogBugzAutomationProjectRequest>,
    ) => Effect.Effect<
      ReadonlyMap<ProjectId, FogBugzAutomationProjectSnapshot | FogBugzError>,
      FogBugzError
    >;
    eventStreamCredentials: () => Effect.Effect<FogBugzEventStreamCredentials | null, FogBugzError>;
    invalidateResolvedStatuses: () => Effect.Effect<void>;
    threadCaseSubscriberCount: () => Effect.Effect<number>;
    notifyThreadCasesChanged: () => Effect.Effect<void>;
    xtTimerSubscriberCount: () => Effect.Effect<number>;
    notifyXtTimerChanged: () => Effect.Effect<void>;
    readonly subscribeAutomationConfigChanges: Stream.Stream<number>;
    readonly subscribeConnectionChanges: Stream.Stream<number>;
    readonly subscribeThreadCaseSubscriberCount: Stream.Stream<number>;
    readonly subscribeThreadCaseRefreshes: Stream.Stream<number>;
    readonly subscribeXtTimerSubscriberCount: Stream.Stream<number>;
    readonly subscribeXtTimerRefreshes: Stream.Stream<number>;
    assignmentEvents: (
      projectId: ProjectId,
      caseId: number,
    ) => Effect.Effect<Awaited<ReturnType<FogBugzApi["assignmentEvents"]>>, FogBugzError>;
    connect: (
      input: typeof FogBugzConnectInput.Type,
      registerMcp?: ServerSettingsService["Service"]["ensureHttpMcpServer"],
    ) => Effect.Effect<FogBugzConnection, FogBugzError>;
    ensureExistingMcpServer: (
      registerMcp: ServerSettingsService["Service"]["ensureHttpMcpServer"],
    ) => Effect.Effect<boolean, FogBugzError>;
    disconnect: () => Effect.Effect<void, FogBugzError>;
    test: () => Effect.Effect<FogBugzConnection, FogBugzError>;
    browserSession: (
      threadId: ThreadId,
    ) => Effect.Effect<{ url: string; baseUrl: string; cookie: string }, FogBugzError>;
    attachmentBaseUrl: () => Effect.Effect<string | null, FogBugzError>;
    downloadAttachment: (
      url: string,
    ) => Effect.Effect<FogBugzAttachmentDownloadResult, FogBugzError>;
    caseGitRepository: (threadId: ThreadId) => Effect.Effect<
      {
        connectionId: string;
        personId: number;
        caseId: number;
        repositoryId: string;
        canWrite: boolean;
        remoteUrl: string;
        token: string;
        limits: Awaited<ReturnType<FogBugzApi["caseGitRepository"]>>["limits"];
      },
      FogBugzError
    >;
    projects: () => Effect.Effect<ReadonlyArray<typeof FogBugzProject.Type>, FogBugzError>;
    areas: (
      projectId: number,
    ) => Effect.Effect<ReadonlyArray<typeof FogBugzArea.Type>, FogBugzError>;
    linkProject: (input: {
      projectId: ProjectId;
      fogbugzProjectId: number | null;
      fogbugzProjectGroupId?: number | null;
      fogbugzAreaId?: number | null;
    }) => Effect.Effect<void, FogBugzError>;
    caseOptions: (
      input: typeof FogBugzOptionsInput.Type,
    ) => Effect.Effect<ReadonlyArray<typeof FogBugzOption.Type>, FogBugzError>;
    updateCase: (input: typeof FogBugzUpdateInput.Type) => Effect.Effect<void, FogBugzError>;
    activeXtTimer: () => Effect.Effect<FogBugzActiveXtTimer, FogBugzError>;
    startXtTimer: (
      input: typeof FogBugzStartXtTimerInput.Type,
    ) => Effect.Effect<void, FogBugzError>;
    stopXtTimer: (input: typeof FogBugzStopXtTimerInput.Type) => Effect.Effect<void, FogBugzError>;
    issueCandidates: (
      projectId: ProjectId,
      field?: "labels" | "assignees",
      additionalProjectIds?: ReadonlyArray<ProjectId>,
    ) => Effect.Effect<IssueCandidates, FogBugzError>;
    cases: (
      input: typeof FogBugzCasesInput.Type,
    ) => Effect.Effect<typeof FogBugzCaseList.Type, FogBugzError>;
    caseContext: (
      input: typeof FogBugzCaseContextInput.Type,
    ) => Effect.Effect<FogBugzCaseContext, FogBugzError>;
    thread: (
      threadId: ThreadId,
      options?: { readonly includeAufwand?: boolean },
    ) => Effect.Effect<typeof FogBugzThreadLink.Type | null, FogBugzError>;
    linkThread: (input: typeof FogBugzLinkThreadInput.Type) => Effect.Effect<void, FogBugzError>;
    linkThreadFromAgent: (input: {
      readonly threadId: ThreadId;
      readonly caseId: number;
      readonly replace?: boolean;
    }) => Effect.Effect<
      {
        readonly status: "linked" | "already_linked" | "skipped_existing";
        readonly threadId: ThreadId;
        readonly caseId: number;
        readonly requestedCaseId?: number;
        readonly previousCaseId?: number;
      },
      FogBugzError
    >;
    prepareTurnLink: (input: {
      readonly threadId: ThreadId;
      readonly promptText: string | null;
      readonly autoLink: boolean;
    }) => Effect.Effect<
      {
        readonly authenticated: boolean;
        readonly linkedCase: typeof FogBugzThreadLink.Type | null;
        readonly autoLink: boolean;
        readonly suppressed: boolean;
      },
      FogBugzError
    >;
    readonly subscribeThreadLinkRefreshes: Stream.Stream<number>;
    prepareThread: (input: {
      threadId: ThreadId;
      projectId: ProjectId;
      caseId: number;
    }) => Effect.Effect<FogBugzCase, FogBugzError>;
  }
>()("t3/fogbugz/FogBugzService") {}

const storageError = () => new FogBugzError({ code: "storage" });
const isFogBugzError = Schema.is(FogBugzError);
const apiError = (cause: unknown) =>
  isFogBugzError(cause) ? cause : new FogBugzError({ code: "response" });

type ResolvedProjectLink = {
  projectId: ProjectId;
  fogbugzProjectId: number;
  fogbugzAreaId: number | null;
};

// Keep remote search scopes and local checks aligned, including direct case-number lookups.
function matchesCase(link: ResolvedProjectLink, item: { projectId: number; areaId?: number }) {
  return (
    link.fogbugzProjectId === item.projectId &&
    (link.fogbugzAreaId === null || link.fogbugzAreaId === item.areaId)
  );
}

// FogBugz unescapes only the delimiter, preserves backslashes and rewrites typographic quotes.
function searchLiteral(value: string) {
  const delimiter = ['"', "'"].find((quote) => !value.includes("\\" + quote));
  if (!delimiter || /[“”\r\n\0]/u.test(value)) return null;
  const escaped = value.replaceAll(delimiter, "\\" + delimiter);
  return delimiter + escaped + (escaped.endsWith("\\") ? " " : "") + delimiter;
}

function projectScope(links: ReadonlyArray<ResolvedProjectLink>) {
  return [
    ...new Set(
      links.map((link) =>
        link.fogbugzAreaId === null
          ? `project:=${link.fogbugzProjectId}`
          : `(project:=${link.fogbugzProjectId} area:=${link.fogbugzAreaId})`,
      ),
    ),
  ].join(" OR ");
}

function formatProjectMapping(links: ReadonlyArray<ResolvedProjectLink>): string {
  return links
    .toSorted(
      (left, right) =>
        left.fogbugzProjectId - right.fogbugzProjectId ||
        (left.fogbugzAreaId ?? -1) - (right.fogbugzAreaId ?? -1),
    )
    .map((link) =>
      link.fogbugzAreaId === null
        ? String(link.fogbugzProjectId)
        : `${link.fogbugzProjectId}:${link.fogbugzAreaId}`,
    )
    .join(",");
}

async function tokenDigest(token: string): Promise<string> {
  const bytes = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Buffer.from(bytes).toString("hex");
}

async function resolvedStatusCacheKey(current: FogBugzConnection, token: string) {
  return {
    connectionId: current.id,
    origin: new URL(current.baseUrl).origin,
    baseUrl: current.baseUrl,
    personId: current.personId,
    tokenHash: await tokenDigest(token),
  };
}

function expandProjectLinks(
  links: ReadonlyArray<(typeof FogBugzStatus.Type.projects)[number]>,
  catalog: {
    readonly supported: boolean;
    readonly projects: ReadonlyArray<typeof FogBugzProject.Type>;
  } | null,
): ReadonlyArray<ResolvedProjectLink> | FogBugzError {
  const direct: ResolvedProjectLink[] = links.flatMap((link) =>
    link.fogbugzProjectId === null
      ? []
      : [
          {
            projectId: link.projectId,
            fogbugzProjectId: link.fogbugzProjectId,
            fogbugzAreaId: link.fogbugzAreaId ?? null,
          },
        ],
  );
  if (!links.some((link) => link.fogbugzProjectGroupId !== null)) {
    return direct;
  }
  if (!catalog?.supported) {
    return direct.length > 0 ? direct : new FogBugzError({ code: "project_groups_unsupported" });
  }
  return links.flatMap((link) =>
    link.fogbugzProjectId !== null
      ? [
          {
            projectId: link.projectId,
            fogbugzProjectId: link.fogbugzProjectId,
            fogbugzAreaId: link.fogbugzAreaId ?? null,
          },
        ]
      : catalog.projects
          .filter((project) =>
            project.groups.some((group) => group.id === link.fogbugzProjectGroupId),
          )
          .map((project) => ({
            projectId: link.projectId,
            fogbugzProjectId: project.id,
            fogbugzAreaId: null,
          })),
  );
}

function fogbugzMcpServerEndpoint(baseUrl: string): {
  readonly name: string;
  readonly url: string;
} {
  const endpoint = new URL("mcp", baseUrl);
  const name =
    endpoint.hostname === "fogbugz.mggm-software.de"
      ? "fogbugz-live"
      : endpoint.hostname.split(".")[0] === "fogbugz-test"
        ? "fogbugz-test"
        : "fogbugz";
  return { name, url: endpoint.href };
}

export const layer = Layer.effect(
  FogBugzService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const lock = yield* Semaphore.make(1);
    const browserSessionLock = yield* Semaphore.make(1);
    const resolvedStatusLock = yield* Semaphore.make(1);
    const threadLinkRefreshes = yield* SubscriptionRef.make(0);
    const automationConfigChanges = yield* SubscriptionRef.make(0);
    const connectionChanges = yield* SubscriptionRef.make(0);
    const threadCaseRefreshes = yield* SubscriptionRef.make(0);
    const threadCaseSubscribers = yield* SubscriptionRef.make(0);
    const xtTimerRefreshes = yield* SubscriptionRef.make(0);
    const xtTimerSubscribers = yield* SubscriptionRef.make(0);
    const notifyAutomationConfigChanged = SubscriptionRef.update(
      automationConfigChanges,
      (revision) => revision + 1,
    );
    const notifyConnectionChanged = SubscriptionRef.update(
      connectionChanges,
      (revision) => revision + 1,
    ).pipe(Effect.andThen(notifyAutomationConfigChanged));
    const notifyThreadCasesChanged = SubscriptionRef.update(
      threadCaseRefreshes,
      (revision) => revision + 1,
    );
    const notifyXtTimerChanged = SubscriptionRef.update(
      xtTimerRefreshes,
      (revision) => revision + 1,
    );
    const notifyThreadLinksChanged = SubscriptionRef.update(
      threadLinkRefreshes,
      (revision) => revision + 1,
    ).pipe(Effect.andThen(notifyAutomationConfigChanged));
    const isAutoLinkSuppressed = Effect.fn("FogBugz.isAutoLinkSuppressed")((threadId: ThreadId) =>
      sql<{ threadId: ThreadId }>`
        SELECT thread_id AS "threadId"
        FROM fogbugz_thread_auto_link_suppressed
        WHERE thread_id = ${threadId}
      `.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(storageError),
      ),
    );
    let cachedBrowserSession: {
      readonly connectionId: string;
      readonly baseUrl: string;
      readonly personId: number;
      readonly cookie: string;
      readonly expiresAt: number;
    } | null = null;
    let cachedResolvedStatuses: {
      readonly connectionId: string;
      readonly origin: string;
      readonly baseUrl: string;
      readonly personId: number;
      readonly tokenHash: string;
      readonly statuses: ReadonlySet<number>;
      readonly expiresAt: number;
    } | null = null;
    let resolvedStatusGeneration = 0;
    const clearResolvedStatusCache = () => {
      cachedResolvedStatuses = null;
      resolvedStatusGeneration += 1;
    };
    const clearCachedSessionState = () => {
      cachedBrowserSession = null;
      clearResolvedStatusCache();
    };
    const crypto = yield* SecureRandom.SecureRandom;
    const decodeConnection = Schema.decodeEffect(Schema.fromJsonString(FogBugzConnection));
    const encodeConnection = Schema.encodeEffect(Schema.fromJsonString(FogBugzConnection));
    const connection = Effect.fn("FogBugz.connection")(function* () {
      const rows = yield* sql<{
        payload: string;
      }>`SELECT payload FROM fogbugz_connection WHERE id = 1`;
      return rows[0] ? yield* decodeConnection(rows[0].payload) : null;
    }, Effect.mapError(storageError));
    const saveConnection = (value: FogBugzConnection, mcpRegistration: string) =>
      Effect.sync(clearCachedSessionState).pipe(
        Effect.andThen(
          sql`INSERT INTO fogbugz_connection (id, payload) VALUES (1, ${JSON.stringify({ ...value, mcpRegistration })}) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload`.pipe(
            Effect.asVoid,
            Effect.mapError(storageError),
          ),
        ),
      );
    const authenticated = Effect.fn("FogBugz.authenticated")(function* () {
      const current = yield* connection();
      if (!current) {
        clearCachedSessionState();
        return yield* new FogBugzError({ code: "connection_required" });
      }
      if (!current.authenticated) {
        clearCachedSessionState();
        return yield* new FogBugzError({ code: "authentication" });
      }
      const token = yield* secrets.get(`fogbugz-${current.id}`).pipe(Effect.mapError(storageError));
      if (Option.isNone(token)) {
        clearCachedSessionState();
        return yield* new FogBugzError({ code: "authentication" });
      }
      return {
        current,
        api: new FogBugzApi(current.baseUrl),
        token: new TextDecoder().decode(token.value),
      };
    });
    const call = Effect.fn("FogBugz.call")(function* <Value>(
      run: (api: FogBugzApi, token: string, current: FogBugzConnection) => Promise<Value>,
      invalidateUnsupported = false,
    ) {
      const { current, api, token } = yield* authenticated();
      return yield* Effect.tryPromise({
        try: () => run(api, token, current),
        catch: apiError,
      }).pipe(
        Effect.tapError((error) =>
          error.code === "authentication"
            ? Effect.sync(clearCachedSessionState).pipe(
                Effect.andThen(
                  sql`UPDATE fogbugz_connection SET payload = json_set(payload, '$.authenticated', json('false')) WHERE id = 1 AND json_extract(payload, '$.id') = ${current.id} AND json_extract(payload, '$.baseUrl') = ${current.baseUrl} AND json_extract(payload, '$.authenticated') = 1`.pipe(
                    Effect.asVoid,
                    Effect.mapError(storageError),
                  ),
                ),
                Effect.andThen(notifyConnectionChanged),
                Effect.andThen(notifyThreadCasesChanged),
                Effect.andThen(notifyXtTimerChanged),
              )
            : error.code === "project_groups_unsupported" ||
                (invalidateUnsupported && error.code === "unsupported")
              ? sql`UPDATE fogbugz_connection SET payload = json_remove(payload, '$.capabilities') WHERE id = 1 AND json_extract(payload, '$.id') = ${current.id} AND json_extract(payload, '$.baseUrl') = ${current.baseUrl}`.pipe(
                  Effect.asVoid,
                  Effect.mapError(storageError),
                )
              : Effect.void,
        ),
      );
    });
    const checkCapabilities = Effect.fn("FogBugz.checkCapabilities")(function* (refresh = false) {
      const { current } = yield* authenticated();
      if (!refresh && current.capabilities) return current;
      const capabilities = yield* call((api, token) => api.capabilities(token));
      const checked = { ...current, capabilities };
      const checkedPayload = yield* encodeConnection(checked).pipe(Effect.mapError(storageError));
      // Preserve internal mcpRegistration metadata and avoid overwriting a replaced connection.
      yield* sql`UPDATE fogbugz_connection SET payload = json_set(payload, '$.capabilities', json(json_extract(${checkedPayload}, '$.capabilities'))) WHERE id = 1 AND json_extract(payload, '$.id') = ${current.id} AND json_extract(payload, '$.baseUrl') = ${current.baseUrl} AND json_extract(payload, '$.authenticated') = 1`.pipe(
        Effect.mapError(storageError),
      );
      return checked;
    });
    const projectLinks = () =>
      sql<{
        projectId: ProjectId;
        fogbugzProjectId: number | null;
        fogbugzProjectGroupId: number | null;
        fogbugzAreaId: number | null;
      }>`SELECT links.project_id AS "projectId", links.fogbugz_project_id AS "fogbugzProjectId", NULL AS "fogbugzProjectGroupId", links.fogbugz_area_id AS "fogbugzAreaId" FROM fogbugz_projects links JOIN projection_projects project ON project.project_id = links.project_id WHERE project.deleted_at IS NULL
      UNION ALL SELECT links.project_id AS "projectId", NULL AS "fogbugzProjectId", links.fogbugz_project_group_id AS "fogbugzProjectGroupId", NULL AS "fogbugzAreaId" FROM fogbugz_project_groups links JOIN projection_projects project ON project.project_id = links.project_id WHERE project.deleted_at IS NULL`.pipe(
        Effect.mapError(storageError),
      );
    const fetchProjectGroupCatalog = Effect.fn("FogBugz.fetchProjectGroupCatalog")(function* () {
      const current = yield* checkCapabilities();
      if (!current.capabilities?.projectGroups) {
        return { supported: false as const, projects: [] as const };
      }
      return yield* call((api, token) => api.projects(token, true)).pipe(
        Effect.map((projects) => ({ supported: true as const, projects })),
        Effect.catchTags({
          FogBugzError: (error) =>
            error.code === "project_groups_unsupported"
              ? Effect.succeed({ supported: false as const, projects: [] as const })
              : Effect.fail(error),
        }),
      );
    });
    const resolveProjectLinks = Effect.fn("FogBugz.resolveProjectLinks")(function* (
      links: ReadonlyArray<(typeof FogBugzStatus.Type.projects)[number]>,
    ): Effect.fn.Return<ReadonlyArray<ResolvedProjectLink>, FogBugzError> {
      const catalog = links.some((link) => link.fogbugzProjectGroupId !== null)
        ? yield* fetchProjectGroupCatalog()
        : null;
      const expanded = expandProjectLinks(links, catalog);
      if ("_tag" in expanded) {
        return yield* expanded;
      }
      return expanded;
    });
    const loadCachedResolvedStatuses = Effect.fn("FogBugz.resolvedStatusIds")(() =>
      resolvedStatusLock.withPermit(
        Effect.gen(function* () {
          const { current, token } = yield* authenticated();
          const key = yield* Effect.promise(() => resolvedStatusCacheKey(current, token));
          const now = yield* Clock.currentTimeMillis;
          if (
            cachedResolvedStatuses !== null &&
            cachedResolvedStatuses.connectionId === key.connectionId &&
            cachedResolvedStatuses.origin === key.origin &&
            cachedResolvedStatuses.baseUrl === key.baseUrl &&
            cachedResolvedStatuses.personId === key.personId &&
            cachedResolvedStatuses.tokenHash === key.tokenHash &&
            cachedResolvedStatuses.expiresAt > now
          ) {
            return cachedResolvedStatuses.statuses;
          }
          const generation = resolvedStatusGeneration;
          const fresh = yield* call(async (freshApi, freshToken, freshConnection) => ({
            key: await resolvedStatusCacheKey(freshConnection, freshToken),
            statuses: await freshApi.resolvedStatusIds(freshToken),
          }));
          const loadedAt = yield* Clock.currentTimeMillis;
          // Guard against repopulating with an in-flight response fetched before an invalidation.
          if (resolvedStatusGeneration === generation) {
            cachedResolvedStatuses = {
              ...fresh.key,
              statuses: fresh.statuses,
              expiresAt: loadedAt + RESOLVED_STATUS_CACHE_TTL_MS,
            };
          }
          return fresh.statuses;
        }),
      ),
    );
    const fetchAssignedOpenCases = Effect.fn("FogBugz.fetchAssignedOpenCases")(function* (
      resolved: ReadonlySet<number>,
      scope?: string,
    ) {
      const prefix = scope === undefined ? "" : `(${scope}) `;
      const fetched: FogBugzCaseState[] = [];
      // Page descending by case number; status:open excludes closed history while working with custom active names.
      let before = 2147483647;
      while (true) {
        const page = yield* call((api, token) =>
          api.caseStates(
            token,
            `${prefix}status:open assignedto:me case:1..${before} orderby:"-ixBug"`,
            resolved,
          ),
        );
        fetched.push(...page.slice(0, 200));
        if (page.length <= 200) break;
        const next = page[199]!.id;
        if (
          next >= before ||
          page.some((item, index) => index > 0 && item.id >= page[index - 1]!.id)
        )
          return yield* new FogBugzError({ code: "response" });
        before = next - 1;
      }
      return fetched;
    });
    const fetchMissingLinkedCases = Effect.fn("FogBugz.fetchMissingLinkedCases")(function* (
      missing: ReadonlyArray<number>,
      byId: Map<number, FogBugzCaseState>,
      resolved: ReadonlySet<number>,
    ) {
      for (let offset = 0; offset < missing.length; offset += 100) {
        const batch = yield* call((api, token) =>
          api.caseStates(
            token,
            `(${missing
              .slice(offset, offset + 100)
              .map((caseId) => `case:${caseId}`)
              .join(" OR ")})`,
            resolved,
          ),
        );
        for (const item of batch) {
          byId.set(item.id, item);
        }
      }
    });
    const threadLinks = Effect.fn("FogBugz.threadLinks")(function* (
      threadId?: ThreadId,
      excludeArchived = false,
    ) {
      const current = yield* connection();
      if (!current) return [];
      // Case lists label each linked thread. Thread details label its linked case.
      const rows = yield* sql<{
        threadId: ThreadId;
        projectId: ProjectId;
        caseId: number;
        title: string;
      }>`SELECT links.thread_id AS "threadId", links.project_id AS "projectId", links.case_id AS "caseId",
                ${threadId === undefined ? sql`thread.title` : sql`links.title`} AS title
           FROM fogbugz_threads links JOIN orchestration_v2_projection_threads thread ON thread.thread_id = links.thread_id
          WHERE thread.deleted_at IS NULL ${excludeArchived ? sql`AND thread.archived_at IS NULL` : sql``} ${threadId === undefined ? sql`` : sql`AND links.thread_id = ${threadId}`}`.pipe(
        Effect.mapError(storageError),
      );
      return rows.map((row) => ({
        ...row,
        url: new URL(`default.asp?pg=pgEditBug&command=view&ixBug=${row.caseId}`, current.baseUrl)
          .href,
      }));
    });
    const accessibleCase = Effect.fn("FogBugz.accessibleCase")(function* (caseId: number) {
      const cases = yield* call((api, token) => api.cases(token, String(caseId)));
      const item = cases.find((candidate) => candidate.id === caseId);
      if (!item) return yield* new FogBugzError({ code: "access" });
      return item;
    });
    const caseForProject = Effect.fn("FogBugz.caseForProject")(function* (
      projectId: ProjectId,
      caseId: number,
    ) {
      const links = yield* resolveProjectLinks(
        (yield* projectLinks()).filter((item) => item.projectId === projectId),
      );
      if (links.length === 0) return yield* new FogBugzError({ code: "project" });
      const item = yield* accessibleCase(caseId);
      if (!links.some((link) => item.projectId === link.fogbugzProjectId))
        return yield* new FogBugzError({ code: "project" });
      if (!links.some((link) => matchesCase(link, item)))
        return yield* new FogBugzError({ code: "case_area" });
      return item;
    });
    const editTarget = Effect.fn("FogBugz.editTarget")(function* (
      input: typeof FogBugzEditTarget.Type,
    ) {
      const { current } = yield* authenticated();
      if (
        current.id !== input.connectionId ||
        current.baseUrl !== input.baseUrl ||
        current.personId !== input.personId
      )
        return yield* new FogBugzError({ code: "case_conflict" });
      return input.projectId === undefined
        ? yield* accessibleCase(input.caseId)
        : yield* caseForProject(input.projectId, input.caseId);
    });
    const writeThreadLink = Effect.fn("FogBugz.writeThreadLink")(function* (
      threadId: ThreadId,
      projectId: ProjectId,
      item: FogBugzCase,
    ) {
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`INSERT INTO fogbugz_threads (thread_id, project_id, case_id, title) VALUES (${threadId}, ${projectId}, ${item.id}, ${item.title}) ON CONFLICT(thread_id) DO UPDATE SET project_id = excluded.project_id, case_id = excluded.case_id, title = excluded.title`;
            yield* sql`DELETE FROM fogbugz_thread_auto_link_suppressed WHERE thread_id = ${threadId}`;
          }),
        )
        .pipe(Effect.mapError(storageError));
      yield* notifyThreadLinksChanged;
      return item;
    });
    const prepareThread = Effect.fn("FogBugz.prepareThread")(function* (input: {
      threadId: ThreadId;
      projectId: ProjectId;
      caseId: number;
    }) {
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const existing =
            yield* sql`SELECT thread_id FROM orchestration_v2_projection_threads WHERE thread_id = ${input.threadId}`.pipe(
              Effect.mapError(storageError),
            );
          const reservation =
            yield* sql`SELECT thread_id FROM fogbugz_threads WHERE thread_id = ${input.threadId} AND project_id = ${input.projectId} AND case_id = ${input.caseId}`.pipe(
              Effect.mapError(storageError),
            );
          if (existing.length && !reservation.length)
            return yield* new FogBugzError({ code: "thread" });
          const item = yield* caseForProject(input.projectId, input.caseId);
          return yield* writeThreadLink(input.threadId, input.projectId, item);
        }),
      );
    });
    return FogBugzService.of({
      caseThreadIds: Effect.fn("FogBugz.caseThreadIds")(function* (caseId) {
        const rows = yield* sql<{ threadId: ThreadId }>`
          SELECT link.thread_id AS threadId FROM fogbugz_threads link
          JOIN orchestration_v2_projection_threads thread ON thread.thread_id = link.thread_id
          WHERE link.case_id = ${caseId} AND thread.deleted_at IS NULL
        `.pipe(Effect.mapError(storageError));
        return rows.map((row) => row.threadId);
      }),
      threadCases: Effect.fn("FogBugz.threadCases")(function* () {
        const threads = yield* threadLinks();
        if (!threads.length) return [];
        const caseIds = [...new Set(threads.map((thread) => thread.caseId))];
        const result: Array<typeof FogBugzThreadCase.Type> = [];
        for (let offset = 0; offset < caseIds.length; offset += 100) {
          const query = caseIds
            .slice(offset, offset + 100)
            .map((caseId) => `case:${caseId}`)
            .join(" OR ");
          const cases = yield* call((api, token) => api.cases(token, `(${query})`));
          for (const item of cases) {
            for (const thread of threads) {
              if (thread.caseId === item.id) {
                result.push({ threadId: thread.threadId, case: item });
              }
            }
          }
        }
        return result;
      }),
      automationProjectIds: Effect.fn("FogBugz.automationProjectIds")(function* () {
        const rows = yield* sql<{ projectId: ProjectId }>`
          SELECT links.project_id AS "projectId"
          FROM fogbugz_projects links
          JOIN projection_projects project ON project.project_id = links.project_id
          WHERE project.deleted_at IS NULL
          UNION
          SELECT links.project_id AS "projectId"
          FROM fogbugz_project_groups links
          JOIN projection_projects project ON project.project_id = links.project_id
          WHERE project.deleted_at IS NULL
          UNION
          SELECT links.project_id AS "projectId"
          FROM fogbugz_threads links
          JOIN orchestration_v2_projection_threads thread ON thread.thread_id = links.thread_id
          JOIN projection_projects project ON project.project_id = links.project_id
          WHERE thread.deleted_at IS NULL AND thread.archived_at IS NULL AND project.deleted_at IS NULL
        `.pipe(Effect.mapError(storageError));
        return rows.map((row) => row.projectId);
      }),
      automationSnapshot: Effect.fn("FogBugz.automationSnapshot")(function* (projectId, options) {
        const { current } = yield* authenticated();
        const includeAssigned = options?.includeAssigned !== false;
        const includeLinked = options?.includeLinked !== false;
        const threads = includeLinked
          ? (yield* threadLinks()).filter((thread) => thread.projectId === projectId)
          : [];
        const links = includeAssigned
          ? yield* resolveProjectLinks(
              (yield* projectLinks()).filter((link) => link.projectId === projectId),
            ).pipe(
              Effect.catchTags({
                FogBugzError: (error) =>
                  error.code === "project_groups_unsupported" && threads.length > 0
                    ? Effect.logWarning(
                        "Skipped FogBugz assigned-case scan because project groups are unsupported",
                        { projectId },
                      ).pipe(Effect.as([]))
                    : Effect.fail(error),
              }),
            )
          : [];
        const fetchAssigned = includeAssigned && links.length > 0;
        if (!fetchAssigned && !threads.length) {
          return { connection: current, mapping: "", cases: [], linkedCases: [], threads: [] };
        }
        let resolvedStatuses: ReadonlySet<number> | undefined;
        const ensureResolvedStatuses = () =>
          resolvedStatuses !== undefined
            ? Effect.succeed(resolvedStatuses)
            : loadCachedResolvedStatuses().pipe(
                Effect.tap((loaded) =>
                  Effect.sync(() => {
                    resolvedStatuses = loaded;
                  }),
                ),
              );
        const fetchedAssigned = fetchAssigned
          ? yield* fetchAssignedOpenCases(yield* ensureResolvedStatuses(), projectScope(links))
          : [];
        const byId = new Map<number, FogBugzCaseState>(
          fetchedAssigned.map((item) => [item.id, item]),
        );
        const linkedIds = [...new Set(threads.map((thread) => thread.caseId))];
        const missing = linkedIds.filter((caseId) => !byId.has(caseId));
        if (missing.length > 0) {
          yield* fetchMissingLinkedCases(missing, byId, yield* ensureResolvedStatuses());
        }
        // Keep auto-analyze candidates restricted to the configured project/area scope, while
        // linked threads always receive their case state so settle/unsettle follow cross-scope links.
        const cases = fetchedAssigned.filter((item) =>
          links.some((link) => matchesCase(link, item)),
        );
        const linkedCases = linkedIds.flatMap((caseId) => {
          const item = byId.get(caseId);
          return item === undefined ? [] : [item];
        });
        return {
          connection: current,
          mapping: formatProjectMapping(links),
          cases,
          linkedCases,
          threads,
        };
      }),
      automationSnapshots: Effect.fn("FogBugz.automationSnapshots")(function* (requests) {
        const { current } = yield* authenticated();
        const results = new Map<ProjectId, FogBugzAutomationProjectSnapshot | FogBugzError>();
        if (requests.length === 0) return results;
        const uniqueRequests = [
          ...new Map(requests.map((item) => [item.projectId, item])).values(),
        ];
        const requestedIds = new Set(uniqueRequests.map((item) => item.projectId));
        const assignedRequestedIds = new Set(
          uniqueRequests.filter((item) => item.includeAssigned).map((item) => item.projectId),
        );
        const rawLinks =
          assignedRequestedIds.size > 0
            ? (yield* projectLinks()).filter((link) => assignedRequestedIds.has(link.projectId))
            : [];
        const rawLinksByProject = new Map<
          ProjectId,
          Array<(typeof FogBugzStatus.Type.projects)[number]>
        >();
        for (const link of rawLinks) {
          const bucket = rawLinksByProject.get(link.projectId);
          if (bucket) bucket.push(link);
          else rawLinksByProject.set(link.projectId, [link]);
        }
        const catalog = rawLinks.some((link) => link.fogbugzProjectGroupId !== null)
          ? yield* fetchProjectGroupCatalog()
          : null;
        const allThreads = uniqueRequests.some((item) => item.includeLinked)
          ? yield* threadLinks(undefined, true)
          : [];
        const threadsByProject = new Map<ProjectId, Array<typeof FogBugzThreadLink.Type>>();
        for (const thread of allThreads) {
          if (!requestedIds.has(thread.projectId)) continue;
          const bucket = threadsByProject.get(thread.projectId);
          if (bucket) bucket.push(thread);
          else threadsByProject.set(thread.projectId, [thread]);
        }
        const resolvedEntries: Array<{
          readonly request: FogBugzAutomationProjectRequest;
          readonly links: ReadonlyArray<ResolvedProjectLink>;
          readonly threads: ReadonlyArray<typeof FogBugzThreadLink.Type>;
          readonly fetchAssigned: boolean;
        }> = [];
        for (const request of uniqueRequests) {
          const threads = request.includeLinked
            ? (threadsByProject.get(request.projectId) ?? [])
            : [];
          if (!request.includeAssigned) {
            resolvedEntries.push({
              request,
              links: [],
              threads,
              fetchAssigned: false,
            });
            continue;
          }
          const expanded = expandProjectLinks(
            rawLinksByProject.get(request.projectId) ?? [],
            catalog,
          );
          if (isFogBugzError(expanded)) {
            if (expanded.code === "project_groups_unsupported" && threads.length > 0) {
              yield* Effect.logWarning(
                "Skipped FogBugz assigned-case scan because project groups are unsupported",
                { projectId: request.projectId },
              );
              resolvedEntries.push({
                request,
                links: [],
                threads,
                fetchAssigned: false,
              });
              continue;
            }
            results.set(request.projectId, expanded);
            continue;
          }
          resolvedEntries.push({
            request,
            links: expanded,
            threads,
            fetchAssigned: expanded.length > 0,
          });
        }
        const needsAssigned = resolvedEntries.some((entry) => entry.fetchAssigned);
        const allLinkedIds = [
          ...new Set(
            resolvedEntries.flatMap((entry) => entry.threads.map((thread) => thread.caseId)),
          ),
        ];
        if (!needsAssigned && allLinkedIds.length === 0) {
          for (const entry of resolvedEntries) {
            results.set(entry.request.projectId, {
              connection: current,
              mapping: "",
              cases: [],
              linkedCases: [],
              threads: [],
            });
          }
          return results;
        }
        let resolvedStatuses: ReadonlySet<number> | undefined;
        const ensureResolvedStatuses = () =>
          resolvedStatuses !== undefined
            ? Effect.succeed(resolvedStatuses)
            : loadCachedResolvedStatuses().pipe(
                Effect.tap((loaded) =>
                  Effect.sync(() => {
                    resolvedStatuses = loaded;
                  }),
                ),
              );
        const fetchedAssigned = needsAssigned
          ? yield* fetchAssignedOpenCases(yield* ensureResolvedStatuses())
          : [];
        const byId = new Map<number, FogBugzCaseState>(
          fetchedAssigned.map((item) => [item.id, item]),
        );
        const missing = allLinkedIds.filter((caseId) => !byId.has(caseId));
        if (missing.length > 0) {
          yield* fetchMissingLinkedCases(missing, byId, yield* ensureResolvedStatuses());
        }
        for (const entry of resolvedEntries) {
          if (!entry.fetchAssigned && entry.threads.length === 0) {
            results.set(entry.request.projectId, {
              connection: current,
              mapping: "",
              cases: [],
              linkedCases: [],
              threads: [],
            });
            continue;
          }
          const linkedIds = [...new Set(entry.threads.map((thread) => thread.caseId))];
          results.set(entry.request.projectId, {
            connection: current,
            mapping: formatProjectMapping(entry.links),
            cases: entry.fetchAssigned
              ? fetchedAssigned.filter((item) =>
                  entry.links.some((link) => matchesCase(link, item)),
                )
              : [],
            linkedCases: linkedIds.flatMap((caseId) => {
              const item = byId.get(caseId);
              return item === undefined ? [] : [item];
            }),
            threads: entry.threads,
          });
        }
        return results;
      }),
      eventStreamCredentials: Effect.fn("FogBugz.eventStreamCredentials")(function* () {
        const current = yield* connection();
        if (!current || !current.authenticated) {
          clearCachedSessionState();
          return null;
        }
        const token = yield* secrets
          .get(`fogbugz-${current.id}`)
          .pipe(Effect.mapError(storageError));
        if (Option.isNone(token)) {
          clearCachedSessionState();
          return null;
        }
        return {
          connectionId: current.id,
          baseUrl: current.baseUrl,
          personId: current.personId,
          token: new TextDecoder().decode(token.value),
        };
      }),
      kiStatistikAktiv: Effect.fn("FogBugz.kiStatistikAktiv")(function* () {
        return (yield* connection())?.authenticated === true;
      }),
      kiTokenErfassen: Effect.fn("FogBugz.kiTokenErfassen")(function* (messung) {
        const kennung = yield* crypto.uuidV4();
        yield* sql`INSERT INTO fogbugz_ki_statistik
          SELECT ${kennung}, ${messung.provider}, ${messung.konto}, ${messung.zeit}, ${messung.eingang}, ${messung.ausgang}
          FROM fogbugz_connection WHERE id = 1 AND json_extract(payload, '$.authenticated') = 1`;
      }, Effect.mapError(storageError)),
      kiStatistikSenden: Effect.fn("FogBugz.kiStatistikSenden")(function* (limits) {
        const ziel = yield* connection();
        if (!ziel?.authenticated) return;
        // A reconnect must never send a previous user's pending measurements to the new account.
        const stand = yield* sql<{
          ende: number;
        }>`SELECT coalesce(max(rowid),0) AS ende FROM fogbugz_ki_statistik`.pipe(
          Effect.mapError(storageError),
        );
        let anfang = 0;
        do {
          const zeilen = yield* sql<KiToken & { kennung: string; nummer: number }>`
            SELECT rowid AS nummer, kennung, provider, konto, zeit, eingang, ausgang FROM fogbugz_ki_statistik
            WHERE rowid > ${anfang} AND rowid <= ${stand[0]!.ende} ORDER BY rowid LIMIT 100`.pipe(
            Effect.mapError(storageError),
          );
          const daten = [
            ...(anfang === 0 ? limits : []),
            ...zeilen.map(({ nummer: _, ...werte }) => werte),
          ];
          if (!daten.length) return;
          yield* call(async (api, token, aktuell) => {
            if (aktuell.id !== ziel.id) throw new FogBugzError({ code: "connection_required" });
            await api.kiStatistik(token, daten);
          });
          if (!zeilen.length) return;
          yield* sql`DELETE FROM fogbugz_ki_statistik WHERE ${sql.in(
            "kennung",
            zeilen.map((zeile) => zeile.kennung),
          )}`.pipe(Effect.mapError(storageError));
          anfang = zeilen.at(-1)!.nummer;
        } while (anfang < stand[0]!.ende);
      }),
      invalidateResolvedStatuses: Effect.fn("FogBugz.invalidateResolvedStatuses")(function* () {
        yield* Effect.sync(clearResolvedStatusCache);
      }),
      threadCaseSubscriberCount: Effect.fn("FogBugz.threadCaseSubscriberCount")(function* () {
        return yield* SubscriptionRef.get(threadCaseSubscribers);
      }),
      notifyThreadCasesChanged: Effect.fn("FogBugz.notifyThreadCasesChanged")(function* () {
        yield* notifyThreadCasesChanged;
      }),
      xtTimerSubscriberCount: Effect.fn("FogBugz.xtTimerSubscriberCount")(function* () {
        return yield* SubscriptionRef.get(xtTimerSubscribers);
      }),
      notifyXtTimerChanged: Effect.fn("FogBugz.notifyXtTimerChanged")(function* () {
        yield* notifyXtTimerChanged;
      }),
      subscribeAutomationConfigChanges: SubscriptionRef.changes(automationConfigChanges).pipe(
        Stream.filter((revision) => revision > 0),
      ),
      subscribeConnectionChanges: SubscriptionRef.changes(connectionChanges).pipe(
        Stream.filter((revision) => revision > 0),
      ),
      subscribeThreadCaseSubscriberCount: SubscriptionRef.changes(threadCaseSubscribers),
      subscribeThreadCaseRefreshes: Stream.unwrap(
        Effect.acquireRelease(
          SubscriptionRef.update(threadCaseSubscribers, (count) => count + 1),
          () => SubscriptionRef.update(threadCaseSubscribers, (count) => Math.max(0, count - 1)),
        ).pipe(
          Effect.as(
            SubscriptionRef.changes(threadCaseRefreshes).pipe(
              Stream.filter((revision) => revision > 0),
            ),
          ),
        ),
      ),
      subscribeXtTimerSubscriberCount: SubscriptionRef.changes(xtTimerSubscribers),
      subscribeXtTimerRefreshes: Stream.unwrap(
        Effect.acquireRelease(
          SubscriptionRef.update(xtTimerSubscribers, (count) => count + 1),
          () => SubscriptionRef.update(xtTimerSubscribers, (count) => Math.max(0, count - 1)),
        ).pipe(
          Effect.as(
            SubscriptionRef.changes(xtTimerRefreshes).pipe(
              Stream.filter((revision) => revision > 0),
            ),
          ),
        ),
      ),
      assignmentEvents: Effect.fn("FogBugz.assignmentEvents")(function* (projectId, caseId) {
        yield* caseForProject(projectId, caseId);
        return yield* call((api, token) => api.assignmentEvents(token, caseId));
      }),
      caseContext: Effect.fn("FogBugz.caseContext")(function* (input) {
        let item: FogBugzCase;
        if ("threadId" in input) {
          const rows = yield* sql<{
            projectId: ProjectId;
            caseId: number | null;
          }>`SELECT thread.project_id AS "projectId", link.case_id AS "caseId"
             FROM orchestration_v2_projection_threads thread
             LEFT JOIN fogbugz_threads link ON link.thread_id = thread.thread_id
             WHERE thread.thread_id = ${input.threadId} AND thread.deleted_at IS NULL`.pipe(
            Effect.mapError(storageError),
          );
          if (!rows[0]) return yield* new FogBugzError({ code: "thread" });
          item =
            rows[0].caseId === input.caseId
              ? yield* accessibleCase(input.caseId)
              : yield* caseForProject(rows[0].projectId, input.caseId);
        } else if (input.account) {
          item = yield* editTarget({ ...input, ...input.account });
        } else if (input.projectId !== undefined) {
          item = yield* caseForProject(input.projectId, input.caseId);
        } else {
          item = yield* accessibleCase(input.caseId);
        }
        const current = yield* authenticated();
        const mitFallkopf = "mitFallkopf" in input && input.mitFallkopf === true;
        let matchedProjectId: ProjectId | undefined =
          "projectId" in input ? input.projectId : undefined;
        if (mitFallkopf && matchedProjectId === undefined) {
          const allLinks = yield* resolveProjectLinks(yield* projectLinks()).pipe(
            Effect.catchTags({ FogBugzError: () => Effect.succeed([]) }),
          );
          matchedProjectId = allLinks.find((link) => matchesCase(link, item))?.projectId;
        }
        const [details, releaseKopf] = yield* Effect.all(
          [
            call((api, token) => api.caseDetails(token, item.id, mitFallkopf)),
            mitFallkopf
              ? call((api, token) => api.fallReleases(token, item.id)).pipe(
                  Effect.match({
                    onSuccess: (releases) => (releases.length ? { releases } : {}),
                    onFailure: () => ({ releaseFehler: true }),
                  }),
                )
              : Effect.succeed({}),
          ],
          { concurrency: "unbounded" },
        );
        return {
          case: item,
          url: new URL(`default.asp?${item.id}`, current.current.baseUrl).href,
          ...details,
          ...releaseKopf,
          ...(mitFallkopf && matchedProjectId !== undefined
            ? {
                linkedProjectId: matchedProjectId,
                projektVerknuepfungen: yield* sql<{ id: ThreadId; titel: string | null }>`
              SELECT t.thread_id AS id, CASE WHEN f.case_id = ${item.id} THEN t.title END AS titel
              FROM orchestration_v2_projection_threads t JOIN fogbugz_threads f ON f.thread_id = t.thread_id
              WHERE t.project_id = ${matchedProjectId} AND t.deleted_at IS NULL AND t.archived_at IS NULL
              ORDER BY t.updated_at DESC, t.thread_id`.pipe(Effect.mapError(storageError)),
              }
            : {}),
        };
      }, lock.withPermit),
      status: Effect.fn("FogBugz.status")(function* () {
        const current = yield* connection();
        const projects = yield* projectLinks();
        if (!current?.authenticated || current.capabilities)
          return { connection: current, projects };
        return yield* checkCapabilities().pipe(
          Effect.map((checked) => ({ connection: checked, projects })),
          Effect.catch((error) =>
            Effect.gen(function* () {
              return {
                connection: yield* connection(),
                projects,
                compatibilityError: error.message,
              };
            }),
          ),
        );
      }),
      connect: Effect.fn("FogBugz.connect")(function* (input, registerMcp) {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const baseUrl = yield* Effect.try({
              try: () => normalizeFogBugzUrl(input.baseUrl),
              catch: apiError,
            });
            const api = new FogBugzApi(baseUrl);
            const mcpEndpoint = fogbugzMcpServerEndpoint(baseUrl);
            // Record explicit skip when a settings:write-only session connects so startup backfill never elevates privileges.
            const mcpRegistration = registerMcp ? mcpEndpoint.url : "skipped";
            // Only a provider manager can supply the environment's registration capability.
            const registerVerifiedEndpoint = Effect.gen(function* () {
              if (!registerMcp) return;
              yield* registerMcp(mcpEndpoint.name, mcpEndpoint.url).pipe(
                Effect.tapError((cause) =>
                  Effect.logDebug("FogBugz MCP endpoint registration failed", {
                    error: cause._tag,
                  }),
                ),
                Effect.mapError(() => new FogBugzError({ code: "mcp_registration" })),
              );
            });
            const previous = yield* connection();
            const sameAccount = previous?.username.toLowerCase() === input.username.toLowerCase();
            if (!input.password && (!previous || !sameAccount)) {
              return yield* new FogBugzError({ code: "authentication" });
            }
            // An existing token proves that an alternate address belongs to the same account.
            if (previous && (previous.baseUrl !== baseUrl || !input.password)) {
              const savedToken = yield* secrets
                .get(`fogbugz-${previous.id}`)
                .pipe(Effect.mapError(storageError));
              if (Option.isNone(savedToken))
                return yield* new FogBugzError({ code: "authentication" });
              const person = yield* Effect.tryPromise({
                try: () => api.person(new TextDecoder().decode(savedToken.value)),
                catch: apiError,
              });
              if (person.id !== previous.personId)
                return yield* new FogBugzError({ code: "authentication" });
              if (!input.password) {
                const next = {
                  id: previous.id,
                  personId: previous.personId,
                  baseUrl,
                  username: input.username,
                  personName: person.name,
                  authenticated: true,
                };
                yield* registerVerifiedEndpoint;
                yield* saveConnection(next, mcpRegistration);
                yield* notifyConnectionChanged;
                yield* notifyThreadCasesChanged;
                yield* notifyXtTimerChanged;
                return next;
              }
            }
            const token = yield* Effect.tryPromise({
              try: () => api.login(input.username, input.password),
              catch: apiError,
            });
            const person = yield* Effect.tryPromise({
              try: () => api.person(token),
              catch: apiError,
            }).pipe(
              Effect.onError(() =>
                Effect.tryPromise({ try: () => api.logout(token), catch: apiError }).pipe(
                  Effect.ignore,
                ),
              ),
            );
            const sameIdentity = previous?.personId === person.id;
            const next = {
              id: yield* crypto.uuidV4().pipe(Effect.mapError(storageError)),
              baseUrl,
              username: input.username,
              personId: person.id,
              personName: person.name,
              authenticated: true,
            };
            yield* secrets.set(`fogbugz-${next.id}`, new TextEncoder().encode(token)).pipe(
              Effect.mapError(storageError),
              Effect.onError(() => secrets.remove(`fogbugz-${next.id}`).pipe(Effect.ignore)),
            );
            yield* registerVerifiedEndpoint.pipe(
              Effect.andThen(
                sql
                  .withTransaction(
                    Effect.gen(function* () {
                      if (!sameIdentity) {
                        yield* sql`DELETE FROM fogbugz_automation`;
                        yield* sql`DELETE FROM fogbugz_threads`;
                        yield* sql`DELETE FROM fogbugz_projects`;
                        yield* sql`DELETE FROM fogbugz_project_groups`;
                      }
                      if (!sameIdentity || previous?.baseUrl !== baseUrl) {
                        yield* sql`DELETE FROM fogbugz_ki_statistik`;
                      }
                      yield* saveConnection(next, mcpRegistration);
                    }),
                  )
                  .pipe(Effect.mapError(storageError)),
              ),
              Effect.onError(() =>
                Effect.gen(function* () {
                  yield* secrets.remove(`fogbugz-${next.id}`);
                  // FogBugz can return the token the previous connection still uses.
                  const saved = previous
                    ? yield* secrets.get(`fogbugz-${previous.id}`)
                    : Option.none();
                  if (Option.isNone(saved) || new TextDecoder().decode(saved.value) !== token) {
                    yield* Effect.tryPromise({ try: () => api.logout(token), catch: apiError });
                  }
                }).pipe(Effect.ignore),
              ),
            );
            if (previous)
              yield* secrets.remove(`fogbugz-${previous.id}`).pipe(Effect.mapError(storageError));
            if (!sameIdentity) yield* notifyThreadLinksChanged;
            yield* notifyConnectionChanged;
            yield* notifyThreadCasesChanged;
            yield* notifyXtTimerChanged;
            return next;
          }),
        );
      }),
      // One-time upgrade backfill for pre-existing authenticated connections created before auto-registration.
      ensureExistingMcpServer: Effect.fn("FogBugz.ensureExistingMcpServer")(
        function* (registerMcp) {
          return yield* lock.withPermit(
            Effect.gen(function* () {
              const rows = yield* sql<{
                payload: string;
                mcpRegistration: string | null;
              }>`SELECT payload, json_extract(payload, '$.mcpRegistration') AS "mcpRegistration" FROM fogbugz_connection WHERE id = 1`.pipe(
                Effect.mapError(storageError),
              );
              const row = rows[0];
              if (!row || row.mcpRegistration !== null) return false;
              const current = yield* decodeConnection(row.payload).pipe(
                Effect.mapError(storageError),
              );
              if (!current.authenticated) return false;
              const token = yield* secrets
                .get(`fogbugz-${current.id}`)
                .pipe(Effect.mapError(storageError));
              if (Option.isNone(token)) return false;
              const baseUrl = yield* Effect.try({
                try: () => normalizeFogBugzUrl(current.baseUrl),
                catch: apiError,
              });
              const endpoint = fogbugzMcpServerEndpoint(baseUrl);
              yield* registerMcp(endpoint.name, endpoint.url).pipe(
                Effect.tapError((cause) =>
                  Effect.logDebug("FogBugz MCP endpoint backfill failed", { error: cause._tag }),
                ),
                Effect.mapError(() => new FogBugzError({ code: "mcp_registration" })),
              );
              yield* sql`UPDATE fogbugz_connection SET payload = json_set(payload, '$.mcpRegistration', ${endpoint.url}) WHERE id = 1 AND json_extract(payload, '$.id') = ${current.id} AND json_extract(payload, '$.baseUrl') = ${current.baseUrl}`.pipe(
                Effect.mapError(storageError),
              );
              return true;
            }),
          );
        },
      ),
      disconnect: Effect.fn("FogBugz.disconnect")(function* () {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const previous = yield* connection();
            yield* sql
              .withTransaction(
                Effect.gen(function* () {
                  yield* sql`DELETE FROM fogbugz_threads`;
                  yield* sql`DELETE FROM fogbugz_projects`;
                  yield* sql`DELETE FROM fogbugz_project_groups`;
                  yield* sql`DELETE FROM fogbugz_connection`;
                  yield* sql`DELETE FROM fogbugz_ki_statistik`;
                  yield* sql`DELETE FROM fogbugz_automation`;
                }),
              )
              .pipe(Effect.mapError(storageError));
            if (previous)
              yield* secrets.remove(`fogbugz-${previous.id}`).pipe(Effect.mapError(storageError));
            clearCachedSessionState();
            yield* notifyConnectionChanged;
            yield* notifyThreadCasesChanged;
            yield* notifyXtTimerChanged;
            yield* notifyThreadLinksChanged;
          }),
        );
      }),
      test: Effect.fn("FogBugz.test")(function* () {
        yield* call(async (api, token) => {
          await api.person(token);
        });
        const checked = yield* checkCapabilities(true);
        yield* notifyConnectionChanged;
        return checked;
      }),
      projects: Effect.fn("FogBugz.projects")(function* () {
        return yield* call((api, token) => api.projects(token));
      }),
      areas: Effect.fn("FogBugz.areas")(function* (projectId) {
        return yield* call((api, token) => api.areas(token, projectId));
      }),
      linkProject: Effect.fn("FogBugz.linkProject")(function* (input) {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const previous = (yield* projectLinks()).find(
              (item) => item.projectId === input.projectId,
            );
            const groupId = input.fogbugzProjectGroupId ?? null;
            const areaId = input.fogbugzAreaId ?? null;
            if (input.fogbugzProjectId !== null && groupId !== null)
              return yield* new FogBugzError({ code: "project" });
            if (areaId !== null && (input.fogbugzProjectId === null || groupId !== null))
              return yield* new FogBugzError({ code: "area" });
            if (
              previous &&
              previous.fogbugzProjectId === input.fogbugzProjectId &&
              previous.fogbugzProjectGroupId === groupId &&
              (previous.fogbugzAreaId ?? null) === areaId
            )
              return;
            if (input.fogbugzProjectId !== null || groupId !== null) {
              if (groupId !== null && !(yield* checkCapabilities()).capabilities?.projectGroups)
                return yield* new FogBugzError({ code: "project_groups_unsupported" });
              const projects = yield* call((api, token) => api.projects(token, groupId !== null));
              if (
                !projects.some((project) =>
                  groupId !== null
                    ? project.groups.some((group) => group.id === groupId)
                    : project.id === input.fogbugzProjectId,
                )
              )
                return yield* new FogBugzError({ code: "access" });
              const local =
                yield* sql`SELECT project_id FROM projection_projects WHERE project_id = ${input.projectId} AND deleted_at IS NULL`.pipe(
                  Effect.mapError(storageError),
                );
              if (local.length === 0) return yield* new FogBugzError({ code: "project" });
              if (areaId !== null && input.fogbugzProjectId !== null) {
                const fogbugzProjectId = input.fogbugzProjectId;
                const areas = yield* call((api, token) => api.areas(token, fogbugzProjectId));
                if (!areas.some((area) => area.id === areaId))
                  return yield* new FogBugzError({ code: "area" });
              }
            }
            yield* sql
              .withTransaction(
                Effect.gen(function* () {
                  yield* sql`DELETE FROM fogbugz_automation WHERE project_id = ${input.projectId}`;
                  yield* sql`DELETE FROM fogbugz_project_groups WHERE project_id = ${input.projectId}`;
                  if (input.fogbugzProjectId === null)
                    yield* sql`DELETE FROM fogbugz_projects WHERE project_id = ${input.projectId}`;
                  else
                    yield* sql`INSERT INTO fogbugz_projects (project_id, fogbugz_project_id, fogbugz_area_id) VALUES (${input.projectId}, ${input.fogbugzProjectId}, ${areaId}) ON CONFLICT(project_id) DO UPDATE SET fogbugz_project_id = excluded.fogbugz_project_id, fogbugz_area_id = excluded.fogbugz_area_id`;
                  if (groupId !== null)
                    yield* sql`INSERT INTO fogbugz_project_groups (project_id, fogbugz_project_group_id) VALUES (${input.projectId}, ${groupId})`;
                }),
              )
              .pipe(Effect.mapError(storageError));
            yield* notifyAutomationConfigChanged;
          }),
        );
      }),
      caseOptions: Effect.fn("FogBugz.caseOptions")(function* (input) {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const item = yield* editTarget(input);
            if (
              input.latestEventId !== undefined &&
              item.editing?.latestEventId !== input.latestEventId
            )
              return yield* new FogBugzError({ code: "case_conflict" });
            return yield* call((api, token) =>
              api.caseOptions(token, item, input.field, input.personId, {
                query: input.query,
                categoryId: input.categoryId,
                intern: input.intern,
              }),
            );
          }),
        );
      }),
      updateCase: Effect.fn("FogBugz.updateCase")(function* (input) {
        if (input.change.kind === "submitChanges" && input.change.attachments?.length) {
          const attachments = input.change.attachments;
          yield* Effect.try({
            try: () => decodeFogBugzAttachments(attachments),
            catch: apiError,
          });
        }
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const item = yield* editTarget(input);
            const { change } = input;
            switch (change.kind) {
              case "addLabel":
                return yield* call((api, token) =>
                  api.updateCaseLabels(token, item.id, "add", [change.labelId]),
                );
              case "removeLabel":
                return yield* call((api, token) =>
                  api.updateCaseLabels(token, item.id, "remove", [change.labelId]),
                );
              case "editEvent":
                return yield* call((api, token) =>
                  api.editBugEvent(
                    token,
                    change.eventId,
                    change.body,
                    change.ixEdit,
                    change.ohneMail,
                  ),
                );
              case "toggleReaction":
                return yield* call((api, token) =>
                  api.toggleBugEventReaction(token, change.eventId, change.reaction),
                );
              case "togglePin":
                return yield* call((api, token) =>
                  api.toggleBugEventPin(token, change.eventId, change.pinned),
                );
              case "toggleInternal":
                return yield* call((api, token) =>
                  api.toggleBugEventInternal(token, change.eventId, change.intern),
                );
              case "confirmNotification":
                return yield* call((api, token) =>
                  api.confirmCaseNotification(token, item.id, change.eventId, change.snapshot),
                );
              case "restoreNotification":
                return yield* call((api, token) =>
                  api.restoreCaseNotification(token, item.id, change.eventId, change.snapshot),
                );
            }
            if (!item.editing || input.latestEventId === undefined)
              return yield* new FogBugzError({ code: "case_action" });
            if (item.editing.latestEventId !== input.latestEventId)
              return yield* new FogBugzError({ code: "case_conflict" });
            const latestEventId = input.latestEventId;
            switch (change.kind) {
              case "submitChanges": {
                const hasOpenOnlyMetadata =
                  change.title !== undefined ||
                  change.categoryId !== undefined ||
                  change.priorityId !== undefined ||
                  change.statusId !== undefined ||
                  change.personId !== undefined ||
                  change.areaId !== undefined ||
                  change.milestoneId !== undefined ||
                  change.xtFallId !== undefined;
                const hasAnyMetadata = hasOpenOnlyMetadata || change.xtProjectUuid !== undefined;
                if (change.operation === "close") {
                  if (
                    !item.editing.operations.includes("close") ||
                    change.intern === true ||
                    hasAnyMetadata
                  ) {
                    return yield* new FogBugzError({ code: "case_action" });
                  }
                } else if (change.operation === "reopen") {
                  if (!item.editing.operations.includes("reopen") || hasAnyMetadata) {
                    return yield* new FogBugzError({ code: "case_action" });
                  }
                } else if (!item.open && hasOpenOnlyMetadata) {
                  return yield* new FogBugzError({ code: "case_action" });
                }
                if (
                  change.xtFallId !== undefined &&
                  change.xtFallId !== null &&
                  change.xtProjectUuid !== undefined
                ) {
                  return yield* new FogBugzError({ code: "case_action" });
                }
                const fields: Record<string, string> = {};
                const hasBody = change.body !== undefined && change.body.trim().length > 0;
                if (hasBody) fields.sEvent = change.body!;
                if (change.intern) fields.fInternalEvent = "1";
                if (change.ohneMail) fields.fSuppressNotificationEmails = "1";
                if (change.title !== undefined && change.title !== item.title) {
                  fields.sTitle = change.title;
                }
                const categoryChanged =
                  change.categoryId !== undefined && change.categoryId !== item.categoryId;
                if (categoryChanged) {
                  fields.ixCategory = String(change.categoryId);
                }
                if (change.priorityId !== undefined && change.priorityId !== item.priorityId) {
                  fields.ixPriority = String(change.priorityId);
                }
                if (change.areaId !== undefined && change.areaId !== item.areaId) {
                  fields.ixArea = String(change.areaId);
                }
                if (change.milestoneId !== undefined) {
                  fields.ixFixFor = String(change.milestoneId);
                }
                if (change.xtFallId !== undefined) {
                  fields.ixXtFall = change.xtFallId === null ? "0" : String(change.xtFallId);
                }
                if (change.xtProjectUuid !== undefined) {
                  if (change.xtProjectUuid === null) fields.fClearXtProject = "1";
                  else fields.uuidXtProject = change.xtProjectUuid;
                }
                let resolvedOp: "resolve" | "reactivate" | undefined;
                if (
                  change.statusId !== undefined &&
                  (change.statusId !== item.editing.statusId || categoryChanged)
                ) {
                  const statuses = yield* call((api, token) =>
                    api.caseOptions(token, item, "status", input.personId, {
                      categoryId: categoryChanged ? change.categoryId : undefined,
                    }),
                  );
                  const status = statuses.find((option) => option.id === change.statusId);
                  if (!status) return yield* new FogBugzError({ code: "case_action" });
                  fields.ixStatus = String(status.id);
                  const wasResolved = item.editing.operations.includes("reactivate");
                  if (wasResolved !== status.resolved) {
                    resolvedOp = status.resolved ? "resolve" : "reactivate";
                    if (change.intern === true) {
                      return yield* new FogBugzError({ code: "case_action" });
                    }
                  }
                }
                const personChanged =
                  change.personId !== undefined && change.personId !== item.assignedTo;
                const sendPerson =
                  personChanged || (resolvedOp === "resolve" && change.personId !== undefined);
                if (sendPerson && change.personId !== undefined) {
                  const people = yield* call((api, token) =>
                    api.caseOptions(token, item, "assignee", input.personId),
                  );
                  if (!people.some((person) => person.id === change.personId)) {
                    return yield* new FogBugzError({ code: "case_action" });
                  }
                  fields.ixPersonAssignedTo = String(change.personId);
                }
                const notifyPersonIds = change.notifyPersonIds
                  ? Array.from(new Set(change.notifyPersonIds))
                  : [];
                if (notifyPersonIds.length > 0 && change.ohneMail === true) {
                  return yield* new FogBugzError({ code: "case_action" });
                }
                if (notifyPersonIds.length > 0) {
                  const eligibleNotify = yield* call((api, token) =>
                    api.caseOptions(token, item, "notify", input.personId, {
                      intern: change.intern,
                    }),
                  );
                  const eligibleIds = new Set(eligibleNotify.map((person) => person.id));
                  if (notifyPersonIds.some((notifyId) => !eligibleIds.has(notifyId))) {
                    return yield* new FogBugzError({ code: "case_action" });
                  }
                  fields.ixPersonNotify = notifyPersonIds.join(",");
                }
                const hasFieldMutation = Object.keys(fields).some(
                  (key) => key !== "fInternalEvent" && key !== "fSuppressNotificationEmails",
                );
                const hasAttachments = (change.attachments?.length ?? 0) > 0;
                if (!hasFieldMutation && !hasAttachments && change.operation === undefined) {
                  return yield* new FogBugzError({ code: "case_action" });
                }
                const operation =
                  change.operation ??
                  resolvedOp ??
                  (personChanged && item.editing.operations.includes("assign") ? "assign" : "edit");
                return yield* call((api, token) =>
                  api.writeCase(token, item, latestEventId, operation, fields, change.attachments),
                );
              }
              case "comment":
                if (!change.body.trim()) return yield* new FogBugzError({ code: "case_action" });
                return yield* call((api, token) =>
                  api.writeCase(token, item, latestEventId, "edit", {
                    sEvent: change.body,
                    ...(change.intern ? { fInternalEvent: "1" } : {}),
                    ...(change.ohneMail ? { fSuppressNotificationEmails: "1" } : {}),
                  }),
                );
              case "assign": {
                if (item.assignedTo === change.personId)
                  return yield* new FogBugzError({ code: "case_action" });
                const people = yield* call((api, token) =>
                  api.caseOptions(token, item, "assignee", input.personId),
                );
                if (!people.some((person) => person.id === change.personId))
                  return yield* new FogBugzError({ code: "case_action" });
                return yield* call((api, token) =>
                  api.writeCase(token, item, latestEventId, "assign", {
                    ixPersonAssignedTo: String(change.personId),
                  }),
                );
              }
              case "status": {
                const statuses = yield* call((api, token) =>
                  api.caseOptions(token, item, "status", input.personId),
                );
                const status = statuses.find((option) => option.id === change.statusId);
                if (!status || status.id === item.editing.statusId)
                  return yield* new FogBugzError({ code: "case_action" });
                const wasResolved = item.editing.operations.includes("reactivate");
                const operation =
                  wasResolved === status.resolved
                    ? "edit"
                    : status.resolved
                      ? "resolve"
                      : "reactivate";
                return yield* call((api, token) =>
                  api.writeCase(token, item, latestEventId, operation, {
                    ixStatus: String(status.id),
                  }),
                );
              }
              case "close":
              case "reopen":
                return yield* call((api, token) =>
                  api.writeCase(token, item, latestEventId, change.kind, {}),
                );
              case "title":
                if (change.title === item.title)
                  return yield* new FogBugzError({ code: "case_action" });
                return yield* call((api, token) =>
                  api.writeCase(token, item, latestEventId, "edit", { sTitle: change.title }),
                );
              case "priority":
                if (change.priorityId === item.priorityId)
                  return yield* new FogBugzError({ code: "case_action" });
                return yield* call((api, token) =>
                  api.writeCase(token, item, latestEventId, "edit", {
                    ixPriority: String(change.priorityId),
                  }),
                );
              case "category":
                if (change.categoryId === item.categoryId)
                  return yield* new FogBugzError({ code: "case_action" });
                return yield* call((api, token) =>
                  api.writeCase(token, item, latestEventId, "edit", {
                    ixCategory: String(change.categoryId),
                  }),
                );
              case "area":
                if (change.areaId === item.areaId)
                  return yield* new FogBugzError({ code: "case_action" });
                return yield* call((api, token) =>
                  api.writeCase(token, item, latestEventId, "edit", {
                    ixArea: String(change.areaId),
                  }),
                );
              case "milestone":
                return yield* call((api, token) =>
                  api.writeCase(token, item, latestEventId, "edit", {
                    ixFixFor: String(change.milestoneId),
                  }),
                );
              case "xtProject":
                return yield* call((api, token) =>
                  api.writeCase(
                    token,
                    item,
                    latestEventId,
                    "edit",
                    change.uuid === null
                      ? { fClearXtProject: "1" }
                      : { uuidXtProject: change.uuid },
                  ),
                );
              case "internal":
                return yield* call((api, token) =>
                  api.writeCase(token, item, latestEventId, "edit", {
                    fInternal: change.intern ? "1" : "0",
                  }),
                );
              case "applyMetadata": {
                const fields: Record<string, string> = {};
                if (change.title !== undefined && change.title !== item.title)
                  fields.sTitle = change.title;
                if (change.categoryId !== undefined && change.categoryId !== item.categoryId)
                  fields.ixCategory = String(change.categoryId);
                if (change.areaId !== undefined && change.areaId !== item.areaId)
                  fields.ixArea = String(change.areaId);
                if (change.priorityId !== undefined && change.priorityId !== item.priorityId)
                  fields.ixPriority = String(change.priorityId);
                if (change.xtProjectUuid !== undefined) fields.uuidXtProject = change.xtProjectUuid;
                if (Object.keys(fields).length > 0) {
                  yield* call((api, token) =>
                    api.writeCase(token, item, latestEventId, "edit", fields),
                  );
                }
                if (change.addLabelIds && change.addLabelIds.length > 0) {
                  yield* call((api, token) =>
                    api.updateCaseLabels(token, item.id, "add", change.addLabelIds!),
                  );
                }
                return;
              }
            }
          }),
        );
      }),
      issueCandidates: Effect.fn("FogBugz.issueCandidates")(
        function* (projectId, field, additionalProjectIds) {
          const selected = new Set([projectId, ...(additionalProjectIds ?? [])]);
          const links = yield* resolveProjectLinks(
            (yield* projectLinks()).filter((link) => selected.has(link.projectId)),
          );
          if (!links.length) return { labels: [], assignees: [], truncated: false };
          const ids = new Set(links.map((link) => link.fogbugzProjectId));
          const [labels, assignees] = yield* Effect.all(
            [
              field === "assignees"
                ? Effect.succeed([])
                : Effect.forEach(ids, (id) => call((api, token) => api.issueLabels(token, id)), {
                    concurrency: 4,
                  }),
              field === "labels"
                ? Effect.succeed([])
                : call((api, token) => api.issueAssignees(token)),
            ],
            { concurrency: 2 },
          );
          return { labels: labels.flat(), assignees, truncated: false };
        },
      ),
      cases: Effect.fn("FogBugz.cases")(function* (input) {
        const links = yield* resolveProjectLinks(
          (yield* projectLinks()).filter(
            (link) =>
              (!input.projectId || link.projectId === input.projectId) &&
              !input.issueFilters?.excludeProjectIds?.includes(link.projectId),
          ),
        );
        if (links.length === 0) {
          yield* authenticated();
          return { cases: [], threads: [], truncated: false, projects: links };
        }
        const current = yield* authenticated();
        const scope = `(${projectScope(links)})`;
        const assignee = input.issueFilters?.assignee?.toLowerCase();
        let assignedTo = "";
        if (assignee) {
          const people = yield* call((api, token) => api.issueAssignees(token));
          const matches = people.filter((person) => person.login.toLowerCase() === assignee);
          if (!matches.length) return { cases: [], threads: [], truncated: false, projects: links };
          assignedTo = `(${matches.map((person) => `assignedto:=${person.id}`).join(" OR ")})`;
        }
        const text = input.query.trim();
        const assignedToMe = input.assignedToMe || input.issueFilters?.involvement === "assigned";
        let search = text ? "(" + text + ")" : "";
        const labels: string[] = [];
        if (input.issueFilters) {
          const number = /^#?(\d+)$/.exec(text);
          if (number && Number(number[1]) > 0 && Number(number[1]) <= 2147483647) {
            search = "case:" + Number(number[1]);
          } else {
            const words = text.split(/\s+/).filter(Boolean).map(searchLiteral);
            if (words.includes(null)) return yield* new FogBugzError({ code: "invalid_query" });
            search = words.join(" ");
          }
          for (const label of input.issueFilters.labels ?? []) {
            const literal = searchLiteral(label);
            // The label axis itself splits this sequence even inside a quoted label.
            if (!literal || label.includes(" OR label:"))
              return yield* new FogBugzError({ code: "invalid_query" });
            labels.push("label:" + literal);
          }
        }
        const query = [
          scope,
          input.state === "all"
            ? ""
            : input.issueFilters && input.state === "closed"
              ? "-status:open"
              : `status:${input.state}`,
          assignedToMe ? "assignedto:me" : "",
          input.issueFilters?.involvement === "authored" ? "openedby:me" : "",
          input.issueFilters?.involvement === "mentioned" ? "notified:*" : "",
          assignedTo,
          ...labels,
          search,
        ]
          .filter(Boolean)
          .join(" ");
        // FogBugz applies its row limit after sorting. Sort 10 is the unambiguous ascending
        // opening date (9 shares its alias in reverse); lastupdated is newest event first.
        const cases = yield* call((api, token) =>
          input.issueFilters
            ? api.cases(
                token,
                `${query} orderby:"${input.issueFilters.sort === "created" ? "-10" : "lastupdated"}"`,
              )
            : /^\d+$/.test(input.query.trim())
              ? api.cases(token, input.query.trim())
              : api.cases(
                  token,
                  `${query} notified:* orderby:"-notified,lastedited"`,
                  `${query} -notified:* orderby:"lastedited"`,
                ),
        );
        const visible = cases.filter(
          (item) =>
            links.some((link) => matchesCase(link, item)) &&
            (input.state === "all" || item.open === (input.state === "open")) &&
            (!assignedToMe || item.assignedTo === current.current.personId),
        );
        const threads = (yield* threadLinks()).filter((thread) =>
          visible.some((item) => item.id === thread.caseId),
        );
        // The issue query orders before its result limit. The case view merges two notification slices.
        if (!input.issueFilters)
          visible.sort(
            (left, right) =>
              (right.notifiedAt ?? right.updatedAt ?? "").localeCompare(
                left.notifiedAt ?? left.updatedAt ?? "",
              ) ||
              (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "") ||
              right.id - left.id,
          );
        return {
          cases: visible.slice(0, 200),
          threads,
          truncated: cases.length > 200,
          projects: links,
        };
      }),
      activeXtTimer: Effect.fn("FogBugz.activeXtTimer")(function* () {
        const current = yield* connection();
        if (!current?.authenticated) {
          return { active: false, serverNow: DateTime.formatIso(yield* DateTime.now) };
        }
        return yield* call((api, token) => api.activeXtTimer(token));
      }),
      startXtTimer: Effect.fn("FogBugz.startXtTimer")(function* (input) {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const item = yield* editTarget(input);
            const requestId =
              input.requestId ?? (yield* crypto.uuidV4().pipe(Effect.mapError(storageError)));
            const result = yield* call((api, token) => api.startXtTimer(token, item.id, requestId));
            yield* notifyXtTimerChanged;
            return result;
          }),
        );
      }),
      stopXtTimer: Effect.fn("FogBugz.stopXtTimer")(function* (input) {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const { current } = yield* authenticated();
            if (
              current.id !== input.connectionId ||
              current.baseUrl !== input.baseUrl ||
              current.personId !== input.personId
            ) {
              return yield* new FogBugzError({ code: "case_conflict" });
            }
            const result = yield* call((api, token) =>
              api.stopActiveXtTimer(token, input.uuidXtTime),
            );
            yield* notifyXtTimerChanged;
            return result;
          }),
        );
      }),
      thread: Effect.fn("FogBugz.thread")(function* (threadId, options) {
        const linked = (yield* threadLinks(threadId))[0] ?? null;
        if (!linked || !options?.includeAufwand) return linked;
        const current = yield* connection();
        if (!current?.authenticated) return linked;
        const summary = yield* call((api, token) =>
          api.caseThreadSummary(token, linked.caseId),
        ).pipe(Effect.catchTags({ FogBugzError: () => Effect.undefined }));
        if (!summary) return linked;
        return {
          ...linked,
          ...(summary.aufwand ? { aufwand: summary.aufwand } : {}),
          ...(summary.xtStart ? { xtStart: summary.xtStart } : {}),
          ...(summary.caseGitEnabled !== undefined
            ? { caseGitEnabled: summary.caseGitEnabled }
            : {}),
        };
      }),
      prepareThread,
      caseGitRepository: Effect.fn("FogBugz.caseGitRepository")(function* (threadId) {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const linked = (yield* threadLinks()).find((item) => item.threadId === threadId);
            if (!linked) return yield* new FogBugzError({ code: "thread" });
            yield* accessibleCase(linked.caseId);
            return yield* call(
              async (api, token, current) => ({
                ...(await api.caseGitRepository(token, linked.caseId)),
                connectionId: current.id,
                personId: current.personId,
                caseId: linked.caseId,
                remoteUrl: new URL(`case-git/${linked.caseId}.git`, current.baseUrl).href,
                token,
              }),
              true,
            );
          }),
        );
      }),
      browserSession: Effect.fn("FogBugz.browserSession")(function* (threadId) {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const linked = (yield* threadLinks()).find((item) => item.threadId === threadId);
            if (!linked) return yield* new FogBugzError({ code: "thread" });
            yield* accessibleCase(linked.caseId);
            return yield* call(
              async (api, token, current) => ({
                url: linked.url,
                baseUrl: current.baseUrl,
                cookie: await api.browserSession(token, current.personId),
              }),
              true,
            );
          }),
        );
      }),
      attachmentBaseUrl: Effect.fn("FogBugz.attachmentBaseUrl")(function* () {
        const current = yield* connection();
        return current && current.authenticated ? current.baseUrl : null;
      }),
      downloadAttachment: Effect.fn("FogBugz.downloadAttachment")(function* (rawUrl) {
        const { current, api } = yield* authenticated();
        const normalized = normalizeFogBugzAttachmentUrl(current.baseUrl, rawUrl);
        if (!normalized) return { kind: "invalid" } as const;

        const acquireCookie = (forceRefresh: boolean) =>
          browserSessionLock.withPermit(
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis;
              if (
                !forceRefresh &&
                cachedBrowserSession !== null &&
                cachedBrowserSession.connectionId === current.id &&
                cachedBrowserSession.baseUrl === current.baseUrl &&
                cachedBrowserSession.personId === current.personId &&
                cachedBrowserSession.expiresAt > now
              ) {
                return { cookie: cachedBrowserSession.cookie, fromCache: true as const };
              }
              const fresh = yield* call(
                async (freshApi, freshToken, freshConnection) => ({
                  connection: freshConnection,
                  cookie: await freshApi.browserSession(freshToken, freshConnection.personId),
                }),
                true,
              );
              const refreshedAt = yield* Clock.currentTimeMillis;
              cachedBrowserSession = {
                connectionId: fresh.connection.id,
                baseUrl: fresh.connection.baseUrl,
                personId: fresh.connection.personId,
                cookie: fresh.cookie,
                expiresAt: refreshedAt + BROWSER_SESSION_CACHE_TTL_MS,
              };
              if (
                fresh.connection.id !== current.id ||
                fresh.connection.baseUrl !== current.baseUrl
              ) {
                return yield* new FogBugzError({ code: "access" });
              }
              return { cookie: fresh.cookie, fromCache: false as const };
            }),
          );

        const initial = yield* acquireCookie(false);
        let fetched = yield* Effect.promise(() =>
          api.downloadAttachment(initial.cookie, normalized.url),
        );
        // Retry once with a fresh session cookie because FogBugz returns blank 200 or redirect on expiry.
        if (
          !fetched.ok &&
          initial.fromCache &&
          (fetched.reason === "unauthorized" || fetched.reason === "not_found")
        ) {
          const refreshed = yield* acquireCookie(true);
          fetched = yield* Effect.promise(() =>
            api.downloadAttachment(refreshed.cookie, normalized.url),
          );
        }
        if (!fetched.ok) {
          if (fetched.reason === "unauthorized") {
            cachedBrowserSession = null;
            return { kind: "not_found" } as const;
          }
          if (fetched.reason === "invalid_url") return { kind: "invalid" } as const;
          if (fetched.reason === "too_large") return { kind: "too_large" } as const;
          if (fetched.reason === "not_found") return { kind: "not_found" } as const;
          return { kind: "upstream_error" } as const;
        }
        return {
          kind: "ok" as const,
          bytes: fetched.bytes,
          contentType: fetched.contentType,
          ...(normalized.fileName !== undefined ? { fileName: normalized.fileName } : {}),
        };
      }),
      linkThread: Effect.fn("FogBugz.linkThread")(function* (input) {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            if ("fall" in input) {
              const item = yield* editTarget(input.fall);
              // Select and attach atomically. A concurrent assignment must never replace a different case.
              const rows = yield* sql
                .withTransaction(
                  Effect.gen(function* () {
                    const updated = yield* sql<{
                      id: ThreadId;
                    }>`INSERT INTO fogbugz_threads (thread_id, project_id, case_id, title)
                      SELECT thread_id, project_id, ${item.id}, ${item.title}
                      FROM orchestration_v2_projection_threads
                      WHERE thread_id = ${input.threadId} AND project_id = ${input.fall.projectId} AND deleted_at IS NULL AND archived_at IS NULL
                      ON CONFLICT(thread_id) DO UPDATE SET title = excluded.title, project_id = excluded.project_id
                      WHERE fogbugz_threads.case_id = excluded.case_id RETURNING thread_id AS id`;
                    if (updated.length > 0) {
                      yield* sql`DELETE FROM fogbugz_thread_auto_link_suppressed WHERE thread_id = ${input.threadId}`;
                    }
                    return updated;
                  }),
                )
                .pipe(Effect.mapError(storageError));
              if (!rows.length) return yield* new FogBugzError({ code: "thread_link_conflict" });
              yield* notifyThreadLinksChanged;
              return;
            }
            if (input.caseId === null) {
              yield* sql
                .withTransaction(
                  Effect.gen(function* () {
                    yield* sql`DELETE FROM fogbugz_threads WHERE thread_id = ${input.threadId}`;
                    yield* sql`INSERT OR IGNORE INTO fogbugz_thread_auto_link_suppressed (thread_id)
                      SELECT thread_id FROM orchestration_v2_projection_threads
                      WHERE thread_id = ${input.threadId} AND deleted_at IS NULL`;
                  }),
                )
                .pipe(Effect.mapError(storageError));
              yield* notifyThreadLinksChanged;
              return;
            }
            const rows = yield* sql<{
              projectId: ProjectId;
            }>`SELECT project_id AS "projectId" FROM orchestration_v2_projection_threads WHERE thread_id = ${input.threadId} AND deleted_at IS NULL`.pipe(
              Effect.mapError(storageError),
            );
            if (!rows[0]) return yield* new FogBugzError({ code: "thread" });
            const item = yield* accessibleCase(input.caseId);
            yield* writeThreadLink(input.threadId, rows[0].projectId, item);
          }),
        );
      }),
      linkThreadFromAgent: Effect.fn("FogBugz.linkThreadFromAgent")(function* (input) {
        return yield* lock.withPermit(
          Effect.gen(function* () {
            const rows = yield* sql<{
              projectId: ProjectId;
            }>`SELECT project_id AS "projectId" FROM orchestration_v2_projection_threads WHERE thread_id = ${input.threadId} AND deleted_at IS NULL`.pipe(
              Effect.mapError(storageError),
            );
            if (!rows[0]) return yield* new FogBugzError({ code: "thread" });
            const existing = yield* sql<{
              caseId: number;
            }>`SELECT case_id AS "caseId" FROM fogbugz_threads WHERE thread_id = ${input.threadId}`.pipe(
              Effect.mapError(storageError),
            );
            const currentCaseId = existing[0]?.caseId;
            if (currentCaseId === input.caseId) {
              return {
                status: "already_linked" as const,
                threadId: input.threadId,
                caseId: currentCaseId,
              };
            }
            if (currentCaseId !== undefined && input.replace !== true) {
              return {
                status: "skipped_existing" as const,
                threadId: input.threadId,
                caseId: currentCaseId,
                requestedCaseId: input.caseId,
              };
            }
            const item = yield* accessibleCase(input.caseId);
            if (input.replace === true) {
              yield* writeThreadLink(input.threadId, rows[0].projectId, item);
              return {
                status: "linked" as const,
                threadId: input.threadId,
                caseId: item.id,
                ...(currentCaseId !== undefined ? { previousCaseId: currentCaseId } : {}),
              };
            }
            const inserted = yield* sql
              .withTransaction(
                Effect.gen(function* () {
                  const written = yield* sql<{
                    caseId: number;
                  }>`INSERT INTO fogbugz_threads (thread_id, project_id, case_id, title)
                    VALUES (${input.threadId}, ${rows[0]!.projectId}, ${item.id}, ${item.title})
                    ON CONFLICT(thread_id) DO NOTHING
                    RETURNING case_id AS "caseId"`;
                  if (written.length > 0) {
                    yield* sql`DELETE FROM fogbugz_thread_auto_link_suppressed WHERE thread_id = ${input.threadId}`;
                  }
                  return written;
                }),
              )
              .pipe(Effect.mapError(storageError));
            if (inserted.length > 0) {
              yield* notifyThreadLinksChanged;
              return { status: "linked" as const, threadId: input.threadId, caseId: item.id };
            }
            const winner = yield* sql<{
              caseId: number;
            }>`SELECT case_id AS "caseId" FROM fogbugz_threads WHERE thread_id = ${input.threadId}`.pipe(
              Effect.mapError(storageError),
            );
            const linkedCaseId = winner[0]?.caseId ?? item.id;
            return linkedCaseId === input.caseId
              ? {
                  status: "already_linked" as const,
                  threadId: input.threadId,
                  caseId: linkedCaseId,
                }
              : {
                  status: "skipped_existing" as const,
                  threadId: input.threadId,
                  caseId: linkedCaseId,
                  requestedCaseId: input.caseId,
                };
          }),
        );
      }),
      prepareTurnLink: Effect.fn("FogBugz.prepareTurnLink")(function* (input) {
        const current = yield* connection();
        if (!current?.authenticated) {
          return {
            authenticated: false,
            linkedCase: null,
            autoLink: input.autoLink,
            suppressed: false,
          };
        }
        const existing = (yield* threadLinks(input.threadId))[0] ?? null;
        if (existing !== null) {
          return {
            authenticated: true,
            linkedCase: existing,
            autoLink: input.autoLink,
            suppressed: false,
          };
        }
        const suppressed = yield* isAutoLinkSuppressed(input.threadId);
        if (
          suppressed ||
          !input.autoLink ||
          input.promptText === null ||
          !input.promptText.trim()
        ) {
          return {
            authenticated: true,
            linkedCase: null,
            autoLink: input.autoLink,
            suppressed,
          };
        }
        const candidateId = extractSingleFogBugzCaseId(input.promptText, current.baseUrl);
        if (candidateId === null) {
          return {
            authenticated: true,
            linkedCase: null,
            autoLink: input.autoLink,
            suppressed: false,
          };
        }
        const item = yield* accessibleCase(candidateId).pipe(
          Effect.catch((error) =>
            (error.code === "access" ||
            error.code === "connection_required" ||
            error.code === "authentication"
              ? Effect.void
              : Effect.logWarning("Skipped FogBugz auto-link after case lookup failure", {
                  threadId: input.threadId,
                  caseId: candidateId,
                  code: error.code,
                })
            ).pipe(Effect.as(null)),
          ),
        );
        if (item !== null) {
          // Bind the insert to the exact connection snapshot used for the lookup so a concurrent
          // connect/disconnect cannot attach a case title from a previous account.
          const inserted = yield* lock.withPermit(
            sql<{
              id: ThreadId;
            }>`INSERT INTO fogbugz_threads (thread_id, project_id, case_id, title)
              SELECT thread_id, project_id, ${item.id}, ${item.title}
              FROM orchestration_v2_projection_threads
              WHERE thread_id = ${input.threadId}
                AND deleted_at IS NULL
                AND EXISTS (
                  SELECT 1 FROM fogbugz_connection
                  WHERE id = 1
                    AND json_extract(payload, '$.id') = ${current.id}
                    AND json_extract(payload, '$.baseUrl') = ${current.baseUrl}
                    AND json_extract(payload, '$.personId') = ${current.personId}
                    AND json_extract(payload, '$.authenticated') = 1
                )
                AND NOT EXISTS (
                  SELECT 1 FROM fogbugz_thread_auto_link_suppressed WHERE thread_id = ${input.threadId}
                )
              ON CONFLICT(thread_id) DO NOTHING
              RETURNING thread_id AS id`.pipe(Effect.mapError(storageError)),
          );
          if (inserted.length > 0) {
            yield* notifyThreadLinksChanged;
          }
        }
        const afterConnection = yield* connection();
        if (!afterConnection?.authenticated) {
          return {
            authenticated: false,
            linkedCase: null,
            autoLink: input.autoLink,
            suppressed: false,
          };
        }
        const linkedCase = (yield* threadLinks(input.threadId))[0] ?? null;
        const suppressedAfter =
          linkedCase === null ? yield* isAutoLinkSuppressed(input.threadId) : false;
        return {
          authenticated: true,
          linkedCase,
          autoLink: input.autoLink,
          suppressed: suppressedAfter,
        };
      }),
      subscribeThreadLinkRefreshes: SubscriptionRef.changes(threadLinkRefreshes).pipe(
        Stream.filter((revision) => revision > 0),
      ),
    });
  }),
);
