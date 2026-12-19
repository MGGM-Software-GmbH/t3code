import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const ORDERED_EVENT_TOPICS = ["cases", "xt_timer"] as const;
export type FogBugzEventTopic = (typeof ORDERED_EVENT_TOPICS)[number];

const DEFAULT_MAX_SSE_FRAME_CHARS = 64 * 1024;

export interface RawSseFrame {
  readonly event: string;
  readonly data: string;
  readonly id?: string;
}

const decodeReadyPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      serverInstanceId: Schema.NonEmptyString,
      personId: Schema.Int,
      topics: Schema.Array(Schema.String),
      ts: Schema.String,
    }),
  ),
);

const decodeResyncPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      reason: Schema.Literals(["gap", "restart", "pg_reconnected", "lagged"]),
      topics: Schema.Array(Schema.String),
      ts: Schema.String,
    }),
  ),
);

const decodeCasesChangedPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      kind: Schema.Literals(["assigned", "updated"]),
      ts: Schema.String,
    }),
  ),
);

const decodeXtTimerChangedPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ts: Schema.String,
    }),
  ),
);

export type FogBugzSseEvent =
  | {
      readonly type: "ready";
      readonly id?: string;
      readonly serverInstanceId: string;
      readonly personId: number;
      readonly topics: ReadonlyArray<string>;
      readonly ts: string;
    }
  | {
      readonly type: "resync";
      readonly id?: string;
      readonly reason: "gap" | "restart" | "pg_reconnected" | "lagged";
      readonly topics: ReadonlyArray<string>;
      readonly ts: string;
    }
  | {
      readonly type: "cases_changed";
      readonly id?: string;
      readonly kind: "assigned" | "updated";
      readonly ts: string;
    }
  | {
      readonly type: "xt_timer_changed";
      readonly id?: string;
      readonly ts: string;
    };

export type ParsedFogBugzSseEvent =
  | { readonly kind: "ok"; readonly event: FogBugzSseEvent }
  | { readonly kind: "ignore" }
  | { readonly kind: "invalid"; readonly eventType: string };

export type FogBugzEventStreamOutcome =
  | { readonly kind: "auth_error"; readonly status: 401 | 403 }
  | { readonly kind: "unsupported"; readonly status: 404 | 501 }
  | { readonly kind: "rate_limited"; readonly retryAfterMs: number | null }
  | {
      readonly kind: "retry";
      readonly reason:
        | "network"
        | "connect_timeout"
        | "http_status"
        | "invalid_content_type"
        | "empty_body"
        | "stream_error"
        | "stall_timeout"
        | "frame_too_large"
        | "eof";
      readonly status?: number;
    };

export function buildFogBugzEventsUrl(
  baseUrl: string,
  topics: ReadonlyArray<FogBugzEventTopic>,
): string {
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const endpoint = new URL("events/stream", normalizedBase);
  endpoint.search = "";
  endpoint.hash = "";
  const selected = ORDERED_EVENT_TOPICS.filter((topic) => topics.includes(topic));
  // Keep comma separators literal per SSE contract v1 instead of percent-encoding them.
  return `${endpoint.href}?topics=${selected.join(",")}`;
}

export function safeFogBugzOrigin(baseUrl: string): string {
  try {
    return new URL(baseUrl).origin;
  } catch {
    return "invalid";
  }
}

export function parseRetryAfterMs(headerValue: string | null, nowMs: number): number | null {
  if (headerValue === null) return null;
  const trimmed = headerValue.trim();
  if (trimmed.length === 0) return null;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? seconds * 1_000 : null;
  }
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp)) return null;
  return Math.max(0, timestamp - nowMs);
}

