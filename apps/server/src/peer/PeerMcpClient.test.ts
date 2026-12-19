import { NodeHttpServer } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";

const Result = Schema.Struct({ modes: Schema.String });
const toolkit = Toolkit.make(
  Tool.make("probe", {
    description: "Returns this request's mode limits.",
    success: Result,
    dependencies: [McpInvocationContext.McpInvocationContext],
  }),
  Tool.make("hold", {
    description: "Holds a tool request open.",
    success: Result,
    dependencies: [McpInvocationContext.McpInvocationContext],
  }),
  Tool.make("refuse", {
    description: "Refuses the call.",
    success: Result,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
  }),
);

/** The calling environment, as the mocked links see it. */
const layerHere = Layer.mock(ServerEnvironment.ServerEnvironment)({
  getDescriptor: Effect.succeed(descriptorOf("environment-a", "A")),
});

/** One `probe` call to a linked peer at a remote address, answered by `http`. */
const probeThrough = Effect.fn(function* (
  http: HttpClient.HttpClient,
  links: Partial<PeerLinks.PeerLinks["Service"]> = {},
) {
  const box = descriptorOf("environment-box", "Box");
  const context = yield* Layer.build(
    PeerMcpClient.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(HttpClient.HttpClient, http),
          layerHere,
          Layer.mock(PeerLinks.PeerLinks)({
            resolve: () =>
              Effect.succeed({
                link: {
                  environmentId: box.environmentId,
                  label: box.label,
                  urls: ["https://peer.example"],
                  access: "auto",
                  linkedAt: DateTime.makeUnsafe(0),
                  expiresAt: DateTime.makeUnsafe(1),
                  lastReachedAt: null,
                  lastError: null,
                },
                url: "https://peer.example",
                token: "fixture",
                capabilities: box.capabilities,
              }),
            recordOutcome: () => Effect.void,
            ...links,
          }),
        ),
      ),
    ),
  );
  return Context.get(context, PeerMcpClient.PeerMcpClient).call({
    environmentId: box.environmentId,
    tool: "probe",
    arguments: {},
    limits: { runtimeMode: "approval-required", interactionMode: "plan" },
    success: Result,
  });
});

const probeResult = JSON.stringify({
  result: { content: [{ type: "text", text: '{"modes":"approval-required/plan"}' }] },
});

const refusal = new OrchestratorMcpFailure({
  code: "thread_not_found",
  message: "Thread thread-gone was not found.",
});

