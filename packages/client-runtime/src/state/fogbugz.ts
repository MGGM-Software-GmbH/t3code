import { WS_METHODS } from "@t3tools/contracts/rpc";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FogBugzEditTarget } from "@t3tools/contracts/fogbugz";

import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import { subscribeDynamicWithSession } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "./runtime.ts";

export function createFogBugzEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const revisions = Atom.family((_environmentId: EnvironmentId) => Atom.make(0));
  const refreshTrigger = ({ environmentId }: { environmentId: EnvironmentId }) =>
    revisions(environmentId);
  const sessionIds = new WeakMap<RpcSession, number>();
  let nextSessionId = 0;
  const threadLinkStream = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "fogbugz:thread-link-refreshes",
    idleTtlMs: 0,
    subscribe: (_input: Record<string, never>) =>
      subscribeDynamicWithSession(
        WS_METHODS.fogbugzSubscribeThreadLinkRefreshes,
        () => Effect.succeed({}),
        // Park per session if an older server lacks this optional refresh RPC, so reconnects resubscribe.
        { onDefect: () => Effect.void },
      ).pipe(
        Stream.map(([session, revision]) => {
          let sessionId = sessionIds.get(session);
          if (sessionId === undefined) {
            sessionId = nextSessionId += 1;
            sessionIds.set(session, sessionId);
          }
          return `${sessionId}:${revision}`;
        }),
        Stream.changes,
      ),
  });
  const threadLinkRevisions = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const manual = get(revisions(environmentId));
      const pushed = AsyncResult.getOrElse(
        get(threadLinkStream({ environmentId, input: {} })),
        () => null,
      );
      return `${manual}|${pushed ?? ""}`;
    }),
  );
  const threadLinkRefreshTrigger = ({ environmentId }: { environmentId: EnvironmentId }) =>
    threadLinkRevisions(environmentId);
  const threadCaseStream = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "fogbugz:thread-case-refreshes",
    // Detach immediately on unmount so the server-side subscriber count drops without a 5-minute linger.
    idleTtlMs: 0,
    subscribe: (_input: Record<string, never>) =>
      subscribeDynamicWithSession(
        WS_METHODS.fogbugzSubscribeThreadCaseRefreshes,
        () => Effect.succeed({}),
        // Park per session if an older server lacks this optional refresh RPC, so reconnects resubscribe.
        { onDefect: () => Effect.void },
      ).pipe(
        Stream.map(([session, revision]) => {
          let sessionId = sessionIds.get(session);
          if (sessionId === undefined) {
            sessionId = nextSessionId += 1;
            sessionIds.set(session, sessionId);
          }
          return `${sessionId}:${revision}`;
        }),
        Stream.changes,
      ),
  });
  const threadCaseRevisions = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const manual = get(revisions(environmentId));
      const linkPushed = AsyncResult.getOrElse(
        get(threadLinkStream({ environmentId, input: {} })),
        () => null,
      );
      const casePushed = AsyncResult.getOrElse(
        get(threadCaseStream({ environmentId, input: {} })),
        () => null,
      );
      return `${manual}|${linkPushed ?? ""}|${casePushed ?? ""}`;
    }),
  );
  const threadCaseRefreshTrigger = ({ environmentId }: { environmentId: EnvironmentId }) =>
    threadCaseRevisions(environmentId);
  const xtTimerStream = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "fogbugz:xt-timer-refreshes",
    idleTtlMs: 0,
    subscribe: (_input: Record<string, never>) =>
      subscribeDynamicWithSession(WS_METHODS.fogbugzSubscribeXtTimerRefreshes, () =>
        Effect.succeed({}),
      ).pipe(
        Stream.map(([session, revision]) => {
          let sessionId = sessionIds.get(session);
          if (sessionId === undefined) {
            sessionId = nextSessionId += 1;
            sessionIds.set(session, sessionId);
          }
          return `${sessionId}:${revision}`;
        }),
        Stream.changes,
      ),
  });
  const xtTimerRevisions = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const manual = get(revisions(environmentId));
      const pushed = AsyncResult.getOrElse(
        get(xtTimerStream({ environmentId, input: {} })),
        () => null,
      );
      return `${manual}|${pushed ?? ""}`;
    }),
  );
  const xtTimerRefreshTrigger = ({ environmentId }: { environmentId: EnvironmentId }) =>
    xtTimerRevisions(environmentId);
  const onSuccess = (
    { environmentId }: { environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
  ) => Effect.sync(() => registry.update(revisions(environmentId), (revision) => revision + 1));
  const caseContext = createEnvironmentRpcCommand(runtime, {
    label: "fogbugz:case-context",
    tag: WS_METHODS.fogbugzCaseContext,
  });
  return {
    caseOptions: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "fogbugz:case-options",
      tag: WS_METHODS.fogbugzCaseOptions,
      staleTimeMs: 0,
      refreshTrigger,
    }),
    updateCase: createEnvironmentRpcCommand(runtime, {
      label: "fogbugz:update-case",
      tag: WS_METHODS.fogbugzUpdateCase,
      onSuccess,
    }),
    activeXtTimer: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "fogbugz:active-xt-timer",
      tag: WS_METHODS.fogbugzActiveXtTimer,
      refreshTrigger: xtTimerRefreshTrigger,
    }),
    startXtTimer: createEnvironmentRpcCommand(runtime, {
      label: "fogbugz:start-xt-timer",
      tag: WS_METHODS.fogbugzStartXtTimer,
      onSuccess,
    }),
    stopXtTimer: createEnvironmentRpcCommand(runtime, {
      label: "fogbugz:stop-xt-timer",
      tag: WS_METHODS.fogbugzStopXtTimer,
      onSuccess,
    }),
    manageCaseGit: createEnvironmentRpcCommand(runtime, {
      label: "fogbugz:manage-case-git",
      tag: WS_METHODS.fogbugzManageCaseGit,
    }),
    mutateCaseFiles: createEnvironmentRpcCommand(runtime, {
      label: "fogbugz:mutate-case-files",
      tag: WS_METHODS.fogbugzMutateCaseFiles,
    }),
    ensureCaseGit: createEnvironmentRpcCommand(runtime, {
      label: "fogbugz:ensure-case-git",
      tag: WS_METHODS.fogbugzEnsureCaseGit,
    }),
    threadCases: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "fogbugz:thread-cases",
      tag: WS_METHODS.fogbugzThreadCases,
      refreshTrigger: threadCaseRefreshTrigger,
    }),
    issueCandidates: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "fogbugz:issue-candidates",
      tag: WS_METHODS.fogbugzIssueCandidates,
      refreshTrigger,
    }),
    issueDetail: createEnvironmentQueryAtomFamily(runtime, {
      label: "fogbugz:issue-detail",
      execute: Effect.fn("FogBugz.issueDetail")(function* ({
        projectId,
        caseId,
        ...account
      }: typeof FogBugzEditTarget.Type) {
        const { target } = yield* EnvironmentSupervisor;
        return yield* caseContext.run(yield* AtomRegistry.AtomRegistry, {
          environmentId: target.environmentId,
          input: {
            ...(projectId === undefined ? {} : { projectId }),
            caseId,
            account,
            mitFallkopf: true,
          },
        });
      }),
      refreshTrigger,
    }),
    caseContext,
    openCase: createEnvironmentRpcCommand(runtime, {
      label: "fogbugz:open-case",
      tag: WS_METHODS.fogbugzOpenCase,
    }),
    status: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "fogbugz:status",
      tag: WS_METHODS.fogbugzStatus,
      refreshTrigger,
    }),
    projects: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "fogbugz:projects",
      tag: WS_METHODS.fogbugzProjects,
      refreshTrigger,
    }),
    areas: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "fogbugz:areas",
      tag: WS_METHODS.fogbugzAreas,
      refreshTrigger,
    }),
    cases: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "fogbugz:cases",
      tag: WS_METHODS.fogbugzCases,
      refreshTrigger: threadLinkRefreshTrigger,
    }),
    thread: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "fogbugz:thread",
      tag: WS_METHODS.fogbugzThread,
      refreshTrigger: threadCaseRefreshTrigger,
    }),
    connect: createEnvironmentRpcCommand(runtime, {
      label: "fogbugz:connect",
      tag: WS_METHODS.fogbugzConnect,
      onSuccess,
    }),
    disconnect: createEnvironmentRpcCommand(runtime, {
      label: "fogbugz:disconnect",
      tag: WS_METHODS.fogbugzDisconnect,
      onSuccess,
    }),
    test: createEnvironmentRpcCommand(runtime, {
      label: "fogbugz:test",
      tag: WS_METHODS.fogbugzTest,
      onSuccess,
    }),
    linkProject: createEnvironmentRpcCommand(runtime, {
      label: "fogbugz:link-project",
      tag: WS_METHODS.fogbugzLinkProject,
      onSuccess,
    }),
    linkThread: createEnvironmentRpcCommand(runtime, {
      label: "fogbugz:link-thread",
      tag: WS_METHODS.fogbugzLinkThread,
      onSuccess,
    }),
    createThread: createEnvironmentRpcCommand(runtime, {
      label: "fogbugz:create-thread",
      tag: WS_METHODS.fogbugzCreateThread,
      onSuccess,
    }),
  };
}
