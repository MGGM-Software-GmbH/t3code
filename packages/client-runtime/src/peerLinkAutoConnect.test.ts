import {
  EnvironmentId,
  type PeerLinkClientPairingResult,
  type PeerLinkSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
  SshConnectionProfile,
} from "./connection/catalog.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  ConnectionBlockedError,
  ConnectionTransientError,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  SshConnectionTarget,
  type SupervisorConnectionState,
} from "./connection/model.ts";
import {
  connectReachablePeerLink,
  createPeerLinkAutoConnectController,
  findDirectPeerLinkRoute,
  hostsNeedingPeerLinkInspection,
  isPeerLinkCredentialRepairNeeded,
  planPeerLinkAutoConnect,
} from "./peerLinkAutoConnect.ts";

const now = DateTime.makeUnsafe("2026-12-20T12:00:00.000Z");
const future = DateTime.makeUnsafe("2027-01-20T12:00:00.000Z");
const past = DateTime.makeUnsafe("2026-12-01T12:00:00.000Z");

const primaryId = EnvironmentId.make("env-primary");
const secondaryId = EnvironmentId.make("env-secondary");
const dgxId = EnvironmentId.make("env-dgx");
const offsiteId = EnvironmentId.make("env-offsite");
const kiworkerId = EnvironmentId.make("env-kiworker");

const dgxUrl = "http://127.0.0.1:13773";
const dgxAltUrl = "https://dgx.tail.ts.net";
const offsiteUrl = "http://127.0.0.1:13775";
const kiworkerUrl = "http://127.0.0.1:13776";

function makeBearerEntry(
  environmentId: EnvironmentId,
  httpBaseUrl: string,
  options?: {
    readonly enabled?: boolean;
    readonly unsupportedReason?: string;
    readonly withRelayFallback?: boolean;
  },
): ConnectionCatalogEntry {
  const connectionId = `bearer:${environmentId}:${new URL(httpBaseUrl).origin}`;
  const bearerTarget = new BearerConnectionTarget({
    environmentId,
    label: environmentId,
    connectionId,
  });
  const bearerProfile = Option.some(
    new BearerConnectionProfile({
      connectionId,
      environmentId,
      label: environmentId,
      httpBaseUrl,
      wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
    }),
  );
  return {
    target: bearerTarget,
    profile: bearerProfile,
    enabled: options?.enabled ?? true,
    ...(options?.unsupportedReason === undefined
      ? {}
      : { unsupportedReason: options.unsupportedReason }),
    ...(options?.withRelayFallback
      ? {
          alternateRoutes: [
            {
              target: new RelayConnectionTarget({ environmentId, label: environmentId }),
              profile: Option.none(),
            },
          ],
        }
      : {}),
  };
}

function makeLink(
  environmentId: EnvironmentId,
  urls: ReadonlyArray<string>,
  overrides?: Partial<PeerLinkSummary>,
): PeerLinkSummary {
  return {
    environmentId,
    label: environmentId,
    urls: [...urls],
    access: "full-access",
    linkedAt: past,
    expiresAt: future,
    lastReachedAt: now,
    lastError: null,
    status: "reachable",
    ...overrides,
  };
}

function makeState(overrides: Partial<SupervisorConnectionState>): SupervisorConnectionState {
  return {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    generation: 2,
    ...overrides,
  };
}

const revokedError = new ConnectionBlockedError({
  reason: "authentication",
  detail: "The environment session was revoked.",
  hop: "server",
  via: "direct",
  failureCause: "session_revoked",
});

const missingCredentialError = new ConnectionBlockedError({
  reason: "authentication",
  detail: "Connection credential is unavailable.",
  hop: "device",
});

const clockSkewError = new ConnectionBlockedError({
  reason: "authentication",
  detail: "Clock skew.",
  hop: "server",
  via: "direct",
  failureCause: "clock_skew",
});

const relayAuthError = new ConnectionBlockedError({
  reason: "authentication",
  detail: "Relay sign-in expired.",
  hop: "relay",
});