it.effect.each([false])(
  "reuses an initialized session before its first call finishes (cancelled: %s)",
  (cancelFirst) =>
    Effect.scoped(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const modes = McpInvocationContext.McpInvocationContext.pipe(
          Effect.map((scope) => {
            const ceiling = McpInvocationContext.clientModeCeiling(scope.client);
            return { modes: `${ceiling.runtimeMode}/${ceiling.interactionMode}` };
          }),
        );
        const handlers = McpToolAccess.toLayer(toolkit, {
          probe: McpToolAccess.reads(() => modes),
          refuse: McpToolAccess.reads(() => Effect.fail(refusal)),
          hold: McpToolAccess.reads(() =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(modes),
            ),
          ),
        });
        const box = descriptorOf("environment-box", "Box");
        const b = yield* servePeer(box, McpHttpServer.toolkitRegistration(toolkit, handlers));
        const context = yield* Layer.build(
          layerLinkingEnvironment(descriptorOf("environment-a", "A")),
        );
        const links = Context.get(context, PeerLinks.PeerLinks);
        const client = Context.get(context, PeerMcpClient.PeerMcpClient);
        yield* linkTo(links, b);
        const held = yield* client
          .call({
            environmentId: box.environmentId,
            tool: "hold",
            arguments: {},
            limits: { runtimeMode: "full-access", interactionMode: "default" },
            success: Result,
          })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(entered);
        if (cancelFirst) yield* Fiber.interrupt(held);
        const before = (yield* Ref.get(b.bearers)).length;
        expect(
          yield* client.call({
            environmentId: box.environmentId,
            tool: "probe",
            arguments: {},
            limits: { runtimeMode: "approval-required", interactionMode: "plan" },
            success: Result,
          }),
        ).toEqual({ modes: "approval-required/plan" });
        // One tool POST; no second initialize or initialized notification.
        expect((yield* Ref.get(b.bearers)).length - before).toBe(1);
        yield* Deferred.succeed(release, undefined);
        if (!cancelFirst) expect(yield* Fiber.join(held)).toEqual({ modes: "auto/default" });
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("keeps the expiry the peer answers with, so a used link outlives its first 30 days", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const handlers = McpToolAccess.toLayer(toolkit, {
        probe: McpToolAccess.reads(() => Effect.succeed({ modes: "" })),
        hold: McpToolAccess.reads(() => Effect.succeed({ modes: "" })),
        refuse: McpToolAccess.reads(() => Effect.fail(refusal)),
      });
      const box = descriptorOf("environment-box", "Box");
      const b = yield* servePeer(box, McpHttpServer.toolkitRegistration(toolkit, handlers));
      const context = yield* Layer.build(
        layerLinkingEnvironment(descriptorOf("environment-a", "A")),
      );
      const links = Context.get(context, PeerLinks.PeerLinks);
      const client = Context.get(context, PeerMcpClient.PeerMcpClient);
      const linked = yield* linkTo(links, b);
      const day = 24 * 60 * 60 * 1000;
      const call = client.call({
        environmentId: box.environmentId,
        tool: "probe",
        arguments: {},
        limits: { runtimeMode: "full-access", interactionMode: "default" },
        success: Result,
      });
      const storedExpiry = links
        .get(box.environmentId)
        .pipe(
          Effect.map((link) => (Option.isSome(link) ? link.value.expiresAt.epochMilliseconds : 0)),
        );
      const expiryThere = b.linkedSessions.pipe(
        Effect.map((sessions) => sessions[0]?.expiresAt.epochMilliseconds),
      );
      const linkedAt = linked.linkedAt.epochMilliseconds;
      expect(yield* storedExpiry).toBe(linkedAt + 30 * day);

      yield* TestClock.adjust("20 days");
      yield* call;
      expect(yield* expiryThere).toBe(linkedAt + 50 * day);
      expect(yield* storedExpiry).toBe(linkedAt + 50 * day);

      yield* TestClock.adjust("20 days");
      expect(yield* call).toEqual({ modes: "" });
      expect(yield* storedExpiry).toBe(linkedAt + 70 * day);

      // Idle for the whole window, the link expires on both sides.
      yield* TestClock.adjust("30 days");
      expect((yield* call.pipe(Effect.flip)).code).toBe("capability_denied");
      expect((yield* links.list)[0]?.status).toBe("expired");
      expect(yield* b.linkedSessions).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("renews a missing peer session once and reuses its replacement", () =>
  Effect.gen(function* () {
    const sessionHeaders: Array<string | undefined> = [];
    const statuses = [200, 202, 404, 200, 202, 200, 200, 200];
    const outcomes: Array<string | null> = [];
    const expiries: Array<string> = [];
    const http = HttpClient.make((request) =>
      Effect.sync(() => {
        const index = sessionHeaders.length;
        sessionHeaders.push(request.headers["mcp-session-id"]);
        const status = statuses[index];
        if (status === undefined) throw new Error("Unexpected retry");
        return HttpClientResponse.fromWeb(
          request,
          new Response(
            index === 7
              ? "{}"
              : index >= 5
                ? JSON.stringify({
                    result: {
                      content: [{ type: "text", text: '{"modes":"approval-required/plan"}' }],
                    },
                  })
                : "",
            {
              status,
              headers:
                index === 0
                  ? {
                      "mcp-session-id": "old",
                      [McpInvocationContext.LINK_EXPIRES_AT_HEADER]: "1970-01-02T00:00:00.000Z",
                    }
                  : index === 3
                    ? { "mcp-session-id": "renewed" }
                    : {},
            },
          ),
        );
      }),
    );
    const box = descriptorOf("environment-box", "Box");
    const context = yield* Layer.build(
      PeerMcpClient.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HttpClient.HttpClient, http),
            layerHere,
            Layer.mock(PeerLinks.PeerLinks)({
              resolve: () =>
                Effect.succeed({
                  link: {
                    environmentId: box.environmentId,
                    label: box.label,
                    urls: ["https://peer.example"],
                    access: "auto",
                    linkedAt: DateTime.makeUnsafe(0),
                    expiresAt: DateTime.makeUnsafe(1),
                    lastReachedAt: null,
                    lastError: null,
                  },
                  url: "https://peer.example",
                  token: "fixture",
                  capabilities: box.capabilities,
                }),
              recordOutcome: (_, outcome) => Effect.sync(() => outcomes.push(outcome.error)),
              recordExpiry: (_, expiresAt) =>
                Effect.sync(() => expiries.push(DateTime.formatIso(expiresAt))),
            }),
          ),
        ),
      ),
    );
    const client = Context.get(context, PeerMcpClient.PeerMcpClient);
    for (let call = 0; call < 2; call++) {
      expect(
        yield* client.call({
          environmentId: box.environmentId,
          tool: "probe",
          arguments: {},
          limits: { runtimeMode: "approval-required", interactionMode: "plan" },
          success: Result,
        }),
      ).toEqual({ modes: "approval-required/plan" });
    }
    // An answer with neither a result nor an error is the link's problem, not the call's.
    const empty = yield* client
      .call({
        environmentId: box.environmentId,
        tool: "probe",
        arguments: {},
        limits: { runtimeMode: "approval-required", interactionMode: "plan" },
        success: Result,
      })
      .pipe(Effect.flip);
    expect(outcomes).toEqual([null, null, empty.message]);
    // Only the handshake answered with an expiry, and it is kept.
    expect(expiries).toEqual(["1970-01-02T00:00:00.000Z"]);
    expect(sessionHeaders).toEqual([
      undefined,
      "old",
      "old",
      undefined,
      "renewed",
      "renewed",
      "renewed",
      "renewed",
    ]);
  }),
);

