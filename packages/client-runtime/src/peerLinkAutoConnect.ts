import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type PeerLinkClientPairingResult,
  type PeerLinkName,
  type PeerLinkSummary,
} from "@t3tools/contracts/peerLink";

import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as DateTime from "effect/DateTime";

import type { ConnectionCatalogEntry } from "./connection/catalog.ts";
import { isHostCredentialRefusal } from "./connection/errors.ts";
import type { ConnectionAttemptError, SupervisorConnectionState } from "./connection/model.ts";
import {
  connectionRouteId,
  connectionRoutes,
  isLearned,
  routeHttpBaseUrl,
} from "./connection/routes.ts";

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

function normalizedOrigin(url: string): string | null {
  try {
    return new URL(url.trim()).origin;
  } catch {
    return null;
  }
}

function isLoopbackUrl(url: string): boolean {
  try {
    return isLocalLoopbackHost(new URL(url.trim()).hostname);
  } catch {
    return false;
  }
}

function deduplicateUrls(urls: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of urls) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    const key = normalizedOrigin(trimmed) ?? trimmed;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function isViaEntryRemote(entry: ConnectionCatalogEntry | undefined): boolean {
  if (entry === undefined) return false;
  return !connectionRoutes(entry).some((route) => {
    const url = routeHttpBaseUrl(route);
    return url !== null && isLoopbackUrl(url);
  });
}

function peerLinkClientCandidateUrls(
  link: Pick<PeerLinkSummary, "urls" | "clientUrls">,
  viaIsRemote: boolean,
): ReadonlyArray<string> {
  if (viaIsRemote) {
    return deduplicateUrls([...(link.clientUrls ?? []), ...link.urls]).filter(
      (url) => !isLoopbackUrl(url),
    );
  }
  return deduplicateUrls([...link.urls, ...(link.clientUrls ?? [])]);
}

function isRepairableCredentialFailure(error: ConnectionAttemptError | null): boolean {
  if (error === null) return false;
  if (isHostCredentialRefusal(error)) return true;
  return (
    error._tag === "ConnectionBlockedError" &&
    error.reason === "authentication" &&
    error.hop === "device"
  );
}

function isEntryEligibleForPeerLinkRepair(entry: ConnectionCatalogEntry): boolean {
  if (!entry.enabled || entry.unsupportedReason !== undefined) return false;
  if (entry.target._tag === "PrimaryConnectionTarget") return false;
  const routes = connectionRoutes(entry);
  // Desktop SSH tunnels provision their own credentials rather than bearer pairing.
  return !routes.every((route) => route.target._tag === "SshConnectionTarget");
}

function savedBearerRouteUrls(entry: ConnectionCatalogEntry): ReadonlyArray<string> {
  const urls: string[] = [];
  for (const route of connectionRoutes(entry)) {
    if (route.target._tag !== "BearerConnectionTarget" || isLearned(route)) continue;
    const url = routeHttpBaseUrl(route);
    if (url !== null) urls.push(url);
  }
  return deduplicateUrls(urls);
}

function savedBearerRouteOrigins(entry: ConnectionCatalogEntry): ReadonlySet<string> {
  const origins = new Set<string>();
  for (const route of connectionRoutes(entry)) {
    if (route.target._tag !== "BearerConnectionTarget") continue;
    const url = routeHttpBaseUrl(route);
    const origin = url === null ? null : normalizedOrigin(url);
    if (origin !== null) origins.add(origin);
  }
  return origins;
}

function refusedBearerRouteOrigins(
  entry: ConnectionCatalogEntry,
  refusedRouteIds: ReadonlyArray<string>,
): ReadonlySet<string> {
  if (refusedRouteIds.length === 0) return EMPTY_STRING_SET;
  const refused = new Set(refusedRouteIds);
  const origins = new Set<string>();
  for (const route of connectionRoutes(entry)) {
    if (route.target._tag !== "BearerConnectionTarget") continue;
    if (!refused.has(connectionRouteId(route.target))) continue;
    const url = routeHttpBaseUrl(route);
    const origin = url === null ? null : normalizedOrigin(url);
    if (origin !== null) origins.add(origin);
  }
  return origins;
}

export interface PeerLinkRepairPlan {
  readonly mode: "repair";
  readonly candidateUrls: ReadonlyArray<string>;
  readonly attemptKey: string;
}