describe("hostsNeedingPeerLinkInspection", () => {
  it("skips peerLinks.list when all linked environments are already connected and healthy", () => {
    const entries = new Map<EnvironmentId, ConnectionCatalogEntry>([
      [dgxId, makeBearerEntry(dgxId, dgxUrl)],
      [offsiteId, makeBearerEntry(offsiteId, offsiteUrl)],
    ]);
    const states = new Map<EnvironmentId, SupervisorConnectionState>([
      [dgxId, makeState({ phase: "connected" })],
      [offsiteId, makeState({ phase: "connected" })],
    ]);

    expect(
      hostsNeedingPeerLinkInspection({
        hosts: [
          {
            viaEnvironmentId: primaryId,
            links: [
              { environmentId: dgxId, label: "dgx" },
              { environmentId: offsiteId, label: "offsite" },
            ],
          },
        ],
        entries,
        states,
        removedEnvironmentIds: new Set(),
      }),
    ).toEqual([]);
  });

  it("ignores removed, disabled, primary, SSH-only, and clock-skew environments", () => {
    const sshEntry: ConnectionCatalogEntry = {
      target: new SshConnectionTarget({
        environmentId: kiworkerId,
        label: "kiworker",
        connectionId: "ssh:kiworker",
      }),
      profile: Option.some(
        new SshConnectionProfile({
          connectionId: "ssh:kiworker",
          environmentId: kiworkerId,
          label: "kiworker",
          target: { alias: "kiworker", hostname: "192.168.2.248", username: null, port: null },
        }),
      ),
      enabled: true,
    };
    const entries = new Map<EnvironmentId, ConnectionCatalogEntry>([
      [offsiteId, makeBearerEntry(offsiteId, offsiteUrl, { enabled: false })],
      [kiworkerId, sshEntry],
      [
        primaryId,
        {
          target: new PrimaryConnectionTarget({
            environmentId: primaryId,
            label: "primary",
            httpBaseUrl: "http://127.0.0.1:3773",
            wsBaseUrl: "ws://127.0.0.1:3773/ws",
          }),
          profile: Option.none(),
          enabled: true,
        },
      ],
      [EnvironmentId.make("env-skew"), makeBearerEntry(EnvironmentId.make("env-skew"), dgxUrl)],
    ]);
    const states = new Map<EnvironmentId, SupervisorConnectionState>([
      [offsiteId, makeState({ phase: "blocked", lastFailure: revokedError })],
      [kiworkerId, makeState({ phase: "blocked", lastFailure: revokedError })],
      [
        EnvironmentId.make("env-skew"),
        makeState({ phase: "blocked", lastFailure: clockSkewError }),
      ],
    ]);

    expect(
      hostsNeedingPeerLinkInspection({
        hosts: [
          {
            viaEnvironmentId: secondaryId,
            links: [
              { environmentId: dgxId, label: "dgx" },
              { environmentId: offsiteId, label: "offsite" },
              { environmentId: kiworkerId, label: "kiworker" },
              { environmentId: primaryId, label: "primary" },
              { environmentId: EnvironmentId.make("env-skew"), label: "skew" },
            ],
          },
        ],
        entries,
        states,
        removedEnvironmentIds: new Set([dgxId]),
      }),
    ).toEqual([]);
  });

  it("flags hosts with missing environments, blocked credential refusals, or refused bearer routes", () => {
    const dgxEntry = makeBearerEntry(dgxId, dgxUrl, { withRelayFallback: true });
    const offsiteEntry = makeBearerEntry(offsiteId, offsiteUrl);
    const entries = new Map<EnvironmentId, ConnectionCatalogEntry>([
      [dgxId, dgxEntry],
      [offsiteId, offsiteEntry],
    ]);
    const states = new Map<EnvironmentId, SupervisorConnectionState>([
      [
        dgxId,
        makeState({
          phase: "connected",
          refusedRouteIds: [`bearer:${dgxId}:${new URL(dgxUrl).origin}`],
        }),
      ],
      [offsiteId, makeState({ phase: "blocked", lastFailure: revokedError })],
    ]);

    expect(
      hostsNeedingPeerLinkInspection({
        hosts: [
          {
            viaEnvironmentId: primaryId,
            links: [{ environmentId: dgxId, label: "dgx" }],
          },
          {
            viaEnvironmentId: secondaryId,
            links: [{ environmentId: offsiteId, label: "offsite" }],
          },
        ],
        entries,
        states,
        removedEnvironmentIds: new Set(),
      }),
    ).toEqual([primaryId, secondaryId]);
  });
});

