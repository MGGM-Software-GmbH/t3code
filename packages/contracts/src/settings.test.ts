import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  ClientSettingsSchema,
  ClientSettingsPatch,
  ClientServerSettingsPatch,
  StoredClientSettingsSchema,
  ClaudeSettings,
  CodexSettings,
  DEFAULT_SERVER_SETTINGS,
  globalIdleCompaction,
  idleCompactionPatch,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  requiredScopesForProjectMutation,
  requiredScopesForServerSettingsPatch,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  ServerSettings,
  ServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const decodeClientSettingsPatch = Schema.decodeUnknownSync(ClientSettingsPatch);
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
      decodeClientSettingsPatch({ mggmFogBugzFalllistenSymbolAnzeigen: true }),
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
      decodeClientSettingsPatch({ mggmFogBugzFallInNativemTabOeffnen: true }),
    );
    expect(
      decodeStoredClientSettings(encodeClientSettings(enabled)).mggmFogBugzFallInNativemTabOeffnen,
    ).toBe(true);
    expect(() =>
      decodeClientSettingsPatch({ mggmFogBugzFallInNativemTabOeffnen: "true" }),
    ).toThrow();
  });

  it("enables the layout for new and stored settings and preserves an explicit opt-out", () => {
    expect(decodeClientSettings({}).mggmThreadSidebarEnabled).toBe(true);
    expect(decodeStoredClientSettings({}).mggmThreadSidebarEnabled).toBe(true);
    const patch = decodeClientSettingsPatch({ mggmThreadSidebarEnabled: false });
    expect(patch.mggmThreadSidebarEnabled).toBe(false);
    const disabled = decodeClientSettings(patch);
    expect(
      decodeStoredClientSettings(encodeClientSettings(disabled)).mggmThreadSidebarEnabled,
    ).toBe(false);
    expect(() => decodeClientSettingsPatch({ mggmThreadSidebarEnabled: "true" })).toThrow();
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
const decodeClientServerSettingsPatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);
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
      decodeClientSettingsPatch({ slowRequestWarningThresholdSeconds: 0 })
        .slowRequestWarningThresholdSeconds,
    ).toBe(0);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_484, "60"])(
    "rejects invalid thresholds: %s",
    (slowRequestWarningThresholdSeconds) => {
      expect(() => decodeClientSettings({ slowRequestWarningThresholdSeconds })).toThrow();
      expect(() => decodeClientSettingsPatch({ slowRequestWarningThresholdSeconds })).toThrow();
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
  it("defaults to no script and preserves a host-local path through settings patches", () => {
    expect(decodeServerSettings({}).pdSecretsPostLoginScript).toBe("");
    const patch = decodeServerSettingsPatch({
      pdSecretsPostLoginScript: "  ~/.claude/install/pd-secrets-post-login.sh  ",
    });
    expect(patch.pdSecretsPostLoginScript).toBe("~/.claude/install/pd-secrets-post-login.sh");
    expect(
      decodeServerSettings(
        encodeServerSettings({
          ...DEFAULT_SERVER_SETTINGS,
          pdSecretsPostLoginScript: "~/.claude/install/pd-secrets-post-login.sh",
        }),
      ).pdSecretsPostLoginScript,
    ).toBe(patch.pdSecretsPostLoginScript);
    expect(
      decodeServerSettingsPatch({ pdSecretsPostLoginScript: "" }).pdSecretsPostLoginScript,
    ).toBe("");
  });
});

