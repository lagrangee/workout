// @ts-nocheck

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveTrainingPlanLocal } from "../src/training-plan-local.js";
import { McpBridge, WorkoutApiClient } from "../mcp/bridge.mjs";

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

function addLocalDays(value, days) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function mondayOf(value) {
  const day = new Date(`${value}T00:00:00Z`).getUTCDay();
  return addLocalDays(value, -(day === 0 ? 6 : day - 1));
}

function effectivePlan(packages, options = {}) {
  const generatedAt = options.generatedAt ?? "2026-08-08T00:00:00.000Z";
  const firstDate = options.from ?? mondayOf(packages[0]?.effective_from ?? "2026-08-03");
  const finalPackageDate = packages.length ? addLocalDays(packages.at(-1).effective_from, 6) : firstDate;
  const finalMonday = mondayOf(options.to ?? finalPackageDate);
  const finalDate = options.to ?? addLocalDays(finalMonday, 6);
  const prescriptions = {};
  const entries = [];
  for (let date = firstDate; date <= finalDate; date = addLocalDays(date, 1)) {
    entries.push({ date, weekday: WEEKDAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7], kind: "no_plan", title: null, module_count: null, estimated_duration_min: null, prescription_ref: null, source_ref: `plan:${date}:no_plan` });
  }
  for (const packageValue of packages) {
    for (let offset = 0; offset < 7; offset += 1) {
      const date = addLocalDays(packageValue.effective_from, offset);
      const entry = entries.find((candidate) => candidate.date === date);
      if (!entry) continue;
      const slot = packageValue.week[entry.weekday];
      if (slot?.kind === "workout") {
        const ref = `prescription:${packageValue.effective_from}:${entry.weekday}`;
        prescriptions[ref] = { prescription_ref: ref, ...slot };
        Object.assign(entry, { kind: "workout", title: slot.title, module_count: slot.blocks.length, estimated_duration_min: slot.estimated_duration_min, prescription_ref: ref, source_ref: `plan:${date}:workout` });
      } else if (slot?.kind === "rest") {
        Object.assign(entry, { kind: "rest", source_ref: `plan:${date}:rest` });
      } else {
        Object.assign(entry, { kind: "no_plan", source_ref: `plan:${date}:no_plan` });
      }
    }
  }
  return { schema_version: 2, generated_at: generatedAt, data_as_of: generatedAt, from: firstDate, to: finalDate, timezone: "Asia/Shanghai", period: { from: firstDate, to: finalDate, timezone: "Asia/Shanghai", includes_from: true, includes_to: true, includes_current_date: true, current_date_may_be_incomplete: true }, training_version: 1, source_ref: "plan", entries, prescriptions };
}

test("workout MCP exposes exactly the typed tools", async () => {
  assert.throws(() => new WorkoutApiClient({ origin: "http://workout.example", token: "local-test-token" }), /HTTPS/);
  assert.throws(() => new WorkoutApiClient({ origin: "https://workout.example?unexpected=1", token: "local-test-token" }), /query or hash/);
  const client = new WorkoutApiClient({ origin: "https://workout.example", token: "local-test-token", fetchImpl: async () => new Response(JSON.stringify({ ok: true })) });
  await assert.rejects(() => client.getSchedule({ expand: "" }), /** @param {any} error */ (error) => error.code === "invalid_arguments");
  const bridge = new McpBridge({ client });
  const listed = await bridge.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.deepEqual(listed.result.tools.map((tool) => tool.name), ["workout_get_overview", "workout_get_plan", "workout_save_plan_local", "workout_get_schedule", "workout_list_sessions", "workout_get_session", "workout_get_progress", "workout_get_exercise_history", "workout_validate_plan_update", "workout_apply_plan_update", "workout_validate_plan_update_batch", "workout_apply_plan_update_batch", "workout_validate_planned_day_move", "workout_apply_planned_day_move"]);
  assert.equal(listed.result.tools.some((tool) => tool.name === "http_request"), false);
  assert.equal(listed.result.tools.filter((tool) => !tool.name.startsWith("workout_apply_") && tool.name !== "workout_save_plan_local").every((tool) => tool.annotations.readOnlyHint === true), true);
  assert.equal(listed.result.tools.find((tool) => tool.name === "workout_save_plan_local").annotations.readOnlyHint, false);
  assert.equal(listed.result.tools.find((tool) => tool.name === "workout_save_plan_local").annotations.destructiveHint, true);
  assert.equal(listed.result.tools.find((tool) => tool.name === "workout_apply_plan_update").annotations.readOnlyHint, false);
  assert.equal(listed.result.tools.find((tool) => tool.name === "workout_apply_plan_update_batch").annotations.readOnlyHint, false);
  assert.equal(listed.result.tools.find((tool) => tool.name === "workout_apply_planned_day_move").annotations.readOnlyHint, false);
});