describe("isPeerLinkCredentialRepairNeeded", () => {
  it("repairs blocked host refusals and missing device credentials while preferring saved bearer origins", () => {
    const entry = makeBearerEntry(dgxId, dgxUrl);
    const plan = isPeerLinkCredentialRepairNeeded(
      entry,
      makeState({ phase: "blocked", generation: 4, lastFailure: revokedError }),
      [dgxAltUrl, dgxUrl],
    );
    expect(plan).toEqual({
      mode: "repair",
      candidateUrls: [dgxUrl, dgxAltUrl],
      attemptKey: "repair:blocked:4:session_revoked",
    });

    const missingCredPlan = isPeerLinkCredentialRepairNeeded(
      entry,
      makeState({ phase: "blocked", generation: 5, lastFailure: missingCredentialError }),
      [dgxUrl],
    );
    expect(missingCredPlan).toEqual({
      mode: "repair",
      candidateUrls: [dgxUrl],
      attemptKey: "repair:blocked:5:authentication",
    });

    expect(
      isPeerLinkCredentialRepairNeeded(
        entry,
        makeState({ phase: "blocked", lastFailure: clockSkewError }),
        [dgxUrl],
      ),
    ).toBeNull();
    expect(
      isPeerLinkCredentialRepairNeeded(
        entry,
        makeState({ phase: "blocked", lastFailure: relayAuthError }),
        [dgxUrl],
      ),
    ).toBeNull();
    expect(
      isPeerLinkCredentialRepairNeeded(
        entry,
        makeState({
          phase: "backoff",
          lastFailure: new ConnectionTransientError({ reason: "network", detail: "offline" }),
        }),
        [dgxUrl],
      ),
    ).toBeNull();
  });

  it("repairs refused bearer routes on a connected environment only when a peer link URL matches the refused origin", () => {
    const entry = makeBearerEntry(dgxId, dgxUrl, { withRelayFallback: true });
    const refusedRouteId = `bearer:${dgxId}:${new URL(dgxUrl).origin}`;

    expect(
      isPeerLinkCredentialRepairNeeded(
        entry,
        makeState({ phase: "connected", generation: 3, refusedRouteIds: [refusedRouteId] }),
        [dgxAltUrl],
      ),
    ).toBeNull();

    expect(
      isPeerLinkCredentialRepairNeeded(
        entry,
        makeState({ phase: "connected", generation: 3, refusedRouteIds: [refusedRouteId] }),
        [dgxAltUrl, dgxUrl],
      ),
    ).toEqual({
      mode: "repair",
      candidateUrls: [dgxUrl],
      attemptKey: `repair:refused:3:${refusedRouteId}`,
    });
  });
});

describe("planPeerLinkAutoConnect", () => {
  it("plans adopt and repair targets with primary-first deduplication and strict eligibility checks", () => {
    const entries = new Map<EnvironmentId, ConnectionCatalogEntry>([
      [offsiteId, makeBearerEntry(offsiteId, offsiteUrl)],
      [
        EnvironmentId.make("env-unsupported"),
        makeBearerEntry(EnvironmentId.make("env-unsupported"), dgxUrl, {
          unsupportedReason: "outdated",
        }),
      ],
    ]);
    const states = new Map<EnvironmentId, SupervisorConnectionState>([
      [offsiteId, makeState({ phase: "blocked", generation: 7, lastFailure: revokedError })],
      [
        EnvironmentId.make("env-unsupported"),
        makeState({ phase: "blocked", generation: 1, lastFailure: revokedError }),
      ],
    ]);

    const targets = planPeerLinkAutoConnect({
      hosts: [
        {
          viaEnvironmentId: primaryId,
          links: [
            makeLink(dgxId, [dgxUrl, dgxAltUrl]),
            makeLink(offsiteId, [offsiteUrl]),
            makeLink(kiworkerId, [kiworkerUrl], { access: "approval-required" }),
            makeLink(EnvironmentId.make("env-expired"), [kiworkerUrl], { expiresAt: past }),
            makeLink(EnvironmentId.make("env-unreachable"), [kiworkerUrl], {
              status: "unreachable",
            }),
            makeLink(EnvironmentId.make("env-removed"), [kiworkerUrl]),
            makeLink(EnvironmentId.make("env-unsupported"), [dgxUrl]),
          ],
        },
        {
          viaEnvironmentId: secondaryId,
          links: [
            // Already planned through primaryId; must not duplicate.
            makeLink(dgxId, [dgxAltUrl]),
            // Eligible through secondary because primary only had approval-required.
            makeLink(kiworkerId, [kiworkerUrl]),
          ],
        },
      ],
      entries,
      states,
      removedEnvironmentIds: new Set([EnvironmentId.make("env-removed")]),
      now,
    });

    expect(targets).toEqual([
      {
        viaEnvironmentId: primaryId,
        environmentId: dgxId,
        label: dgxId,
        mode: "adopt",
        candidateUrls: [dgxUrl, dgxAltUrl],
        attemptKey: `adopt:${dgxUrl}\n${dgxAltUrl}`,
      },
      {
        viaEnvironmentId: primaryId,
        environmentId: offsiteId,
        label: offsiteId,
        mode: "repair",
        candidateUrls: [offsiteUrl],
        attemptKey: "repair:blocked:7:session_revoked",
      },
      {
        viaEnvironmentId: secondaryId,
        environmentId: kiworkerId,
        label: kiworkerId,
        mode: "adopt",
        candidateUrls: [kiworkerUrl],
        attemptKey: `adopt:${kiworkerUrl}`,
      },
    ]);
  });
});