describe("MGGM defaults", () => {
  it("defaults FogBugz automation off and validates its guarded choices", () => {
    expect(decodeServerSettings({})).toMatchObject({
      fogbugzCaseGitDirectory: "",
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

  it("accepts partial custom patches but requires complete stored project rules", () => {
    expect(
      decodeServerSettingsPatch({
        worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } },
      }),
    ).toEqual({ worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } } });
    expect(() =>
      decodeServerSettings({
        projectSettingsOverrides: {
          project: { worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } } },
        },
      }),
    ).toThrow();
    expect(
      decodeServerSettings({
        projectSettingsOverrides: {
          project: {
            worktreeCleanup: {
              mode: "custom",
              rules: {
                worktreeAfterDays: null,
                worktreeOnMerge: false,
                worktreeOnDelete: false,
                worktreeUnchanged: false,
              },
            },
          },
        },
      }).projectSettingsOverrides[ProjectId.make("project")]?.worktreeCleanup,
    ).toMatchObject({
      mode: "custom",
      rules: { worktreeSettledAfterDays: null, worktreeKeepWhen: "uncommitted-changes" },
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

describe("ClientSettings terminal close confirmation", () => {
  it("keeps confirmation enabled for settings without a saved preference", () => {
    expect(decodeClientSettings({}).confirmTerminalClose).toBe(true);
  });
});

describe("ServerSettings usage price overrides", () => {
  const prices = { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 };

  it("rejects empty model IDs and incomplete input/output pricing", () => {
    for (const usagePriceOverrides of [
      { " ": prices },
      { "example-model": { inputCostPerMillionTokens: 2 } },
      { "example-model": { outputCostPerMillionTokens: 8 } },
    ]) {
      expect(() => decodeServerSettingsPatch({ usagePriceOverrides })).toThrow();
    }
  });

  it("ignores an invalid model filter without dropping the other settings", () => {
    const valid = { include: [{ provider: "newer-provider", model: "orbit-1" }] };
    expect(decodeServerSettings({ usageModelFilter: valid }).usageModelFilter).toEqual(valid);
    const settings = decodeServerSettings({
      usageModelFilter: { exclude: [{ model: "" }] },
      usageModelAliases: { "drift-9": "orbit-1" },
    });
    expect(settings.usageModelFilter).toBeUndefined();
    expect(settings.usageModelAliases).toEqual({ "drift-9": "orbit-1" });
  });
});

it("drops a hand-edited non-string hidden tag and keeps the rest of the settings", () => {
  const settings = decodeServerSettings({
    hiddenThreadTags: ["private", 123],
    hideTaggedThreads: true,
  });
  expect(settings.hiddenThreadTags).toEqual(["private"]);
  expect(settings.hideTaggedThreads).toBe(true);
});

describe("ServerSettings secret providers", () => {
  const onePassword = (account: string) => ({
    kind: "one_password",
    label: "Personal",
    config: { account },
  });

  it("keeps an unknown kind or a longer label from invalidating the rest of the settings", () => {
    const openbao = { kind: "openbao", label: "V".repeat(65), config: { address: "https://x" } };
    const decoded = decodeServerSettings({
      worktreesDirectory: "/work",
      secretProviders: { vault: openbao, personal: onePassword("my.1password.com") },
    });
    expect(decoded.worktreesDirectory).toBe("/work");
    expect(encodeServerSettings(decoded).secretProviders).toEqual({
      vault: openbao,
      personal: onePassword("my.1password.com"),
    });
  });

  it("accepts slug ids and null removals but no id that is not a slug", () => {
    expect(
      decodeServerSettingsPatch({
        secretProviders: { "1password": onePassword("my.1password.com"), work: null },
      }).secretProviders,
    ).toEqual({ "1password": onePassword("my.1password.com"), work: null });
    for (const id of ["", "My Vault", "a/b", "-vault"]) {
      expect(() =>
        decodeServerSettingsPatch({ secretProviders: { [id]: onePassword("my.1password.com") } }),
      ).toThrow();
    }
    expect(() =>
      decodeServerSettingsPatch({
        secretProviders: { work: { ...onePassword("my.1password.com"), label: "V".repeat(65) } },
      }),
    ).toThrow();
  });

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

  it("reads the mode from the legacy switch, in either form servers saved it", () => {
    expect(globalIdleCompaction(decodeServerSettings({ compactIdleThreads: true }))).toBe(
      "beforeCacheExpires",
    );
    expect(globalIdleCompaction(decodeServerSettings({ compactIdleThreads: "off" }))).toBe("off");
    expect(globalIdleCompaction(decodeServerSettings({}))).toBe("onReturn");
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

  it("patches the field the server reads", () => {
    expect(
      idleCompactionPatch({ compactIdleThreads: false, idleCompaction: "onReturn" }, "off"),
    ).toEqual({
      idleCompaction: "off",
    });
    expect(idleCompactionPatch({ compactIdleThreads: "onReturn" }, "off")).toEqual({
      compactIdleThreads: "off",
    });
    expect(idleCompactionPatch({ compactIdleThreads: false }, "beforeCacheExpires")).toEqual({
      compactIdleThreads: true,
    });
  });
});

describe("ClientSettings notifications", () => {
  it("requires opt-in when existing settings omit notification preferences", () => {
    expect(decodeClientSettings({}).notificationMode).toBe("off");
    expect(decodeClientSettings({}).inAppNotificationsEnabled).toBe(false);
    expect(decodeClientSettingsPatch({})).not.toHaveProperty("inAppNotificationsEnabled");
    expect(decodeClientSettingsPatch({})).not.toHaveProperty("notificationMode");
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
    const grok = ProviderDriverKind.make("grok");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: grok, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: grok, enabled: true, config: {} })).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: grok, config: { enabled: true } })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: grok, enabled: true, config: { enabled: false } }),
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

describe("ServerSettings worktree defaults", () => {
  it("defaults the thread env mode to inherit and keeps stored values", () => {
    expect(decodeServerSettings({}).defaultThreadEnvMode).toBeNull();
    expect(decodeServerSettings({ defaultThreadEnvMode: "worktree" }).defaultThreadEnvMode).toBe(
      "worktree",
    );
    expect(
      decodeServerSettings({ defaultThreadEnvMode: "remote" }).defaultThreadEnvMode,
    ).toBeNull();
    expect(
      decodeServerSettingsPatch({ defaultThreadEnvMode: null }).defaultThreadEnvMode,
    ).toBeNull();
  });

  it("keeps an inherited thread env mode off the wire for older clients", () => {
    const encode = Schema.encodeSync(ServerSettings);
    expect("defaultThreadEnvMode" in encode(decodeServerSettings({}))).toBe(false);
    expect(
      encode(decodeServerSettings({ defaultThreadEnvMode: "worktree" })).defaultThreadEnvMode,
    ).toBe("worktree");
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    { legacy: " \t\n ", mode: "repo_conventions", customInstructions: "" },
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

describe("ServerSettings environment icon", () => {
  it("decodes a kind from a newer server as null instead of failing the snapshot", () => {
    expect(decodeServerSettings({ environmentIcon: "toaster" }).environmentIcon).toBeNull();
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

// `deviceHosts` as it was decoded before Expo hosts existed: an SSH host needs a target.
const decodeOlderDeviceHostSettings = Schema.decodeUnknownSync(
  Schema.Struct({
    deviceHosts: Schema.Array(Schema.Struct({ id: Schema.String, target: Schema.String })),
  }),
);

it("keeps Expo hosts out of the SSH host list servers and clients before Expo hosts decode", () => {
  const settings = decodeDeviceHostSettings({
    deviceHosts: [{ id: "mini", label: "Mac mini", target: "user@mini" }],
    easDeviceHosts: [{ kind: "eas", id: "eas", label: "Expo Simulators" }],
  });
  const wire = encodeServerSettings(settings);
  expect(decodeOlderDeviceHostSettings(wire).deviceHosts).toEqual([
    { id: "mini", target: "user@mini" },
  ]);
  expect(settings.easDeviceHosts.map((host) => host.id)).toEqual(["eas"]);
});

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

describe("voice settings", () => {
  it("does not import voice consent from ordinary device preferences", () => {
    const imported = {
      voiceTranscriptionEnvironmentId: "env-1",
      voiceTranscriptionDestination: { kind: "environment", environmentId: "env-1" },
      speechPostProcessingEnabled: true,
    };
    expect(decodeClientSettings({}).speechSilenceFiltering).toBe(true);
    expect(decodeClientSettings({}).speechStreaming).toBe(true);
    expect(decodeClientSettings({ speechStreaming: false }).speechStreaming).toBe(false);
    expect(decodeClientSettingsPatch({ speechStreaming: false })).toEqual({
      speechStreaming: false,
    });
    expect(decodeClientSettingsPatch({ speechSilenceFiltering: false })).toEqual({
      speechSilenceFiltering: false,
    });
    for (const key of Object.keys(imported)) {
      expect(decodeClientSettings(imported)).not.toHaveProperty(key);
      expect(decodeClientSettingsPatch(imported)).not.toHaveProperty(key);
    }
  });

  it("keeps the correction cue personal and project vocabulary on the environment", () => {
    expect(decodeClientSettings({}).speechCorrectionWord).toBe("");
    expect(() => decodeClientSettingsPatch({ speechCorrectionWord: "x".repeat(51) })).toThrow();
    expect(DEFAULT_SERVER_SETTINGS.speechProjectCustomWords).toEqual([]);
    expect(PROJECT_SCOPED_SERVER_SETTING_KEYS).toContain("speechProjectCustomWords");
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

it("defaults merge settlement on and inactivity settlement off", () => {
  const settings = decodeServerSettings({});
  expect(settings.sidebarAutoSettleAfterDays).toBeNull();
  expect(settings.sidebarAutoSettleOnMerge).toBe(true);
});

it("defaults to steering and accepts either behavior", () => {
  expect(decodeClientSettings({}).followUpBehavior).toBe("steer");
  for (const followUpBehavior of ["queue", "steer"]) {
    expect(decodeClientSettings({ followUpBehavior }).followUpBehavior).toBe(followUpBehavior);
    expect(decodeClientSettingsPatch({ followUpBehavior }).followUpBehavior).toBe(followUpBehavior);
  }
  expect(() => decodeClientSettingsPatch({ followUpBehavior: "invalid" })).toThrow();
});

it("defaults to a readable translucent surface", () => {
  expect(decodeClientSettings({}).glassOpacity).toBe(90);
});
