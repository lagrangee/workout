# Personal Agent API v1

## Purpose

The Personal Agent API is the authenticated, single-Athlete capability for a
local or cloud MCP adapter. It is separate from the unauthenticated Coach Share
API and supports independently revocable named Agent Tokens for one Athlete.

The API returns structured data only. It does not accept an Athlete selector,
does not expose a generic HTTP proxy, and does not return coaching analysis.

## Authentication

Agent API requests send the Token only in the HTTP header:

```text
Authorization: Bearer <agent-token>
```

The Worker derives exactly one Athlete from the Token. Missing, malformed,
unknown, rotated, and revoked values return the same `401` error:
`agent_unauthorized`. The API never accepts `athlete`, `athlete_key`, or
`email` query selectors.

The Token is created, rotated, inspected, and revoked through the
authenticated App boundary:

```text
POST   /api/private/agent-access       {"name":"Dot","scope":"read_write"}
GET    /api/private/agent-access
DELETE /api/private/agent-access?id=<token-id>
```

`POST` returns the complete Token only in that response. A named Token has an
opaque management ID, a label (1–60 characters), a scope (`read` or `read_write`),
and creation time. At most 16 named Tokens may be active; labels are unique
among active named Tokens, ignoring case. Revoke one using its ID (not the
bearer); other Tokens are unchanged. Rotate a named Token by creating its
replacement with a different name and revoking the old one after the new client
is verified. State retains secret-backed lookup digests; status returns only
metadata. The existing D1 lookup supports multiple digests per Athlete and is
updated atomically with authoritative state. No data migration is needed.

A `read` Token may call read resources and non-mutating validation endpoints;
it cannot apply a Plan update, batch, Planned Day move, or publish aerobic
projections. Those requests return `403 agent_scope_forbidden` before mutation.
A `read_write` Token allows existing write operations, without relaxing their
confirmation, digest, validation, idempotency, or freshness requirements.
Every mutation rechecks scope in its transaction and concurrent state changes
fail closed.

Compatibility: `POST` with an empty object still creates/rotates the older
unnamed `read_write` Token; `DELETE` without `id` revokes that legacy Token
only. Existing installations keep their bearer value and scope. These routes
are not used for new named Tokens.

## Remote MCP transport

The same Worker has a stateless `POST /mcp` Streamable HTTP endpoint for
remote Agent clients. Send an independently created Agent Token as an
`Authorization: Bearer` header; do not use a token-bearing URL, browser session,
or an OAuth registration flow. All discovery, listing and tool calls are
bearer-authenticated; `401` indicates missing or revoked access and the
read-only scope gets `403` for attempts to apply changes. The tool catalog is
filtered by scope: validation tools are non-mutating, the local archive tool
is not available and there is no arbitrary HTTP proxy. The portable MCP client
invokes the existing typed Agent API handlers in-process; actual write
validation and transaction behavior are unchanged. Apply tools still require
explicit confirmation, matching preview digests, and idempotency keys and
verify persisted state before claiming readback success.

The endpoint supports legacy `initialize` and `tools/list`/`tools/call` as
well as modern `server/discover` and per-request version and client-capability
metadata. Responses are private/no-store. There are no persistent sessions,
subscriptions or server-initiated requests. Cross-origin browser requests
are rejected. Use HTTPS and a client capable of configuring a private request
header. The endpoint is part of the existing Worker and requires no new Worker,
D1 database, migration, or secret type.

## Agent discovery

```text
GET /api/agent/v1
```

The token-authenticated manifest identifies the Athlete display name and
timezone, unit conventions, freshness timestamps, `training_version`,
`archive_version`, safe relative resource paths, and the explicit date rules. It contains no email,
database identity, digest, Token, Coach Share URL, or token-bearing URL.

The current read resources are:

```text
GET /api/agent/v1/overview
GET /api/agent/v1/plan
GET /api/agent/v1/schedule?from=YYYY-MM-DD&to=YYYY-MM-DD[&expand=prescription]
GET /api/agent/v1/sessions[?from=&to=&limit=&cursor=&status=&exercise_id=]
GET /api/agent/v1/sessions/:session_key
GET /api/agent/v1/progress[?from=&to=&preset=&range=&bucket=]
GET /api/agent/v1/exercises/:exercise_id[?from=&to=&preset=&range=]
GET /api/agent/v1/aerobic/activities[?from=&to=&sport_type=&route_key=&limit=&cursor=]
GET /api/agent/v1/aerobic/activities/:activity_ref
GET /api/agent/v1/daily/:local_date
GET /api/agent/v1/routes[?sport_type=&route_key=&limit=&cursor=]
GET /api/agent/v1/routes/:route_key[?from=&to=&limit=&cursor=]
GET /api/agent/v1/routes/:route_key/history[?from=&to=&limit=&cursor=]
GET /api/agent/v1/schemas[/:schema_name]
POST /api/agent/v1/plan-updates/validate
POST /api/agent/v1/plan-updates/apply
POST /api/agent/v1/plan-update-batches/validate
POST /api/agent/v1/plan-update-batches/apply
POST /api/agent/v1/planned-day-moves/validate
POST /api/agent/v1/planned-day-moves/apply
POST /api/agent/v1/aerobic/sync
```

The versioned wire shapes are defined in
[Agent API Wire Catalog v1](agent-api-wire-catalog-v1.md). Session, progress,
and Exercise history reads are projections of the existing immutable training
records; they do not expose private App routes or permit mutation.

## Read query rules

`overview` accepts the same inclusive period selectors as the existing domain
projection: `from` and `to` together, or one of `preset`/`range` with
`7d`, `30d`, `12w`, or `all`. The default is `30d`; `range` is an alias for
`preset`; a date window is mutually exclusive with either selector and is
bounded to 3660 days. Invalid selectors are rejected rather than ignored.

`schedule` requires `from` and `to` as inclusive Athlete-local dates and is
bounded to 366 days. `expand=prescription` adds deduplicated typed
prescriptions keyed by the stable `prescription_ref` already present on each
workout entry. Every entry is resolved from its exact Planned Day; there is no
Weekly Template repetition at read time. A moved entry exposes
`moved_from_date` or `moved_to_date`.

Workout-owned resources preserve `data_as_of`, `training_version`, the relevant
Athlete-local period, and token-free `source_ref` values. Training Archive
resources instead preserve `data_as_of` and `archive_version`: Workout Plan or
Session mutations do not invalidate Archive traversal, while a successful
Archive publication does. Schedule expansion uses the public prescription
shape from the wire catalog; it never returns a raw internal plan slot or
revision identity.

Plan responses are schema version 2 effective projections. The automatic
Athlete-local range begins with the current natural week and ends with the
natural week containing the last materialized current/future Planned Day (or
the current week when there is no Plan). `entries` contains exactly one final
Planned Day per date; later weekly writes and Planned Day moves have already
been resolved. Workout entries refer to typed prescriptions in the deduplicated
top-level `prescriptions` dictionary. Plan reads do not expose Plan Revision
history, Revision keys, Session identity, due state, or completion state.

`schedule` remains the explicit arbitrary-range operational read. It adds
Session linkage and due/overdue state and only expands prescriptions when asked.
The private authoring projection retains immutable Plan Revision provenance;
the Agent Plan resource is not an audit log.

`sessions` accepts optional inclusive local-date bounds, a status enum, a
stable global `exercise_id`, and a limit from 1 to 200 (default 50). Results are ordered by
scheduled date descending and stable Session key descending. `page.next_cursor`
is opaque, versioned, HMAC-protected, bound to the Athlete, Agent Session
resource, every filter including the limit, immutable sort position, issue
time, and `training_version`, and expires after 15 minutes; a version change returns HTTP 409 with
`training_version_changed`, so the Agent must restart at page one. Malformed,
tampered, old-format, cross-resource, expired, or mismatched cursors return HTTP
400 with `invalid_cursor`.

