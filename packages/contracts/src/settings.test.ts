import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { DEFAULT_READ_ALOUD_SETTINGS } from "./readAloud.ts";
import { type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  ClientSettingsSchema,
  ClientServerSettingsPatch,
  StoredClientSettingsSchema,
  ClaudeSettings,
  CodexSettings,
  DEFAULT_SERVER_SETTINGS,
  requiredScopesForProjectMutation,
  requiredScopesForServerSettingsPatch,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  resolveReportedProviderEnabled,
  ServerSettings,
  ServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const decodeClientServerSettingsPatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);
const decodeStoredClientSettings = Schema.decodeUnknownSync(StoredClientSettingsSchema);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);

describe("MGGM thread sidebar settings", () => {
  it("hides the global FogBugz shortcut in existing settings and persists an explicit opt-in", () => {
    expect(decodeClientSettings({}).mggmFogBugzFalllistenSymbolAnzeigen).toBe(false);
    expect(
      decodeStoredClientSettings({ mggmThreadSidebarEnabled: true })
        .mggmFogBugzFalllistenSymbolAnzeigen,
    ).toBe(false);
    const enabled = decodeClientSettings(
      decodeClientSettings({ mggmFogBugzFalllistenSymbolAnzeigen: true }),
    );
    expect(
      decodeStoredClientSettings(encodeClientSettings(enabled)).mggmFogBugzFalllistenSymbolAnzeigen,
    ).toBe(true);
  });

  it("defaults opening linked FogBugz cases in a native tab to off and persists explicit opt-in", () => {
    expect(decodeClientSettings({}).mggmFogBugzFallInNativemTabOeffnen).toBe(false);
    expect(
      decodeStoredClientSettings({ mggmThreadSidebarEnabled: true })
        .mggmFogBugzFallInNativemTabOeffnen,
    ).toBe(false);
    const enabled = decodeClientSettings(
      decodeClientSettings({ mggmFogBugzFallInNativemTabOeffnen: true }),
    );
    expect(
      decodeStoredClientSettings(encodeClientSettings(enabled)).mggmFogBugzFallInNativemTabOeffnen,
    ).toBe(true);
    expect(() => decodeClientSettings({ mggmFogBugzFallInNativemTabOeffnen: "true" })).toThrow();
  });

  it("defaults enforcing linked FogBugz case titles as thread names to off and persists explicit opt-in", () => {
    expect(decodeClientSettings({}).mggmFogBugzFalltitelAlsThreadnameErzwingen).toBe(false);
    expect(
      decodeStoredClientSettings({ mggmThreadSidebarEnabled: true })
        .mggmFogBugzFalltitelAlsThreadnameErzwingen,
    ).toBe(false);
    const enabled = decodeClientSettings(
      decodeClientSettings({ mggmFogBugzFalltitelAlsThreadnameErzwingen: true }),
    );
    expect(
      decodeStoredClientSettings(encodeClientSettings(enabled))
        .mggmFogBugzFalltitelAlsThreadnameErzwingen,
    ).toBe(true);
    expect(() =>
      decodeClientSettings({ mggmFogBugzFalltitelAlsThreadnameErzwingen: "true" }),
    ).toThrow();
  });

  it("defaults grouping FogBugz case threads into folders to off and persists explicit opt-in", () => {
    expect(decodeClientSettings({}).mggmFogBugzThreadsNachFallGruppieren).toBe(false);
    expect(
      decodeStoredClientSettings({ mggmThreadSidebarEnabled: true })
        .mggmFogBugzThreadsNachFallGruppieren,
    ).toBe(false);
    const enabled = decodeClientSettings(
      decodeClientSettings({ mggmFogBugzThreadsNachFallGruppieren: true }),
    );
    expect(
      decodeStoredClientSettings(encodeClientSettings(enabled))
        .mggmFogBugzThreadsNachFallGruppieren,
    ).toBe(true);
    expect(() => decodeClientSettings({ mggmFogBugzThreadsNachFallGruppieren: "true" })).toThrow();
  });

  it("enables the layout for new and stored settings and preserves an explicit opt-out", () => {
    expect(decodeClientSettings({}).mggmThreadSidebarEnabled).toBe(true);
    expect(decodeStoredClientSettings({}).mggmThreadSidebarEnabled).toBe(true);
    const patch = decodeClientSettings({ mggmThreadSidebarEnabled: false });
    expect(patch.mggmThreadSidebarEnabled).toBe(false);
    const disabled = decodeClientSettings(patch);
    expect(
      decodeStoredClientSettings(encodeClientSettings(disabled)).mggmThreadSidebarEnabled,
    ).toBe(false);
    expect(() => decodeClientSettings({ mggmThreadSidebarEnabled: "true" })).toThrow();
  });

  it("enables auto-connecting linked environments for new and stored settings and preserves explicit opt-out", () => {
    expect(decodeClientSettings({}).mggmAutoConnectLinkedEnvironments).toBe(true);
    expect(decodeStoredClientSettings({}).mggmAutoConnectLinkedEnvironments).toBe(true);
    const disabled = decodeClientSettings({ mggmAutoConnectLinkedEnvironments: false });
    expect(disabled.mggmAutoConnectLinkedEnvironments).toBe(false);
    expect(
      decodeStoredClientSettings(encodeClientSettings(disabled)).mggmAutoConnectLinkedEnvironments,
    ).toBe(false);
    expect(() => decodeClientSettings({ mggmAutoConnectLinkedEnvironments: "true" })).toThrow();
  });
});
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