export function isPeerLinkCredentialRepairNeeded(
  entry: ConnectionCatalogEntry,
  state: SupervisorConnectionState | undefined,
  linkUrls: ReadonlyArray<string>,
): PeerLinkRepairPlan | null {
  if (state === undefined || !isEntryEligibleForPeerLinkRepair(entry)) return null;
  const urls = deduplicateUrls(linkUrls);

  if (state.phase === "blocked" && isRepairableCredentialFailure(state.lastFailure)) {
    const savedUrls = savedBearerRouteUrls(entry);
    const savedOrigins = savedBearerRouteOrigins(entry);
    const matching: string[] = [];
    const fallback: string[] = [];
    for (const url of urls) {
      const origin = normalizedOrigin(url);
      if (origin !== null && savedOrigins.has(origin)) matching.push(url);
      else fallback.push(url);
    }
    const candidateUrls = deduplicateUrls([...matching, ...savedUrls, ...fallback]);
    if (candidateUrls.length === 0) return null;
    const reasonKey = state.lastFailure?.failureCause ?? state.lastFailure?.reason ?? "auth";
    return {
      mode: "repair",
      candidateUrls,
      attemptKey: `repair:blocked:${state.generation}:${reasonKey}`,
    };
  }

  if (urls.length === 0) return null;

  if (state.phase === "connected" && state.refusedRouteIds.length > 0) {
    const refusedOrigins = refusedBearerRouteOrigins(entry, state.refusedRouteIds);
    const matching = urls.filter((url) => {
      const origin = normalizedOrigin(url);
      return origin !== null && refusedOrigins.has(origin);
    });
    if (matching.length === 0) return null;
    return {
      mode: "repair",
      candidateUrls: matching,
      attemptKey: `repair:refused:${state.generation}:${[...state.refusedRouteIds].sort().join(",")}`,
    };
  }

  return null;
}

export interface PeerLinkNamesHost {
  readonly viaEnvironmentId: EnvironmentId;
  readonly links: ReadonlyArray<PeerLinkName>;
}

/**
 * Identifies hosts that have at least one missing or repairable linked environment so steady-state
 * clients avoid triggering server-side peer reachability probes via `peerLinks.list`.
 */
export function hostsNeedingPeerLinkInspection(input: {
  readonly hosts: ReadonlyArray<PeerLinkNamesHost>;
  readonly entries: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>;
  readonly states: ReadonlyMap<EnvironmentId, SupervisorConnectionState>;
  readonly removedEnvironmentIds: ReadonlySet<EnvironmentId>;
}): ReadonlyArray<EnvironmentId> {
  const result: EnvironmentId[] = [];
  for (const host of input.hosts) {
    const needsList = host.links.some((link) => {
      if (link.environmentId === host.viaEnvironmentId) return false;
      const saved = input.entries.get(link.environmentId);
      if (saved === undefined) {
        return !input.removedEnvironmentIds.has(link.environmentId);
      }
      if (!isEntryEligibleForPeerLinkRepair(saved)) return false;
      const state = input.states.get(link.environmentId);
      if (state === undefined) return false;
      if (state.phase === "blocked" && isRepairableCredentialFailure(state.lastFailure)) {
        return true;
      }
      return (
        state.phase === "connected" &&
        refusedBearerRouteOrigins(saved, state.refusedRouteIds).size > 0
      );
    });
    if (needsList) result.push(host.viaEnvironmentId);
  }
  return result;
}

export interface PeerLinkSummaryHost {
  readonly viaEnvironmentId: EnvironmentId;
  readonly links: ReadonlyArray<PeerLinkSummary>;
}

export interface PeerLinkAutoConnectTarget {
  readonly viaEnvironmentId: EnvironmentId;
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly mode: "adopt" | "repair";
  readonly candidateUrls: ReadonlyArray<string>;
  readonly attemptKey: string;
}

function isLinkActiveFullAccess(link: PeerLinkSummary, now: DateTime.Utc): boolean {
  return (
    link.access === "full-access" &&
    link.status === "reachable" &&
    DateTime.isGreaterThan(link.expiresAt, now)
  );
}