it.effect("bounds the session handshake, not a tool call that waits longer", () =>
  Effect.gen(function* () {
    const arrived = yield* Queue.unbounded<number>();
    const answer = yield* Deferred.make<void>();
    let requests = 0;
    const http = HttpClient.make((request) =>
      Effect.gen(function* () {
        const index = requests++;
        yield* Queue.offer(arrived, index);
        // The first initialize, then the next initialized notification, never answer;
        // the third session's tool call answers late.
        if (index === 0 || index === 2) return yield* Effect.never;
        if (index === 5) yield* Deferred.await(answer);
        return HttpClientResponse.fromWeb(
          request,
          new Response(index === 5 ? probeResult : "", {
            status: index === 4 ? 202 : 200,
            headers: { "mcp-session-id": "session" },
          }),
        );
      }),
    );
    const probe = yield* probeThrough(http);

    for (const requestsBeforeStall of [1, 2]) {
      const stalled = yield* probe.pipe(Effect.flip, Effect.forkScoped);
      yield* Queue.takeN(arrived, requestsBeforeStall);
      yield* TestClock.adjust(Duration.seconds(10));
      expect(yield* Fiber.join(stalled)).toMatchObject({
        code: "orchestration_error",
        message: PeerMcpClient.transportFailure.sessionNotStarted.message,
      });
    }

    const waiting = yield* Effect.forkScoped(probe);
    yield* Queue.takeN(arrived, 3);
    yield* TestClock.adjust(Duration.minutes(1));
    yield* Deferred.succeed(answer, undefined);
    expect(yield* Fiber.join(waiting)).toEqual({ modes: "approval-required/plan" });
  }),
);

/** Answers each request in order with a status, or drops the connection for "drop". */
const answering = (answers: ReadonlyArray<number | "drop">) => {
  let requests = 0;
  return HttpClient.make((request) => {
    const answer = answers[requests++];
    if (answer === undefined) return Effect.die("Unexpected retry");
    return answer === "drop"
      ? Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, cause: "ECONNRESET" }),
          }),
        )
      : Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response("", { status: answer, headers: { "mcp-session-id": "session" } }),
          ),
        );
  });
};