export function createSseParser(
  onFrame: (frame: RawSseFrame) => void,
  maxFrameChars = DEFAULT_MAX_SSE_FRAME_CHARS,
) {
  const decoder = new TextDecoder("utf-8");
  let started = false;
  let pendingCr = false;
  let lineBuffer = "";
  let eventType = "";
  let dataLines: string[] = [];
  let hasData = false;
  let eventId: string | undefined;
  let frameChars = 0;

  const processLine = (line: string): boolean => {
    if (line.length === 0) {
      if (hasData) {
        onFrame({
          event: eventType.length > 0 ? eventType : "message",
          data: dataLines.join("\n"),
          ...(eventId !== undefined ? { id: eventId } : {}),
        });
      }
      eventType = "";
      dataLines = [];
      hasData = false;
      eventId = undefined;
      frameChars = 0;
      return true;
    }
    if (line.startsWith(":")) {
      return true;
    }
    const colonIndex = line.indexOf(":");
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? "" : line.slice(colonIndex + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    frameChars += field.length + value.length;
    if (frameChars > maxFrameChars) {
      return false;
    }
    if (field === "event") {
      eventType = value;
    } else if (field === "data") {
      dataLines.push(value);
      hasData = true;
    } else if (field === "id" && value.length > 0 && !value.includes("\0")) {
      eventId = value;
    }
    return true;
  };

  return {
    push(chunk: Uint8Array): boolean {
      const text = decoder.decode(chunk, { stream: true });
      if (text.length === 0) return true;
      let startIndex = 0;
      if (pendingCr) {
        pendingCr = false;
        if (text.charCodeAt(0) === 0x0a) {
          startIndex = 1;
        }
      }
      if (!started && startIndex < text.length) {
        started = true;
        if (text.charCodeAt(startIndex) === 0xfeff) {
          startIndex += 1;
        }
      }
      let segmentStart = startIndex;
      for (let index = startIndex; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code !== 0x0d && code !== 0x0a) continue;
        if (lineBuffer.length + (index - segmentStart) > maxFrameChars) {
          return false;
        }
        const line = lineBuffer + text.slice(segmentStart, index);
        lineBuffer = "";
        if (!processLine(line)) {
          return false;
        }
        if (code === 0x0d) {
          if (index + 1 < text.length && text.charCodeAt(index + 1) === 0x0a) {
            index += 1;
          } else if (index + 1 === text.length) {
            pendingCr = true;
          }
        }
        segmentStart = index + 1;
      }
      if (segmentStart < text.length) {
        if (lineBuffer.length + (text.length - segmentStart) > maxFrameChars) {
          return false;
        }
        lineBuffer += text.slice(segmentStart);
      }
      return true;
    },
    flush(): void {
      // Incomplete trailing SSE events without a terminating blank line are discarded per spec.
      decoder.decode();
    },
  };
}

export function parseFogBugzSseEvent(frame: RawSseFrame): ParsedFogBugzSseEvent {
  const idPart = frame.id !== undefined ? { id: frame.id } : {};
  if (frame.event === "ready") {
    const parsed = decodeReadyPayload(frame.data);
    return Option.isSome(parsed)
      ? { kind: "ok", event: { type: "ready", ...idPart, ...parsed.value } }
      : { kind: "invalid", eventType: frame.event };
  }
  if (frame.event === "resync") {
    const parsed = decodeResyncPayload(frame.data);
    return Option.isSome(parsed)
      ? { kind: "ok", event: { type: "resync", ...idPart, ...parsed.value } }
      : { kind: "invalid", eventType: frame.event };
  }
  if (frame.event === "cases_changed") {
    const parsed = decodeCasesChangedPayload(frame.data);
    return Option.isSome(parsed)
      ? { kind: "ok", event: { type: "cases_changed", ...idPart, ...parsed.value } }
      : { kind: "invalid", eventType: frame.event };
  }
  if (frame.event === "xt_timer_changed") {
    const parsed = decodeXtTimerChangedPayload(frame.data);
    return Option.isSome(parsed)
      ? { kind: "ok", event: { type: "xt_timer_changed", ...idPart, ...parsed.value } }
      : { kind: "invalid", eventType: frame.event };
  }
  return { kind: "ignore" };
}

export interface OpenFogBugzEventStreamInput {
  readonly baseUrl: string;
  readonly token: string;
  readonly topics: ReadonlyArray<FogBugzEventTopic>;
  readonly lastEventId: string | null;
  readonly connectTimeoutMs: number;
  readonly stallTimeoutMs: number;
  readonly onEvent: (event: ParsedFogBugzSseEvent) => Effect.Effect<void>;
  readonly fetch?: typeof globalThis.fetch;
}

const cancelBody = (body: ReadableStream<Uint8Array> | null) =>
  Effect.sync(() => {
    void body?.cancel().catch(() => undefined);
  });