test("workout_save_plan_local reads the live Plan once and writes the configured vault", async () => {
  const archiveDir = await mkdtemp(join(tmpdir(), "workout-mcp-plan-local-"));
  const plan = effectivePlan([], { from: "2026-08-31", to: "2026-09-06", generatedAt: "2026-09-03T02:00:00.000Z" });
  let requests = 0;
  try {
    const client = new WorkoutApiClient({
      origin: "https://workout.example",
      token: "local-test-token",
      archiveDir,
      localPlanWriter: saveTrainingPlanLocal,
      fetchImpl: async (url) => {
        requests += 1;
        assert.equal(String(url), "https://workout.example/api/agent/v1/plan");
        return new Response(JSON.stringify(plan), { headers: { "Content-Type": "application/json" } });
      },
    });
    const bridge = new McpBridge({ client });
    const result = await bridge.handleMessage({ jsonrpc: "2.0", id: 90, method: "tools/call", params: { name: "workout_save_plan_local", arguments: {} } });
    assert.equal(result.result.isError, undefined);
    assert.equal(result.result.structuredContent.status, "none");
    assert.equal(result.result.structuredContent.readback.status, "verified");
    assert.equal(requests, 1);
    assert.deepEqual(JSON.parse(await readFile(join(archiveDir, ".sync/plan2local/effective.json"), "utf8")), plan);
  } finally {
    await rm(archiveDir, { recursive: true, force: true });
  }

  const unavailable = new McpBridge({ client: new WorkoutApiClient({ origin: "https://workout.example", token: "local-test-token", fetchImpl: async () => new Response(JSON.stringify(plan)) }) });
  const failed = await unavailable.handleMessage({ jsonrpc: "2.0", id: 91, method: "tools/call", params: { name: "workout_save_plan_local", arguments: {} } });
  assert.equal(failed.result.isError, true);
  assert.equal(failed.result.structuredContent.error.code, "local_archive_unavailable");
});

test("workout MCP maps typed calls to authenticated Agent API reads and preserves errors", async () => {
  const requests = [];
  const client = new WorkoutApiClient({
    origin: "https://workout.example/",
    token: "local-test-token",
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).includes("schedule")) return new Response(JSON.stringify({ error: { code: "invalid_period", message: "from and to are required", details: [] } }), { status: 400, headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify({ schema_version: 1, data_as_of: "2026-08-07T00:00:00.000Z", ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  const bridge = new McpBridge({ client });
  const plan = await bridge.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "workout_get_plan", arguments: {} } });
  assert.equal(plan.result.isError, undefined);
  assert.deepEqual(plan.result.structuredContent, { schema_version: 1, data_as_of: "2026-08-07T00:00:00.000Z", ok: true });
  assert.equal(requests[0].url, "https://workout.example/api/agent/v1/plan");
  assert.equal(requests[0].options.headers.Authorization, "Bearer local-test-token");

  const schedule = await bridge.handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "workout_get_schedule", arguments: { from: "2026-08-01", to: "2026-08-02" } } });
  assert.equal(schedule.result.isError, true);
  assert.equal(schedule.result.structuredContent.error.code, "invalid_period");
  assert.equal(requests[1].url, "https://workout.example/api/agent/v1/schedule?from=2026-08-01&to=2026-08-02");

  const unknownArgument = await bridge.handleMessage({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "workout_get_plan", arguments: { athlete_key: "athlete-b" } } });
  assert.equal(unknownArgument.error.code, -32602);
  const wrongType = await bridge.handleMessage({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "workout_get_schedule", arguments: { from: "2026-08-01", to: true } } });
  assert.equal(wrongType.error.code, -32602);
  assert.equal(requests.length, 2);

  const invalidJsonBridge = new McpBridge({ client: new WorkoutApiClient({ origin: "https://workout.example", token: "local-test-token", fetchImpl: async () => new Response("not-json", { status: 200 }) }) });
  const invalidJson = await invalidJsonBridge.handleMessage({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "workout_get_plan", arguments: {} } });
  assert.equal(invalidJson.result.isError, true);
  assert.equal(invalidJson.result.structuredContent.error.code, "invalid_response");
});

