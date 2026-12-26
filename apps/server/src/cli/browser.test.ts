import * as ChildProcess from "effect/process/ChildProcess";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import packageJson from "../../package.json" with { type: "json" };
import * as PreviewBrowserHost from "../preview/PreviewBrowserHost.ts";
import { browserCommand, openBrowserUrl } from "./browser.ts";

const USERNS_RESTRICTION = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
const BROWSER_ROOT = "/home/me/.t3/tools/chrome-headless-shell";
const BROWSER = `${BROWSER_ROOT}/linux64/154/chrome-headless-shell`;

const notFound = (method: string, path: string) =>
  PlatformError.systemError({
    _tag: "NotFound",
    module: "FileSystem",
    method,
    pathOrDescriptor: path,
  });

/**
 * A French-locale Ubuntu host with the browser installed and a system font: either the userns
 * restriction on, or the restriction off and the browser missing libasound.
 */
const runSetupAsRoot = (input: {
  readonly profile: string | undefined;
  readonly missingAudioLibrary?: boolean;
}) => {
  const environment = { SUDO_USER: "me", LC_ALL: "fr_FR.UTF-8" };
  const files = new Map([
    [USERNS_RESTRICTION, input.missingAudioLibrary ? "0\n" : "1\n"],
    [BROWSER, ""],
    ["/usr/bin/apt-get", ""],
  ]);
  if (input.profile !== undefined) {
    files.set(PreviewBrowserHost.APPARMOR_PROFILE_PATH, input.profile);
  }
  const directories = new Map([
    [BROWSER_ROOT, ["linux64"]],
    [`${BROWSER_ROOT}/linux64`, ["154"]],
  ]);
  const commands: Array<string> = [];
  const fileSystem = FileSystem.makeNoop({
    exists: (path) => Effect.succeed(files.has(path)),
    readFileString: (path) => {
      const content = files.get(path);
      return content === undefined
        ? Effect.fail(notFound("readFileString", path))
        : Effect.succeed(content);
    },
    readDirectoryEntries: (path) => {
      const entries = directories.get(path);
      return entries === undefined
        ? Effect.fail(notFound("readDirectoryEntries", path))
        : Effect.succeed(entries.map((name) => ({ name, type: "Directory" as const })));
    },
    writeFileString: (path, content) => Effect.sync(() => void files.set(path, content)),
  });
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      if (command._tag !== "StandardCommand") throw new Error("Expected a standard command");
      const { command: name, args, options } = command;
      commands.push([name, ...args].join(" "));
      let output = "";
      if (name === "fc-match") output = "/usr/share/fonts/sans.ttf";
      if (name === BROWSER) {
        output = input.missingAudioLibrary
          ? "error while loading shared libraries: libasound.so.2: cannot open shared object file\n"
          : "Chrome 154\n";
      }
      if (name === "apt-cache") {
        const locale = options.env?.LC_ALL ?? environment.LC_ALL;
        const field = locale === "C" ? "Candidate:" : "Candidat :";
        output = args
          .slice(1)
          .map((pkg) => `${pkg}:\n  ${field} ${pkg === "libasound2" ? "1.2.8-1" : "(none)"}\n`)
          .join("");
      }
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(output)),
        stderr: Stream.empty,
        all: Stream.make(new TextEncoder().encode(output)),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return Effect.gen(function* () {
    yield* Command.runWith(browserCommand, { version: packageJson.version })([
      "setup",
      "--base-dir",
      "/home/me/.t3",
    ]);
    return {
      output: (yield* TestConsole.logLines).join("\n"),
      profile: files.get(PreviewBrowserHost.APPARMOR_PROFILE_PATH),
      loads: commands.filter((command) => command.startsWith("apparmor_parser")),
      aptCacheCalls: commands.filter((command) => command.startsWith("apt-cache ")),
      audioPackages: commands
        .find((command) => command.startsWith("apt-get install "))
        ?.split(" ")
        .filter((arg) => arg.startsWith("libasound")),
    };
  }).pipe(
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.UserId, 0),
    Effect.provideService(HostProcess.Environment, environment),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        FetchHttpClient.layer,
        Layer.fresh(TestConsole.layer),
      ),
    ),
  );
};