it.effect.each([
  {
    name: "a session that never starts",
    answers: ["drop"],
    says: [/did not start a session/, /The call did not run there/, /Retry once/],
  },
  {
    name: "a gateway error before the session starts",
    answers: [502],
    says: [/answered HTTP 502 instead of T3 Code/, /The call did not run there/, /Retry once/],
  },
  {
    name: "a reply lost after the tool request left",
    answers: [200, 202, "drop"],
    says: [/dropped before its reply arrived/, /may still have run there/, /Retry a read once/],
  },
  {
    name: "a tunnel timeout on the tool request",
    answers: [200, 202, 524],
    says: [/answered HTTP 524 instead of T3 Code/, /may still have run there/, /Retry a read once/],
  },
] as const)("tells the agent what failed and whether to retry: $name", (failure) =>
  Effect.gen(function* () {
    const outcomes: Array<string | null> = [];
    const probe = yield* probeThrough(answering(failure.answers), {
      recordOutcome: (_environmentId, outcome) => Effect.sync(() => outcomes.push(outcome.error)),
    });
    const failed = yield* Effect.flip(probe);
    // Still the code RemoteDelegation follows again, unlike a revoked or expired link.
    expect(failed.code).toBe("orchestration_error");
    for (const said of failure.says) expect(failed.message).toMatch(said);
    // A lost transport says nothing lasting about the link, so the listing stays clean.
    expect(outcomes).toEqual([]);
  }),
);