test("workout MCP maps Session, progress, and Exercise history arguments without retries", async () => {
  const requests = [];
  const client = new WorkoutApiClient({
    origin: "https://workout.example",
    token: "local-test-token",
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      return new Response(JSON.stringify({ schema_version: 1, training_version: 4, data_as_of: "2026-08-08T00:00:00.000Z", items: [], page: { next_cursor: "next" } }), { headers: { "Content-Type": "application/json" } });
    },
  });
  const bridge = new McpBridge({ client });

  const sessions = await bridge.handleMessage({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "workout_list_sessions", arguments: { from: "2026-08-01", to: "2026-08-08", limit: 2, cursor: "opaque cursor", status: "partial", exercise_id: "split_squat" } } });
  assert.equal(sessions.result.structuredContent.training_version, 4);
  assert.equal(new URL(requests[0].url).pathname, "/api/agent/v1/sessions");
  assert.equal(new URL(requests[0].url).searchParams.get("cursor"), "opaque cursor");
  assert.equal(new URL(requests[0].url).searchParams.get("limit"), "2");

  await bridge.handleMessage({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "workout_get_session", arguments: { session_key: "sess_1/opaque" } } });
  assert.equal(new URL(requests[1].url).pathname, "/api/agent/v1/sessions/sess_1%2Fopaque");

  await bridge.handleMessage({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "workout_get_progress", arguments: { preset: "all", bucket: "week" } } });
  assert.equal(new URL(requests[2].url).searchParams.get("preset"), "all");
  assert.equal(new URL(requests[2].url).searchParams.get("bucket"), "week");

  await bridge.handleMessage({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "workout_get_exercise_history", arguments: { exercise_id: "split_squat", range: "12w" } } });
  assert.equal(new URL(requests[3].url).pathname, "/api/agent/v1/exercises/split_squat");
  assert.equal(new URL(requests[3].url).searchParams.get("range"), "12w");
  assert.equal(requests.every((request) => request.options.headers.Authorization === "Bearer local-test-token"), true);
  assert.equal(requests.length, 4);
});

test("workout MCP preserves typed history errors and never retries stale reads", async () => {
  const responses = [
    { status: 400, body: { error: { code: "invalid_cursor", message: "Cursor expired", details: [] } } },
    { status: 409, body: { error: { code: "training_version_changed", message: "Restart from page one", details: [] } } },
    { status: 404, body: { error: { code: "not_found", message: "Not found", details: [] } } },
  ];
  let calls = 0;
  const client = new WorkoutApiClient({
    origin: "https://workout.example",
    token: "local-test-token",
    fetchImpl: async () => {
      const response = responses[calls++];
      return new Response(JSON.stringify(response.body), { status: response.status, headers: { "Content-Type": "application/json" } });
    },
  });
  const bridge = new McpBridge({ client });

  const invalidCursor = await bridge.handleMessage({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "workout_list_sessions", arguments: { cursor: "expired" } } });
  assert.equal(invalidCursor.result.isError, true);
  assert.equal(invalidCursor.result.structuredContent.error.code, "invalid_cursor");
  assert.equal(invalidCursor.result.structuredContent.status, 400);

  const changed = await bridge.handleMessage({ jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "workout_list_sessions", arguments: { cursor: "stale" } } });
  assert.equal(changed.result.isError, true);
  assert.equal(changed.result.structuredContent.error.code, "training_version_changed");
  assert.equal(changed.result.structuredContent.status, 409);

  const missing = await bridge.handleMessage({ jsonrpc: "2.0", id: 13, method: "tools/call", params: { name: "workout_get_session", arguments: { session_key: "missing" } } });
  assert.equal(missing.result.isError, true);
  assert.equal(missing.result.structuredContent.error.code, "not_found");
  assert.equal(missing.result.structuredContent.status, 404);
  assert.equal(calls, 3);
});

