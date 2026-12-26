import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PdSecretsLoginInput,
  PdSecretsError,
  PdSecretsRespondInput,
  type PdSecretsStatus,
} from "@t3tools/contracts/pdSecrets";
import { RegistryContext } from "@effect/atom-react";

import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Redacted from "effect/Redacted";
import * as Cause from "effect/Cause";
import { type ButtonHTMLAttributes, type ReactNode } from "react";
import { act, render as renderScreen, type Screen } from "../../../test/render";
type Root = { render: Screen["rerender"]; unmount: Screen["unmount"] };
import { expect, it, vi } from "vite-plus/test";

const actions = vi.hoisted(() => ({
  login: vi.fn(),
  respond: vi.fn(),
  cancel: vi.fn(),
  toast: vi.fn(),
  statuses: new Map<string, string>(),
  failures: new Set<string>(),
  statusCalls: vi.fn(),
}));
vi.mock("../../state/presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  return { environmentPresentations: { presentationsAtom: Atom.make(new Map()) } };
});
vi.mock("../../state/server", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const Cause = await import("effect/Cause");
  const status = Atom.family((id: string) =>
    Atom.make(() => {
      actions.statusCalls(id);
      if (actions.failures.has(id))
        return AsyncResult.failure(Cause.fail(new Error("Unsupported pd-secrets RPC")));
      return AsyncResult.success({
        state: (actions.statuses.get(id) ?? "not-installed") as PdSecretsStatus["state"],
      });
    }),
  );
  const allowed = Atom.family((_id: string) => Atom.make(true));
  return {
    serverEnvironment: {
      pdSecretsStatus: ({ environmentId }: { environmentId: string }) => status(environmentId),
      loginPdSecrets: { run: actions.login, permissionAtom: allowed },
      respondPdSecrets: { run: actions.respond },
      cancelPdSecrets: { run: actions.cancel },
    },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { run: unknown }) => command.run,
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: actions.toast } }));
vi.mock("../ui/sidebar", () => ({
  SidebarMenuItem: ({ children }: { children: ReactNode }) => <li>{children}</li>,
  SidebarMenuButton: ({
    size: _size,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { size: string }) => <button {...props} />,
}));

import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { PdSecretsControl, PdSecretsProvider } from "./PdSecretsControl";

const wsl = EnvironmentId.make("wsl");
const dgx = EnvironmentId.make("dgx");

const presentation = (label: string, supportsPdSecrets = true) => ({
  connection: { phase: "connected" },
  entry: { target: { label } },
  serverConfig: { environment: { capabilities: supportsPdSecrets ? { pdSecrets: true } : {} } },
});

const credential = () => document.querySelector<HTMLInputElement>("#pd-secrets-credential")!;
const enter = async (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      credential(),
      value,
    );
    credential().dispatchEvent(new Event("input", { bubbles: true }));
  });
const submit = async () =>
  act(async () => {
    credential().form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent === label,
  )!;

it.each(["Enter", "click", "submit"] as const)(
  "privately submits password and TOTP with %s and renders progress before starting each request",
  async (method) => {
    await using test = await setup();
    const { setStatus, render } = test;
    setStatus(dgx, "disconnected");
    const captured: string[] = [];
    // Password Depot 19.0.6 reads credentials in document capture listeners,
    // before React's form handler, without checking data-pd-ignore.
    const capture = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== "Enter") return;
      const field = document.querySelector<HTMLInputElement>("#pd-secrets-credential");
      if (field?.value) captured.push(event.type);
    };
    for (const type of ["keydown", "click", "submit"]) {
      document.addEventListener(type, capture, true);
    }
    let finishPassword!: (result: ReturnType<typeof AsyncResult.success>) => void;
    let finishTotp!: (result: ReturnType<typeof AsyncResult.success>) => void;
    actions.login.mockImplementation(({ input }) => {
      expect(Redacted.value(input.password)).toBe("synthetic-password");
      expect(credential()).toBeNull();
      expect(button("Continue in background")).toBeDefined();
      return new Promise((resolve) => {
        finishPassword = resolve;
      });
    });
    actions.respond.mockImplementation(({ input }) => {
      expect(Redacted.value(input.code)).toBe("123456");
      expect(credential()).toBeNull();
      expect(button("Continue in background")).toBeDefined();
      return new Promise((resolve) => {
        finishTotp = resolve;
      });
    });
    const send = () =>
      act(async () => {
        if (method === "Enter") {
          credential().dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
          );
        } else if (method === "click") {
          document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
        } else {
          credential().form!.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          );
        }
      });
    try {
      await render();
      await enter("synthetic-password");
      await send();
      expect(captured).toEqual([]);
      expect(actions.login).toHaveBeenCalledTimes(1);
      await act(async () =>
        finishPassword(AsyncResult.success({ phase: "totp", flowId: "test-flow" })),
      );
      await enter("123456");
      await send();
      expect(captured).toEqual([]);
      expect(actions.respond).toHaveBeenCalledTimes(1);
      await act(async () => {
        setStatus(dgx, "connected");
        finishTotp(AsyncResult.success({ phase: "connected" }));
      });
      expect(actions.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
    } finally {
      for (const type of ["keydown", "click", "submit"]) {
        document.removeEventListener(type, capture, true);
      }
    }
  },
);