it("drops theme defaults from a client's settings patch", () => {
  expect(
    decodeClientServerSettingsPatch({
      newWorktreesStartFromOrigin: false,
      defaultTheme: "grove",
      defaultThemeSetAt: "2026-11-13T00:00:00.000Z",
      defaultAppearance: "dark",
      defaultAppearanceSetAt: "2026-11-13T00:00:00.000Z",
    }),
  ).toEqual({ newWorktreesStartFromOrigin: false });
});

describe("MGGM Codex banked reset automation", () => {
  it("defaults to expiry protection only and preserves both explicit choices", () => {
    expect(decodeServerSettings({}).mggmCodexAutoRedeemExpiringResets).toBe(true);
    expect(decodeServerSettings({}).mggmCodexAutoRedeemAtWeeklyLimit).toBe(false);
    const patch = decodeServerSettingsPatch({
      mggmCodexAutoRedeemExpiringResets: false,
      mggmCodexAutoRedeemAtWeeklyLimit: true,
    });
    const restored = decodeServerSettings(encodeServerSettings(decodeServerSettings(patch)));
    expect(restored.mggmCodexAutoRedeemExpiringResets).toBe(false);
    expect(restored.mggmCodexAutoRedeemAtWeeklyLimit).toBe(true);
  });

  it.each(["mggmCodexAutoRedeemExpiringResets", "mggmCodexAutoRedeemAtWeeklyLimit"])(
    "rejects a non-boolean %s",
    (key) => expect(() => decodeServerSettingsPatch({ [key]: "true" })).toThrow(),
  );
});

describe("scheduled SVN updates", () => {
  it("defaults existing environments to enabled and persists an explicit opt-out", () => {
    expect(decodeServerSettings({}).mggmAutoSvnUpdate).toBe(true);
    const patch = decodeServerSettingsPatch({ mggmAutoSvnUpdate: false });
    expect(
      decodeServerSettings(encodeServerSettings(decodeServerSettings(patch))).mggmAutoSvnUpdate,
    ).toBe(false);
    expect(() => decodeServerSettingsPatch({ mggmAutoSvnUpdate: "false" })).toThrow();
  });
});

describe("Codex weekly window starter", () => {
  it("defaults to enabled for existing configurations and preserves an explicit opt-out", () => {
    const decode = Schema.decodeUnknownSync(CodexSettings);
    const encode = Schema.encodeSync(CodexSettings);
    expect(decode({}).autoStartWeeklyWindow).toBe(true);
    const disabled = decode({ autoStartWeeklyWindow: false });
    expect(decode(encode(disabled)).autoStartWeeklyWindow).toBe(false);
    expect(() => decode({ autoStartWeeklyWindow: "true" })).toThrow();
  });
});