test("workout MCP serializes a typed Plan Update Package for non-mutating validation", async () => {
  const requests = [];
  const packageValue = { schema_version: 2, effective_from: "2026-08-09", week: { monday: null, tuesday: null, wednesday: null, thursday: null, friday: null, saturday: null, sunday: null } };
  const client = new WorkoutApiClient({
    origin: "https://workout.example",
    token: "local-test-token",
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      return new Response(JSON.stringify({ schema_version: 1, valid: true, source_ref: "plan-update:validation", preview: { effective_from: "2026-08-09", week: packageValue.week, changed_weekday_slot_count: 1 } }), { headers: { "Content-Type": "application/json" } });
    },
  });
  const bridge = new McpBridge({ client });
  const result = await bridge.handleMessage({ jsonrpc: "2.0", id: 14, method: "tools/call", params: { name: "workout_validate_plan_update", arguments: { package: packageValue } } });
  assert.equal(result.result.structuredContent.valid, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://workout.example/api/agent/v1/plan-updates/validate");
  assert.equal(requests[0].options.method, "POST");
  assert.equal(requests[0].options.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(requests[0].options.body), { package_text: JSON.stringify(packageValue) });

  const wrongType = await bridge.handleMessage({ jsonrpc: "2.0", id: 15, method: "tools/call", params: { name: "workout_validate_plan_update", arguments: { package: [] } } });
  assert.equal(wrongType.error.code, -32602);
  assert.equal(requests.length, 1);

  const incomplete = await bridge.handleMessage({ jsonrpc: "2.0", id: 16, method: "tools/call", params: { name: "workout_validate_plan_update", arguments: { package: {} } } });
  assert.equal(incomplete.error.code, -32602);
  assert.equal(requests.length, 1);

  const nestedUnknown = JSON.parse(JSON.stringify(packageValue));
  nestedUnknown.week.monday = { kind: "rest", unexpected: true };
  const nestedUnknownResult = await bridge.handleMessage({ jsonrpc: "2.0", id: 17, method: "tools/call", params: { name: "workout_validate_plan_update", arguments: { package: nestedUnknown } } });
  assert.equal(nestedUnknownResult.error.code, -32602);
  assert.equal(requests.length, 1);

  const nestedPrototype = JSON.parse(JSON.stringify(packageValue));
  nestedPrototype.week.monday = JSON.parse('{"kind":"rest","__proto__":true}');
  const nestedPrototypeResult = await bridge.handleMessage({ jsonrpc: "2.0", id: 18, method: "tools/call", params: { name: "workout_validate_plan_update", arguments: { package: nestedPrototype } } });
  assert.equal(nestedPrototypeResult.error.code, -32602);
  assert.equal(requests.length, 1);

  const topLevelConstructor = JSON.parse(JSON.stringify(packageValue));
  topLevelConstructor.constructor = true;
  const topLevelConstructorResult = await bridge.handleMessage({ jsonrpc: "2.0", id: 19, method: "tools/call", params: { name: "workout_validate_plan_update", arguments: { package: topLevelConstructor } } });
  assert.equal(topLevelConstructorResult.error.code, -32602);
  assert.equal(requests.length, 1);

  const incompleteWorkout = JSON.parse(JSON.stringify(packageValue));
  incompleteWorkout.week.monday = { kind: "workout" };
  const incompleteWorkoutResult = await bridge.handleMessage({ jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "workout_validate_plan_update", arguments: { package: incompleteWorkout } } });
  assert.equal(incompleteWorkoutResult.error.code, -32602);
  assert.equal(requests.length, 1);
});

