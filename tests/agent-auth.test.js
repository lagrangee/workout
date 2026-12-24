import test from "node:test";
import assert from "node:assert/strict";
import { appFixture, call, agentRequest as requestAgent, packageText, testAgentSecret } from "./helpers.js";

/** @param {any} handler @param {string|null} token @param {string} [path] @param {Record<string, string>} [headers] */
async function agentRequest(handler, token, path = "/api/agent/v1", headers = {}) {
  /** @type {Record<string, string>} */
  const requestHeaders = { ...headers };
  if (token) requestHeaders.Authorization = `Bearer ${token}`;
  const response = await handler.fetch(new Request(`https://workout.example${path}`, { headers: requestHeaders }), {
    LOCAL_AUTH: "true",
    PUBLIC_ORIGIN: "https://workout.example",
    AGENT_TOKEN_SECRET: testAgentSecret,
  });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { response, body };
}

/** @param {Response} response */
async function responseBody(response) { return response.json(); }

test("Agent Token lifecycle is isolated and cannot cross existing auth boundaries", async () => {
  const { handler, store } = appFixture();

  const missing = await agentRequest(handler, null);
  assert.equal(missing.response.status, 401);
  assert.deepEqual(missing.body.error, {
    code: "agent_unauthorized",
    message: "A valid Agent Token is required",
    details: [],
  });

  const missingMethod = await handler.fetch(new Request("https://workout.example/api/agent/v1", { method: "POST" }), { LOCAL_AUTH: "true", PUBLIC_ORIGIN: "https://workout.example", AGENT_TOKEN_SECRET: testAgentSecret });
  assert.equal(missingMethod.status, 401);

  const missingSelector = await agentRequest(handler, null, "/api/agent/v1?athlete=athlete-b@example.invalid");
  assert.equal(missingSelector.response.status, 401);

  const unconfigured = await handler.fetch(new Request("https://workout.example/api/agent/v1"), { ENVIRONMENT: "production", PRODUCTION_HOST: "workout.example" });
  assert.equal(unconfigured.status, 503);
  assert.equal((await responseBody(unconfigured)).error.code, "service_not_configured");

  const tampered = await agentRequest(handler, "A".repeat(43));
  assert.equal(tampered.response.status, 401);
  assert.equal(tampered.body.error.code, "agent_unauthorized");

  const created = await call(handler, "/api/private/agent-access", { method: "POST", body: "{}" });
  assert.equal(created.response.status, 201);
  assert.equal(typeof created.body.token, "string");
  assert.ok(created.body.token.length >= 40);
  const firstToken = created.body.token;

  const status = await call(handler, "/api/private/agent-access");
  assert.equal(status.response.status, 200);
  assert.equal(status.body.active, true);
  assert.equal(Object.hasOwn(status.body, "token"), false);
  assert.equal(Object.hasOwn(status.body, "token_digest"), false);
  assert.equal(created.body.revoked_at, null);

  const methodNotAllowed = await handler.fetch(new Request("https://workout.example/api/agent/v1", { method: "POST", headers: { Authorization: `Bearer ${firstToken}` } }), { LOCAL_AUTH: "true", PUBLIC_ORIGIN: "https://workout.example", AGENT_TOKEN_SECRET: testAgentSecret });
  assert.equal(methodNotAllowed.status, 405);
  assert.deepEqual(await responseBody(methodNotAllowed), { error: { code: "method_not_allowed", message: "Method not allowed", details: [] } });

  const agentMe = await agentRequest(handler, firstToken, "/api/agent/v1", {
    "x-athlete-email": "athlete-b@example.invalid",
  });
  assert.equal(agentMe.response.status, 200);
  assert.equal(agentMe.body.athlete.display_name, "Athlete A");
  assert.equal(Object.hasOwn(agentMe.body, "email"), false);

  const selected = await agentRequest(handler, firstToken, "/api/agent/v1?athlete=athlete-b@example.invalid");
  assert.equal(selected.response.status, 400);
  assert.equal(selected.body.error.code, "invalid_request");

  const privateWithAgentToken = await agentRequest(handler, firstToken, "/api/private/me");
  assert.equal(privateWithAgentToken.response.status, 401);
  assert.equal(privateWithAgentToken.body.error.code, "unauthorized");

  const coachWithAgentToken = await agentRequest(handler, firstToken, "/api/coach/v1");
  assert.equal(coachWithAgentToken.response.status, 404);

  await call(handler, "/api/private/coach-share", { method: "POST", headers: { "Idempotency-Key": "coach-share-agent-test" }, body: "{}" });
  const coachShare = await call(handler, "/api/private/coach-share");
  const coachResponse = await handler.fetch(new Request(coachShare.body.url), { LOCAL_AUTH: "true", PUBLIC_ORIGIN: "https://workout.example", AGENT_TOKEN_SECRET: testAgentSecret });
  assert.equal(coachResponse.status, 200);

  const athleteBCreated = await call(handler, "/api/private/agent-access", { method: "POST", body: "{}" }, "athlete-b@example.invalid");
  assert.equal(athleteBCreated.response.status, 201);
  assert.notEqual(athleteBCreated.body.token, firstToken);

  const rotated = await call(handler, "/api/private/agent-access", { method: "POST", body: "{}" });
  assert.equal(rotated.response.status, 201);
  assert.notEqual(rotated.body.token, firstToken);
  const secondToken = rotated.body.token;

  const oldToken = await agentRequest(handler, firstToken);
  assert.equal(oldToken.response.status, 401);
  assert.equal(oldToken.body.error.code, "agent_unauthorized");

  const newToken = await agentRequest(handler, secondToken);
  assert.equal(newToken.response.status, 200);
  assert.equal(newToken.body.athlete.display_name, "Athlete A");

  const bToken = await agentRequest(handler, athleteBCreated.body.token);
  assert.equal(bToken.response.status, 200);
  assert.equal(bToken.body.athlete.display_name, "Athlete B");

  const revoked = await call(handler, "/api/private/agent-access", { method: "DELETE" });
  assert.equal(revoked.response.status, 200);
  assert.equal(revoked.body.active, false);
  const revokedToken = await agentRequest(handler, secondToken);
  assert.equal(revokedToken.response.status, 401);

  const savedA = await store.getByEmail("athlete-a@example.invalid");
  const savedB = await store.getByEmail("athlete-b@example.invalid");
  assert.equal(Object.hasOwn(savedA.agent_access ?? {}, "token"), false);
  assert.equal(Object.hasOwn(savedB.agent_access ?? {}, "token"), false);
  assert.doesNotMatch(JSON.stringify(savedA), new RegExp(firstToken));
  assert.doesNotMatch(JSON.stringify(savedA), new RegExp(secondToken));
  assert.doesNotMatch(JSON.stringify(savedB), new RegExp(athleteBCreated.body.token));
});


