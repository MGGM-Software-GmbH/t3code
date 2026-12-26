import { oauthCallbackUrl } from "@t3tools/shared/oauthCallback";
import {
  MCP_BROWSER_CHANNEL_PREFIX,
  mcpBrowserCallbackUri,
} from "@t3tools/shared/providerAuthReturnUrl";
import { T, useGT } from "gt-react";
import { CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { isElectron } from "../../env";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { ensureLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";

/** A step's outcome: the page to approve on (null: already signed in), or why it failed. */
export type McpSignInStep<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string };

type SignIn =
  | { readonly phase: "starting" }
  | { readonly phase: "ready" | "finishing"; readonly url: string }
  | { readonly phase: "failed"; readonly url: string | null; readonly message: string };

/**
 * The local web app receives the return in the original tab. Other clients and provider-owned
 * sign-ins can still paste a redirect that lands on localhost on another machine.
 */
export function useMcpSignInDialog(
  options: {
    readonly server: string;
    readonly start: (browser: { browserOrigin?: string }) => Promise<McpSignInStep<string | null>>;
    readonly complete: (callbackUrl: string) => Promise<McpSignInStep<unknown>>;
  } | null,
) {
  const gt = useGT();
  const formId = useId();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [signIn, setSignIn] = useState<SignIn | null>(null);
  const [callbackUrl, setCallbackUrl] = useState("");
  // Counts attempts, so a result that lands after a close or a restart changes nothing.
  const attempt = useRef(0);
  // A second thread may report the same failure while the browser is open.
  const [active, setActive] = useState<typeof options>(null);
  const receiver = useRef<BroadcastChannel | null>(null);
  const [automatic, setAutomatic] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release the browser channel if its server or chat notification unmounts.
  useEffect(
    () => () => {
      attempt.current += 1;
      receiver.current?.close();
    },
    [],
  );

  const close = () => {
    attempt.current += 1;
    receiver.current?.close();
    receiver.current = null;
    setSignIn(null);
    setActive(null);
  };
  const done = (server: string) => {
    close();
    toastManager.add({ type: "success", title: gt`Signed in to ${{ server }}` });
  };
  const finish = async (url: string, callback: string, retryUrl: string | null = url) => {
    const flow = active ?? options;
    if (!flow || !callback) return;
    const current = attempt.current;
    setSignIn({ phase: "finishing", url });
    const result = await flow.complete(callback);
    if (current !== attempt.current) return;
    if (!result.ok) {
      setSignIn({ phase: "failed", url: retryUrl, message: result.message });
    } else {
      done(flow.server);
    }
  };
  const begin = async () => {
    const flow = active ?? options;
    if (!flow) return;
    const current = ++attempt.current;
    setActive(flow);
    receiver.current?.close();
    receiver.current = null;
    setAutomatic(false);
    setSignIn({ phase: "starting" });
    setCallbackUrl("");
    const browserOrigin = window.location.origin;
    const redirectUri =
      !isElectron && typeof BroadcastChannel === "function"
        ? mcpBrowserCallbackUri(browserOrigin)
        : undefined;
    const result = await flow.start(redirectUri ? { browserOrigin } : {});
    if (current !== attempt.current) return;
    if (!result.ok) {
      setSignIn({ phase: "failed", url: null, message: result.message });
    } else if (result.value === null) {
      done(flow.server);
    } else {
      const approval = URL.parse(result.value);
      const state = approval?.searchParams.get("state");
      if (redirectUri && state && approval?.searchParams.get("redirect_uri") === redirectUri) {
        const channel = new BroadcastChannel(MCP_BROWSER_CHANNEL_PREFIX + state);
        receiver.current = channel;
        channel.onmessage = ({ data }: MessageEvent<unknown>) => {
          if (current !== attempt.current || typeof data !== "string") return;
          try {
            oauthCallbackUrl(data, redirectUri, state);
          } catch {
            return;
          }
          channel.onmessage = null;
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is scoped to the origin
          channel.postMessage("received");
          channel.close();
          void finish(approval.href, data, null);
        };
        setAutomatic(true);
      }
      setSignIn({ phase: "ready", url: result.value });
    }
  };
  const url = signIn !== null && signIn.phase !== "starting" ? signIn.url : null;

  const dialog = active && (
    <Dialog
      open={signIn !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{gt`Sign in to ${{ server: active.server }}`}</DialogTitle>
          <DialogDescription>
            {automatic || url === null ? (
              <T>Approve access in your browser and return to T3 Code.</T>
            ) : (
              <T>
                Approve access in your browser. It then opens a page that may not load: copy that
                page's address and paste it here.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {signIn?.phase === "starting" ? (
            <p className="text-sm text-muted-foreground">
              <T>Starting the sign-in…</T>
            </p>
          ) : null}
          {url !== null ? (
            <form
              id={formId}
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (!automatic) void finish(url, callbackUrl.trim());
              }}
            >
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={signIn?.phase === "finishing"}
                  variant="outline"
                  size="sm"
                  onClick={() => void ensureLocalApi().shell.openExternal(url)}
                >
                  <ExternalLinkIcon aria-hidden />
                  <T>Open sign-in page</T>
                </Button>
                {!automatic && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => copyToClipboard(url)}
                  >
                    {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                    <T>Copy link</T>
                  </Button>
                )}
              </div>
              {!automatic && (
                <label className="grid gap-1.5 text-sm">
                  <T>Address of the page your browser opened</T>
                  <Input
                    // Browsers can hide `http://`, which the environment adds back.
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    value={callbackUrl}
                    maxLength={16_384}
                    disabled={signIn?.phase === "finishing"}
                    onChange={(event) => setCallbackUrl(event.target.value)}
                  />
                </label>
              )}
            </form>
          ) : null}
          {signIn?.phase === "failed" ? (
            <p role="alert" className="mt-3 text-sm text-destructive-foreground">
              {signIn.message}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={close}>
            <T>Cancel</T>
          </Button>
          {url === null && signIn?.phase === "failed" ? (
            <Button onClick={() => void begin()}>
              <T>Try again</T>
            </Button>
          ) : !automatic && url !== null ? (
            <Button
              type="submit"
              form={formId}
              disabled={signIn?.phase === "finishing" || callbackUrl.trim().length === 0}
            >
              <T>Finish sign-in</T>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );

  return { begin, dialog };
}