test("workout MCP accepts and preserves an optional COROS route recording intent", async () => {
  const requests = [];
  const routeSlot = {
    kind: "workout",
    title: "香山鸡腿线",
    start_time: "08:30",
    estimated_duration_min: 150,
    recording_intent: { schema_version: 1, source: "coros", sport_type: 102, route_key: "香山鸡腿线" },
    blocks: [{
      title: "越野专项",
      exercises: [{
        occurrence_key: "chicken_line_trail",
        exercise_id: "trail_run_hike",
        execution_mode: "none",
        sets: [{ set_id: "chicken_line_1", ordinal: 1, target: { metric: "duration_sec", value: 9000 }, resistance: { mode: "bodyweight" }, tempo: null, rest_after_sec: null }],
      }],
    }],
  };
  const packageValue = { schema_version: 2, effective_from: "2026-08-24", week: { monday: null, tuesday: null, wednesday: routeSlot, thursday: null, friday: null, saturday: null, sunday: null } };
  const client = new WorkoutApiClient({
    origin: "https://workout.example",
    token: "local-test-token",
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).endsWith("/plan-updates/apply")) return new Response(JSON.stringify({ schema_version: 1, applied: true, effective_from: packageValue.effective_from, package_digest: "a".repeat(64), base_plan_digest: "b".repeat(64) }), { headers: { "Content-Type": "application/json" } });
      if (String(url).endsWith("/plan")) return new Response(JSON.stringify(effectivePlan([packageValue])), { headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify({ schema_version: 1, valid: true, source_ref: "plan-update:validation", preview: packageValue, package_digest: "a".repeat(64), base_plan_digest: "b".repeat(64) }), { headers: { "Content-Type": "application/json" } });
    },
  });
  const bridge = new McpBridge({ client });

  const validation = await bridge.handleMessage({ jsonrpc: "2.0", id: 141, method: "tools/call", params: { name: "workout_validate_plan_update", arguments: { package: packageValue } } });
  assert.equal(validation.result.structuredContent.valid, true);
  assert.deepEqual(JSON.parse(requests[0].options.body), { package_text: JSON.stringify(packageValue) });

  const applied = await bridge.handleMessage({ jsonrpc: "2.0", id: 142, method: "tools/call", params: { name: "workout_apply_plan_update", arguments: { package: packageValue, package_digest: "a".repeat(64), base_plan_digest: "b".repeat(64), confirmed: true, idempotency_key: "route-recording-apply" } } });
  assert.equal(applied.result.structuredContent.applied, true);
  assert.equal(applied.result.structuredContent.readback.status, "verified");
  assert.deepEqual(Object.values(applied.result.structuredContent.readback.plan.prescriptions)[0].recording_intent, routeSlot.recording_intent);
});

