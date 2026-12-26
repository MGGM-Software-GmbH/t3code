import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  ScheduledTaskSchedule,
  ScheduledTaskUpsertSchedule,
} from "./scheduledTask.ts";
const decodeSchedule = Schema.decodeUnknownSync(ScheduledTaskSchedule);
const decodeUpsertSchedule = Schema.decodeUnknownSync(ScheduledTaskUpsertSchedule);

describe("ScheduledTaskSchedule", () => {
  it("validates monthly weekday occurrences and permits clearing the restriction", () => {
    for (const weekOfMonth of [-1, 1, 2, 3, 4, 5, null]) {
      const schedule = { type: "fixed_time", timeOfDay: "09:00", weekdays: [3], weekOfMonth };
      expect(decodeUpsertSchedule(schedule)).toEqual(schedule);
      expect(decodeSchedule(schedule)).toEqual(schedule);
    }
    for (const weekOfMonth of [-2, 0, 6, 1.5, "1"]) {
      expect(() =>
        decodeUpsertSchedule({ type: "fixed_time", timeOfDay: "09:00", weekOfMonth }),
      ).toThrow();
    }
  });
  it("keeps legacy sub-minute persisted schedules readable", () => {
    expect(
      decodeSchedule({
        type: "interval",
        everyMs: MIN_SCHEDULED_TASK_INTERVAL_MS - 1,
      }),
    ).toEqual({
      type: "interval",
      everyMs: MIN_SCHEDULED_TASK_INTERVAL_MS - 1,
    });
  });

  it("accepts a one-time run only with an offset", () => {
    for (const runAt of ["2026-11-03T09:00Z", "2026-11-03T09:00:00.000-08:00"]) {
      expect(decodeUpsertSchedule({ type: "once", runAt })).toEqual({ type: "once", runAt });
    }
    for (const runAt of [
      "2026-11-03T09:00",
      "2026-13-03T09:00Z",
      "2026-02-30T09:00Z",
      "9999-12-31T23:30-01:00",
      "0000-01-01T00:00+00:01",
      "tomorrow",
    ]) {
      expect(() => decodeUpsertSchedule({ type: "once", runAt })).toThrow();
    }
  });
});

it.each(["literal", "{{body.bad", "{{unknown.field}}"])(
  "rejects invalid dedupe template %s",
  (replayKey) => {
    expect(() => decodeUpsertSchedule({ type: "webhook", dedupe: { replayKey } })).toThrow();
    expect(() =>
      decodeUpsertSchedule({ type: "webhook", dedupe: { coalesceKey: replayKey } }),
    ).toThrow();
  },
);

describe("WebhookFilterPath", () => {
  it.each(["body", "headers.x-event", "body.items[].name", "body.[].id"])(
    "accepts valid filter path %s",
    (path) => {
      expect(decodeUpsertSchedule({ type: "webhook", filters: [{ path, op: "exists" }] })).toEqual({
        type: "webhook",
        filters: [{ path, op: "exists" }],
      });
    },
  );

  it.each(["body.", "body..action", "body.action.", "query.", "body.a. .b", "unknown.action"])(
    "rejects invalid filter path %s on save",
    (path) => {
      expect(() =>
        decodeUpsertSchedule({ type: "webhook", filters: [{ path, op: "exists" }] }),
      ).toThrow();
    },
  );

  it.each(["body..action", "body.action."])("keeps legacy filter path %s readable", (path) => {
    expect(
      decodeSchedule({ type: "webhook", signature: null, filters: [{ path, op: "exists" }] }),
    ).toEqual({
      type: "webhook",
      signature: null,
      filters: [{ path, op: "exists" }],
    });
  });
});