const LOAD = `apparmor_parser -r ${PreviewBrowserHost.APPARMOR_PROFILE_PATH}`;

it.effect.each([
  {
    label: "writes and loads a missing profile",
    profile: undefined,
    written: PreviewBrowserHost.APPARMOR_PROFILE,
    said: "Wrote and loaded",
  },
])("t3 browser setup as root $label", (input) =>
  Effect.gen(function* () {
    const result = yield* runSetupAsRoot({ profile: input.profile });
    expect(result.loads).toEqual([LOAD]);
    expect(result.profile).toBe(input.written);
    expect(result.output).toContain(input.said);
    expect(result.output).toContain("This host is ready for T3's browser.");
  }),
);

it.effect("t3 browser setup asks apt once, only about libraries with a t64 alternative", () =>
  Effect.gen(function* () {
    const result = yield* runSetupAsRoot({
      profile: PreviewBrowserHost.APPARMOR_PROFILE,
      missingAudioLibrary: true,
    });
    expect(result.aptCacheCalls).toEqual([
      `apt-cache policy ${PreviewBrowserHost.DEBIAN_PACKAGES.filter((names) => names.length > 1)
        .flat()
        .join(" ")}`,
    ]);
    expect(result.audioPackages).toEqual(["libasound2"]);
  }),
);