test("workout MCP applies a confirmed package and verifies it with one effective Plan readback", async () => {
  const requests = [];
  const packageValue = { schema_version: 2, effective_from: "2026-08-09", week: { monday: null, tuesday: { kind: "rest" }, wednesday: null, thursday: null, friday: null, saturday: null, sunday: null } };
  const client = new WorkoutApiClient({
    origin: "https://workout.example",
    token: "local-test-token",
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).endsWith("/plan-updates/apply")) return new Response(JSON.stringify({ schema_version: 1, applied: true, effective_from: "2026-08-09", package_digest: "a".repeat(64), base_plan_digest: "b".repeat(64) }), { headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify(effectivePlan([packageValue])), { headers: { "Content-Type": "application/json" } });
    },
  });
  const bridge = new McpBridge({ client });
  const result = await bridge.handleMessage({ jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "workout_apply_plan_update", arguments: { package: packageValue, package_digest: "a".repeat(64), base_plan_digest: "b".repeat(64), confirmed: true, idempotency_key: "apply-1" } } });
  assert.equal(result.result.structuredContent.applied, true);
  assert.equal(result.result.structuredContent.readback.status, "verified");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "https://workout.example/api/agent/v1/plan-updates/apply");
  assert.equal(requests[0].options.headers.Authorization, "Bearer local-test-token");
  assert.equal(requests[0].options.headers["Idempotency-Key"], "apply-1");
  assert.deepEqual(JSON.parse(requests[0].options.body), { package_text: JSON.stringify(packageValue), package_digest: "a".repeat(64), base_plan_digest: "b".repeat(64), confirmed: true });
  assert.equal(requests[1].url, "https://workout.example/api/agent/v1/plan");

  const missingDigest = await bridge.handleMessage({ jsonrpc: "2.0", id: 22, method: "tools/call", params: { name: "workout_apply_plan_update", arguments: { package: packageValue, base_plan_digest: "b".repeat(64), confirmed: true, idempotency_key: "apply-2" } } });
  assert.equal(missingDigest.error.code, -32602);
  const unconfirmed = await bridge.handleMessage({ jsonrpc: "2.0", id: 23, method: "tools/call", params: { name: "workout_apply_plan_update", arguments: { package: packageValue, package_digest: "a".repeat(64), base_plan_digest: "b".repeat(64), confirmed: false, idempotency_key: "apply-3" } } });
  assert.equal(unconfirmed.error.code, -32602);
  const missingKey = await bridge.handleMessage({ jsonrpc: "2.0", id: 24, method: "tools/call", params: { name: "workout_apply_plan_update", arguments: { package: packageValue, package_digest: "a".repeat(64), base_plan_digest: "b".repeat(64), confirmed: true, idempotency_key: "" } } });
  assert.equal(missingKey.error.code, -32602);
  assert.equal(requests.length, 2);
});

test("workout MCP validates and atomically applies a typed four-week batch with full readback", async () => {
  const requests = [];
  const emptyWeek = { monday: null, tuesday: null, wednesday: null, thursday: null, friday: null, saturday: null, sunday: { kind: "rest" } };
  const batch = { schema_version: 1, updates: [0, 1, 2, 3].map((index) => ({ schema_version: 2, effective_from: `2026-08-${10 + index * 7}`, week: emptyWeek })) };
  const client = new WorkoutApiClient({
    origin: "https://workout.example",
    token: "local-test-token",
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).endsWith("/plan-update-batches/validate")) return new Response(JSON.stringify({ valid: true, batch_digest: "a".repeat(64), base_plan_digest: "b".repeat(64) }), { headers: { "Content-Type": "application/json" } });
      if (String(url).endsWith("/plan-update-batches/apply")) return new Response(JSON.stringify({ applied: true, from: "2026-08-10", to: "2026-09-06", update_count: 4 }), { headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify(effectivePlan(batch.updates)), { headers: { "Content-Type": "application/json" } });
    },
  });
  const bridge = new McpBridge({ client });
  const validation = await bridge.handleMessage({ jsonrpc: "2.0", id: 25, method: "tools/call", params: { name: "workout_validate_plan_update_batch", arguments: { batch } } });
  assert.equal(validation.result.structuredContent.valid, true);
  assert.deepEqual(JSON.parse(requests[0].options.body), { batch_text: JSON.stringify(batch) });

  const applied = await bridge.handleMessage({ jsonrpc: "2.0", id: 26, method: "tools/call", params: { name: "workout_apply_plan_update_batch", arguments: { batch, batch_digest: "a".repeat(64), base_plan_digest: "b".repeat(64), confirmed: true, idempotency_key: "batch-apply-1" } } });
  assert.equal(applied.result.structuredContent.readback.status, "verified");
  assert.equal(requests[1].url, "https://workout.example/api/agent/v1/plan-update-batches/apply");
  assert.equal(requests[1].options.headers["Idempotency-Key"], "batch-apply-1");
  assert.equal(requests[2].url, "https://workout.example/api/agent/v1/plan");
});

