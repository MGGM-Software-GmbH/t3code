import { DEFAULT_MGGM_WORKPLACE_MAINTENANCE_SCRIPT } from "@t3tools/contracts/settings";
import { PdSecretsError, type PdSecretsMaintenanceResult } from "@t3tools/contracts/pdSecrets";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as ServerSettings from "../serverSettings.ts";
import * as ClaudeSvnUpdate from "./ClaudeSvnUpdate.ts";
import { PdSecrets } from "./PdSecrets.ts";

const beforeMorningUpdate = Date.parse("2026-11-18T05:59:00");

it.layer(NodeServices.layer)("Workplace maintenance scheduler", (it) => {
  it.effect("schedules the first and subsequent runs at 06:00 and 13:00 local time", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(beforeMorningUpdate);
      let calls = 0;
      yield* Effect.sync(() => ++calls).pipe(
        Effect.schedule(ClaudeSvnUpdate.schedule),
        Effect.forkScoped,
      );
      yield* TestClock.adjust("59 seconds");
      expect(calls).toBe(0);
      yield* TestClock.adjust("1 second");
      expect(calls).toBe(1);
      yield* TestClock.adjust("7 hours");
      expect(calls).toBe(2);
      yield* TestClock.adjust("17 hours");
      expect(calls).toBe(3);
    }),
  );

  it.effect(
    "checks the toggle and script setting before every run and skips disconnected cache",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* fs.makeTempDirectoryScoped();
        const calls: Array<{ readonly skipWhenDisconnected?: boolean } | undefined> = [];
        let nextOutcome: Effect.Effect<PdSecretsMaintenanceResult, PdSecretsError> = Effect.succeed(
          { status: "ran" },
        );
        const pdSecrets = Layer.mock(PdSecrets)({
          runMaintenance: (options) =>
            Effect.suspend(() => {
              calls.push(options);
              return nextOutcome;
            }),
        });
        yield* Effect.gen(function* () {
          const settings = yield* ServerSettings.ServerSettingsService;
          expect((yield* settings.getSettings).pdSecretsPostLoginScript).toBe(
            DEFAULT_MGGM_WORKPLACE_MAINTENANCE_SCRIPT,
          );
          yield* ClaudeSvnUpdate.update("schedule");
          expect(calls).toEqual([{ skipWhenDisconnected: true }]);

          yield* settings.updateSettings({ mggmAutoSvnUpdate: false });
          yield* ClaudeSvnUpdate.update("schedule");
          expect(calls).toHaveLength(1);

          yield* settings.updateSettings({ mggmAutoSvnUpdate: true, pdSecretsPostLoginScript: "" });
          yield* ClaudeSvnUpdate.update("startup");
          expect(calls).toHaveLength(1);

          yield* settings.updateSettings({
            pdSecretsPostLoginScript: DEFAULT_MGGM_WORKPLACE_MAINTENANCE_SCRIPT,
          });
          nextOutcome = Effect.succeed({ status: "disconnected" });
          yield* ClaudeSvnUpdate.update("startup");
          expect(calls).toHaveLength(2);

          nextOutcome = Effect.fail(new PdSecretsError({ reason: "maintenance_failed" }));
          yield* ClaudeSvnUpdate.update("schedule");
          expect(calls).toHaveLength(3);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              ServerSettings.layerTest(),
              pdSecrets,
              Layer.succeed(HostProcess.HomeDirectory, home),
            ),
          ),
        );
      }),
  );

  it.effect("triggers a non-blocking maintenance run once on layer startup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const started = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      let calls = 0;
      const pdSecrets = Layer.mock(PdSecrets)({
        runMaintenance: () =>
          Effect.gen(function* () {
            calls += 1;
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(gate);
            return { status: "ran" } as const;
          }),
      });
      yield* Layer.build(
        ClaudeSvnUpdate.layer.pipe(
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(pdSecrets),
          Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
        ),
      );
      // Layer construction returned while the maintenance script is still gated.
      yield* Deferred.await(started);
      expect(calls).toBe(1);
      yield* Deferred.succeed(gate, undefined);
    }).pipe(Effect.scoped),
  );
});