describe("MGGM browser setup requirements", () => {
  const BROWSER = "/t3/tools/chrome-headless-shell/linux64/154/chrome-headless-shell";
  const FONT = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf";

  /**
   * Records every command. `fc-match` is missing until fonts are installed, unless
   * the host starts with a font; the browser fails to load libnss3 when asked to.
   */
  const fakeSpawner = (host: { readonly font?: string; readonly missingLibrary?: boolean }) => {
    const commands: Array<ReadonlyArray<string>> = [];
    let font = host.font;
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        if (!ChildProcess.isStandardCommand(command))
          return yield* Effect.die("Unexpected pipeline");
        commands.push([
          command.command,
          ...command.args.map((argument) => {
            if (typeof argument !== "string")
              throw new Error("Unexpected redacted fixture argument");
            return argument;
          }),
        ]);
        if (command.command === "apt-get" && command.args.includes("fonts-liberation")) font = FONT;
        if (command.command === "fc-match" && font === undefined) {
          return yield* PlatformError.systemError({
            _tag: "NotFound",
            module: "ChildProcess",
            method: "spawn",
          });
        }
        const output =
          command.command === "fc-match"
            ? font!
            : command.command === BROWSER && host.missingLibrary
              ? "error while loading shared libraries: libnss3.so: cannot open shared object file"
              : command.command === "ldd"
                ? "\tlibnss3.so => not found\n"
                : "";
        const bytes = Stream.make(new TextEncoder().encode(output));
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
          exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: bytes,
          stderr: Stream.empty,
          all: bytes,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
    );
    return { spawner, commands };
  };

  /** A Linux host with apt and T3's browser installed under `/t3`. */
  const runSetup = (host: {
    readonly root: boolean;
    readonly font?: string;
    readonly missingLibrary?: boolean;
  }) => {
    const { spawner, commands } = fakeSpawner(host);
    const fs = FileSystem.makeNoop({
      exists: (path) => Effect.succeed(path === "/usr/bin/apt-get" || path === BROWSER),
      readDirectoryEntries: (path) =>
        Effect.succeed([
          {
            name: path.endsWith("chrome-headless-shell") ? "linux64" : "154",
            type: "Directory" as const,
          },
        ]),
    });
    return Effect.gen(function* () {
      const result = yield* Command.runWith(browserCommand, { version: "0.0.0" })([
        "setup",
        "--base-dir",
        "/t3",
      ]).pipe(Effect.result);
      return { result, commands, output: (yield* TestConsole.logLines).join("\n") };
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.UserId, host.root ? 0 : 1000),
      // Root through sudo from a regular user, so setup reports ready instead of the root warning.
      Effect.provideService(HostProcess.Environment, host.root ? { SUDO_USER: "alice" } : {}),
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          NetService.layer,
          FetchHttpClient.layer,
          TestConsole.layer,
        ),
      ),
    );
  };

  const aptGet = (commands: ReadonlyArray<ReadonlyArray<string>>) =>
    commands.filter(([name]) => name === "apt-get");

  it.effect("setup without root does not report a host without fonts as ready", () =>
    Effect.gen(function* () {
      const { result, commands, output } = yield* runSetup({ root: false });
      expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "BrowserSetupStepError" } });
      expect(output).toContain(
        "T3's browser needs fontconfig and system fonts; setup installs them.",
      );
      expect(output).toContain("This needs root. Run:");
      expect(output).not.toContain("ready");
      expect(aptGet(commands)).toEqual([]);
    }),
  );

  it.effect("setup as root installs missing libraries and fonts after one package refresh", () =>
    Effect.gen(function* () {
      const { result, commands, output } = yield* runSetup({ root: true, missingLibrary: true });
      expect(result._tag).toBe("Success");
      const apt = aptGet(commands);
      expect(apt.filter(([, action]) => action === "update")).toHaveLength(1);
      expect(apt.find((args) => args.includes("libnss3"))).toBeDefined();
      expect(apt).toContainEqual([
        "apt-get",
        "install",
        "-y",
        "--no-install-recommends",
        "fontconfig",
        "fonts-liberation",
      ]);
      expect(output).toContain("Installed the browser's fonts.");
      expect(output).toContain("This host is ready for T3's browser.");
    }),
  );

  /** Exercise the real setup command without changing the test machine's host policy. */
  const sandboxHost = (options: {
    restricted?: boolean;
    profile?: string;
    root?: boolean;
    parserExit?: number;
    missingLibrary?: boolean;
    platform?: NodeJS.Platform;
  }) => {
    const files = new Map<string, string>();
    if (options.missingLibrary) {
      files.set("/test/t3-home/tools/chrome-headless-shell/linux64/154/chrome-headless-shell", "");
    }
    if (options.profile !== undefined) {
      files.set(PreviewBrowserHost.APPARMOR_PROFILE_PATH, options.profile);
    }
    const commands: Array<ReadonlyArray<string>> = [];
    const writes: Array<string> = [];
    const fs = FileSystem.makeNoop({
      exists: (path) => Effect.succeed(files.has(path)),
      readFileString: () => Effect.succeed(options.restricted ? "1\n" : "0\n"),
      readDirectoryEntries: (path) =>
        Effect.succeed(
          options.missingLibrary
            ? [
                {
                  name: path.endsWith("chrome-headless-shell") ? "linux64" : "154",
                  type: "Directory" as const,
                },
              ]
            : [],
        ),
      writeFileString: (path, content) =>
        Effect.sync(() => {
          writes.push(path);
          files.set(path, content);
        }),
    });
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.sync(() => {
        const process = command as unknown as { command: string; args: ReadonlyArray<string> };
        // Font availability is independent of sandbox policy in these cases.
        if (process.command !== "fc-match") commands.push([process.command, ...process.args]);
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(options.parserExit ?? 0)),
          exitStatus: Effect.succeed({
            _tag: "Exited",
            code: ChildProcessSpawner.ExitCode(options.parserExit ?? 0),
          }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout:
            process.command === "fc-match"
              ? Stream.make(new TextEncoder().encode(FONT))
              : Stream.empty,
          stderr: Stream.empty,
          all: options.missingLibrary
            ? Stream.make(
                new TextEncoder().encode(
                  process.command === "ldd"
                    ? "\tlibnss3.so => not found\n"
                    : "chrome-headless-shell: error while loading shared libraries: libnss3.so: cannot open shared object file",
                ),
              )
            : Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
    );
    const run = Command.runWith(browserCommand, { version: "0.0.0" })([
      "setup",
      "--base-dir",
      "/test/t3-home",
    ]).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcess.Platform, options.platform ?? "linux"),
      Effect.provideService(HostProcess.UserId, options.root ? 0 : 1000),
      Effect.provideService(HostProcess.IsExecutable, true),
      Effect.provideService(HostProcess.ExecutablePath, "/test/t3"),
      Effect.provideService(HostProcess.Arguments, ["/test/t3"]),
      Effect.provideService(HostProcess.Environment, { PATH: "" }),
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          NetService.layer,
          FetchHttpClient.layer,
          TestConsole.layer,
        ),
      ),
    );
    return { run, files, commands, writes };
  };

  describe("browser setup", () => {
    it.effect("leaves unrestricted hosts unchanged", () =>
      Effect.gen(function* () {
        const machine = sandboxHost({});
        yield* machine.run;
        expect(machine.commands).toEqual([]);
        expect(machine.writes).toEqual([]);
      }),
    );

    it.effect("reports an unsuccessful setup when root is required", () =>
      Effect.gen(function* () {
        const machine = sandboxHost({ restricted: true });
        const error = yield* machine.run.pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "PreviewBrowserSandboxError" });
        expect(machine.commands).toEqual([]);
        expect(machine.writes).toEqual([]);
      }),
    );

    it.effect("reports an unsuccessful setup when installing libraries needs root", () =>
      Effect.gen(function* () {
        const machine = sandboxHost({ missingLibrary: true });
        expect(yield* machine.run.pipe(Effect.flip)).toMatchObject({
          _tag: "PreviewBrowserLibrariesError",
          libraries: ["libnss3.so"],
        });
        expect(machine.commands.map((command) => command[0])).toEqual([
          "/test/t3-home/tools/chrome-headless-shell/linux64/154/chrome-headless-shell",
          "ldd",
        ]);
        expect(machine.writes).toEqual([]);
      }),
    );

    it.effect("installs and loads the profile as root", () =>
      Effect.gen(function* () {
        const machine = sandboxHost({ restricted: true, root: true });
        yield* machine.run;
        expect(machine.files.get(PreviewBrowserHost.APPARMOR_PROFILE_PATH)).toBe(
          PreviewBrowserHost.APPARMOR_PROFILE,
        );
        expect(machine.commands).toEqual([
          ["apparmor_parser", "-r", PreviewBrowserHost.APPARMOR_PROFILE_PATH],
        ]);
      }),
    );

    it.effect("reloads an existing profile without overwriting local policy", () =>
      Effect.gen(function* () {
        const machine = sandboxHost({ restricted: true, root: true, profile: "site policy" });
        yield* machine.run;
        expect(machine.writes).toEqual([]);
        expect(machine.files.get(PreviewBrowserHost.APPARMOR_PROFILE_PATH)).toBe("site policy");
        expect(machine.commands).toEqual([
          ["apparmor_parser", "-r", PreviewBrowserHost.APPARMOR_PROFILE_PATH],
        ]);
      }),
    );

    it.effect("does not treat a failed profile load as successful setup", () =>
      Effect.gen(function* () {
        const machine = sandboxHost({
          restricted: true,
          root: true,
          profile: "site policy",
          parserExit: 1,
        });
        expect(yield* machine.run.pipe(Effect.flip)).toMatchObject({
          _tag: "BrowserSetupStepError",
        });
        expect(machine.writes).toEqual([]);
      }),
    );

    it.effect("does not require root for an installed profile", () =>
      Effect.gen(function* () {
        const machine = sandboxHost({ restricted: true, profile: "site policy" });
        yield* machine.run;
        expect(machine.commands).toEqual([]);
        expect(machine.writes).toEqual([]);
      }),
    );

    it.effect("does not configure non-Linux hosts", () =>
      Effect.gen(function* () {
        const machine = sandboxHost({ platform: "darwin", restricted: true, root: true });
        yield* machine.run;
        expect(machine.commands).toEqual([]);
        expect(machine.writes).toEqual([]);
      }),
    );
  });
});

