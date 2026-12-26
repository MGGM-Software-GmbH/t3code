import {
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";

import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { clampPercent } from "@t3tools/provider-core/server/usageLimits";
import { billingMonthDurationMins } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { AcpRegistrySettings } from "../settings.ts";

export const MISTRAL_VIBE_ACCOUNT_READ_METHOD = "_account/read";
export const MISTRAL_VIBE_USAGE_REFRESH_INTERVAL_MS = 60 * 60 * 1_000;
const MISTRAL_VIBE_ACCOUNT_READ_TIMEOUT = Duration.seconds(8);
const WEEKLY_WINDOW_MINS = 7 * 24 * 60;

const MistralVibeAccountBudgetWindow = Schema.Struct({
  name: Schema.String,
  usagePercentage: Schema.Number,
  resetsAt: Schema.optional(Schema.NullOr(Schema.String)),
});

const MistralVibeAccountBudget = Schema.Struct({
  usagePercentage: Schema.Number,
  resetAt: Schema.optional(Schema.NullOr(Schema.String)),
  paygEnabled: Schema.optional(Schema.Boolean),
  windows: Schema.optional(Schema.Array(MistralVibeAccountBudgetWindow)),
});

const MistralVibeAccountPlan = Schema.Struct({
  kind: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  title: Schema.optional(Schema.NullOr(Schema.String)),
});

const MistralVibeAccountReadResponse = Schema.Struct({
  status: Schema.String,
  plan: Schema.optional(Schema.NullOr(MistralVibeAccountPlan)),
  budget: Schema.optional(Schema.NullOr(MistralVibeAccountBudget)),
});

const decodeMistralVibeAccountRead = Schema.decodeUnknownOption(MistralVibeAccountReadResponse);

export interface MistralVibeUsageLimitsRead {
  readonly usageLimits: ServerProviderUsageLimits;
  readonly authLabel?: string;
}

export function isMistralVibeSettings(
  settings: Pick<AcpRegistrySettings, "source" | "agentId" | "commandPath">,
): boolean {
  return (
    (settings.source !== "local" && settings.agentId === "mistral-vibe") ||
    (settings.source === "local" &&
      /^(?:mistral-)?vibe(?:-acp)?(?:\.(?:exe|cmd))?$/i.test(
        settings.commandPath.split(/[\\/]/).pop() ?? "",
      ))
  );
}

function normalizeIsoTimestamp(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = DateTime.make(value);
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : undefined;
}

export function parseMistralVibeAccountLimits(
  raw: unknown,
  checkedAt: string,
): MistralVibeUsageLimitsRead | undefined {
  const decoded = decodeMistralVibeAccountRead(raw);
  if (Option.isNone(decoded)) return undefined;
  const account = decoded.value;
  if (account.status !== "ready" || account.budget == null) return undefined;
  if (!Number.isFinite(account.budget.usagePercentage)) return undefined;

  const resetsAt = normalizeIsoTimestamp(account.budget.resetAt);
  const windowDurationMins = resetsAt ? billingMonthDurationMins(resetsAt) : undefined;
  const windows: ServerProviderUsageWindow[] = [
    {
      id: "mistral-vibe-monthly",
      kind: "monthly",
      label: "Monthly",
      usedPercent: clampPercent(account.budget.usagePercentage),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      ...(windowDurationMins !== undefined ? { windowDurationMins } : {}),
    },
  ];
  for (const window of account.budget.windows ?? []) {
    if (window.name !== "week" || !Number.isFinite(window.usagePercentage)) continue;
    const weekResetsAt = normalizeIsoTimestamp(window.resetsAt);
    windows.push({
      id: "mistral-vibe-weekly",
      kind: "weekly",
      label: "Weekly",
      usedPercent: clampPercent(window.usagePercentage),
      ...(weekResetsAt !== undefined ? { resetsAt: weekResetsAt } : {}),
      windowDurationMins: WEEKLY_WINDOW_MINS,
    });
  }
  const authLabel = account.plan?.title?.trim() || undefined;
  return {
    usageLimits: {
      checkedAt,
      windows,
      composerOnly: true,
    },
    ...(authLabel !== undefined ? { authLabel } : {}),
  };
}

export const readMistralVibeAccountLimits = Effect.fn("MistralVibeAcp.readAccountLimits")(
  function* (
    runtime: Pick<AcpSessionRuntime.AcpSessionRuntime["Service"], "request">,
    sessionId: string,
  ): Effect.fn.Return<MistralVibeUsageLimitsRead | undefined> {
    const response = yield* runtime.request(MISTRAL_VIBE_ACCOUNT_READ_METHOD, { sessionId }).pipe(
      Effect.timeoutOption(MISTRAL_VIBE_ACCOUNT_READ_TIMEOUT),
      Effect.orElseSucceed(() => Option.none<unknown>()),
    );
    if (Option.isNone(response)) return undefined;
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    return parseMistralVibeAccountLimits(response.value, checkedAt);
  },
);

export const runMistralVibeUsageRefreshLoop = Effect.fn("MistralVibeAcp.runUsageRefreshLoop")(
  function* (input: {
    readonly intervalMs?: number;
    readonly idlePollDelay?: Duration.Input;
    readonly getLastAttemptAtMs: Effect.Effect<number | null>;
    readonly setLastAttemptAtMs: (atMs: number) => Effect.Effect<void>;
    readonly isEligible: Effect.Effect<boolean>;
    readonly hasBackgroundDemand: Effect.Effect<boolean>;
    readonly probeAndPublish: Effect.Effect<void>;
  }) {
    const intervalMs = input.intervalMs ?? MISTRAL_VIBE_USAGE_REFRESH_INTERVAL_MS;
    const idlePollDelay = input.idlePollDelay ?? Duration.minutes(5);
    const startedAtMs = yield* Clock.currentTimeMillis;
    return yield* Effect.forever(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const lastAttempt = yield* input.getLastAttemptAtMs;
        const baseline = lastAttempt ?? startedAtMs;
        const remainingMs = intervalMs - (now - baseline);
        if (remainingMs > 0) {
          yield* Effect.sleep(Duration.millis(remainingMs));
          return;
        }
        if (!(yield* input.isEligible)) {
          yield* input.setLastAttemptAtMs(yield* Clock.currentTimeMillis);
          return;
        }
        if (!(yield* input.hasBackgroundDemand)) {
          yield* Effect.sleep(idlePollDelay);
          return;
        }
        yield* input.setLastAttemptAtMs(yield* Clock.currentTimeMillis);
        yield* input.probeAndPublish;
      }).pipe(Effect.ignoreCause({ log: true })),
    );
  },
);