describe("slow request warnings", () => {
  it("defaults to 60 seconds and persists zero as disabled", () => {
    expect(decodeClientSettings({}).slowRequestWarningThresholdSeconds).toBe(60);
    const disabled = decodeClientSettings({ slowRequestWarningThresholdSeconds: 0 });
    expect(
      decodeClientSettings(encodeClientSettings(disabled)).slowRequestWarningThresholdSeconds,
    ).toBe(0);
    expect(
      decodeClientSettings({ slowRequestWarningThresholdSeconds: 0 })
        .slowRequestWarningThresholdSeconds,
    ).toBe(0);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_484, "60"])(
    "rejects invalid thresholds: %s",
    (slowRequestWarningThresholdSeconds) => {
      expect(() => decodeClientSettings({ slowRequestWarningThresholdSeconds })).toThrow();
      expect(() => decodeClientSettings({ slowRequestWarningThresholdSeconds })).toThrow();
    },
  );
});

describe("pd-secrets post-login script", () => {
  it("requires an explicit browser sign-in grant and preserves revocation", () => {
    expect(decodeServerSettings({}).pdSecretsBrowserSignInEnabled).toBe(false);
    for (const enabled of [true, false]) {
      const patch = decodeServerSettingsPatch({ pdSecretsBrowserSignInEnabled: enabled });
      expect(
        decodeServerSettings({ ...encodeServerSettings(DEFAULT_SERVER_SETTINGS), ...patch })
          .pdSecretsBrowserSignInEnabled,
      ).toBe(enabled);
    }
    expect(() => decodeServerSettingsPatch({ pdSecretsBrowserSignInEnabled: "true" })).toThrow();
  });
  it("defaults to the MGGM workplace maintenance script and preserves explicit overrides or opt-out", () => {
    expect(decodeServerSettings({}).pdSecretsPostLoginScript).toBe(
      "~/.claude/install/update-agent-workplace.sh",
    );
    const patch = decodeServerSettingsPatch({
      pdSecretsPostLoginScript: "  ~/custom-workplace-maintenance.sh  ",
    });
    expect(patch.pdSecretsPostLoginScript).toBe("~/custom-workplace-maintenance.sh");
    expect(
      decodeServerSettings(
        encodeServerSettings({
          ...DEFAULT_SERVER_SETTINGS,
          pdSecretsPostLoginScript: "~/custom-workplace-maintenance.sh",
        }),
      ).pdSecretsPostLoginScript,
    ).toBe(patch.pdSecretsPostLoginScript);
    expect(
      decodeServerSettingsPatch({ pdSecretsPostLoginScript: "" }).pdSecretsPostLoginScript,
    ).toBe("");
    expect(
      decodeServerSettings(
        encodeServerSettings({
          ...DEFAULT_SERVER_SETTINGS,
          pdSecretsPostLoginScript: "",
        }),
      ).pdSecretsPostLoginScript,
    ).toBe("");
  });
});

