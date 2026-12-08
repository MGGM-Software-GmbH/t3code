import { isLoopbackHost } from "./preview.ts";

export const MCP_BROWSER_CALLBACK_PATH = "/oauth/mcp-client/callback";
export const MCP_BROWSER_CHANNEL_PREFIX = "t3:mcp-return:";

/** Restrict this callback to the origin of a loopback web app, without credentials, path or query. */
export function mcpBrowserCallbackUri(origin: string): string | undefined {
  const url = URL.parse(origin);
  if (
    !url ||
    url.origin !== origin ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  )
    return undefined;
  return `${origin}${MCP_BROWSER_CALLBACK_PATH}`;
}

export function providerAuthReturnUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    const desktop = ["t3code:", "t3code-dev:"].includes(url.protocol) && url.host === "app";
    const web =
      ["http:", "https:"].includes(url.protocol) &&
      (isLoopbackHost(url.hostname) || url.origin === "https://app.t3.codes");
    if (
      url.username ||
      url.password ||
      (!desktop && !web) ||
      (url.pathname !== "/welcome" &&
        url.pathname !== "/settings" &&
        !url.pathname.startsWith("/settings/"))
    )
      return undefined;
    for (const key of Array.from(url.searchParams.keys())) {
      if (
        url.pathname === "/welcome" ||
        !["machine", "project", "checkout", "environmentId", "instanceId"].includes(key)
      ) {
        url.searchParams.delete(key);
      }
    }
    if (url.pathname !== "/welcome" || !/^#agents:[\w-]+$/u.test(url.hash)) url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}