describe("connectReachablePeerLink", () => {
  it("probes reachability first and never mints a pairing credential when unreachable", async () => {
    const requestPairing = vi.fn<() => Promise<PeerLinkClientPairingResult | null>>(async () => ({
      type: "credential",
      environmentId: dgxId,
      label: "spark-d933",
      urls: [dgxUrl],
      credential: "ONE-TIME",
      expiresAt: future,
    }));
    const pair = vi.fn(async () => true);

    const outcome = await connectReachablePeerLink({
      label: "spark-d933",
      candidateUrls: [dgxUrl, dgxAltUrl],
      reaches: async () => false,
      requestPairing,
      pair,
    });

    expect(outcome).toEqual({ type: "unreachable", label: "spark-d933" });
    expect(requestPairing).not.toHaveBeenCalled();
    expect(pair).not.toHaveBeenCalled();
  });

  it("pairs at the first reachable URL in preference order after confirming reachability", async () => {
    const events: string[] = [];
    const outcome = await connectReachablePeerLink({
      label: "spark-d933",
      candidateUrls: [dgxUrl, dgxAltUrl],
      reaches: async (host) => {
        events.push(`reaches:${host}`);
        return host === dgxAltUrl;
      },
      requestPairing: async () => {
        events.push("pairClient");
        return {
          type: "credential",
          environmentId: dgxId,
          label: "spark-d933",
          urls: [dgxUrl, dgxAltUrl],
          credential: "ONE-TIME",
          expiresAt: future,
        };
      },
      pair: async ({ host, pairingCode }) => {
        events.push(`pair:${host}:${pairingCode}`);
        return true;
      },
    });

    expect(outcome).toEqual({ type: "connected", host: dgxAltUrl, label: "spark-d933" });
    expect(events).toEqual([
      `reaches:${dgxUrl}`,
      `reaches:${dgxAltUrl}`,
      "pairClient",
      `pair:${dgxAltUrl}:ONE-TIME`,
    ]);
  });

  it("reports unsupported and failed outcomes with the verified reachable host for manual fallback", async () => {
    const unsupported = await connectReachablePeerLink({
      label: "spark-d933",
      candidateUrls: [dgxUrl],
      reaches: async () => true,
      requestPairing: async () => ({
        type: "unsupported",
        environmentId: dgxId,
        label: "spark-d933",
        urls: [dgxUrl],
        reason: "refused",
      }),
      pair: async () => true,
    });
    expect(unsupported).toEqual({ type: "unsupported", label: "spark-d933", host: dgxUrl });

    const failed = await connectReachablePeerLink({
      label: "spark-d933",
      candidateUrls: [dgxUrl],
      reaches: async () => true,
      requestPairing: async () => ({
        type: "credential",
        environmentId: dgxId,
        label: "spark-d933",
        urls: [dgxUrl],
        credential: "ONE-TIME",
        expiresAt: future,
      }),
      pair: async () => false,
    });
    expect(failed).toEqual({ type: "failed", label: "spark-d933", host: dgxUrl });
  });
});

describe("findDirectPeerLinkRoute", () => {
  it("picks the first reachable full-access link and ignores lower-access or unreachable links", () => {
    expect(
      findDirectPeerLinkRoute({
        environmentId: dgxId,
        hosts: [
          {
            viaEnvironmentId: primaryId,
            links: [makeLink(dgxId, [dgxUrl], { access: "approval-required" })],
          },
          {
            viaEnvironmentId: secondaryId,
            links: [makeLink(dgxId, [dgxAltUrl], { status: "reachable", access: "full-access" })],
          },
        ],
        now,
      }),
    ).toEqual({
      viaEnvironmentId: secondaryId,
      environmentId: dgxId,
      label: dgxId,
      candidateUrls: [dgxAltUrl],
    });
  });
});