describe("MGGM defaults", () => {
  it("defaults FogBugz automation off and validates its guarded choices", () => {
    expect(decodeServerSettings({})).toMatchObject({
      fogbugzCaseGitDirectory: "",
      fogbugzAutoLink: true,
      fogbugzAutoSettle: "never",
      fogbugzAutoUnsettle: false,
      fogbugzAutoAnalyze: "never",
    });
    const projectId = ProjectId.make("project");
    const patch = decodeServerSettingsPatch({
      projectSettingsOverrides: {
        [projectId]: { fogbugzCaseGitDirectory: "  docs/cases  " },
      },
    });
    expect(patch.projectSettingsOverrides?.[projectId]?.fogbugzCaseGitDirectory).toBe("docs/cases");
    expect(
      decodeServerSettings({ ...encodeServerSettings(DEFAULT_SERVER_SETTINGS), ...patch })
        .projectSettingsOverrides[projectId]?.fogbugzCaseGitDirectory,
    ).toBe("docs/cases");
    expect(
      decodeServerSettingsPatch({ fogbugzAutoSettle: "closed", fogbugzAutoAnalyze: "initial" }),
    ).toMatchObject({ fogbugzAutoSettle: "closed", fogbugzAutoAnalyze: "initial" });
    expect(() => decodeServerSettingsPatch({ fogbugzAutoAnalyze: "always" })).toThrow();
    for (const invalidDir of [
      "/",
      "\\",
      "/data/..",
      "C:",
      "C:\\",
      "C:\\foo\\..",
      "\\\\server\\share",
      "\\\\server\\share\\sub\\..",
      "//server/share",
      "docs/.git/cases",
      "docs/.git/..",
      "docs/.svn",
      "docs/\u0000x",
    ]) {
      expect(() => decodeServerSettingsPatch({ fogbugzCaseGitDirectory: invalidDir })).toThrow();
      expect(() =>
        decodeServerSettingsPatch({
          projectSettingsOverrides: { [projectId]: { fogbugzCaseGitDirectory: invalidDir } },
        }),
      ).toThrow();
    }
    expect(
      decodeServerSettingsPatch({ fogbugzCaseGitDirectory: "\\\\server\\share\\cases" })
        .fogbugzCaseGitDirectory,
    ).toBe("\\\\server\\share\\cases");
    expect(
      decodeServerSettingsPatch({ fogbugzCaseGitDirectory: "/data/cases" }).fogbugzCaseGitDirectory,
    ).toBe("/data/cases");
    expect(
      decodeServerSettingsPatch({ fogbugzCaseGitDirectory: "  " }).fogbugzCaseGitDirectory,
    ).toBe("");
    expect(
      decodeServerSettings({
        defaultRuntimeMode: "full-access",
        requireConnectDeviceApproval: false,
        projectSettingsOverrides: { [projectId]: { fogbugzCaseGitDirectory: "/" } },
      }),
    ).toMatchObject({
      defaultRuntimeMode: "full-access",
      requireConnectDeviceApproval: false,
      projectSettingsOverrides: { [projectId]: { fogbugzCaseGitDirectory: "/" } },
    });
    expect(requiredScopesForServerSettingsPatch({ fogbugzAutoAnalyze: "assigned" })).toContain(
      "orchestration:operate",
    );
    expect(
      requiredScopesForServerSettingsPatch({
        projectSettingsOverrides: {
          [ProjectId.make("project")]: { fogbugzAutoAnalyze: "initial" },
        },
      }),
    ).toContain("orchestration:operate");
    expect(
      requiredScopesForServerSettingsPatch({
        projectSettingsOverrides: { [ProjectId.make("project")]: null },
      }),
    ).toContain("orchestration:operate");
    expect(requiredScopesForServerSettingsPatch({ fogbugzAutoAnalyze: "never" })).toEqual([
      "settings:write",
    ]);
    expect(
      requiredScopesForServerSettingsPatch({
        projectSettingsOverrides: { [ProjectId.make("project")]: {} },
      }),
    ).toContain("orchestration:operate");
  });
  it("starts with one Codex account and an adjustable Standard model selection", () => {
    const settings = decodeServerSettings({});
    expect(settings.defaultModelSelection).toEqual({
      instanceId: "codex",
      model: "gpt-6.1-sol",
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "serviceTier", value: "default" },
      ],
    });
    expect(settings.favorites).toEqual([{ provider: "codex", model: "gpt-6.1-sol" }]);
    expect(settings.providerModelPreferences).toBeNull();
    expect(decodeClaudeSettings({}).enabled).toBe(false);
    expect(settings).toMatchObject({
      defaultRuntimeMode: "full-access",
      enableProviderUpdateChecks: false,
      defaultAutoPull: true,
      sidebarAutoSettleAfterDays: null,
      autoResumeLimitedThreads: true,
      modelCapacityRetryDelayMinutes: 5,
      pullRequestMergeMethod: "rebase",
    });
  });

  it("accepts zero and custom capacity retry delays and rejects invalid delays", () => {
    for (const minutes of [0, 1, 5, 30]) {
      expect(
        decodeServerSettings({ modelCapacityRetryDelayMinutes: minutes })
          .modelCapacityRetryDelayMinutes,
      ).toBe(minutes);
      expect(
        decodeServerSettingsPatch({ modelCapacityRetryDelayMinutes: minutes })
          .modelCapacityRetryDelayMinutes,
      ).toBe(minutes);
    }
    for (const minutes of [-1, 0.5, "5", null]) {
      expect(() =>
        decodeServerSettingsPatch({ modelCapacityRetryDelayMinutes: minutes }),
      ).toThrow();
    }
  });

  it("starts the client with Working, steering, and the approved font sizes", () => {
    expect(decodeClientSettings({})).toMatchObject({
      sidebarWorkingShelfEnabled: true,
      followUpBehavior: "steer",
      fontSizeInterface: 17,
      fontSizePrompt: 16,
      fontSizeCode: 15,
      glassOpacity: 90,
    });
  });
});

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ServerSettings secret providers", () => {
  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: {} })).toBe(
      true,
    );
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: { enabled: true } })).toBe(
      true,
    );
    expect(
      resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });

  it("enables only Codex by default", () => {
    const enabledByDefault = (driver: string) =>
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make(driver), config: {} });
    expect(enabledByDefault("codex")).toBe(true);
    for (const driver of [
      "claudeAgent",
      "cursor",
      "grok",
      "muse",
      "pi",
      "opencode",
      "antigravity",
    ]) {
      expect(enabledByDefault(driver)).toBe(false);
    }
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before Expo hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("resolveReportedProviderEnabled", () => {
  const instanceId = ProviderInstanceId.make("grok");
  const projectId = ProjectId.make("project-a");
  const grok = { driver: ProviderDriverKind.make("grok"), enabled: true };
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: { [instanceId]: grok },
  };
  // Older servers omit `availability`.
  const live = {
    instanceId,
    driver: "grok",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
  };

  it("keeps a legacy Grok an older server still runs selectable", () => {
    expect(resolveReportedProviderEnabled(settings, null, live)).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, { ...live, auth: { status: "unknown" } }),
    ).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        auth: { status: "unauthenticated" },
      }),
    ).toBe(false);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        installed: false,
        availability: "unavailable",
      }),
    ).toBe(false);
  });

  it("still honors every off switch for a live legacy Grok", () => {
    const off = (instance: ServerSettings["providerInstances"][ProviderInstanceId]) =>
      resolveReportedProviderEnabled(
        { ...settings, providerInstances: { [instanceId]: instance } },
        null,
        live,
      );
    expect(off({ ...grok, enabled: false })).toBe(false);
    expect(off({ driver: grok.driver, config: { enabled: false } })).toBe(false);
    expect(
      resolveReportedProviderEnabled(
        {
          ...settings,
          projectSettingsOverrides: {
            [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
          },
        },
        projectId,
        live,
      ),
    ).toBe(false);
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("keeps the shipped Copilot instance off until explicitly enabled", () => {
    const copilotId = ProviderInstanceId.make("githubCopilot");
    expect(resolveProjectProviderInstanceEnabled(DEFAULT_SERVER_SETTINGS, null, copilotId)).toBe(
      false,
    );
    expect(
      resolveProjectProviderInstanceEnabled(
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [copilotId]: { driver: ProviderDriverKind.make("acpRegistry"), enabled: true },
          },
        },
        null,
        copilotId,
      ),
    ).toBe(true);
    expect(
      resolveProjectProviderInstanceEnabled(
        {
          ...DEFAULT_SERVER_SETTINGS,
          projectSettingsOverrides: {
            [projectId]: { providerInstances: { [copilotId]: { enabled: false } } },
          },
        },
        projectId,
        copilotId,
      ),
    ).toBe(false);
  });

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({ favorites: null })).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

