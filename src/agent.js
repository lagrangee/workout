// @ts-check

import { base64UrlEncode, constantTimeEqual, opaqueKey } from "./util.js";

/** @typedef {import("../types/interfaces.js").AgentState} AgentState */
/** @typedef {import("../types/interfaces.js").AgentStore} AgentStore */
/** @typedef {import("./types.js").WorkerEnv} WorkerEnv */

/** @typedef {import("./types.js").NamedAgentToken} NamedAgentToken */
/** @typedef {import("./types.js").AgentTokenScope} AgentTokenScope */

export const AGENT_WRITE_CAPABILITIES = ["plan:write", "plan-batch:write", "planned-day:move", "aerobic:write"];
const AGENT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,60}$/;

/** @param {WorkerEnv} env */
async function deriveHmacKeyBytes(env) {
  const value = env.AGENT_TOKEN_SECRET;
  if (!value) throw new Error("Missing required secret AGENT_TOKEN_SECRET");
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return new Uint8Array(digest);
}

/** @param {string} token @param {WorkerEnv} env */
export async function agentTokenDigest(token, env) {
  const key = await deriveHmacKeyBytes(env);
  const cryptoKey = await globalThis.crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await globalThis.crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function generateAgentToken() {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

/** @param {AgentState} state @param {WorkerEnv} env @param {Date} now */
export async function createAgentAccess(state, env, now) {
  const token = generateAgentToken();
  const previous = state.agent_access;
  const nowIso = now.toISOString();
  state.agent_access = {
    token_digest: await agentTokenDigest(token, env),
    created_at: previous?.created_at ?? nowIso,
    rotated_at: previous ? nowIso : null,
    revoked_at: null,
  };
  return { active: true, token, created_at: state.agent_access.created_at, rotated_at: state.agent_access.rotated_at, revoked_at: null, copy_available: true };
}

/** @param {AgentState} state @param {Date} now */
export function revokeAgentAccess(state, now) {
  if (!state.agent_access || state.agent_access.revoked_at) return { active: false, revoked: false, persist: false };
  state.agent_access.revoked_at = now.toISOString();
  return { active: false, revoked: true, persist: true };
}

/** @param {AgentState} state */
export function agentAccessStatus(state) {
  const access = state.agent_access;
  return {
    active: Boolean(access && !access.revoked_at),
    created_at: access?.created_at ?? null,
    rotated_at: access?.rotated_at ?? null,
    revoked_at: access?.revoked_at ?? null,
    tokens: (state.agent_tokens ?? []).map(namedTokenMetadata),
  };
}

/** @param {NamedAgentToken} entry */
function namedTokenMetadata(entry) {
  return { id: entry.id, name: entry.name, scope: entry.scope, created_at: entry.created_at };
}

/** @param {AgentState} state @param {WorkerEnv} env @param {Date} now @param {string} name @param {AgentTokenScope} scope */
export async function createNamedAgentToken(state, env, now, name, scope) {
  const token = generateAgentToken();
  const entry = { id: opaqueKey("agent"), name, scope, created_at: now.toISOString(), token_digest: await agentTokenDigest(token, env) };
  (state.agent_tokens ??= []).push(entry);
  return { ...namedTokenMetadata(entry), token, copy_available: true };
}

/** @param {AgentState} state @param {string} id */
export function revokeNamedAgentToken(state, id) {
  const entries = state.agent_tokens ?? [];
  const next = entries.filter((entry) => entry.id !== id);
  if (next.length === entries.length) return false;
  state.agent_tokens = next;
  return true;
}

/** @param {AgentState} state @param {string} digest */
export function agentScopeForDigest(state, digest) {
  const legacy = state.agent_access;
  if (legacy && !legacy.revoked_at && constantTimeEqual(legacy.token_digest, digest)) return "read_write";
  const entry = (state.agent_tokens ?? []).find((candidate) => constantTimeEqual(candidate.token_digest, digest));
  return entry?.scope === "read" || entry?.scope === "read_write" ? entry.scope : null;
}

/** @param {AgentStore} store @param {string} token @param {WorkerEnv} env */
export async function findAgentInStore(store, token, env) {
  if (typeof token !== "string" || !AGENT_TOKEN_PATTERN.test(token)) return null;
  const digest = await agentTokenDigest(token, env);
  const state = typeof store.findByAgentDigest === "function"
    ? await store.findByAgentDigest(digest)
    : (await store.all()).find((candidate) => agentScopeForDigest(candidate, digest)) ?? null;
  const scope = state && agentScopeForDigest(state, digest);
  return state && scope ? { state, digest, scope } : null;
}
