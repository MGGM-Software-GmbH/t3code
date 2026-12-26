import {
  MCP_BROWSER_CALLBACK_PATH,
  MCP_BROWSER_CHANNEL_PREFIX,
} from "@t3tools/shared/providerAuthReturnUrl";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useMcpSignInDialog } from "./McpSignInDialog";

it("completes only the current browser return, once, without a pasted address", async () => {
  const state = "current-browser-sign-in";
  const complete = vi.fn(async () => ({ ok: true as const, value: undefined }));
  function SignIn() {
    const { begin, dialog } = useMcpSignInDialog({
      server: "example",
      start: async ({ browserOrigin }) => {
        const approval = new URL("https://example.test/authorize");
        approval.searchParams.set("redirect_uri", browserOrigin + MCP_BROWSER_CALLBACK_PATH);
        approval.searchParams.set("state", state);
        return { ok: true, value: approval.href };
      },
      complete,
    });
    return (
      <>
        <button onClick={() => void begin()}>Sign in</button>
        {dialog}
      </>
    );
  }
  await using screen = await render(<SignIn />);
  await userEvent.click(screen.getByRole("button", { name: "Sign in", exact: true }));
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();

  const channel = new BroadcastChannel(MCP_BROWSER_CHANNEL_PREFIX + state);
  try {
    const callback = new URL(MCP_BROWSER_CALLBACK_PATH, location.origin);
    callback.searchParams.set("code", "test-code");
    const send = (returnedState: string) => {
      callback.searchParams.set("state", returnedState);
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is origin-scoped.
      channel.postMessage(callback.href);
    };
    send("expired");
    send(state);
    send(state);
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    expect(complete).toHaveBeenCalledExactlyOnceWith(callback.href);
  } finally {
    channel.close();
  }
});