it.effect(
  "renews an idle peer link over MCP keepalive on initial handshake and reused ping, and lets unreachable links expire after 30 days",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const box = descriptorOf("environment-box", "Box");
        const handlers = McpToolAccess.toLayer(toolkit, {
          probe: McpToolAccess.reads(() => Effect.succeed({ modes: "approval-required/plan" })),
          refuse: McpToolAccess.reads(() => Effect.fail(refusal)),
          hold: McpToolAccess.reads(() => Effect.succeed({ modes: "approval-required/plan" })),
        });
        const b = yield* servePeer(box, McpHttpServer.toolkitRegistration(toolkit, handlers));
        const context = yield* Layer.build(
          layerLinkingEnvironment(descriptorOf("environment-a", "A")),
        );
        const links = Context.get(context, PeerLinks.PeerLinks);
        const client = Context.get(context, PeerMcpClient.PeerMcpClient);

        yield* TestClock.setTime(
          DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-01T00:00:00.000Z")),
        );
        const initial = yield* linkTo(links, b);

        // Cold keepalive opens the MCP session and advances expiry by one day.
        yield* TestClock.adjust(PeerMcpClient.KEEP_ALIVE_INTERVAL);
        yield* client.keepAlive(box.environmentId);
        const afterOpen = Option.getOrThrow(yield* links.get(box.environmentId));
        expect(DateTime.toEpochMillis(afterOpen.expiresAt)).toBe(
          DateTime.toEpochMillis(initial.expiresAt) + Duration.toMillis(Duration.days(1)),
        );
        const sessionsAfterOpen = yield* b.linkedSessions;
        expect(sessionsAfterOpen).toHaveLength(1);
        expect(sessionsAfterOpen[0]?.expiresAt.epochMilliseconds).toBe(
          DateTime.toEpochMillis(afterOpen.expiresAt),
        );

        // Second keepalive reuses the initialized session with JSON-RPC `ping`.
        const bearerCountAfterOpen = (yield* Ref.get(b.bearers)).length;
        yield* TestClock.adjust(PeerMcpClient.KEEP_ALIVE_INTERVAL);
        yield* client.keepAlive(box.environmentId);
        expect((yield* Ref.get(b.bearers)).length).toBe(bearerCountAfterOpen + 1);
        const afterPing = Option.getOrThrow(yield* links.get(box.environmentId));
        expect(DateTime.toEpochMillis(afterPing.expiresAt)).toBe(
          DateTime.toEpochMillis(afterOpen.expiresAt) + Duration.toMillis(Duration.days(1)),
        );
        expect(afterPing.lastError).toBeNull();
        expect((yield* b.linkedSessions)[0]?.expiresAt.epochMilliseconds).toBe(
          DateTime.toEpochMillis(afterPing.expiresAt),
        );

        // Staying unreachable past 30 days drops the link from active keepalive candidates and rejects it.
        yield* TestClock.adjust(Duration.days(31));
        expect(yield* links.names).toEqual([]);
        const expired = yield* Effect.flip(client.keepAlive(box.environmentId));
        expect(expired.code).toBe("capability_denied");
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "reopens an evicted MCP session on keepalive 404, clears cached sessions on 401, and leaves transient timeouts unrecorded",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const box = descriptorOf("environment-box", "Box");
        const methods: Array<string> = [];
        const sessionHeaders: Array<string | undefined> = [];
        const recordedExpiries: Array<string> = [];
        const recordedOutcomes: Array<string | null> = [];
        const nextExpiry = "2027-01-05T00:00:00.000Z";
        const responses: Array<
          | { readonly status: number; readonly sessionId?: string; readonly expiresAt?: string }
          | "hang"
        > = [
          { status: 200, sessionId: "session-1" },
          { status: 202 },
          { status: 404 },
          { status: 200, sessionId: "session-2", expiresAt: nextExpiry },
          { status: 202 },
          { status: 401 },
          { status: 200, sessionId: "session-3" },
          { status: 202 },
          "hang",
        ];
        const http = HttpClient.make((request) =>
          Effect.gen(function* () {
            const rawBody =
              request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
            const parsed = JSON.parse(rawBody) as { readonly method?: string };
            methods.push(parsed.method ?? "unknown");
            sessionHeaders.push(request.headers["mcp-session-id"]);
            const step = responses.shift();
            if (step === undefined) return yield* Effect.die("Unexpected keepalive request");
            if (step === "hang") return yield* Effect.never;
            const headers: Record<string, string> = {};
            if (step.sessionId !== undefined) headers["mcp-session-id"] = step.sessionId;
            if (step.expiresAt !== undefined) {
              headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER] = step.expiresAt;
            }
            return HttpClientResponse.fromWeb(
              request,
              new Response("", { status: step.status, headers }),
            );
          }),
        );
        const context = yield* Layer.build(
          PeerMcpClient.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(HttpClient.HttpClient, http),
                layerHere,
                Layer.mock(PeerLinks.PeerLinks)({
                  resolve: () =>
                    Effect.succeed({
                      link: {
                        environmentId: box.environmentId,
                        label: box.label,
                        urls: ["https://peer.example"],
                        access: "auto",
                        linkedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
                        expiresAt: DateTime.makeUnsafe("2026-12-31T00:00:00.000Z"),
                        lastReachedAt: null,
                        lastError: null,
                      },
                      url: "https://peer.example",
                      token: "fixture",
                      capabilities: box.capabilities,
                    }),
                  recordExpiry: (_id, expiresAt) =>
                    Effect.sync(() => {
                      recordedExpiries.push(DateTime.formatIso(expiresAt));
                    }),
                  recordOutcome: (_id, outcome) =>
                    Effect.sync(() => {
                      recordedOutcomes.push(outcome.error);
                    }),
                }),
              ),
            ),
          ),
        );
        const client = Context.get(context, PeerMcpClient.PeerMcpClient);

        yield* client.keepAlive(box.environmentId);
        yield* client.keepAlive(box.environmentId);
        expect(recordedExpiries).toEqual([nextExpiry]);

        const revoked = yield* Effect.flip(client.keepAlive(box.environmentId));
        expect(revoked.code).toBe("capability_denied");

        yield* client.keepAlive(box.environmentId);
        const outcomeCountBeforeTimeout = recordedOutcomes.length;
        const timedOutFiber = yield* Effect.forkScoped(
          Effect.flip(client.keepAlive(box.environmentId)),
        );
        yield* TestClock.adjust(Duration.seconds(11));
        const timedOut = yield* Fiber.join(timedOutFiber);
        expect(timedOut.message).toBe(PeerMcpClient.transportFailure.replyLost.message);
        expect(recordedOutcomes).toHaveLength(outcomeCountBeforeTimeout);
        expect(recordedOutcomes).toEqual([null, null, revoked.message, null]);
        expect(methods).toEqual([
          "initialize",
          "notifications/initialized",
          "ping",
          "initialize",
          "notifications/initialized",
          "ping",
          "initialize",
          "notifications/initialized",
          "ping",
        ]);
        expect(sessionHeaders[2]).toBe("session-1");
        expect(sessionHeaders[5]).toBe("session-2");
        expect(sessionHeaders[8]).toBe("session-3");
      }),
    ),
);