it.each(["chatgpt", "openai"])(
  "disables retired %s read aloud without resetting other preferences",
  (provider) => {
    const settings = decodeClientSettings({
      speechCorrectionWord: "correct",
      readAloud: {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        provider,
        speed: 1.25,
        backgroundPlayback: false,
      },
    });
    expect(settings.readAloud).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "off",
      speed: 1.25,
      backgroundPlayback: false,
    });
    expect(settings.speechCorrectionWord).toBe("correct");
  },
);
it("defaults merge settlement on and inactivity settlement off", () => {
  const settings = decodeServerSettings({});
  expect(settings.sidebarAutoSettleAfterDays).toBeNull();
  expect(settings.sidebarAutoSettleOnMerge).toBe(true);
});

it("defaults to steering and accepts either behavior", () => {
  expect(decodeClientSettings({}).followUpBehavior).toBe("steer");
  for (const followUpBehavior of ["queue", "steer"]) {
    expect(decodeClientSettings({ followUpBehavior }).followUpBehavior).toBe(followUpBehavior);
    expect(decodeClientSettings({ followUpBehavior }).followUpBehavior).toBe(followUpBehavior);
  }
  expect(() => decodeClientSettings({ followUpBehavior: "invalid" })).toThrow();
});

it("defaults to a readable translucent surface", () => {
  expect(decodeClientSettings({}).glassOpacity).toBe(90);
});