`sessions/:session_key` returns the immutable Training Plan Snapshot alongside
Actual Training Data: exact targets, planned resistance, tempo, rest, side,
Set Results, actual metric/value, status, canonical kg resistance, RIR, notes,
intervals, duration, RPE, skip reason, and Exercise Feedback. `progress` returns metric evidence,
completion and streak values, duration, strength-training days, RPE, and
requested day/week/month buckets. `exercises/:exercise_id` returns
definition-version/name history, performed-session count, per-set actuals and
resistance semantics, side-separated series, and safe Session references.
Empty valid windows remain
successful responses with explicit empty arrays or null denominators.

The aerobic activity index is newest-first and bounded to an inclusive
Athlete-local date range of at most 3660 days. It accepts the controlled COROS
sport type enum, a confirmed `route_key`, `limit` from 1 to 200, and an opaque
cursor. Activity detail retains `activity_ref`, route identity/direction,
source status and freshness, and exposes an explicit single-activity lookup
handle for the existing Workout skill boundary. It does not perform an
implicit live source refresh or widen the requested period.

Archive index and route-history cursors are opaque, versioned, and protected
by HMAC-SHA-256. They expire after 15 minutes and bind the Athlete, resource,
every selector, requested limit, traversal position, and `archive_version`.
A malformed, tampered, old-version, expired, or mismatched cursor—including
one issued before a successful Archive publication—returns HTTP 400 with
`invalid_cursor`, so the Agent restarts that Archive traversal at page one. A
Workout-only `training_version` change does not invalidate an Archive cursor.

The daily context resource is an exact-date, source-separated projection of
the daily Hub. Its `sync_evidence` is `synced` only when that exact local date
has a persisted archive publication record; otherwise it is `not_synced`.
When a date has a newer publication status, that status and freshness take
precedence over older activity rows retained for historical context. Route
index/detail/history resources expose confirmed route metadata and safe activity
history with the same bounded date and pagination
rules. Direction signatures, GPS, FIT paths/bytes, and high-frequency
telemetry remain outside the Agent API.

`plan-updates/validate` is non-mutating. Its request body is exactly
`{ "package_text": string }`; the string is the canonical Plan Update Package
v2 JSON consumed by the strict validator. The typed MCP tools and Worker reuse
the same portable package structure, including nullable resistance and decimal
four-phase tempo. MCP rejects structural mismatches before transport, but
Athlete-local date rules, Exercise Registry membership and capabilities,
ordered/unique identities, and trimming remain Worker-owned semantic checks.
The Agent/MCP layer does not parse natural-language coaching requests and does
not fill missing package fields. A valid response includes the complete
resulting week, changed weekday count, `package_digest`, `base_plan_digest`, explicit current-plan base
evidence, `training_version`, and safe `source_ref` values; `base_plan` is the
exact dated seven-day window beginning at the package's `effective_from`, with
an explicit `through_date`. The digest also binds the bearer Athlete without
exposing its identity. An invalid outer request body returns `invalid_json` or
`invalid_request`; malformed `package_text`, unknown fields, missing values,
past/current effective dates, duplicate members, and semantic no-ops return
field-addressed `invalid_plan_package` errors without changing Plan Revision
history or Current Plan state.

`plan-updates/apply` is the mutating Agent operation for Plan state. Its request body is
exactly `{ "package_text": string, "package_digest": string,
"base_plan_digest": string, "confirmed": true }` and it additionally
requires a non-empty `Idempotency-Key` header. Idempotency records are retained
for 24 hours, matching the existing mutation boundary. The Agent revalidates the
package, package digest, and effective base inside one mutation boundary
before appending exactly one immutable Plan Revision and writing exactly seven
Planned Days. A missing confirmation
or key returns `confirmation_required` or `idempotency_key_required`; an
invalid package returns `invalid_plan_package`; changed package identity,
stale base evidence, or a concurrent state change returns
`package_digest_mismatch`, `stale_plan`, or `session_state_conflict` without a
write. Repeating the same key with the same request body within that 24-hour
window returns the original successful response; reusing it with a different
body returns
`idempotency_conflict`. A successful `201` response contains the effective
date, both digests, a safe preview, and no internal revision identity; it
increments `training_version` exactly once. After a
successful application, the typed MCP flow reads `/plan` and the inclusive
seven-day Schedule starting at `effective_from`; if that readback is
temporarily unavailable, it reports the applied result with a structured
readback failure rather than retrying or applying again.

