import { AuthAccessReadScope, AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import type { SupervisorConnectionState } from "@t3tools/client-runtime/connection";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import {
  createPeerLinkAutoConnectController,
  hostsNeedingPeerLinkInspection,
  planPeerLinkAutoConnect,
  type PeerLinkAutoConnectController,
  type PeerLinkAutoConnectTarget,
} from "@t3tools/client-runtime/peer-link-auto-connect";

import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useRef } from "react";

import { environmentCatalog } from "../connection/catalog";
import { connectPairing, reachesEnvironment } from "../connection/onboarding";
import { useNowMinute } from "../hooks/useNowMinute";
import { useClientSettings } from "../hooks/useSettings";
import { environmentAtomList, environmentIdsKey } from "../state/environmentAtomList";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { peerLinkEnvironment, peerLinkListsAtom, peerLinkNamesAtom } from "../state/peerLinks";
import { useEnvironmentsWithScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";

const environmentStatesAtom = environmentAtomList(
  "peer-link-auto-connect:states",
  (environmentId) => environmentCatalog.stateAtom(environmentId),
);

const QUIET_COMMAND = { reportFailure: false, reportDefect: false } as const;

export function PeerLinkAutoConnectCoordinator() {
  const enabled = useClientSettings((settings) => settings.mggmAutoConnectLinkedEnvironments);
  if (!enabled) return null;
  return <PeerLinkAutoConnectRunner />;
}

function PeerLinkAutoConnectRunner() {
  const { isReady, environments } = useEnvironments();
  const networkStatus = useAtomValue(environmentCatalog.networkStatusValueAtom);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const removedEnvironmentIds = useAtomValue(environmentCatalog.removedEnvironmentIdsValueAtom);
  const nowMinute = useNowMinute();

  const candidateHosts = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      offersLinkedEnvironments(environment.serverConfig),
  );
  const readableHosts = useEnvironmentsWithScope(candidateHosts, AuthAccessReadScope);
  const writableHosts = useEnvironmentsWithScope(candidateHosts, AuthAccessWriteScope);
  const eligibleHosts = candidateHosts
    .filter(
      (environment) =>
        readableHosts.has(environment.environmentId) &&
        writableHosts.has(environment.environmentId),
    )
    .toSorted((left, right) => {
      if (left.environmentId === primaryEnvironmentId) return -1;
      if (right.environmentId === primaryEnvironmentId) return 1;
      return 0;
    });

  const eligibleHostIds = isReady
    ? eligibleHosts.map((environment) => environment.environmentId)
    : [];
  const nameResults = useAtomValue(peerLinkNamesAtom(environmentIdsKey(eligibleHostIds)));

  const savedEnvironmentIds = isReady
    ? environments.map((environment) => environment.environmentId)
    : [];
  const stateResults = useAtomValue(environmentStatesAtom(environmentIdsKey(savedEnvironmentIds)));

  const entries = new Map(
    environments.map((environment) => [environment.environmentId, environment.entry]),
  );
  const states = new Map<EnvironmentId, SupervisorConnectionState>();
  for (let index = 0; index < savedEnvironmentIds.length; index += 1) {
    const result = stateResults[index];
    if (result !== undefined && AsyncResult.isSuccess(result)) {
      states.set(savedEnvironmentIds[index]!, result.value);
    }
  }

  const nameHosts = eligibleHostIds.flatMap((viaEnvironmentId, index) => {
    const result = nameResults[index];
    return result !== undefined && AsyncResult.isSuccess(result)
      ? [{ viaEnvironmentId, links: result.value.links }]
      : [];
  });

  const hostsToInspect =
    !isReady || networkStatus === "offline"
      ? []
      : hostsNeedingPeerLinkInspection({
          hosts: nameHosts,
          entries,
          states,
          removedEnvironmentIds,
        });

  const listResults = useAtomValue(peerLinkListsAtom(environmentIdsKey(hostsToInspect)));
  const summaryHosts = hostsToInspect.flatMap((viaEnvironmentId, index) => {
    const result = listResults[index];
    return result !== undefined && AsyncResult.isSuccess(result)
      ? [{ viaEnvironmentId, links: result.value.links }]
      : [];
  });

  const targets =
    !isReady || networkStatus === "offline"
      ? []
      : planPeerLinkAutoConnect({
          hosts: summaryHosts,
          entries,
          states,
          removedEnvironmentIds,
          now: DateTime.makeUnsafe(nowMinute),
        });

  const requestPairing = useAtomCommand(peerLinkEnvironment.pairClient, QUIET_COMMAND);
  const reaches = useAtomCommand(reachesEnvironment, QUIET_COMMAND);
  const pair = useAtomCommand(connectPairing, QUIET_COMMAND);

  const controllerRef = useRef<PeerLinkAutoConnectController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops pending auto-connect steps when the setting disables or the shell unmounts
  useEffect(() => {
    const controller = createPeerLinkAutoConnectController();
    controllerRef.current = controller;
    return () => {
      controller.stop();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, []);

  const syncTargets = useEffectEvent(
    (
      currentNetworkStatus: typeof networkStatus,
      currentStates: ReadonlyMap<EnvironmentId, SupervisorConnectionState>,
      currentTargets: ReadonlyArray<PeerLinkAutoConnectTarget>,
    ) => {
      controllerRef.current?.sync({
        networkStatus: currentNetworkStatus,
        states: currentStates,
        targets: currentTargets,
        reaches: async ({ host, environmentId }) => {
          const result = await reaches({ host, environmentId });
          return result._tag === "Success" && result.value;
        },
        requestPairing: async ({ viaEnvironmentId, environmentId }) => {
          const result = await requestPairing({
            environmentId: viaEnvironmentId,
            input: { environmentId },
          });
          return result._tag === "Success" ? result.value : null;
        },
        pair: async ({ host, pairingCode, environmentId, mode }) => {
          const result = await pair({
            host,
            pairingCode,
            expectedEnvironmentId: environmentId,
            peerLinkMode: mode,
          });
          return result._tag === "Success";
        },
      });
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dispatches auto-pair and credential-repair runs to remote hosts when linked targets appear
  useEffect(() => {
    syncTargets(networkStatus, states, targets);
  }, [networkStatus, states, targets]);

  return null;
}
