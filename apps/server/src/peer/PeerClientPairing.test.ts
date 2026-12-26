import { type ServerDirectEndpoint } from "@t3tools/contracts/server";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthRelayConfigureScope,
  AuthStandardClientScopes,
  AuthTerminalOperateScope,
  type AuthEnvironmentScope,
  type AuthMcpClientAccess,
} from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as TestClock from "effect/testing/TestClock";
import * as Toolkit from "effect/ai/Toolkit";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerClientPairing from "./PeerClientPairing.ts";
import * as PeerLinks from "./PeerLinks.ts";
import {
  descriptorOf,
  layerEnvironmentAuth,
  layerLinkingEnvironment,
  linkTo,
  type ServedPeer,
  servePeer,
} from "./PeerLinks.testkit.ts";

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box", {
  linkClientPairing: true,
  linkPairingForLink: true,
});
const NoTools = Toolkit.make();

const serveBox = (
  descriptor: ExecutionEnvironmentDescriptor = box,
  directEndpoints?: ReadonlyArray<ServerDirectEndpoint>,
) =>
  servePeer(
    descriptor,
    McpHttpServer.toolkitRegistration(NoTools, McpToolAccess.toLayer(NoTools, {})),
    Layer.empty,
    directEndpoints,
  );

/** The laptop: its links, its own clients, and what answers a client asking to pair with a link. */
const makeLaptop = Effect.gen(function* () {
  const linking = yield* Layer.build(layerLinkingEnvironment(laptop));
  const authContext = yield* Layer.build(layerEnvironmentAuth("t3-peer-link-here-auth-"));
  const auth = Context.get(authContext, EnvironmentAuth.EnvironmentAuth);
  const pairing = yield* PeerClientPairing.layer.pipe(
    Layer.provide(Layer.succeedContext(linking)),
    Layer.provide(Layer.succeed(EnvironmentAuth.EnvironmentAuth, auth)),
    Layer.provide(FetchHttpClient.layer),
    Layer.build,
  );
  return {
    links: Context.get(linking, PeerLinks.PeerLinks),
    settings: Context.get(linking, ServerSettings.ServerSettingsService),
    pairing: Context.get(pairing, PeerClientPairing.PeerClientPairing),
    /** A client paired with the laptop, such as a phone. */
    client: (scopes: ReadonlyArray<AuthEnvironmentScope>) =>
      auth.issueSession({ scopes, label: "Phone" }),
  };
});

const metadata = { deviceType: "mobile" as const };

/** Asks the box's route directly, as anything holding `bearer` could, and answers its status. */
const askBox = (b: ServedPeer, bearer: string | undefined, headers: Record<string, string> = {}) =>
  HttpClient.execute(
    HttpClientRequest.post(`${b.url}/api/peer-link/client-pairing`).pipe(
      HttpClientRequest.setHeaders({
        ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
        ...headers,
      }),
      HttpClientRequest.setBody(
        HttpBody.text(
          JSON.stringify({ scopes: AuthStandardClientScopes, clientLabel: "Phone" }),
          "application/json",
        ),
      ),
    ),
  ).pipe(
    Effect.map((response) => response.status),
    Effect.provide(FetchHttpClient.layer),
  );

const linkTokenOf = (a: Effect.Success<typeof makeLaptop>) =>
  a.links.resolve(box.environmentId).pipe(Effect.map((resolved) => resolved.token));