export function planPeerLinkAutoConnect(input: {
  readonly hosts: ReadonlyArray<PeerLinkSummaryHost>;
  readonly entries: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>;
  readonly states: ReadonlyMap<EnvironmentId, SupervisorConnectionState>;
  readonly removedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly now: DateTime.Utc;
}): ReadonlyArray<PeerLinkAutoConnectTarget> {
  const planned = new Set<EnvironmentId>();
  const targets: PeerLinkAutoConnectTarget[] = [];

  for (const host of input.hosts) {
    const viaIsRemote = isViaEntryRemote(input.entries.get(host.viaEnvironmentId));
    for (const link of host.links) {
      if (link.environmentId === host.viaEnvironmentId) continue;
      if (planned.has(link.environmentId)) continue;
      if (!isLinkActiveFullAccess(link, input.now)) continue;

      const candidateUrls = peerLinkClientCandidateUrls(link, viaIsRemote);
      const saved = input.entries.get(link.environmentId);
      if (saved === undefined) {
        if (input.removedEnvironmentIds.has(link.environmentId)) continue;
        if (candidateUrls.length === 0) continue;
        planned.add(link.environmentId);
        targets.push({
          viaEnvironmentId: host.viaEnvironmentId,
          environmentId: link.environmentId,
          label: link.label,
          mode: "adopt",
          candidateUrls,
          attemptKey: `adopt:${[...candidateUrls].sort().join("\n")}`,
        });
        continue;
      }

      const repair = isPeerLinkCredentialRepairNeeded(
        saved,
        input.states.get(link.environmentId),
        candidateUrls,
      );
      if (repair === null) continue;
      planned.add(link.environmentId);
      targets.push({
        viaEnvironmentId: host.viaEnvironmentId,
        environmentId: link.environmentId,
        label: link.label,
        mode: repair.mode,
        candidateUrls: repair.candidateUrls,
        attemptKey: repair.attemptKey,
      });
    }
  }

  return targets;
}

export interface DirectPeerLinkRoute {
  readonly viaEnvironmentId: EnvironmentId;
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly candidateUrls: ReadonlyArray<string>;
}

/** Finds a reachable full-access link that can mint a client pairing for `environmentId`. */
export function findDirectPeerLinkRoute(input: {
  readonly environmentId: EnvironmentId;
  readonly hosts: ReadonlyArray<PeerLinkSummaryHost>;
  readonly entries?: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>;
  readonly now: DateTime.Utc;
}): DirectPeerLinkRoute | null {
  for (const host of input.hosts) {
    if (host.viaEnvironmentId === input.environmentId) continue;
    const viaIsRemote = isViaEntryRemote(input.entries?.get(host.viaEnvironmentId));
    const match = host.links.find(
      (link) =>
        link.environmentId === input.environmentId &&
        isLinkActiveFullAccess(link, input.now) &&
        peerLinkClientCandidateUrls(link, viaIsRemote).length > 0,
    );
    if (match === undefined) continue;
    return {
      viaEnvironmentId: host.viaEnvironmentId,
      environmentId: match.environmentId,
      label: match.label,
      candidateUrls: peerLinkClientCandidateUrls(match, viaIsRemote),
    };
  }
  return null;
}

export type PeerLinkDirectConnectOutcome =
  | { readonly type: "connected"; readonly host: string; readonly label: string }
  | { readonly type: "unreachable"; readonly label: string }
  | { readonly type: "unsupported"; readonly label: string; readonly host: string | null }
  | { readonly type: "failed"; readonly label: string; readonly host: string };

async function findFirstReachableUrl(
  urls: ReadonlyArray<string>,
  reaches: (host: string) => Promise<boolean>,
): Promise<string | null> {
  const probes = urls.map((url) =>
    reaches(url).then(
      (reached) => (reached ? url : null),
      () => null,
    ),
  );
  for (const probe of probes) {
    const matched = await probe;
    if (matched !== null) return matched;
  }
  return null;
}

/**
 * Probes reachability before requesting a pairing credential from the linking environment so
 * clients that cannot reach the peer's addresses never leave unused pairing tokens behind.
 */
