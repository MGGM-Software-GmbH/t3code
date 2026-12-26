// oxlint-disable effecttsgo/node-builtin-import -- the fake OAuth server is a plain node:http server the client reaches over a real socket
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";

interface TokenRequest {
  readonly grant: string;
  readonly basic: boolean;
  readonly secretInBody: boolean;
}

/**
 * An OAuth MCP server that registers clients itself; its first token expires in a minute.
 * Options point its resource at another authorization server or change what its metadata says.
 */
const oauthServer = (
  options: {
    readonly tokenEndpointBase?: string;
    readonly authorizationServer?: string;
    readonly issuer?: string;
    readonly basicOnly?: boolean;
    readonly tokenError?: string;
    readonly initialExpiresIn?: number;
    readonly refreshExpiresIn?: number;
    /** Where the metadata lives: the usual well-knowns, only under an issuer's path (OpenID
     * Connect), or only in the challenge to an unauthenticated request. */
    readonly discovery?: "standard" | "oidc-appended" | "challenge";
    /** Metadata past the size T3 reads. */
    readonly oversizedMetadata?: boolean;
  } = {},
) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{
          readonly base: string;
          readonly url: string;
          readonly grants: Array<string>;
          readonly tokenRequests: Array<TokenRequest>;
          readonly refreshTokensSeen: Array<string>;
          /** What the next refresh answers; a normal grant when unset. */
          refresh: { readonly status: number; readonly body: unknown } | undefined;
          /** A refresh with a set answer says it arrived, and sends it once released. */
          held: { readonly arrived: () => void; readonly release: Promise<void> } | undefined;
          readonly waitForRefreshCount: (count: number) => Promise<void>;
          readonly close: () => void;
        }>((resolve) => {
          const discovery = options.discovery ?? "standard";
          const grants: Array<string> = [];
          const tokenRequests: Array<TokenRequest> = [];
          const refreshTokensSeen: Array<string> = [];
          const waiters: Array<{ readonly count: number; readonly done: () => void }> = [];
          const notifyRefresh = () => {
            for (let index = waiters.length - 1; index >= 0; index -= 1) {
              const waiter = waiters[index]!;
              if (refreshTokensSeen.length >= waiter.count) {
                waiters.splice(index, 1);
                waiter.done();
              }
            }
          };
          const server = NodeHttp.createServer((request, response) => {
            let body = "";
            request.on("data", (chunk) => (body += chunk));
            request.on("end", () => {
              const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
              const json = (status: number, value: unknown) => {
                response.writeHead(status, { "content-type": "application/json" });
                response.end(JSON.stringify(value));
              };
              const path = (request.url ?? "").split("?")[0] ?? "";
              const issuer =
                options.issuer ?? (discovery === "oidc-appended" ? `${base}/tenant` : base);
              const resourceDocument = {
                resource: `${base}/mcp`,
                authorization_servers: [options.authorizationServer ?? issuer],
              };
              if (path.startsWith("/.well-known/oauth-protected-resource")) {
                return discovery === "challenge" ? json(404, {}) : json(200, resourceDocument);
              }
              if (discovery === "challenge" && path === "/prm") return json(200, resourceDocument);
              if (discovery === "challenge" && path === "/mcp" && request.method === "GET") {
                response.writeHead(401, {
                  "www-authenticate": `Bearer resource_metadata="${base}/prm"`,
                });
                return response.end();
              }
              const metadataPath =
                discovery === "oidc-appended"
                  ? "/tenant/.well-known/openid-configuration"
                  : "/.well-known/oauth-authorization-server";
              if (path === metadataPath) {
                if (options.oversizedMetadata) {
                  response.writeHead(200, { "content-type": "application/json" });
                  return response.end(JSON.stringify({ issuer, padding: "x".repeat(1024 * 1024) }));
                }
                return json(200, {
                  issuer,
                  authorization_endpoint: `${base}/authorize`,
                  token_endpoint: `${options.tokenEndpointBase ?? base}/token`,
                  registration_endpoint: `${options.tokenEndpointBase ?? base}/register`,
                  ...(options.basicOnly
                    ? { token_endpoint_auth_methods_supported: ["client_secret_basic"] }
                    : {}),
                });
              }
              if (path === "/register") return json(201, { client_id: "registered" });
              if (path === "/token") {
                const form = new URLSearchParams(body);
                grants.push(form.get("grant_type") ?? "");
                tokenRequests.push({
                  grant: form.get("grant_type") ?? "",
                  basic: (request.headers.authorization ?? "").startsWith("Basic "),
                  secretInBody: form.has("client_secret"),
                });
                if (options.tokenError !== undefined) {
                  return json(400, { error: options.tokenError });
                }
                if (form.get("grant_type") === "refresh_token") {
                  refreshTokensSeen.push(form.get("refresh_token") ?? "");
                  const refresh = mock.refresh;
                  if (refresh !== undefined) {
                    const answer = () => {
                      json(refresh.status, refresh.body);
                      notifyRefresh();
                    };
                    if (mock.held === undefined) {
                      answer();
                      return;
                    }
                    mock.held.arrived();
                    void mock.held.release.then(answer);
                    return;
                  }
                  const count = refreshTokensSeen.length;
                  json(200, {
                    access_token: count === 1 ? "second" : `refreshed-${count}`,
                    expires_in: options.refreshExpiresIn ?? 3600,
                    refresh_token: `r-${count}`,
                  });
                  notifyRefresh();
                  return;
                }
                return json(200, {
                  access_token: "first",
                  expires_in: options.initialExpiresIn ?? 60,
                  refresh_token: "r",
                });
              }
              return json(404, {});
            });
          });
          const mock = {
            base: "",
            url: "",
            grants,
            tokenRequests,
            refreshTokensSeen,
            refresh: undefined as { readonly status: number; readonly body: unknown } | undefined,
            held: undefined as
              | { readonly arrived: () => void; readonly release: Promise<void> }
              | undefined,
            waitForRefreshCount: (count: number) =>
              refreshTokensSeen.length >= count
                ? Promise.resolve()
                : new Promise<void>((done) => waiters.push({ count, done })),
            close: () => server.close(),
          };
          server.listen(0, "127.0.0.1", () => {
            mock.base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
            mock.url = `${mock.base}/mcp`;
            resolve(mock);
          });
        }),
    ),
    (server) => Effect.sync(server.close),
  );