test("workout MCP readback verifies only the effective dated winner", async () => {
  const emptyWeek = { monday: null, tuesday: null, wednesday: null, thursday: null, friday: null, saturday: null, sunday: { kind: "rest" } };
  const update = { schema_version: 2, effective_from: "2026-08-10", week: emptyWeek };
  const client = new WorkoutApiClient({
    origin: "https://workout.example",
    token: "local-test-token",
    fetchImpl: async (url) => {
      if (String(url).endsWith("/plan-updates/apply")) return new Response(JSON.stringify({ applied: true, effective_from: update.effective_from }), { headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify(effectivePlan([update])), { headers: { "Content-Type": "application/json" } });
    },
  });
  const bridge = new McpBridge({ client });
  const applied = await bridge.handleMessage({ jsonrpc: "2.0", id: 27, method: "tools/call", params: { name: "workout_apply_plan_update", arguments: { package: update, package_digest: "a".repeat(64), base_plan_digest: "b".repeat(64), confirmed: true, idempotency_key: "winning-revision-readback" } } });

  assert.equal(applied.result.structuredContent.readback.status, "verified");
});

test("workout MCP applies a Planned Day move and verifies provenance plus the full prescription", async () => {
  const move = { source_date: "2026-08-29", target_date: "2026-08-30" };
  const prescription = {
    kind: "workout",
    title: "下肢力量与下坡耐受",
    start_time: "18:30",
    estimated_duration_min: 60,
    blocks: [{
      title: "主训练",
      exercises: [{
        occurrence_key: "split_squat_main",
        exercise_id: "split_squat",
        execution_mode: "per_side",
        sets: [{ set_id: "split_squat_1", ordinal: 1, target: { metric: "reps", value: 8 }, resistance_mode: "bodyweight", resistance_kg: null, tempo: null, rest_after_sec: 60 }],
      }],
    }],
  };
  const preview = {
    operation: "move",
    before: { source: { date: move.source_date, kind: "workout", prescription }, target: { date: move.target_date, kind: "rest", prescription: null } },
    after: { source: { date: move.source_date, kind: "rest" }, target: { date: move.target_date, kind: "workout", prescription } },
  };
  const requests = [];
  const client = new WorkoutApiClient({
    origin: "https://workout.example",
    token: "local-test-token",
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).endsWith("/planned-day-moves/validate")) return new Response(JSON.stringify({ valid: true, preview, move_digest: "a".repeat(64), base_plan_digest: "b".repeat(64) }), { headers: { "Content-Type": "application/json" } });
      if (String(url).endsWith("/planned-day-moves/apply")) return new Response(JSON.stringify({ applied: true, preview, source_date: move.source_date, target_date: move.target_date }), { headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify({
        from: move.source_date,
        to: move.target_date,
        entries: [
          { date: move.source_date, kind: "rest", is_overdue_unstarted: false, moved_to_date: move.target_date, prescription_ref: null },
          { date: move.target_date, kind: "workout", is_overdue_unstarted: false, moved_from_date: move.source_date, prescription_ref: "prescription:moved" },
        ],
        prescriptions: { "prescription:moved": { prescription_ref: "prescription:moved", ...prescription } },
      }), { headers: { "Content-Type": "application/json" } });
    },
  });
  const bridge = new McpBridge({ client });
  const validation = await bridge.handleMessage({ jsonrpc: "2.0", id: 27, method: "tools/call", params: { name: "workout_validate_planned_day_move", arguments: { move } } });
  assert.equal(validation.result.structuredContent.valid, true);
  const applied = await bridge.handleMessage({ jsonrpc: "2.0", id: 28, method: "tools/call", params: { name: "workout_apply_planned_day_move", arguments: { move, move_digest: "a".repeat(64), base_plan_digest: "b".repeat(64), confirmed: true, idempotency_key: "move-2026-08-29-to-30" } } });
  assert.equal(applied.result.structuredContent.readback.status, "verified");
  assert.equal(applied.result.structuredContent.readback.source.moved_to_date, move.target_date);
  assert.equal(applied.result.structuredContent.readback.target.moved_from_date, move.source_date);
  assert.equal(requests[1].options.headers["Idempotency-Key"], "move-2026-08-29-to-30");
});