test("independent named read and read_write tokens preserve legacy access and enforce mutation scope", async () => {
  const { handler, store } = appFixture();
  const path = "/api/private/agent-access";
  const legacy = (await call(handler, path, { method: "POST", body: "{}" })).body.token;
  const issue = (name, scope, email) => call(handler, path, { method: "POST", body: JSON.stringify({ name, scope }) }, email);
  const reader = await issue("Daily", "read");
  const writer = await issue("Dot", "read_write");
  assert.equal(reader.response.status, 201);
  assert.equal(writer.response.status, 201);
  assert.notEqual(reader.body.id, writer.body.id);
  assert.notEqual(reader.body.token, writer.body.token);
  assert.equal((await issue("daily", "read")).response.status, 409);
  assert.equal((await issue("Bad", "admin")).response.status, 400);
  const status = (await call(handler, path)).body;
  assert.equal(status.active, true);
  assert.deepEqual(status.tokens.map(({ name, scope }) => [name, scope]), [["Daily", "read"], ["Dot", "read_write"]]);
  assert.doesNotMatch(JSON.stringify(status), /token_digest|copy_available/);
  assert.deepEqual((await agentRequest(handler, reader.body.token)).body.capabilities, ["read"]);
  assert.ok((await agentRequest(handler, writer.body.token)).body.capabilities.includes("plan:write"));
  for (const token of [legacy, reader.body.token, writer.body.token]) assert.equal((await agentRequest(handler, token)).response.status, 200);
  const crossRevoke = await call(handler, `${path}?id=${reader.body.id}`, { method: "DELETE" }, "athlete-b@example.invalid");
  assert.equal(crossRevoke.response.status, 404);
  assert.equal((await agentRequest(handler, reader.body.token)).response.status, 200);
  const body = { package_text: packageText() };
  const post = (token, route, payload = {}, key = "scope-test") => requestAgent(handler, token, `/api/agent/v1/${route}`, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify(payload) });
  const preview = await post(reader.body.token, "plan-updates/validate", body);
  assert.equal(preview.response.status, 200);
  const apply = { ...body, package_digest: preview.body.package_digest, base_plan_digest: preview.body.base_plan_digest, confirmed: true };
  for (const route of ["plan-updates/apply", "plan-update-batches/apply", "planned-day-moves/apply", "aerobic/sync"]) {
    const forbidden = await post(reader.body.token, route, apply);
    assert.equal(forbidden.response.status, 403);
    assert.equal(forbidden.body.error.code, "agent_scope_forbidden");
  }
  const before = await store.getByEmail("athlete-a@example.invalid");
  assert.equal(before.plan_revisions.length, 1);
  const applied = await post(writer.body.token, "plan-updates/apply", apply);
  assert.equal(applied.response.status, 201);
  assert.equal(applied.body.applied, true);
  assert.equal((await agentRequest(handler, reader.body.token, "/api/agent/v1/plan")).response.status, 200);
  assert.equal((await call(handler, `${path}?id=${reader.body.id}`, { method: "DELETE" })).response.status, 200);
  assert.equal((await agentRequest(handler, reader.body.token)).response.status, 401);
  assert.equal((await agentRequest(handler, writer.body.token)).response.status, 200);
  assert.equal((await agentRequest(handler, legacy)).response.status, 200);
  const saved = await store.getByEmail("athlete-a@example.invalid");
  assert.equal(saved.plan_revisions.length, 2);
  assert.equal(saved.agent_tokens.length, 1);
  for (const token of [legacy, reader.body.token, writer.body.token]) assert.ok(!JSON.stringify(saved).includes(token));
  assert.equal((await call(handler, path, { method: "DELETE" })).response.status, 200);
  assert.equal((await agentRequest(handler, legacy)).response.status, 401);
  assert.equal((await agentRequest(handler, writer.body.token)).response.status, 200);
});