it.effect(
  "a full-access link gets a client one pairing, with no more than the client holds here",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveBox();
        const a = yield* makeLaptop;
        yield* linkTo(a.links, b, "full-access");
        // Holds less than a pairing code grants, and one scope no pairing code grants.
        const held = [
          AuthOrchestrationReadScope,
          AuthOrchestrationOperateScope,
          AuthAccessWriteScope,
          AuthRelayConfigureScope,
        ];
        const phone = yield* a.client(held);

        const result = yield* a.pairing.request({ environmentId: box.environmentId }, phone);
        if (result.type !== "credential") return yield* Effect.die(result);
        expect(result).toMatchObject({
          environmentId: box.environmentId,
          label: "Box",
          urls: [b.url],
        });
        // The box's Connections says where the pairing came from, and can revoke it.
        expect(yield* b.auth.listPairingLinks()).toMatchObject([{ label: "Phone · via Laptop" }]);

        const session = yield* b.auth.exchangeBootstrapCredentialForAccessToken(
          result.credential,
          undefined,
          metadata,
        );
        expect(new Set(session.scope.split(" "))).toEqual(
          new Set([
            AuthOrchestrationReadScope,
            AuthOrchestrationOperateScope,
            AuthAccessWriteScope,
          ]),
        );
        expect(session.scope).not.toContain(AuthTerminalOperateScope);
        const again = yield* b.auth
          .exchangeBootstrapCredentialForAccessToken(result.credential, undefined, metadata)
          .pipe(Effect.flip);
        expect(again._tag).toBe("ServerAuthInvalidCredentialError");

        // One the client never redeems is gone within minutes.
        const unused = yield* a.pairing.request({ environmentId: box.environmentId }, phone);
        if (unused.type !== "credential") return yield* Effect.die(unused);
        yield* TestClock.adjust("3 minutes");
        const late = yield* b.auth
          .exchangeBootstrapCredentialForAccessToken(unused.credential, undefined, metadata)
          .pipe(Effect.flip);
        expect(late._tag).toBe("ServerAuthInvalidCredentialError");
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each(["auto"] as const)(
  "a %s link cannot pair a client, even when the linking environment is bypassed",
  (access: AuthMcpClientAccess) =>
    Effect.scoped(
      Effect.gen(function* () {
        const b = yield* serveBox();
        const a = yield* makeLaptop;
        yield* linkTo(a.links, b, access);
        const phone = yield* a.client(AuthStandardClientScopes);

        expect(yield* a.pairing.request({ environmentId: box.environmentId }, phone)).toEqual({
          type: "unsupported",
          reason: "link_access",
          environmentId: box.environmentId,
          label: "Box",
          urls: [b.url],
        });
        expect(yield* Ref.get(b.bearers)).toEqual([]);

        expect(yield* askBox(b, yield* linkTokenOf(a))).toBe(403);
        expect(yield* b.auth.listPairingLinks()).toEqual([]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("only a full-access link's own session reaches the box's pairing route", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveBox();
      const a = yield* makeLaptop;
      yield* linkTo(a.links, b, "full-access");
      const linkToken = yield* linkTokenOf(a);

      // An outside agent approved at full access is not a link.
      const agent = yield* b.auth.issueMcpClientSession({
        label: "Outside agent",
        access: "full-access",
        peerLink: false,
        client: { deviceType: "bot" },
      });
      expect(yield* askBox(b, agent.token)).toBe(403);

      // An agent's thread credential, which a link-started agent holds too, is not a session.
      const registry = yield* McpSessionRegistry.layer.pipe(
        Layer.provide(
          Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(box.environmentId),
            getDescriptor: Effect.succeed(box),
          }),
        ),
        Layer.provide(NodeCrypto.layer),
        Layer.build,
      );
      const thread = yield* Context.get(registry, McpSessionRegistry.McpSessionRegistry).issue({
        threadId: ThreadId.make("thread:box-link-started"),
        providerInstanceId: ProviderInstanceId.make("codex"),
      });
      expect(yield* askBox(b, thread.config.authorizationHeader.slice("Bearer ".length))).toBe(401);

      // The box's own administrator client pairs devices from Connections, not from here.
      const owner = yield* b.auth.issueSession({ scopes: AuthStandardClientScopes });
      expect(yield* askBox(b, owner.token)).toBe(401);
      expect(yield* askBox(b, undefined)).toBe(401);
      // A page in a browser never holds a link's token.
      expect(yield* askBox(b, linkToken, { origin: "https://example.com" })).toBe(403);
      expect(yield* b.auth.listPairingLinks()).toEqual([]);

      expect(yield* askBox(b, linkToken)).toBe(200);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a linked environment from before link pairing is never asked for one", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const b = yield* serveBox(
        descriptorOf("environment-box", "Box", { linkClientPairing: true }),
      );
      const a = yield* makeLaptop;
      yield* linkTo(a.links, b, "full-access");
      const phone = yield* a.client([AuthAccessWriteScope]);

      // It would read the request as a client's and hand back a client pairing.
      expect(
        yield* a.pairing.requestForLink(
          { environmentId: box.environmentId, access: "auto" },
          phone,
        ),
      ).toMatchObject({ type: "unsupported", reason: "version" });
      expect(yield* Ref.get(b.bearers)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

const askBoxEndpoints = (
  b: ServedPeer,
  bearer: string | undefined,
  headers: Record<string, string> = {},
) =>
  HttpClient.execute(
    HttpClientRequest.get(`${b.url}/api/peer-link/client-endpoints`).pipe(
      HttpClientRequest.setHeaders({
        ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
        ...headers,
      }),
    ),
  ).pipe(
    Effect.map((response) => response.status),
    Effect.provide(FetchHttpClient.layer),
  );

it.effect(
  "returns non-loopback client endpoints over full-access peer links and rejects lower or browser callers",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const boxWithEndpoints = descriptorOf("environment-box", "Box", {
          linkClientPairing: true,
          linkClientEndpoints: true,
          linkPairingForLink: true,
        });
        const b = yield* serveBox(boxWithEndpoints, [
          { kind: "lan", httpBaseUrl: "http://192.168.2.199:3773/" },
          { kind: "tailnet", httpBaseUrl: "https://box.tail.ts.net/" },
        ]);
        const a = yield* makeLaptop;
        yield* linkTo(a.links, b, "full-access");
        const linkToken = yield* linkTokenOf(a);
        const phone = yield* a.client(AuthStandardClientScopes);

        // `peerLinks.list` attaches client-reachable direct URLs for full-access links.
        const listed = yield* a.links.list;
        expect(listed).toMatchObject([
          {
            environmentId: boxWithEndpoints.environmentId,
            status: "reachable",
            urls: [b.url],
            clientUrls: ["http://192.168.2.199:3773", "https://box.tail.ts.net"],
          },
        ]);

        // `peerLinks.pairClient` returns the same clientUrls beside the pairing credential.
        const pairing = yield* a.pairing.request(
          { environmentId: boxWithEndpoints.environmentId },
          phone,
        );
        expect(pairing).toMatchObject({
          type: "credential",
          environmentId: boxWithEndpoints.environmentId,
          urls: [b.url],
          clientUrls: ["http://192.168.2.199:3773", "https://box.tail.ts.net"],
        });

        // Only a full-access peer link without a browser Origin header can read client endpoints.
        const agent = yield* b.auth.issueMcpClientSession({
          label: "Outside agent",
          access: "full-access",
          peerLink: false,
          client: { deviceType: "bot" },
        });
        const supervisedLink = yield* b.auth.issueMcpClientSession({
          label: "T3 Code · Supervised",
          access: "auto",
          peerLink: true,
          client: { deviceType: "bot" },
        });
        expect(yield* askBoxEndpoints(b, undefined)).toBe(401);
        expect(yield* askBoxEndpoints(b, agent.token)).toBe(403);
        expect(yield* askBoxEndpoints(b, supervisedLink.token)).toBe(403);
        expect(yield* askBoxEndpoints(b, linkToken, { origin: "http://192.168.2.159:3773" })).toBe(
          403,
        );
        expect(yield* askBoxEndpoints(b, linkToken)).toBe(200);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