describe("createPeerLinkAutoConnectController", () => {
  it("runs once per failure generation, retries adopt after coming back online, and resets after recovery", async () => {
    const controller = createPeerLinkAutoConnectController();
    const requestPairing = vi.fn(async () => ({
      type: "credential" as const,
      environmentId: dgxId,
      label: "spark-d933",
      urls: [dgxUrl],
      credential: "TOKEN-1",
      expiresAt: future,
    }));
    const pair = vi.fn(async () => false);
    const reaches = vi.fn(async () => false);

    const adoptTarget = {
      viaEnvironmentId: primaryId,
      environmentId: dgxId,
      label: "spark-d933",
      mode: "adopt" as const,
      candidateUrls: [dgxUrl],
      attemptKey: `adopt:${dgxUrl}`,
    };

    // Initial unreachable attempt must not repeat while still online.
    await Promise.all(
      controller.sync({
        networkStatus: "online",
        states: new Map(),
        targets: [adoptTarget],
        reaches,
        requestPairing,
        pair,
      }),
    );
    expect(reaches).toHaveBeenCalledTimes(1);
    expect(requestPairing).not.toHaveBeenCalled();

    expect(
      controller.sync({
        networkStatus: "online",
        states: new Map(),
        targets: [adoptTarget],
        reaches,
        requestPairing,
        pair,
      }),
    ).toEqual([]);

    // Offline -> online clears prior adopt attempts and tries again once.
    controller.sync({
      networkStatus: "offline",
      states: new Map(),
      targets: [],
      reaches,
      requestPairing,
      pair,
    });
    reaches.mockResolvedValue(true);
    pair.mockResolvedValue(true);
    await Promise.all(
      controller.sync({
        networkStatus: "online",
        states: new Map(),
        targets: [adoptTarget],
        reaches,
        requestPairing,
        pair,
      }),
    );
    expect(requestPairing).toHaveBeenCalledTimes(1);
    expect(pair).toHaveBeenCalledWith({
      host: dgxUrl,
      pairingCode: "TOKEN-1",
      environmentId: dgxId,
      mode: "adopt",
    });

    // Once connected without refused routes, prior attempt state clears so a later revocation repairs once.
    controller.sync({
      networkStatus: "online",
      states: new Map([[dgxId, makeState({ phase: "connected", generation: 2 })]]),
      targets: [],
      reaches,
      requestPairing,
      pair,
    });
    pair.mockResolvedValue(false);
    const repairTarget = {
      viaEnvironmentId: primaryId,
      environmentId: dgxId,
      label: "spark-d933",
      mode: "repair" as const,
      candidateUrls: [dgxUrl],
      attemptKey: "repair:blocked:3:session_revoked",
    };
    await Promise.all(
      controller.sync({
        networkStatus: "online",
        states: new Map([
          [dgxId, makeState({ phase: "blocked", generation: 3, lastFailure: revokedError })],
        ]),
        targets: [repairTarget],
        reaches,
        requestPairing,
        pair,
      }),
    );
    expect(requestPairing).toHaveBeenCalledTimes(2);
    expect(
      controller.sync({
        networkStatus: "online",
        states: new Map([
          [dgxId, makeState({ phase: "blocked", generation: 3, lastFailure: revokedError })],
        ]),
        targets: [repairTarget],
        reaches,
        requestPairing,
        pair,
      }),
    ).toEqual([]);
  });

  it("halts subsequent pairing steps once stopped", async () => {
    const controller = createPeerLinkAutoConnectController();
    let releaseReach!: (value: boolean) => void;
    const reachPromise = new Promise<boolean>((resolve) => {
      releaseReach = resolve;
    });
    const requestPairing = vi.fn(async () => null);
    const pair = vi.fn(async () => true);

    const runs = controller.sync({
      networkStatus: "online",
      states: new Map(),
      targets: [
        {
          viaEnvironmentId: primaryId,
          environmentId: dgxId,
          label: "spark-d933",
          mode: "adopt",
          candidateUrls: [dgxUrl],
          attemptKey: `adopt:${dgxUrl}`,
        },
      ],
      reaches: () => reachPromise,
      requestPairing,
      pair,
    });
    controller.stop();
    releaseReach(true);
    await Promise.all(runs);
    expect(requestPairing).not.toHaveBeenCalled();
    expect(pair).not.toHaveBeenCalled();
  });
});
