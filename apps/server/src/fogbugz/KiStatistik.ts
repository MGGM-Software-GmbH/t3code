import { type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import {
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts/providerUsageLimits";
import { type TurnTokenUsage } from "@t3tools/contracts/providerRuntime";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import * as FogBugz from "./FogBugzService.ts";

type Konto = { provider: string; konto: string; zeit: number };
export type KiToken = Konto & { eingang: number; ausgang: number };
export type KiLimit = Konto & {
  kennung: string;
  fenster: Array<{ id: string; name: string; prozent: number; reset: number | null }>;
  resets: number | null;
  ablauf: number | null;
};

function mggmKonto(email: string | undefined) {
  const konto = email?.trim().toLowerCase();
  return konto && /^[^@\s]+@mggm-software\.de$/.test(konto) ? konto : null;
}

function limitstaende(
  providers: readonly ServerProvider[],
  quellen: readonly UsageLimitSourceSnapshot[],
) {
  const staende = new Map<string, KiLimit>();
  const guthaben = new Map<string, { zeit: number; resets: number; ablauf: number | null }>();
  function aufnehmen(
    provider: string,
    email: string | undefined,
    limits?: ServerProviderUsageLimits,
  ) {
    const konto = mggmKonto(email);
    if (!konto || !limits || limits.needsUsageAccess || limits.unavailable || limits.composerOnly)
      return;
    if (!limits.windows.length && !limits.resetCredits) return;
    const zeit = Date.parse(limits.checkedAt);
    const schluessel = JSON.stringify([provider, konto]);
    // A hub may report credits while the local login supplies more recent windows.
    const credits = limits.resetCredits;
    if (credits && zeit >= (guthaben.get(schluessel)?.zeit ?? 0)) {
      guthaben.set(schluessel, {
        zeit,
        resets: credits.availableCount,
        ablauf: credits.nextExpiresAt ? Date.parse(credits.nextExpiresAt) : null,
      });
    }
    const bisher = staende.get(schluessel);
    if (bisher?.fenster.length && (!limits.windows.length || bisher.zeit > zeit)) return;
    // Whitelist the measurements. Never export fingerprints, redemption ids or links.
    staende.set(schluessel, {
      kennung: "limit-" + zeit,
      provider,
      konto,
      zeit,
      fenster: limits.windows.map((fenster) => ({
        id: fenster.id,
        name: fenster.label,
        prozent: fenster.usedPercent,
        reset: fenster.resetsAt ? Date.parse(fenster.resetsAt) : null,
      })),
      resets: null,
      ablauf: null,
    });
  }
  for (const quelle of quellen) {
    if (quelle.error) continue;
    for (const konto of quelle.accounts) aufnehmen(konto.driver, konto.email, konto.usageLimits);
  }
  for (const provider of providers) {
    if (provider.enabled && provider.auth.status === "authenticated") {
      aufnehmen(provider.driver, provider.auth.email, provider.usageLimits);
    }
  }
  for (const [schluessel, stand] of staende) {
    const vorrat = guthaben.get(schluessel);
    if (vorrat) {
      stand.resets = vorrat.resets;
      stand.ablauf = vorrat.ablauf;
    }
  }
  return [...staende.values()];
}

export class KiStatistik extends Context.Reference<{
  erfassen: (instanz: ProviderInstanceId, verbrauch: TurnTokenUsage) => Effect.Effect<void>;
}>("t3/fogbugz/KiStatistik", { defaultValue: () => ({ erfassen: () => Effect.void }) }) {}

export const layer = Layer.effect(
  KiStatistik,
  Effect.gen(function* () {
    const fogbugz = yield* FogBugz.FogBugzService;
    const registry = yield* ProviderRegistry.ProviderRegistry;
    const quellen = yield* UsageLimitSources.UsageLimitSources;
    const senden = Effect.gen(function* () {
      if (!(yield* fogbugz.kiStatistikAktiv())) return;
      const instanzen = (yield* registry.getProviders).filter(
        (provider) =>
          provider.enabled &&
          provider.auth.status === "authenticated" &&
          mggmKonto(provider.auth.email),
      );
      yield* Effect.forEach(
        instanzen,
        (provider) => registry.refreshUsageLimits(provider.instanceId),
        {
          discard: true,
        },
      );
      const limits = limitstaende(yield* registry.getProviders, yield* quellen.current);
      yield* fogbugz.kiStatistikSenden(limits);
    });
    yield* senden.pipe(
      Effect.catch((fehler) =>
        Effect.logWarning("FogBugz usage delivery failed", { code: fehler.code }),
      ),
      Effect.repeat(Schedule.fixed("15 minutes")),
      Effect.forkScoped,
    );
    return {
      erfassen: Effect.fn("KiStatistik.erfassen")(
        function* (instanz: ProviderInstanceId, verbrauch: TurnTokenUsage) {
          if (verbrauch.localCommand) return;
          const provider = (yield* registry.getProviders).find(
            (eintrag) => eintrag.instanceId === instanz,
          );
          if (!provider?.enabled || provider.auth.status !== "authenticated") return;
          const konto = mggmKonto(provider.auth.email);
          if (!konto) return;
          // Input and output already include cache and reasoning tokens respectively.
          const eingang = (verbrauch.inputTokens ?? 0) + (verbrauch.otherUsage?.inputTokens ?? 0);
          const ausgang = (verbrauch.outputTokens ?? 0) + (verbrauch.otherUsage?.outputTokens ?? 0);
          if (eingang + ausgang === 0) return;
          yield* fogbugz.kiTokenErfassen({
            provider: provider.driver,
            konto,
            zeit: yield* Clock.currentTimeMillis,
            eingang,
            ausgang,
          });
        },
        Effect.catch(() => Effect.logWarning("FogBugz token recording failed")),
      ),
    };
  }),
);
