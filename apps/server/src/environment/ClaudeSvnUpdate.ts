import { DEFAULT_MGGM_WORKPLACE_MAINTENANCE_SCRIPT } from "@t3tools/contracts/settings";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import { ServerSettingsService } from "../serverSettings.ts";
import { PdSecrets } from "./PdSecrets.ts";

export type MaintenanceTrigger = "startup" | "schedule";

const checkoutPath = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(yield* HostProcess.HomeDirectory, ".claude");
});

export const checkoutProbe = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return fs.stat(path.join(yield* checkoutPath, ".svn")).pipe(
    Effect.map((entry) => entry.type === "Directory"),
    Effect.orElseSucceed(() => false),
  );
});

export const update = Effect.fn("ClaudeSvnUpdate.update")(function* (
  trigger: MaintenanceTrigger = "schedule",
) {
  const settings = yield* ServerSettingsService;
  const current = yield* settings.getSettings;
  if (!current.mggmAutoSvnUpdate || current.pdSecretsPostLoginScript.trim() === "") return;
  const pdSecrets = yield* PdSecrets;
  const outcome = yield* pdSecrets.runMaintenance({ skipWhenDisconnected: true }).pipe(
    Effect.matchEffect({
      onFailure: (error) => {
        if (error.reason === "busy") {
          return Effect.logInfo("Workplace maintenance skipped because another run is active", {
            trigger,
          });
        }
        if (error.reason === "check_failed") {
          return Effect.logWarning(
            "Workplace maintenance skipped because pd-secrets status check failed",
            { trigger },
          );
        }
        return Effect.logError("Workplace maintenance failed", {
          trigger,
          reason: error.reason,
        });
      },
      onSuccess: (result) => Effect.succeed(result),
    }),
  );
  if (!outcome) return;
  if (outcome.status === "ran") {
    yield* Effect.logInfo("Workplace maintenance succeeded", { trigger });
    return;
  }
  if (outcome.status === "disconnected") {
    yield* Effect.logWarning(
      "Workplace maintenance skipped because pd-secrets cache is disconnected",
      { trigger },
    );
    return;
  }
  if (outcome.status === "missing-default") {
    const probe = yield* checkoutProbe;
    if (yield* probe) {
      yield* Effect.logWarning("Workplace maintenance skipped because default script is missing", {
        trigger,
        script: DEFAULT_MGGM_WORKPLACE_MAINTENANCE_SCRIPT,
      });
    }
  }
});

export const schedule = Schedule.cron("0 6,13 * * *");
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    // Run asynchronously on server startup so an expired pd-secrets cache never delays boot.
    yield* update("startup").pipe(Effect.catchCause(Effect.logError), Effect.forkScoped);
    yield* update("schedule").pipe(
      Effect.catchCause(Effect.logError),
      Effect.schedule(schedule),
      Effect.forkScoped,
    );
  }),
);