test("workout MCP accepts an applied update when its dated result is effective", async () => {
  const packageValue = { schema_version: 2, effective_from: "2026-08-09", week: { monday: null, tuesday: { kind: "rest" }, wednesday: null, thursday: null, friday: null, saturday: null, sunday: null } };
  const client = new WorkoutApiClient({
    origin: "https://workout.example",
    token: "local-test-token",
    fetchImpl: async (url) => {
      if (String(url).endsWith("/plan-updates/apply")) return new Response(JSON.stringify({ applied: true, effective_from: "2026-08-09" }), { headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify(effectivePlan([packageValue])), { headers: { "Content-Type": "application/json" } });
    },
  });
  const result = await client.applyPlanUpdate({ package: packageValue, package_digest: "a".repeat(64), base_plan_digest: "b".repeat(64), confirmed: true, idempotency_key: "apply-current" });
  assert.equal(result.readback.status, "verified");
});

test("workout MCP preserves a successful apply when post-apply readback fails", async () => {
  let calls = 0;
  const packageValue = { schema_version: 2, effective_from: "2026-08-09", week: { monday: null, tuesday: { kind: "rest" }, wednesday: null, thursday: null, friday: null, saturday: null, sunday: null } };
  const client = new WorkoutApiClient({
    origin: "https://workout.example",
    token: "local-test-token",
    fetchImpl: async (url) => {
      calls += 1;
      if (String(url).endsWith("/plan-updates/apply")) return new Response(JSON.stringify({ applied: true, effective_from: "2026-08-09" }), { headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify({ error: { code: "readback_unavailable", message: "temporary", details: [] } }), { status: 503, headers: { "Content-Type": "application/json" } });
    },
  });
  const result = await client.applyPlanUpdate({ package: packageValue, package_digest: "a".repeat(64), base_plan_digest: "b".repeat(64), confirmed: true, idempotency_key: "apply-4" });
  assert.equal(result.applied, true);
  assert.equal(result.readback.status, "failed");
  assert.equal(result.readback.error.code, "readback_unavailable");
  assert.equal(calls, 2);
});

test("workout MCP reports a readback mismatch instead of claiming verification", async () => {
  const packageValue = { schema_version: 2, effective_from: "2026-08-09", week: { monday: null, tuesday: { kind: "rest" }, wednesday: null, thursday: { kind: "rest" }, friday: null, saturday: null, sunday: null } };
  const client = new WorkoutApiClient({
    origin: "https://workout.example",
    token: "local-test-token",
    fetchImpl: async (url) => {
      if (String(url).endsWith("/plan-updates/apply")) return new Response(JSON.stringify({ applied: true, effective_from: "2026-08-09" }), { headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify(effectivePlan([], { from: "2026-08-03", to: "2026-08-16" })), { headers: { "Content-Type": "application/json" } });
    },
  });
  const result = await client.applyPlanUpdate({ package: packageValue, package_digest: "a".repeat(64), base_plan_digest: "b".repeat(64), confirmed: true, idempotency_key: "apply-mismatch" });
  assert.equal(result.applied, true);
  assert.equal(result.readback.status, "failed");
  assert.equal(result.readback.error.code, "readback_mismatch");
});


test("portable cloud bridge omits local archive writer and rejects its invocation", async () => {
  const client = new WorkoutApiClient({ origin: "https://workout.example", token: "local-test-token", includeLocalArchive: false, fetchImpl: async () => new Response(JSON.stringify({ ok: true })) });
  const bridge = new McpBridge({ client });
  const tools = await bridge.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(tools.result.tools.some((tool) => tool.name === "workout_save_plan_local"), false);
  const call = await bridge.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "workout_save_plan_local", arguments: {} } });
  assert.ok(call.error);
  await assert.rejects(() => client.savePlanLocal(), /** @param {any} error */ (error) => error.code === "local_archive_unavailable");
});