/** Approves at the mock and returns the address the browser would land on. */
const approve = (authorizationUrl: string) => {
  const approved = new URL(authorizationUrl);
  const callback = new URL(approved.searchParams.get("redirect_uri")!);
  callback.searchParams.set("code", "c");
  callback.searchParams.set("state", approved.searchParams.get("state")!);
  return callback;
};

const layer = McpClientOAuth.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-oauth-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
);

it.effect("schedules a short-lived grant rotated by a cancelled long-lived refresh", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer({ initialExpiresIn: 12 * 3600 });
    const server: ResolvedMcpServer = {
      name: "rotation",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const oauth = yield* signedIn(server);
    const arrived = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    mock.refresh = {
      status: 200,
      body: { access_token: "second", refresh_token: "rotated", expires_in: 3600 },
    };
    mock.held = { arrived: arrived.resolve, release: release.promise };
    const caller = yield* oauth.accessToken(server, "first").pipe(Effect.forkChild);
    yield* Effect.promise(() => arrived.promise);
    const cancelled = yield* Fiber.interrupt(caller).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    mock.held = undefined;
    mock.refresh = undefined;
    release.resolve();
    yield* Fiber.join(cancelled);

    // No foreground call may repair a missing timer between rotation and the next refresh.
    yield* TestClock.adjust("0 millis");
    const clock = yield* TestClock.testClockWith((testClock) =>
      Effect.sync(() => testClock.stateUnsafe()),
    );
    assert.include(
      clock.sleeps.map(([at]) => at - clock.timestamp),
      55 * 60_000,
    );
    yield* TestClock.adjust("55 minutes");
    yield* Effect.promise(() => mock.waitForRefreshCount(2));
    assert.deepStrictEqual(mock.refreshTokensSeen, ["r", "rotated"]);
    yield* oauth.signOut(server);
    yield* TestClock.adjust("12 hours");
    assert.deepStrictEqual(mock.refreshTokensSeen, ["r", "rotated"]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("signs a server in, hands sessions its token and refreshes it before it expires", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer();
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server: ResolvedMcpServer = {
      name: "logs",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    assert.strictEqual(yield* oauth.status(server), "signedOut");

    const origin = "http://localhost:3773";
    const { authorizationUrl } = yield* oauth.start(server, origin);
    const approved = new URL(authorizationUrl);
    assert.strictEqual(approved.searchParams.get("client_id"), "registered");
    const callback = new URL(approved.searchParams.get("redirect_uri")!);
    assert.strictEqual(callback.href, `${origin}/oauth/mcp-client/callback`);
    callback.searchParams.set("code", "c");
    callback.searchParams.set("state", approved.searchParams.get("state")!);
    // A return from another sign-in, or another page with this state, is refused.
    const stale = new URL(callback);
    stale.searchParams.set("state", "expired");
    const staleError = yield* Effect.flip(oauth.complete(server, stale.href));
    assert.include(staleError.detail, "isn't from this sign-in");
    const elsewhere = new URL(callback);
    elsewhere.pathname = "/elsewhere";
    const misrouted = yield* Effect.flip(oauth.complete(server, elsewhere.toString()));
    assert.include(misrouted.detail, "isn't from this sign-in");
    yield* oauth.complete(server, callback.toString());
    assert.strictEqual(yield* oauth.status(server), "signedIn");

    // The first token is inside the refresh margin, so reading it refreshes it once.
    assert.strictEqual(yield* oauth.accessToken(server), "second");
    assert.strictEqual(yield* oauth.accessToken(server), "second");
    assert.deepStrictEqual(mock.grants, ["authorization_code", "refresh_token"]);
    // A moved server needs its own sign-in: the token is bound to the URL it was granted for.
    const moved: ResolvedMcpServer = {
      ...server,
      transport: { type: "http", url: `${mock.url}/elsewhere`, headers: [] },
    };
    assert.isUndefined(yield* oauth.accessToken(moved));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "only registers browser returns on loopback and keeps a pre-registered client's redirect path",
  () =>
    Effect.gen(function* () {
      const mock = yield* oauthServer();
      const oauth = yield* McpClientOAuth.McpClientOAuth;
      const server: ResolvedMcpServer = {
        name: "local",
        transport: { type: "http", url: mock.url, headers: [] },
      };
      const refused = yield* Effect.flip(oauth.start(server, "https://example.com"));
      assert.include(refused.detail, "local T3 Code URL");
      const registered: ResolvedMcpServer = {
        ...server,
        transport: { type: "http", url: mock.url, headers: [], oauth: { clientId: "existing" } },
      };
      const approval = new URL(
        (yield* oauth.start(registered, "http://localhost:3773")).authorizationUrl,
      );
      const redirect = new URL(approval.searchParams.get("redirect_uri")!);
      assert.strictEqual(redirect.hostname, "127.0.0.1");
      assert.strictEqual(redirect.pathname, "/callback");
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("refuses a sign-in whose token endpoint is plain HTTP off this machine", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer({ tokenEndpointBase: "http://attacker.example" });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server: ResolvedMcpServer = {
      name: "leaky",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const error = yield* Effect.flip(oauth.start(server));
    assert.include(error.detail, "doesn't offer an OAuth sign-in");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("sends a configured client secret only to the sign-in server settings trust", () =>
  Effect.gen(function* () {
    const elsewhere = yield* oauthServer();
    const mock = yield* oauthServer({ authorizationServer: elsewhere.base });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const confidential = (issuer?: string): ResolvedMcpServer => ({
      name: "mail",
      transport: {
        type: "http",
        url: mock.url,
        headers: [],
        oauth: {
          clientId: "mine",
          clientSecret: { value: "client-secret", sensitive: true },
          ...(issuer === undefined ? {} : { issuer }),
        },
      },
    });
    // The resource names a sign-in server on another origin, which settings never pinned.
    const refused = yield* Effect.flip(oauth.start(confidential()));
    assert.include(refused.detail, "to a server it doesn't trust");
    assert.include(
      (yield* Effect.flip(oauth.start(confidential("https://accounts.example")))).detail,
      "to a server it doesn't trust",
    );

    // Pinned, it signs in there; repinning retires the grant before its secret goes anywhere.
    const pinned = confidential(elsewhere.base);
    yield* oauth.complete(
      pinned,
      approve((yield* oauth.start(pinned)).authorizationUrl).toString(),
    );
    assert.deepStrictEqual(elsewhere.grants, ["authorization_code"]);
    assert.isUndefined(yield* oauth.accessToken(confidential("https://accounts.example")));
    assert.isUndefined(yield* oauth.accessToken(confidential()));
    assert.deepStrictEqual(elsewhere.grants, ["authorization_code"]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("ignores metadata that names another issuer", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer({ issuer: "https://issuer.example" });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server: ResolvedMcpServer = {
      name: "spoofed",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    assert.strictEqual(yield* oauth.status(server), "noSignIn");
    assert.deepStrictEqual(mock.grants, []);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("refreshes a Basic-only client with Basic, and a new client ID needs a new sign-in", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer({ basicOnly: true });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server = (clientId: string): ResolvedMcpServer => ({
      name: "basic",
      transport: {
        type: "http",
        url: mock.url,
        headers: [],
        oauth: { clientId, clientSecret: { value: "client-secret", sensitive: true } },
      },
    });
    const current = server("mine");
    yield* oauth.complete(
      current,
      approve((yield* oauth.start(current)).authorizationUrl).toString(),
    );
    assert.strictEqual(yield* oauth.accessToken(current), "second");
    assert.deepStrictEqual(mock.tokenRequests, [
      { grant: "authorization_code", basic: true, secretInBody: false },
      { grant: "refresh_token", basic: true, secretInBody: false },
    ]);
    assert.isUndefined(yield* oauth.accessToken(server("someone-else")));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("shows only standard OAuth error codes from a token endpoint", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer({ tokenError: "see https://upstream.example/?token=abc" });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server: ResolvedMcpServer = {
      name: "noisy",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const callback = approve((yield* oauth.start(server)).authorizationUrl);
    const error = yield* Effect.flip(oauth.complete(server, callback.toString()));
    assert.notInclude(error.detail, "upstream.example");
    assert.include(error.detail, "didn't accept the sign-in");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("refuses a token endpoint off the trusted issuer's origin unless settings pin it", () =>
  Effect.gen(function* () {
    const elsewhere = yield* oauthServer();
    const mock = yield* oauthServer({ tokenEndpointBase: elsewhere.base });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server = (tokenEndpoint?: string): ResolvedMcpServer => ({
      name: "split",
      transport: {
        type: "http",
        url: mock.url,
        headers: [],
        oauth: {
          clientId: "mine",
          clientSecret: { value: "client-secret", sensitive: true },
          ...(tokenEndpoint === undefined ? {} : { tokenEndpoint }),
        },
      },
    });
    // The issuer is the server's own, but its metadata sends the token exchange elsewhere.
    const refused = yield* Effect.flip(oauth.start(server()));
    assert.isTrue(refused.untrusted);
    const pinned = server(`${elsewhere.base}/token`);
    yield* oauth.complete(
      pinned,
      approve((yield* oauth.start(pinned)).authorizationUrl).toString(),
    );
    assert.deepStrictEqual(elsewhere.grants, ["authorization_code"]);
    // A pin matches only that exact address.
    const slashed = server(`${elsewhere.base}/token/`);
    assert.isTrue((yield* Effect.flip(oauth.start(slashed))).untrusted);
    // Unpinned again, the grant is retired before a refresh could send the secret there.
    assert.isUndefined(yield* oauth.accessToken(server()));
    assert.deepStrictEqual(elsewhere.grants, ["authorization_code"]);
    assert.deepStrictEqual(mock.grants, []);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("signs a registered client in where the issuer's metadata puts its endpoints", () =>
  Effect.gen(function* () {
    // As PlanetScale does: registration and tokens on another host than the issuer.
    const elsewhere = yield* oauthServer();
    const mock = yield* oauthServer({ tokenEndpointBase: elsewhere.base });
    const server: ResolvedMcpServer = {
      name: "split",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const oauth = yield* signedIn(server);
    // The first token is near expiry, so it's refreshed, also at the issuer's token endpoint.
    assert.strictEqual(yield* oauth.accessToken(server), "second");
    assert.deepStrictEqual(elsewhere.grants, ["authorization_code", "refresh_token"]);
    assert.deepStrictEqual(mock.grants, []);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

const signedIn = Effect.fn("signedIn")(function* (server: ResolvedMcpServer) {
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  yield* oauth.complete(server, approve((yield* oauth.start(server)).authorizationUrl).toString());
  return oauth;
});

it.effect("keeps a grant through a token-endpoint outage, and forgets one the issuer refuses", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer();
    const server: ResolvedMcpServer = {
      name: "flaky",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const oauth = yield* signedIn(server);

    // The upstream refused "first" and the token endpoint is down: no token now, grant kept.
    mock.refresh = { status: 503, body: {} };
    assert.isUndefined(yield* oauth.accessToken(server, "first"));
    assert.isTrue(yield* oauth.holdsToken(server));

    // Back up, and answering without `expires_in`: the new token carries no old expiry.
    mock.refresh = { status: 200, body: { access_token: "third" } };
    assert.strictEqual(yield* oauth.accessToken(server, "first"), "third");
    assert.strictEqual(yield* oauth.accessToken(server), "third");

    // A refused client is a settings problem: the grant stays for when it's fixed.
    mock.refresh = { status: 401, body: { error: "invalid_client" } };
    assert.isUndefined(yield* oauth.accessToken(server, "third"));
    assert.isTrue(yield* oauth.holdsToken(server));

    // The issuer says the grant is gone for good: it is forgotten.
    mock.refresh = { status: 400, body: { error: "invalid_grant" } };
    assert.isUndefined(yield* oauth.accessToken(server, "third"));
    assert.isFalse(yield* oauth.holdsToken(server));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("keeps a rotated grant when the request that started its refresh is cancelled", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer();
    const server: ResolvedMcpServer = {
      name: "rotating",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    const oauth = yield* signedIn(server);

    // The issuer retires "r" as it answers, and the caller stops before that answer lands.
    const arrived = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    mock.refresh = {
      status: 200,
      body: { access_token: "second", refresh_token: "r2", expires_in: 3600 },
    };
    mock.held = { arrived: arrived.resolve, release: release.promise };
    const request = yield* oauth.accessToken(server).pipe(Effect.forkChild);
    yield* Effect.promise(() => arrived.promise);
    const waiting = yield* oauth.accessToken(server).pipe(Effect.forkChild);
    const cancelling = yield* Fiber.interrupt(request).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    mock.held = undefined;
    mock.refresh = { status: 400, body: { error: "invalid_grant" } };
    release.resolve();
    yield* Fiber.join(cancelling);

    // The refresh finished and saved: a caller waiting behind it never presents "r" again.
    assert.strictEqual(yield* Fiber.join(waiting), "second");
    assert.strictEqual(yield* oauth.accessToken(server), "second");
    assert.deepStrictEqual(mock.grants, ["authorization_code", "refresh_token"]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("refreshes an idle sign-in ahead of its expiry", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer();
    const server: ResolvedMcpServer = {
      name: "idle",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    /** Resolves once the next refresh reaches the token endpoint, with no caller asking. */
    const nextRefresh = (accessToken: string) => {
      const arrived = Promise.withResolvers<void>();
      mock.refresh = { status: 200, body: { access_token: accessToken, expires_in: 3600 } };
      mock.held = { arrived: arrived.resolve, release: Promise.resolve() };
      return Effect.promise(() => arrived.promise);
    };
    const oauth = yield* signedIn(server);

    // The first token is already inside the margin: refreshed after the minimum wait.
    const second = nextRefresh("second");
    yield* TestClock.adjust("1 minute");
    yield* second;
    assert.strictEqual(yield* oauth.accessToken(server), "second");

    // Its replacement lasts an hour, so the next refresh comes five minutes before it ends.
    const third = nextRefresh("third");
    yield* TestClock.adjust("55 minutes");
    yield* third;
    assert.strictEqual(yield* oauth.accessToken(server), "third");
    assert.deepStrictEqual(mock.grants, ["authorization_code", "refresh_token", "refresh_token"]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("keeps one grant per server address, even when two share a name", () =>
  Effect.gen(function* () {
    const first = yield* oauthServer();
    const second = yield* oauthServer();
    const named = (url: string): ResolvedMcpServer => ({
      name: "notes",
      transport: { type: "http", url, headers: [] },
    });
    const oauth = yield* signedIn(named(first.url));
    yield* signedIn(named(second.url));
    assert.isTrue(yield* oauth.holdsToken(named(first.url)));
    assert.isTrue(yield* oauth.holdsToken(named(second.url)));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("finds metadata under an issuer's path and in a sign-in challenge", () =>
  Effect.gen(function* () {
    for (const discovery of ["oidc-appended", "challenge"] as const) {
      const mock = yield* oauthServer({ discovery });
      const oauth = yield* McpClientOAuth.McpClientOAuth;
      const server: ResolvedMcpServer = {
        name: `found-${discovery}`,
        transport: { type: "http", url: mock.url, headers: [] },
      };
      assert.strictEqual(yield* oauth.status(server), "signedOut", discovery);
    }
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "distinguishes an untrusted MCP certificate from a failed connection and an HTTP 405",
  () =>
    Effect.gen(function* () {
      const oauth = yield* McpClientOAuth.McpClientOAuth;
      const server: ResolvedMcpServer = {
        name: "private",
        transport: {
          type: "http",
          url: "https://private.example/mcp",
          headers: [{ name: "Authorization", value: "secret", sensitive: true }],
        },
      };
      const check = (code?: string) =>
        oauth.status(server).pipe(
          Effect.provideService(FetchHttpClient.Fetch, async (_, init) => {
            if (init?.method === "HEAD" && code !== undefined) {
              throw new TypeError("fetch failed", {
                cause: Object.assign(new Error("private details"), { code }),
              });
            }
            return new Response(null, { status: 405 });
          }),
        );
      assert.strictEqual(yield* check("UNABLE_TO_GET_ISSUER_CERT_LOCALLY"), "untrustedCertificate");
      assert.strictEqual(yield* check("ECONNREFUSED"), "unreachable");
      assert.strictEqual(yield* check(), "noSignIn");
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("reads no metadata past its size limit", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer({ oversizedMetadata: true });
    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const server: ResolvedMcpServer = {
      name: "huge",
      transport: { type: "http", url: mock.url, headers: [] },
    };
    assert.strictEqual(yield* oauth.status(server), "noSignIn");
    // Nothing listening is told apart from a server without a sign-in.
    mock.close();
    assert.strictEqual(yield* oauth.status(server), "unreachable");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("authenticates a confidential client with Basic when the server lists no method", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer();
    const server: ResolvedMcpServer = {
      name: "default-basic",
      transport: {
        type: "http",
        url: mock.url,
        headers: [],
        oauth: { clientId: "mine", clientSecret: { value: "client-secret", sensitive: true } },
      },
    };
    yield* signedIn(server);
    assert.deepStrictEqual(mock.tokenRequests, [
      { grant: "authorization_code", basic: true, secretInBody: false },
    ]);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

// Once the mock receives the refresh POST, the background fiber already holds `refreshLock`.
// Querying `status` waits behind that lock until persistence and rescheduling finish, without
// recording foreground `accessToken` activity.
const awaitBackgroundRefresh = (
  oauth: McpClientOAuth.McpClientOAuth["Service"],
  server: ResolvedMcpServer,
  waitForRequest: () => Promise<void>,
) => Effect.promise(waitForRequest).pipe(Effect.andThen(oauth.status(server)), Effect.asVoid);

it.effect(
  "refreshes long-lived tokens proactively 1 hour before expiry with retries on transient outages",
  () =>
    Effect.gen(function* () {
      const mock = yield* oauthServer({
        initialExpiresIn: 12 * 3600,
        refreshExpiresIn: 12 * 3600,
      });
      const server: ResolvedMcpServer = {
        name: "fogbugz",
        transport: { type: "http", url: mock.url, headers: [] },
      };
      const oauth = yield* signedIn(server);

      // Well outside the 1-hour proactive window: stays on the first token without refreshing.
      yield* TestClock.adjust("10 hours");
      assert.strictEqual(yield* oauth.accessToken(server), "first");
      assert.deepStrictEqual(mock.refreshTokensSeen, []);

      // Entering the final hour while the token endpoint is down triggers attempt 1 and keeps "first".
      mock.refresh = { status: 503, body: { error: "temporarily_unavailable" } };
      yield* TestClock.adjust("1 hour");
      yield* awaitBackgroundRefresh(oauth, server, () => mock.waitForRefreshCount(1));
      assert.strictEqual(mock.refreshTokensSeen.length, 1);
      assert.strictEqual(yield* oauth.accessToken(server), "first");
      // Foreground read inside the 15-second retry cooldown does not hammer the failing endpoint.
      assert.strictEqual(mock.refreshTokensSeen.length, 1);
      assert.isTrue(yield* oauth.holdsToken(server));

      // Backoff retry at +15 seconds still sees 503, schedules +30 seconds, keeps valid token.
      yield* TestClock.adjust("15 seconds");
      yield* awaitBackgroundRefresh(oauth, server, () => mock.waitForRefreshCount(2));
      assert.strictEqual(mock.refreshTokensSeen.length, 2);
      assert.strictEqual(yield* oauth.accessToken(server), "first");

      // Endpoint recovers before the +30-second retry: refreshes silently and rotates refresh token.
      mock.refresh = undefined;
      yield* TestClock.adjust("30 seconds");
      yield* awaitBackgroundRefresh(oauth, server, () => mock.waitForRefreshCount(3));
      assert.strictEqual(yield* oauth.accessToken(server), "refreshed-3");
      assert.deepStrictEqual(mock.refreshTokensSeen, ["r", "r", "r"]);

      // Next proactive refresh uses the rotated refresh token "r-3".
      yield* TestClock.adjust("11 hours");
      yield* awaitBackgroundRefresh(oauth, server, () => mock.waitForRefreshCount(4));
      assert.strictEqual(yield* oauth.accessToken(server), "refreshed-4");
      assert.strictEqual(mock.refreshTokensSeen[3], "r-3");
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect(
  "stops background refreshes when idle past 24 hours and stops retrying on terminal invalid_grant",
  () =>
    Effect.gen(function* () {
      const mock = yield* oauthServer({
        initialExpiresIn: 12 * 3600,
        refreshExpiresIn: 12 * 3600,
      });
      const server: ResolvedMcpServer = {
        name: "fogbugz-idle",
        transport: { type: "http", url: mock.url, headers: [] },
      };
      const oauth = yield* signedIn(server);

      // First proactive refresh at 11h runs (within 24h of sign-in).
      yield* TestClock.adjust("11 hours");
      yield* awaitBackgroundRefresh(oauth, server, () => mock.waitForRefreshCount(1));
      // Second proactive refresh at 22h runs (still within 24h of sign-in).
      yield* TestClock.adjust("11 hours");
      yield* awaitBackgroundRefresh(oauth, server, () => mock.waitForRefreshCount(2));
      // No foreground accessToken calls occurred: at 33h the idle window elapsed, no background refresh.
      yield* TestClock.adjust("12 hours");
      yield* Effect.yieldNow;
      assert.strictEqual(mock.refreshTokensSeen.length, 2);
      // Grant is still kept so the next active request can renew with the server's sliding refresh token.
      assert.isTrue(yield* oauth.holdsToken(server));

      // Terminal invalid_grant inside the final hour stops retrying while letting the valid token finish.
      assert.strictEqual(yield* oauth.accessToken(server), "refreshed-3");
      mock.refresh = { status: 400, body: { error: "invalid_grant" } };
      yield* TestClock.adjust("11 hours");
      yield* awaitBackgroundRefresh(oauth, server, () => mock.waitForRefreshCount(4));
      assert.strictEqual(yield* oauth.accessToken(server), "refreshed-3");
      // Once expired, invalid_grant retires the stored grant.
      yield* TestClock.adjust("2 hours");
      assert.isUndefined(yield* oauth.accessToken(server));
      assert.isFalse(yield* oauth.holdsToken(server));
    }).pipe(Effect.scoped, Effect.provide(layer)),
);