it("validates TOTP before starting verification and accepts a corrected code", async () => {
  await using test = await setup();
  const { setStatus, render } = test;
  setStatus(dgx, "disconnected");
  actions.login.mockResolvedValue(AsyncResult.success({ phase: "totp", flowId: "test-flow" }));
  actions.respond.mockImplementation(() => {
    setStatus(dgx, "connected");
    return AsyncResult.success({ phase: "connected" });
  });
  await render();
  await enter("synthetic-password");
  await submit();
  await enter("invalid");
  await act(async () => button("Verify code").click());
  expect(credential().validity.patternMismatch).toBe(true);
  expect(credential().value).toBe("invalid");
  expect(actions.respond).not.toHaveBeenCalled();
  await enter("123456");
  await act(async () => button("Verify code").click());
  expect(actions.respond).toHaveBeenCalledTimes(1);
});

it("preserves composition and leaves unrelated keyboard and form events alone", async () => {
  await using test = await setup();
  const { container, setStatus, render } = test;
  setStatus(dgx, "disconnected");
  await render();
  await enter("synthetic-password");
  const composition = new KeyboardEvent("keydown", {
    key: "Enter",
    isComposing: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => credential().dispatchEvent(composition));
  expect(composition.defaultPrevented).toBe(false);
  expect(actions.login).not.toHaveBeenCalled();
  expect(credential().value).toBe("synthetic-password");
  const unrelatedForm = document.createElement("form");
  const unrelatedInput = document.createElement("input");
  unrelatedForm.append(unrelatedInput);
  container.append(unrelatedForm);
  for (const event of [
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    new Event("submit", { bubbles: true, cancelable: true }),
  ]) {
    (event.type === "submit" ? unrelatedForm : unrelatedInput).dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(actions.login).not.toHaveBeenCalled();
});

it("hides both control and dialog when no connected environment has pd-secrets", async () => {
  await using test = await setup();
  const { container, render } = test;
  await render();
  expect(container.querySelector("button")).toBeNull();
  expect(document.querySelector("#pd-secrets-credential")).toBeNull();
});

it("checks the installed host without sending unsupported RPCs to an older connected host", async () => {
  await using test = await setup();
  const { container, registry, render } = test;
  actions.statuses.set(wsl, "connected");
  actions.failures.add(dgx);
  registry.set(
    environmentPresentations.presentationsAtom as Atom.Writable<unknown>,
    new Map([
      [wsl, presentation("WSL test")],
      [dgx, presentation("DGX test", false)],
    ]),
  );
  await render();
  const control = container.querySelector<HTMLButtonElement>("button")!;
  expect(control.getAttribute("aria-label")).toBe("pd-secrets: connected");
  await act(async () => control.click());
  expect(actions.toast).toHaveBeenCalledWith({ type: "success", title: "pd-secrets is connected" });
  expect(actions.statusCalls).not.toHaveBeenCalledWith(dgx);
});

it("reports a real status error from a host that supports pd-secrets", async () => {
  await using test = await setup();
  const { container, setStatus, render } = test;
  setStatus(wsl, "connected");
  await render();
  actions.failures.add(wsl);
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  expect(actions.toast).toHaveBeenCalledWith({
    type: "error",
    title: "Could not check pd-secrets",
  });
  expect(actions.toast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
});

it("prompts for the installed host even when the sidebar control is unmounted", async () => {
  await using test = await setup();
  const { setStatus, render } = test;
  setStatus(dgx, "disconnected");
  await render(false);
  expect(document.body.textContent).toContain("DGX test");
  expect(credential()).not.toBeNull();
  const cancel = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Cancel",
  )!;
  await act(async () => cancel.click());
  expect(actions.cancel).toHaveBeenCalledWith({ environmentId: dgx, input: {} });
  await expect.poll(credential).toBeNull();
  await act(async () => setStatus(dgx, "connected"));
  await act(async () => setStatus(dgx, "disconnected"));
  expect(credential()).not.toBeNull();
});

it("keeps sign-in unavailable for a session without maintenance permission", async () => {
  await using test = await setup();
  const { container, registry, setStatus, render } = test;
  setStatus(dgx, "disconnected");
  registry.set(
    serverEnvironment.loginPdSecrets.permissionAtom(dgx) as Atom.Writable<unknown>,
    false,
  );
  await render();
  expect(credential()).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  expect(actions.toast).toHaveBeenCalledWith(
    expect.objectContaining({ description: "This session cannot manage environment credentials." }),
  );
  expect(actions.login).not.toHaveBeenCalled();
});

it("submits redacted password and TOTP to the selected environment, then closes on success", async () => {
  await using test = await setup();
  const { setStatus, render } = test;
  setStatus(dgx, "disconnected");
  actions.login.mockImplementation(({ environmentId, input }) => {
    expect(environmentId).toBe(dgx);
    expect(Redacted.value(PdSecretsLoginInput.make(input).password)).toBe("synthetic-password");
    return AsyncResult.success({ phase: "totp", flowId: "test-flow" });
  });
  actions.respond.mockImplementation(({ environmentId, input }) => {
    expect(environmentId).toBe(dgx);
    expect(Redacted.value(PdSecretsRespondInput.make(input).code)).toBe("123456");
    setStatus(dgx, "connected");
    return AsyncResult.success({ phase: "connected" });
  });
  await render();
  await enter("synthetic-password");
  await submit();
  expect(document.body.textContent).toContain("TOTP code");
  expect(credential().value).toBe("");
  expect(credential().type).toBe("text");
  expect(credential().autocomplete).toBe("one-time-code");
  expect(credential().hasAttribute("data-pd-ignore")).toBe(true);
  expect(credential().form!.hasAttribute("data-pd-ignore")).toBe(true);
  await enter("123456");
  await submit();
  await expect.poll(credential).toBeNull();
  expect(actions.toast).toHaveBeenCalledWith({
    type: "success",
    title: "pd-secrets is connected on DGX test",
  });
});

it.each(["password", "totp"] as const)(
  "preserves the unsubmitted %s input across an environment reconnect",
  async (phase) => {
    await using test = await setup();
    const { registry, setStatus, render } = test;
    setStatus(dgx, "disconnected");
    actions.login.mockResolvedValue(AsyncResult.success({ phase: "totp", flowId: "test-flow" }));
    actions.respond.mockImplementation(() => {
      setStatus(dgx, "connected");
      return AsyncResult.success({ phase: "connected" });
    });
    await render();
    if (phase === "totp") {
      await enter("synthetic-password");
      await submit();
    }
    const value = phase === "password" ? "synthetic-password" : "123456";
    await enter(value);
    await act(async () =>
      registry.set(
        environmentPresentations.presentationsAtom as Atom.Writable<unknown>,
        new Map([
          [wsl, presentation("WSL test")],
          [dgx, { ...presentation("DGX test"), connection: { phase: "disconnected" } }],
        ]),
      ),
    );
    expect(credential()?.value).toBe(value);
    expect(credential().disabled).toBe(true);
    expect(document.body.textContent).toContain("Waiting for the environment to reconnect.");
    expect(actions.cancel).not.toHaveBeenCalled();
    await act(async () =>
      registry.set(
        environmentPresentations.presentationsAtom as Atom.Writable<unknown>,
        new Map([
          [wsl, presentation("WSL test")],
          [dgx, presentation("DGX test")],
        ]),
      ),
    );
    expect(credential().value).toBe(value);
    expect(credential().disabled).toBe(false);
    expect(credential().type).toBe(phase === "password" ? "password" : "text");
    expect(actions.cancel).not.toHaveBeenCalled();
    await submit();
    if (phase === "password") {
      expect(actions.login).toHaveBeenCalledTimes(1);
      expect(credential().type).toBe("text");
    } else {
      expect(actions.respond).toHaveBeenCalledWith({
        environmentId: dgx,
        input: { flowId: "test-flow", code: expect.anything() },
      });
      await expect.poll(credential).toBeNull();
    }
  },
);

it("preserves an open credential form when checking the connection again", async () => {
  await using test = await setup();
  const { container, setStatus, render } = test;
  setStatus(dgx, "disconnected");
  await render();
  await enter("synthetic-password");
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  expect(credential().value).toBe("synthetic-password");
  expect(actions.login).not.toHaveBeenCalled();
});

it("reports a script failure as connected setup failure without asking for credentials again", async () => {
  await using test = await setup();
  const { setStatus, render } = test;
  setStatus(dgx, "disconnected");
  let finish!: (result: ReturnType<typeof AsyncResult.failure>) => void;
  actions.login.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await enter("synthetic-password");
  await submit();
  expect(document.body.textContent).toContain("Signing in and completing setup");
  await expect.poll(credential).toBeNull();
  expect(document.querySelector('[role="status"][aria-busy="true"]')).not.toBeNull();
  expect(document.querySelector('[role="status"] svg')).not.toBeNull();
  expect(button("Continue in background")).toBeDefined();
  await act(async () => {
    finish(AsyncResult.failure(Cause.fail(new PdSecretsError({ reason: "post_login_failed" }))));
  });
  expect(document.body.textContent).toContain(
    "pd-secrets is connected, but the post-login script failed",
  );
  expect(actions.toast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
  expect(credential()).toBeNull();
  expect(document.body.textContent).toContain("pd-secrets is connected");
  expect(document.querySelector('button[type="submit"]')).toBeNull();
  expect(actions.toast).not.toHaveBeenCalled();
  expect(document.querySelector('[role="status"][aria-busy="true"]')).toBeNull();
  expect(document.querySelector('[role="status"] svg')).toBeNull();
  await act(async () => button("Close").click());
  await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
  expect(actions.login).toHaveBeenCalledTimes(1);
});

it("keeps a hidden login running and reopens the dialog when TOTP is required", async () => {
  await using test = await setup();
  const { setStatus, render } = test;
  setStatus(dgx, "disconnected");
  let finish!: (result: ReturnType<typeof AsyncResult.success>) => void;
  actions.login.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  expect(credential().hasAttribute("data-pd-ignore")).toBe(true);
  await enter("synthetic-password");
  await submit();
  await act(async () => button("Continue in background").click());
  await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
  expect(actions.cancel).not.toHaveBeenCalled();
  await act(async () => finish(AsyncResult.success({ phase: "totp", flowId: "test-flow" })));
  expect(document.body.textContent).toContain("TOTP code");
  expect(credential().value).toBe("");
  expect(actions.cancel).not.toHaveBeenCalled();
});

it("can reopen a running background verification without starting another request", async () => {
  await using test = await setup();
  const { container, setStatus, render } = test;
  setStatus(dgx, "disconnected");
  actions.login.mockResolvedValue(AsyncResult.success({ phase: "totp", flowId: "test-flow" }));
  let finish!: (result: ReturnType<typeof AsyncResult.success>) => void;
  actions.respond.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await enter("synthetic-password");
  await submit();
  await enter("123456");
  await submit();
  await expect.poll(credential).toBeNull();
  await act(async () => button("Continue in background").click());
  await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
  expect(actions.cancel).not.toHaveBeenCalled();
  const control = container.querySelector<HTMLButtonElement>("button")!;
  expect(control.disabled).toBe(false);
  expect(control.getAttribute("aria-label")).toBe("pd-secrets: signing in");
  await act(async () => control.click());
  expect(document.querySelector('[role="status"][aria-busy="true"]')).not.toBeNull();
  await expect.poll(credential).toBeNull();
  await act(async () => button("Continue in background").click());
  await act(async () => {
    setStatus(dgx, "connected");
    finish(AsyncResult.success({ phase: "connected" }));
  });
  await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
  expect(actions.login).toHaveBeenCalledTimes(1);
  expect(actions.respond).toHaveBeenCalledTimes(1);
  expect(actions.toast).toHaveBeenCalledWith({
    type: "success",
    title: "pd-secrets is connected on DGX test",
  });
});

it.each(["login_failed", "post_login_failed"] as const)(
  "reports a background %s in a toast without reopening the credential form",
  async (reason) => {
    await using test = await setup();
    const { container, setStatus, render } = test;
    setStatus(dgx, "disconnected");
    let finish!: (result: ReturnType<typeof AsyncResult.failure>) => void;
    actions.login.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await render();
    await enter("synthetic-password");
    await submit();
    await act(async () => button("Continue in background").click());
    expect(actions.cancel).not.toHaveBeenCalled();
    await act(async () => finish(AsyncResult.failure(Cause.fail(new PdSecretsError({ reason })))));
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
    await expect.poll(credential).toBeNull();
    expect(actions.toast).toHaveBeenCalledWith({
      type: "error",
      title:
        reason === "post_login_failed"
          ? "pd-secrets setup failed on DGX test"
          : "Could not sign in to pd-secrets on DGX test",
      description: new PdSecretsError({ reason }).message,
    });
    expect(actions.toast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
    actions.login.mockResolvedValue(AsyncResult.success({ phase: "totp", flowId: "retry-flow" }));
    await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
    expect(credential().value).toBe("");
  },
);

it("cancels a pending verification only when Cancel is explicitly selected", async () => {
  await using test = await setup();
  const { setStatus, render } = test;
  setStatus(dgx, "disconnected");
  actions.login.mockResolvedValue(AsyncResult.success({ phase: "totp", flowId: "test-flow" }));
  let finish!: (result: ReturnType<typeof AsyncResult.success>) => void;
  actions.respond.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await enter("synthetic-password");
  await submit();
  await enter("123456");
  await submit();
  await act(async () => button("Cancel").click());
  expect(actions.cancel).toHaveBeenCalledWith({ environmentId: dgx, input: {} });
  await act(async () => finish(AsyncResult.success({ phase: "connected" })));
  await expect.poll(credential).toBeNull();
  expect(actions.toast).not.toHaveBeenCalled();
});

it("continues a pending login when the dialog is closed with its close button", async () => {
  await using test = await setup();
  const { setStatus, render } = test;
  setStatus(dgx, "disconnected");
  let finish!: (result: ReturnType<typeof AsyncResult.success>) => void;
  actions.login.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await enter("synthetic-password");
  await submit();
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click(),
  );
  await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull();
  expect(actions.cancel).not.toHaveBeenCalled();
  await act(async () => {
    setStatus(dgx, "connected");
    finish(AsyncResult.success({ phase: "connected" }));
  });
  expect(actions.toast).toHaveBeenCalledWith({
    type: "success",
    title: "pd-secrets is connected on DGX test",
  });
});

it("reports an environment disconnect during background sign-in and ignores its stale result", async () => {
  await using test = await setup();
  const { registry, setStatus, render } = test;
  setStatus(dgx, "disconnected");
  let finish!: (result: ReturnType<typeof AsyncResult.success>) => void;
  actions.login.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await enter("synthetic-password");
  await submit();
  await act(async () => button("Continue in background").click());
  await act(async () =>
    registry.set(
      environmentPresentations.presentationsAtom as Atom.Writable<unknown>,
      new Map([[wsl, presentation("WSL test")]]),
    ),
  );
  expect(actions.cancel).toHaveBeenCalledWith({ environmentId: dgx, input: {} });
  expect(actions.toast).toHaveBeenCalledWith({
    type: "error",
    title: "pd-secrets sign-in interrupted on DGX test",
    description: "The environment disconnected.",
  });
  await act(async () => finish(AsyncResult.success({ phase: "connected" })));
  await expect.poll(credential).toBeNull();
  expect(actions.toast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
});

async function setup() {
  let root: Root;
  let container: HTMLDivElement;
  let registry: AtomRegistry.AtomRegistry;
  const setStatus = (id: EnvironmentId, state: PdSecretsStatus["state"]) => {
    actions.statuses.set(id, state);
    registry.refresh(serverEnvironment.pdSecretsStatus({ environmentId: id, input: {} }));
  };
  const render = async (withControl = true) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <PdSecretsProvider>
            {withControl ? (
              <ul>
                <PdSecretsControl />
              </ul>
            ) : null}
          </PdSecretsProvider>
        </RegistryContext.Provider>,
      ),
    );

  actions.login.mockReset();
  actions.respond.mockReset();
  actions.toast.mockReset();
  actions.statuses.clear();
  actions.failures.clear();
  actions.statusCalls.mockClear();
  actions.cancel.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  registry = AtomRegistry.make();
  container = document.createElement("div");
  document.body.append(container);
  // These isolated controls use mocked navigation and no route context.
  const screen = await renderScreen(null, { container, router: false });
  root = { render: screen.rerender, unmount: screen.unmount };
  registry.set(
    environmentPresentations.presentationsAtom as Atom.Writable<unknown>,
    new Map([
      [wsl, presentation("WSL test")],
      [dgx, presentation("DGX test")],
    ]),
  );

  return {
    container,
    registry,
    setStatus,
    render,
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      registry.dispose();
      vi.unstubAllGlobals();
    },
  };
}
