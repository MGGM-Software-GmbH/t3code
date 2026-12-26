import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { makeFakeAcpRuntime } from "@t3tools/provider-acp/testing";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import { AcpRegistrySettings } from "../settings.ts";
import * as AcpRegistryRuntimeCoordinator from "./AcpRegistryRuntimeCoordinator.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import { makeAcpRegistryAdapter } from "./adapter.ts";
import { AcpRegistryDriver } from "./driver.ts";
import {
  isMistralVibeSettings,
  MISTRAL_VIBE_ACCOUNT_READ_METHOD,
  parseMistralVibeAccountLimits,
  readMistralVibeAccountLimits,
  runMistralVibeUsageRefreshLoop,
} from "./mistralVibeAcp.ts";

const decodeSettings = Schema.decodeSync(AcpRegistrySettings);
const MISTRAL_INSTANCE_ID = ProviderInstanceId.make("acpRegistry_mistral_vibe");

function fakeMistralVibeExecutable(budgetPath: string, logPath: string): string {
  return `#!${process.execPath}
import { readFileSync, appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const budgetPath = ${JSON.stringify(budgetPath)};
const logPath = ${JSON.stringify(logPath)};
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method } = JSON.parse(line);
  if (method === "initialize") {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "@mistralai/mistral-vibe", version: "3.2.9" },
        agentCapabilities: { sessionCapabilities: { delete: {} } },
        authMethods: [],
      },
    });
  } else if (method === "session/new") {
    send({
      id,
      result: {
        sessionId: "vibe-probe-session",
        models: {
          currentModelId: "mistral-large-4-0",
          availableModels: [
            { modelId: "mistral-large-4-0", name: "Mistral Large 4" },
            { modelId: "mistral-5-0-flash", name: "Mistral 5 Flash" },
          ],
        },
      },
    });
    send({
      method: "session/update",
      params: {
        sessionId: "vibe-probe-session",
        update: { sessionUpdate: "available_commands_update", availableCommands: [] },
      },
    });
  } else if (method === "_account/read") {
    appendFileSync(logPath, "account/read\\n");
    send({ id, result: JSON.parse(readFileSync(budgetPath, "utf8")) });
  } else if (method === "session/delete" || method === "_session/delete") {
    appendFileSync(logPath, "session/delete\\n");
    send({ id, result: {} });
  } else {
    send({ id, result: {} });
  }
});
`;
}

const emptyRegistryHttpLayer = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(request, Response.json({ version: "1.0.0", agents: [] })),
    ),
  ),
);