export async function connectReachablePeerLink(options: {
  readonly label: string;
  readonly candidateUrls: ReadonlyArray<string>;
  readonly allowCandidateFallback?: boolean;
  readonly reaches: (host: string) => Promise<boolean>;
  readonly requestPairing: () => Promise<PeerLinkClientPairingResult | null>;
  readonly pair: (input: {
    readonly host: string;
    readonly pairingCode: string;
  }) => Promise<boolean>;
}): Promise<PeerLinkDirectConnectOutcome> {
  const candidateUrls = deduplicateUrls(options.candidateUrls);
  const reachableHost = await findFirstReachableUrl(candidateUrls, options.reaches);
  if (reachableHost === null) {
    return { type: "unreachable", label: options.label };
  }

  const pairing = await options.requestPairing();
  if (pairing === null) {
    return { type: "unsupported", label: options.label, host: reachableHost };
  }
  if (pairing.type === "unsupported") {
    return { type: "unsupported", label: pairing.label, host: reachableHost };
  }

  const pairingUrls = deduplicateUrls([...(pairing.clientUrls ?? []), ...pairing.urls]);
  const pairingOrigins = new Set(
    pairingUrls.map(normalizedOrigin).filter((origin): origin is string => origin !== null),
  );
  const reachableOrigin = normalizedOrigin(reachableHost);
  let targetHost =
    reachableOrigin !== null && pairingOrigins.has(reachableOrigin) ? reachableHost : null;
  if (targetHost === null) {
    const fallbackPairingUrls = isLoopbackUrl(reachableHost)
      ? pairingUrls
      : pairingUrls.filter((url) => !isLoopbackUrl(url));
    targetHost = await findFirstReachableUrl(fallbackPairingUrls, options.reaches);
  }
  if (targetHost === null && options.allowCandidateFallback === true) {
    targetHost = reachableHost;
  }
  if (targetHost === null) {
    return { type: "unreachable", label: pairing.label };
  }

  const paired = await options.pair({ host: targetHost, pairingCode: pairing.credential });
  return paired
    ? { type: "connected", host: targetHost, label: pairing.label }
    : { type: "failed", label: pairing.label, host: targetHost };
}

export interface PeerLinkAutoConnectController {
  readonly sync: (input: {
    readonly networkStatus: "unknown" | "offline" | "online";
    readonly states: ReadonlyMap<EnvironmentId, SupervisorConnectionState>;
    readonly targets: ReadonlyArray<PeerLinkAutoConnectTarget>;
    readonly reaches: (input: {
      readonly host: string;
      readonly environmentId: EnvironmentId;
    }) => Promise<boolean>;
    readonly requestPairing: (input: {
      readonly viaEnvironmentId: EnvironmentId;
      readonly environmentId: EnvironmentId;
    }) => Promise<PeerLinkClientPairingResult | null>;
    readonly pair: (input: {
      readonly host: string;
      readonly pairingCode: string;
      readonly environmentId: EnvironmentId;
      readonly mode: "adopt" | "repair";
    }) => Promise<boolean>;
  }) => ReadonlyArray<Promise<PeerLinkDirectConnectOutcome | null>>;
  readonly stop: () => void;
}

/**
 * Coordinates one-shot auto-connect and credential-repair attempts across re-renders so an
 * unreachable or refused peer never triggers a retry loop while new failures still recover.
 */
export function createPeerLinkAutoConnectController(): PeerLinkAutoConnectController {
  let active = true;
  let previousNetwork: "unknown" | "offline" | "online" = "unknown";
  const inFlight = new Set<EnvironmentId>();
  const attempted = new Map<EnvironmentId, string>();

  return {
    sync(input) {
      if (!active) return [];
      if (previousNetwork !== "online" && input.networkStatus === "online") {
        for (const [environmentId, key] of attempted) {
          if (key.startsWith("adopt:")) attempted.delete(environmentId);
        }
      }
      previousNetwork = input.networkStatus;

      for (const [environmentId, state] of input.states) {
        if (state.phase === "connected" && state.refusedRouteIds.length === 0) {
          attempted.delete(environmentId);
        }
      }

      const launched: Array<Promise<PeerLinkDirectConnectOutcome | null>> = [];
      for (const target of input.targets) {
        if (inFlight.has(target.environmentId)) continue;
        if (attempted.get(target.environmentId) === target.attemptKey) continue;
        inFlight.add(target.environmentId);
        attempted.set(target.environmentId, target.attemptKey);
        const run = connectReachablePeerLink({
          label: target.label,
          candidateUrls: target.candidateUrls,
          allowCandidateFallback: target.mode === "repair",
          reaches: (host) =>
            active
              ? input.reaches({ host, environmentId: target.environmentId })
              : Promise.resolve(false),
          requestPairing: () =>
            active
              ? input.requestPairing({
                  viaEnvironmentId: target.viaEnvironmentId,
                  environmentId: target.environmentId,
                })
              : Promise.resolve(null),
          pair: ({ host, pairingCode }) =>
            active
              ? input.pair({
                  host,
                  pairingCode,
                  environmentId: target.environmentId,
                  mode: target.mode,
                })
              : Promise.resolve(false),
        })
          .catch(() => null)
          .finally(() => {
            inFlight.delete(target.environmentId);
          });
        launched.push(run);
      }
      return launched;
    },
    stop() {
      active = false;
    },
  };
}