const OAUTH_URL = "https://github.com/login/device?code=AB&next=/";
const inThread = (url: string) =>
  `Opened in T3 Code's browser. If the page does not load, use this URL: ${url}`;
const onHost = (url: string) =>
  `Opened in this host's default browser. If no page opens, use this URL: ${url}`;
const nowhere = (url: string) => `No browser could open the page. Use this URL: ${url}`;

it.effect.each([
  {
    label: "opens a web page in the terminal's thread",
    env: { T3CODE_THREAD_ID: "thread-1", BROWSER: "/t3/bin/t3-browser" },
    url: OAUTH_URL,
    thread: "app" as const,
    hostFails: false,
    expected: { thread: [OAUTH_URL], host: [], printed: [inThread(OAUTH_URL)] },
  },
  {
    label: "opens on this host when the server says links open there",
    env: { T3CODE_THREAD_ID: "thread-1", BROWSER: "/t3/bin/t3-browser" },
    url: OAUTH_URL,
    thread: "system" as const,
    hostFails: false,
    expected: { thread: [OAUTH_URL], host: [OAUTH_URL], printed: [onHost(OAUTH_URL)] },
  },
  {
    label: "opens on this host when T3 cannot",
    env: { T3CODE_THREAD_ID: "thread-1", BROWSER: "/t3/bin/t3-browser", Browser: "x" },
    url: OAUTH_URL,
    thread: "fails" as const,
    hostFails: false,
    expected: { thread: [OAUTH_URL], host: [OAUTH_URL], printed: [onHost(OAUTH_URL)] },
  },
  {
    label: "opens on this host outside a thread's terminal",
    env: { BROWSER: "/t3/bin/t3-browser" },
    url: OAUTH_URL,
    thread: "app" as const,
    hostFails: false,
    expected: { thread: [], host: [OAUTH_URL], printed: [onHost(OAUTH_URL)] },
  },
  ...["file:///tmp/report.html", "javascript:alert(1)", "example.com"].map((url) => ({
    label: `leaves ${url} to this host`,
    env: { T3CODE_THREAD_ID: "thread-1" },
    url,
    thread: "app" as const,
    hostFails: false,
    expected: { thread: [], host: [url], printed: [onHost(url)] },
  })),
  {
    label: "prints the URL when no browser can open it",
    env: { T3CODE_THREAD_ID: "thread-1" },
    url: OAUTH_URL,
    thread: "fails" as const,
    hostFails: true,
    expected: { thread: [OAUTH_URL], host: [OAUTH_URL], printed: [nowhere(OAUTH_URL)] },
  },
])("t3 browser open $label", (input) =>
  Effect.gen(function* () {
    const thread: Array<string> = [];
    const host: Array<string> = [];
    yield* openBrowserUrl({
      url: input.url,
      openInThread: (threadId: ThreadId, url) =>
        Effect.gen(function* () {
          expect(threadId).toBe("thread-1");
          thread.push(url);
          if (input.thread === "fails") return yield* Effect.fail("unreachable");
          return input.thread;
        }),
      openOnHost: (url) =>
        Effect.gen(function* () {
          // The host opener must not hand the URL back to this command through $BROWSER.
          const env = yield* HostProcess.Environment;
          expect(Object.keys(env).filter((key) => key.toUpperCase() === "BROWSER")).toEqual([]);
          host.push(url);
          if (input.hostFails) return yield* Effect.fail("no opener");
        }),
    }).pipe(Effect.provideService(HostProcess.Environment, input.env));
    expect({ thread, host, printed: yield* TestConsole.errorLines }).toEqual(input.expected);
  }).pipe(Effect.provide(Layer.fresh(TestConsole.layer))),
);