`plan-update-batches/validate` and `plan-update-batches/apply` extend that same
evidence and confirmation boundary to the transient
[Plan Update Batch v1](plan-update-batch-v1.md). A batch contains two to four
complete Plan Update Package v2 values on consecutive Monday effective dates.
Validation simulates every revision without mutation and returns the complete
weeks, full Schedule window, `batch_digest`, sequential `base_plan_digest`, and
base evidence. Apply requires both digests, `confirmed: true`, and one
`Idempotency-Key`; it commits every included Plan Revision atomically and
increments `training_version` once. An invalid or stale member writes nothing.

`planned-day-moves/validate` and `planned-day-moves/apply` provide the narrow
dated-edit capability. The request move is exactly
`{ "source_date": LocalDate, "target_date": LocalDate }`. Source may be
yesterday, today, or future and must be an unstarted workout. Target must be
today or future and must be Rest/no-plan. Neither date may own a Session.
Validation returns full before/after evidence, `move_digest`, and an
Athlete-bound `base_plan_digest` without mutation.

Apply requires both digests, `confirmed: true`, and one `Idempotency-Key`. It
atomically swaps the two Planned Days, preserves the complete prescription,
appends one immutable `day_move` Plan Change, and increments
`training_version` once. The typed MCP readback requires the source to be
non-workout and non-overdue, the target to be workout, both move-provenance
dates to match, and the complete expanded target prescription to equal the
validated source prescription. It never rewrites a Plan Revision or Session.

`aerobic/sync` is the mutating Agent operation for the safe Training Archive
projection. Its request body is exactly `{ "projection": AerobicProjectionV1 }`
and it requires a non-empty `Idempotency-Key` header. It applies the same strict
projection validator and D1 mutation used by the private application-session
boundary; the Agent path is the preferred transport for the local sync runner,
while the private path remains the browser/compatibility adapter. Idempotency
records are retained for 24 hours. The projection may contain source summaries,
route references, and provenance, but never raw provider payloads, FIT bytes,
GPS/coordinates, high-frequency telemetry, or local paths. A successful `200`
response is the safe publication receipt; invalid projection, conflicting key,
or concurrent state errors return `invalid_projection`, `idempotency_conflict`,
or `session_state_conflict` without a partial write. A successful publication
increments `archive_version` exactly once, does not change `training_version`,
and includes the resulting `archive_version` in the receipt.

## Response and privacy rules

Successful responses use structured JSON and include `schema_version`,
`generated_at`, and `data_as_of` where the resource contract requires them.
Athlete-local dates use `YYYY-MM-DD`; instants use RFC 3339 UTC. All responses
use private no-store caching and the existing security headers.

The API excludes login identity, Cloudflare identity, internal database IDs,
Token fields, secret-backed lookup digests, ciphertext, Coach Share management,
Session mutation, Athlete Settings mutation, goals, symptoms, raw FIT/GPS,
high-frequency telemetry, and generated coaching analysis. The non-secret `package_digest` and
`base_plan_digest` are explicit validation response fields used to identify a
proposal and its plan base; they are not credential digests.

Agent-generated weekly or coaching analysis is not written into source facts
or returned as if it were a source projection. When explicitly requested, the
Workout skill stores it as a separate local generated/analysis record with
`analysis_as_of`, the bounded `source_ref` list, and the original source facts
left unchanged. The Agent API remains read-only for that analysis boundary.

## Configuration

Production requires the Worker Secret `AGENT_TOKEN_SECRET`. It must be set
through Wrangler Secret management and must never be committed, passed in a
command argument, or printed in logs. Local tests provide an explicit
test-only value through the fixture environment; production has no fallback.