it.effect(
  "runs layerKeepAlive once daily for unexpired links and catches up only stale links on startup",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const now = DateTime.makeUnsafe("2026-12-10T12:00:00.000Z");
        yield* TestClock.setTime(DateTime.toEpochMillis(now));
        const fresh = descriptorOf("environment-fresh", "Fresh");
        const stale = descriptorOf("environment-stale", "Stale");
        const pinged: Array<string> = [];
        const stored = new Map([
          [
            fresh.environmentId,
            {
              environmentId: fresh.environmentId,
              label: fresh.label,
              urls: ["https://fresh.example"],
              access: "auto" as const,
              linkedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
              expiresAt: DateTime.makeUnsafe("2027-01-09T10:00:00.000Z"),
              lastReachedAt: DateTime.makeUnsafe("2026-12-10T10:00:00.000Z"),
              lastError: null,
            },
          ],
          [
            stale.environmentId,
            {
              environmentId: stale.environmentId,
              label: stale.label,
              urls: ["https://stale.example"],
              access: "auto" as const,
              linkedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
              expiresAt: DateTime.makeUnsafe("2027-01-08T11:00:00.000Z"),
              lastReachedAt: DateTime.makeUnsafe("2026-12-09T11:00:00.000Z"),
              lastError: null,
            },
          ],
        ]);
        const makeKeepAliveLayer = (disabled: string | undefined) =>
          PeerMcpClient.layerKeepAlive.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(PeerLinks.PeerLinks, {
                  disabled,
                  names: Effect.succeed([
                    { environmentId: fresh.environmentId, label: fresh.label },
                    { environmentId: stale.environmentId, label: stale.label },
                  ]),
                  get: (environmentId: typeof fresh.environmentId) =>
                    Effect.succeed(Option.fromUndefinedOr(stored.get(environmentId))),
                } as unknown as PeerLinks.PeerLinks["Service"]),
                Layer.succeed(
                  PeerMcpClient.PeerMcpClient,
                  PeerMcpClient.PeerMcpClient.of({
                    call: () => Effect.die("unexpected tool call"),
                    keepAlive: (environmentId) =>
                      Effect.suspend(() => {
                        pinged.push(environmentId);
                        return environmentId === stale.environmentId
                          ? Effect.fail(
                              PeerMcpClient.transportFailure.unreachable("Stale offline."),
                            )
                          : Effect.void;
                      }),
                  }),
                ),
              ),
            ),
          );

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Layer.build(makeKeepAliveLayer(undefined));

            yield* TestClock.adjust(Duration.zero);
            expect(pinged).toEqual([stale.environmentId]);

            pinged.length = 0;
            yield* TestClock.adjust(PeerMcpClient.KEEP_ALIVE_INTERVAL);
            expect(pinged).toEqual([fresh.environmentId, stale.environmentId]);
          }),
        );

        pinged.length = 0;
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Layer.build(makeKeepAliveLayer("Disabled by policy."));
            yield* TestClock.adjust(Duration.zero);
            yield* TestClock.adjust(PeerMcpClient.KEEP_ALIVE_INTERVAL);
            expect(pinged).toEqual([]);
          }),
        );
      }),
    ),
);