const acpRegistryTestLayer = AcpRegistrySupport.layerFromHost.pipe(
  Layer.provide(emptyRegistryHttpLayer),
  Layer.provideMerge(TestProviderHost.layer({ runBackgroundWork: true })),
  Layer.provideMerge(AcpRegistryRuntimeCoordinator.layer),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

describe("mistralVibeAcp helpers", () => {
  it("identifies registry and local Mistral Vibe configurations", () => {
    expect(isMistralVibeSettings(decodeSettings({ agentId: "mistral-vibe" }))).toBe(true);
    expect(
      isMistralVibeSettings(decodeSettings({ source: "local", commandPath: "/usr/bin/vibe-acp" })),
    ).toBe(true);
    expect(
      isMistralVibeSettings(decodeSettings({ source: "local", commandPath: "mistral-vibe.exe" })),
    ).toBe(true);
    expect(isMistralVibeSettings(decodeSettings({ agentId: "github-copilot-cli" }))).toBe(false);
    expect(
      isMistralVibeSettings(decodeSettings({ source: "local", commandPath: "/usr/bin/copilot" })),
    ).toBe(false);
  });

  it("parses Mistral Vibe monthly billing budget and optional weekly window as composerOnly", () => {
    const parsed = parseMistralVibeAccountLimits(
      {
        status: "ready",
        plan: { kind: "chat", name: "TEAM", title: "Team" },
        budget: {
          usagePercentage: 12.5,
          resetAt: "2027-01-23T00:00:00Z",
          paygEnabled: false,
          windows: [{ name: "week", usagePercentage: 30, resetsAt: "2026-12-28T09:00:00Z" }],
        },
      },
      "2026-12-23T18:00:00.000Z",
    );
    expect(parsed).toEqual({
      authLabel: "Team",
      usageLimits: {
        checkedAt: "2026-12-23T18:00:00.000Z",
        composerOnly: true,
        windows: [
          {
            id: "mistral-vibe-monthly",
            kind: "monthly",
            label: "Monthly",
            usedPercent: 12.5,
            resetsAt: "2027-01-23T00:00:00.000Z",
            windowDurationMins: 31 * 24 * 60,
          },
          {
            id: "mistral-vibe-weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 30,
            resetsAt: "2026-12-28T09:00:00.000Z",
            windowDurationMins: 7 * 24 * 60,
          },
        ],
      },
    });

    expect(
      parseMistralVibeAccountLimits(
        { status: "unavailable", budget: null },
        "2026-12-23T18:00:00.000Z",
      ),
    ).toBeUndefined();
    expect(
      parseMistralVibeAccountLimits(
        { status: "ready", plan: { kind: "api", name: "API" }, budget: null },
        "2026-12-23T18:00:00.000Z",
      ),
    ).toBeUndefined();
  });

  it.effect("reads _account/read and ignores RPC errors", () =>
    Effect.gen(function* () {
      const ok = yield* readMistralVibeAccountLimits(
        {
          request: (method, payload) => {
            expect(method).toBe(MISTRAL_VIBE_ACCOUNT_READ_METHOD);
            expect(payload).toEqual({ sessionId: "session-1" });
            return Effect.succeed({
              status: "ready",
              plan: { title: "Team" },
              budget: { usagePercentage: 4, resetAt: "2027-01-23T00:00:00Z" },
            });
          },
        },
        "session-1",
      );
      expect(ok?.usageLimits.composerOnly).toBe(true);
      expect(ok?.usageLimits.windows[0]?.usedPercent).toBe(4);

      const failed = yield* readMistralVibeAccountLimits(
        {
          request: () => Effect.fail({ _tag: "AcpTransportError" } as never),
        },
        "session-1",
      );
      expect(failed).toBeUndefined();
    }),
  );

  it.effect("polls hourly unless a turn refreshed limits more recently, and respects demand", () =>
    Effect.gen(function* () {
      const lastAttemptRef = yield* Ref.make<number | null>(null);
      const demandRef = yield* Ref.make(true);
      const probeCountRef = yield* Ref.make(0);

      yield* runMistralVibeUsageRefreshLoop({
        getLastAttemptAtMs: Ref.get(lastAttemptRef),
        setLastAttemptAtMs: (atMs) => Ref.set(lastAttemptRef, atMs),
        isEligible: Effect.succeed(true),
        hasBackgroundDemand: Ref.get(demandRef),
        probeAndPublish: Ref.update(probeCountRef, (count) => count + 1),
      }).pipe(Effect.forkScoped);

      // Simulate a turn finishing at 30 minutes: the 60-minute mark should be deferred to 90 minutes.
      yield* TestClock.adjust("30 minutes");
      yield* Ref.set(lastAttemptRef, yield* Clock.currentTimeMillis);
      yield* TestClock.adjust("45 minutes");
      expect(yield* Ref.get(probeCountRef)).toBe(0);

      // At 90 minutes (60 minutes after the turn), the hourly probe fires once.
      yield* TestClock.adjust("15 minutes");
      expect(yield* Ref.get(probeCountRef)).toBe(1);

      // Without background demand, it waits instead of probing at the next hour.
      yield* Ref.set(demandRef, false);
      yield* TestClock.adjust("60 minutes");
      expect(yield* Ref.get(probeCountRef)).toBe(1);

      // Once demand returns, the idle recheck fires the probe.
      yield* Ref.set(demandRef, true);
      yield* TestClock.adjust("5 minutes");
      expect(yield* Ref.get(probeCountRef)).toBe(2);
    }),
  );
});

it.layer(acpRegistryTestLayer)("Mistral Vibe post-turn usage update", (it) => {
  it.effect("reads _account/read on the live session after a completed Mistral Vibe turn", () =>
    Effect.gen(function* () {
      const coordinator = yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;
      const selfInvocation = yield* resolveSelfInvocation();
      const stub = yield* makeFakeAcpRuntime({
        sessionId: "vibe-live-session",
        onPrompt: () => Effect.succeed({ stopReason: "end_turn" as const }),
        onRequest: (method, payload) => {
          if (method === MISTRAL_VIBE_ACCOUNT_READ_METHOD) {
            expect(payload).toEqual({ sessionId: "vibe-live-session" });
            return Effect.succeed({
              status: "ready",
              plan: { kind: "chat", name: "TEAM", title: "Team" },
              budget: { usagePercentage: 18, resetAt: "2027-01-23T00:00:00Z" },
            });
          }
          return Effect.succeed({});
        },
      });
      const adapter = yield* makeAcpRegistryAdapter({
        instanceId: MISTRAL_INSTANCE_ID,
        settings: decodeSettings({ agentId: "mistral-vibe" }),
        environment: {},
        selfInvocation,
        makeRuntime: () => Effect.succeed(stub.runtime),
      });

      const published = yield* Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* AdapterHarness.open(adapter, {
            model: "mistral-large-4-0",
          });
          const thread = yield* harness.ensureThread();
          const turn = yield* thread.turn("hello");
          expect(turn.terminal.status).toBe("completed");
          yield* TestClock.adjust("100 millis");
          return yield* coordinator.getUsageLimits(MISTRAL_INSTANCE_ID);
        }),
      );

      expect(Option.isSome(published)).toBe(true);
      if (Option.isSome(published)) {
        expect(published.value.authLabel).toBe("Team");
        expect(published.value.usageLimits.composerOnly).toBe(true);
        expect(published.value.usageLimits.windows[0]?.usedPercent).toBe(18);
      }
    }),
  );
});