export const openFogBugzEventStream = Effect.fn("FogBugzEvents.open")(function* (
  input: OpenFogBugzEventStreamInput,
): Effect.fn.Return<FogBugzEventStreamOutcome> {
  const fetchImpl = input.fetch ?? globalThis.fetch;
  const url = buildFogBugzEventsUrl(input.baseUrl, input.topics);
  // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- One fetch AbortSignal spans both handshake and per-chunk stall timeouts.
  const controller = new AbortController();
  const headers: Record<string, string> = {
    Accept: "text/event-stream",
    Authorization: `Bearer ${input.token}`,
  };
  if (input.lastEventId !== null) {
    headers["Last-Event-ID"] = input.lastEventId;
  }

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  return yield* Effect.gen(function* () {
    const responseResult = yield* Effect.callback<Response, "network">((resume) => {
      try {
        Promise.resolve(
          fetchImpl(url, {
            method: "GET",
            headers,
            redirect: "error",
            cache: "no-store",
            signal: controller.signal,
          }),
        ).then(
          (response) => resume(Effect.succeed(response)),
          () => resume(Effect.fail("network")),
        );
      } catch {
        resume(Effect.fail("network"));
      }
      return Effect.sync(() => {
        controller.abort();
      });
    }).pipe(
      Effect.timeoutOption(input.connectTimeoutMs),
      Effect.match({
        onFailure: () => ({ kind: "retry", reason: "network" }) as const,
        onSuccess: (maybeResponse) =>
          Option.isSome(maybeResponse)
            ? ({ kind: "response", response: maybeResponse.value } as const)
            : ({ kind: "retry", reason: "connect_timeout" } as const),
      }),
    );

    if (responseResult.kind === "retry") {
      return responseResult;
    }
    const { response } = responseResult;
    if (response.status === 401 || response.status === 403) {
      yield* cancelBody(response.body);
      return { kind: "auth_error", status: response.status } as const;
    }
    if (response.status === 404 || response.status === 501) {
      yield* cancelBody(response.body);
      return { kind: "unsupported", status: response.status } as const;
    }
    if (response.status === 429) {
      const nowMs = yield* Clock.currentTimeMillis;
      const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"), nowMs);
      yield* cancelBody(response.body);
      return { kind: "rate_limited", retryAfterMs } as const;
    }
    if (response.status !== 200) {
      yield* cancelBody(response.body);
      return { kind: "retry", reason: "http_status", status: response.status } as const;
    }
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (mediaType !== "text/event-stream") {
      yield* cancelBody(response.body);
      return { kind: "retry", reason: "invalid_content_type", status: response.status } as const;
    }
    if (response.body === null) {
      return { kind: "retry", reason: "empty_body", status: response.status } as const;
    }

    const activeReader = response.body.getReader();
    reader = activeReader;
    const pendingFrames: RawSseFrame[] = [];
    const parser = createSseParser((frame) => {
      pendingFrames.push(frame);
    });
    let deadlineMs = (yield* Clock.currentTimeMillis) + input.stallTimeoutMs;

    while (true) {
      const remainingMs = Math.max(0, deadlineMs - (yield* Clock.currentTimeMillis));
      const readResult = yield* Effect.callback<
        Awaited<ReturnType<typeof activeReader.read>>,
        "stream_error"
      >((resume) => {
        activeReader.read().then(
          (chunk) => resume(Effect.succeed(chunk)),
          () => resume(Effect.fail("stream_error")),
        );
        return Effect.sync(() => {
          controller.abort();
          void activeReader.cancel().catch(() => undefined);
        });
      }).pipe(
        Effect.timeoutOption(remainingMs),
        Effect.match({
          onFailure: () => ({ kind: "retry", reason: "stream_error" }) as const,
          onSuccess: (maybeChunk) =>
            Option.isSome(maybeChunk)
              ? ({ kind: "chunk", chunk: maybeChunk.value } as const)
              : ({ kind: "retry", reason: "stall_timeout" } as const),
        }),
      );

      if (readResult.kind === "retry") {
        return readResult;
      }
      if (readResult.chunk.done) {
        parser.flush();
        return { kind: "retry", reason: "eof" } as const;
      }
      if (readResult.chunk.value.byteLength === 0) {
        continue;
      }
      pendingFrames.length = 0;
      if (!parser.push(readResult.chunk.value)) {
        return { kind: "retry", reason: "frame_too_large" } as const;
      }
      for (const frame of pendingFrames) {
        yield* input.onEvent(parseFogBugzSseEvent(frame));
      }
      deadlineMs = (yield* Clock.currentTimeMillis) + input.stallTimeoutMs;
    }
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        controller.abort();
        if (reader !== null) {
          void reader.cancel().catch(() => undefined);
        }
      }),
    ),
  );
});