test("remote MCP uses bearer authorization and only advertises that Token's permitted tools", async () => {
  const { handler, store } = appFixture();
  const path = "/api/private/agent-access";
  const read = (await call(handler, path, { method: "POST", body: JSON.stringify({ name: "Read", scope: "read" }) })).body;
  const write = (await call(handler, path, { method: "POST", body: JSON.stringify({ name: "Write", scope: "read_write" }) })).body;
  const modernVersion = "2026-07-28";
  const mcp = (token, method, params = {}, modern = false, extraHeaders = {}) => {
    const headers = { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extraHeaders };
    if (modern) Object.assign(headers, { "MCP-Protocol-Version": modernVersion, "Mcp-Method": method, ...(method === "tools/call" ? { "Mcp-Name": params.name } : {}) });
    const request = { jsonrpc: "2.0", id: 1, method, params: { ...params, ...(modern ? { _meta: { "io.modelcontextprotocol/protocolVersion": modernVersion, "io.modelcontextprotocol/clientCapabilities": {} } } : {}) } };
    return requestAgent(handler, token ?? "", "/mcp", { method: "POST", headers, body: JSON.stringify(request) });
  };
  for (const method of ["server/discover", "initialize", "tools/list", "tools/call"]) assert.equal((await mcp(null, method)).response.status, 401);
  const discovery = await mcp(read.token, "server/discover", {}, true);
  assert.equal(discovery.response.status, 200);
  assert.ok(discovery.body.result.supportedVersions.includes(modernVersion));
  assert.equal(discovery.body.result.cacheScope, "private");
  const init = await mcp(write.token, "initialize", { protocolVersion: "2025-11-25" });
  assert.equal(init.body.result.protocolVersion, "2025-11-25");
  const readerList = await mcp(read.token, "tools/list", {}, true);
  assert.equal(readerList.response.status, 200);
  assert.ok(readerList.body.result.tools.every((tool) => tool.annotations.readOnlyHint));
  assert.ok(readerList.body.result.tools.some((tool) => tool.name === "workout_validate_plan_update"));
  const writerList = await mcp(write.token, "tools/list");
  assert.ok(writerList.body.result.tools.some((tool) => tool.name === "workout_apply_plan_update"));
  assert.ok(writerList.body.result.tools.every((tool) => tool.name !== "workout_save_plan_local"));
  const get = await mcp(read.token, "tools/call", { name: "workout_get_plan", arguments: {} }, true);
  assert.equal(get.response.status, 200);
  assert.ok(get.body.result.structuredContent);
  const forbid = await mcp(read.token, "tools/call", { name: "workout_apply_plan_update", arguments: {} });
  assert.equal(forbid.response.status, 403);
  const packageValue = { schema_version: 2, effective_from: "2026-08-31", week: { monday: { kind: "rest" }, tuesday: null, wednesday: null, thursday: null, friday: null, saturday: null, sunday: null } };
  const preview = await mcp(write.token, "tools/call", { name: "workout_validate_plan_update", arguments: { package: packageValue } });
  assert.equal(preview.response.status, 200);
  assert.equal(preview.body.result.isError, undefined);
  const evidence = preview.body.result.structuredContent;
  const applied = await mcp(write.token, "tools/call", { name: "workout_apply_plan_update", arguments: { package: packageValue, package_digest: evidence.package_digest, base_plan_digest: evidence.base_plan_digest, confirmed: true, idempotency_key: "remote-mcp-plan" } });
  assert.equal(applied.response.status, 200);
  assert.equal(applied.body.result.isError, undefined);
  assert.equal(applied.body.result.structuredContent.applied, true);
  assert.equal(applied.body.result.structuredContent.readback.status, "verified");
  assert.equal((await store.getByEmail("athlete-a@example.invalid")).plan_revisions.length, 2);
  assert.equal((await mcp(read.token, "tools/list", {}, false, { Origin: "https://untrusted.invalid" })).response.status, 403);
  await call(handler, `${path}?id=${read.id}`, { method: "DELETE" });
  assert.equal((await mcp(read.token, "tools/list")).response.status, 401);
  assert.equal((await mcp(write.token, "tools/list")).response.status, 200);
  for (const token of [read.token, write.token]) assert.ok(!JSON.stringify([discovery.body, init.body, readerList.body, writerList.body, get.body, applied.body]).includes(token));
});