it.layer(acpRegistryTestLayer, { excludeTestServices: true })(
  "Mistral Vibe driver probe and refresh integration",
  (it) => {
    it.effect(
      "reads Mistral Vibe limits on probe, preserves them across health refreshes, updates after turns, and supports fresh usage probes",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const directory = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "mistral-driver-",
          });
          const agentPath = path.join(directory, "vibe-acp");
          const budgetPath = path.join(directory, "budget.json");
          const logPath = path.join(directory, "account-read.log");
          yield* fileSystem.writeFileString(
            agentPath,
            fakeMistralVibeExecutable(budgetPath, logPath),
          );
          yield* fileSystem.chmod(agentPath, 0o755);
          yield* fileSystem.writeFileString(logPath, "");
          yield* fileSystem.writeFileString(
            budgetPath,
            JSON.stringify({
              status: "ready",
              plan: { kind: "chat", name: "TEAM", title: "Team" },
              budget: { usagePercentage: 5, resetAt: "2027-01-23T00:00:00Z" },
            }),
          );
          const coordinator = yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;

          const instance = yield* AcpRegistryDriver.create({
            instanceId: MISTRAL_INSTANCE_ID,
            displayName: "Mistral Vibe",
            enabled: true,
            environment: [],
            config: decodeSettings({ source: "local", commandPath: agentPath }),
          });

          const waitForPercent = (expectedUsedPercent: number) =>
            instance.snapshot.streamChanges.pipe(
              Stream.filter(
                (snapshot: ServerProvider) =>
                  snapshot.usageLimits?.windows[0]?.usedPercent === expectedUsedPercent,
              ),
              Stream.runHead,
            );

          const initial = yield* waitForPercent(5).pipe(
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* instance.snapshot.refresh;
          const firstSnapshot = yield* Fiber.join(initial);
          expect(Option.isSome(firstSnapshot)).toBe(true);
          expect(firstSnapshot.pipe(Option.map((s) => s.usageLimits?.composerOnly))).toEqual(
            Option.some(true),
          );
          expect(firstSnapshot.pipe(Option.map((s) => s.auth.label))).toEqual(Option.some("Team"));

          // A quick health refresh keeps the remembered limits and does not re-read _account/read.
          yield* instance.snapshot.refresh;
          const afterHealthRefresh = yield* instance.snapshot.getSnapshot;
          expect(afterHealthRefresh.usageLimits?.windows[0]?.usedPercent).toBe(5);
          const readsAfterProbe = (yield* fileSystem.readFileString(logPath))
            .trim()
            .split("\n")
            .filter((line) => line === "account/read");
          expect(readsAfterProbe).toHaveLength(1);

          // Post-turn updates published by the live session apply immediately.
          const afterTurnWait = yield* waitForPercent(14).pipe(
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* coordinator.publishUsageLimits(MISTRAL_INSTANCE_ID, {
            authLabel: "Team",
            usageLimits: {
              checkedAt: DateTime.formatIso(yield* DateTime.now),
              composerOnly: true,
              windows: [
                {
                  id: "mistral-vibe-monthly",
                  kind: "monthly",
                  label: "Monthly",
                  usedPercent: 14,
                  resetsAt: "2027-01-23T00:00:00.000Z",
                  windowDurationMins: 31 * 24 * 60,
                },
              ],
            },
          });
          expect(Option.isSome(yield* Fiber.join(afterTurnWait))).toBe(true);

          // A fresh standalone usage probe reads the updated backend payload and cleans up its session.
          yield* fileSystem.writeFileString(
            budgetPath,
            JSON.stringify({
              status: "ready",
              plan: { kind: "chat", name: "TEAM", title: "Team" },
              budget: { usagePercentage: 22, resetAt: "2027-01-23T00:00:00Z" },
            }),
          );
          const freshWait = yield* waitForPercent(22).pipe(
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* instance.snapshot.refreshUsage?.({ fresh: true }) ?? Effect.void;
          expect(Option.isSome(yield* Fiber.join(freshWait))).toBe(true);
          const finalReads = (yield* fileSystem.readFileString(logPath))
            .trim()
            .split("\n")
            .filter((line) => line === "account/read");
          expect(finalReads).toHaveLength(2);
        }),
    );
  },
);
