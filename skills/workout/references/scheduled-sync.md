# Scheduled sync

Keep the caller, Skill, and runtime responsibilities in
[Integration ownership](../../../docs/architecture.md#integration-ownership).

Use this branch only when the user has authorized unattended `sync data`.
Keep the saved task prompt to the invocation, date rule/timezone, and standing
authorization for the configured local archive and safe projection to a named
cloud origin. This reference owns skip/resume, route, publication, and readback
behavior; the task need not repeat them. Local configuration owns machine paths.
Standing authorization covers each matching run and its bounded retries; do
not ask again for each date. The Skill itself grants no authority to publish or
to change Plans, Sessions, credentials, or infrastructure.

## Decide before source access

1. Resolve yesterday in the task's timezone once at run start. Read the local
   configured `WORKOUT_ARCHIVE_DIR` and that date's
   `.sync/training-archive/YYYY-MM-DD.json`. Never infer success from the
   existence of a daily note or from previous conversation text.
2. Skip either a manual or automated sync only when the receipt matches the
   target date/timezone, both `source_status` values are `complete` or `none`
   with source freshness, `local_archive.write_status` is `complete`, its
   declared artifacts still exist, and no FIT artifact or decode failure is
   pending. Cloud publication must be `complete`, or `none` with zero expected
   aerobic activities. Any recorded phases must be successful (`fit_decode`
   may be `skipped` when no FIT decode was needed). An unresolved route name
   alone does not make otherwise synchronized training data incomplete.
3. If only cloud publication is pending, reuse the exact date's receipt,
   pending safe projection, and retained snapshot with `retryCloudOnly: true`.
   Confirm the snapshot contains the target date before using it. Do not
   recollect providers or rewrite successful training artifacts for this case.
4. Otherwise resume from usable exact-date evidence. If source reads failed
   or no usable snapshot exists, the scheduled task authorizes bounded fresh
   reads for that target date and staging a replacement snapshot. Preserve
   successful source evidence while repairing failures. Never label an absent
   adapter or unperformed read as `none`. Do not backfill other dates unless
   the task separately authorizes them.

Done when the date has one justified decision: skip, cloud-only retry, resume,
or source collection. Continue incomplete work in the same run.

## Execute the existing pipeline

Follow S2-S5 in the main Skill. Use the existing
[`sync-training-archive-snapshot.mjs`](../../../scripts/sync-training-archive-snapshot.mjs)
runner and its source snapshot/runtime contracts. A fresh payload supplies
`archiveDir`, `timezone`, `dates`, `capturedAt`, and explicitly collected
`workoutByDate`/`corosByDate` entries for every target date. To resume, supply
the verified retained `snapshotId`. Never send an empty source map to represent
data that was not read; the runner's empty defaults are not provider evidence.
When replacing an incomplete snapshot with newly collected evidence, use
`forceRefresh: true` and `reuseSnapshot: false`; set `retryCloudOnly: false`
so an old pending publication cannot mask the repaired source slice.

Route matching still runs. Use unique existing matches. Preserve unmatched
registration proposals and ambiguous matches locally, leave route fields
unassigned, and continue local/cloud stages without asking for a route name.
Do not invent a name, choose an ambiguous match, or register a route. Later
interactive sync can resolve the name. Indoor activities need no route name.

Before publication, verify that `WORKOUT_AGENT_API_ORIGIN` exactly matches the
task's named destination. Use its existing owner-only configuration and the
typed `/api/agent/v1/aerobic/sync` publisher. Send only the runtime's safe
projection: activity summaries, source status/freshness, provenance, and safe
route references. FIT, GPS, high-frequency telemetry, raw provider envelopes,
local paths, credentials, and Workout Session detail sidecars remain local.

Read `~/.codex/rules/workout-sync.rules` when present to resolve the exact
approved executable and absolute runner path; verify that its command points
to the existing sync runner. Resolve archive and API configuration through
`~/.config/workout-agent/agent.env` as in S4b. These local files, rather than the
task prompt, own machine-specific paths. An unavailable or mismatched command
rule is an execution-configuration failure, not a request for new consent.
Start the runner with a PTY and send one JSON line through standard input; do not wrap it
in `node -e`, a temporary executable, or shell redirection, which would change
the command evaluated by the rule. The payload contains no credentials.
Respect enforced denials; preserve pending work and report the failed stage.

## Verify and finish

Read back the dated persisted receipt and declared local artifacts after the
runner exits. Check source, FIT, local, and cloud outcomes separately. A zero
process exit code or the runner's local `workout_page_readback` is not proof of
cloud publication. Cloud success requires the authenticated API publication
receipt; `published_count: 0` is valid for a successfully read empty slice.

Use the runtime's maximum three cloud attempts, each with a 30-second deadline.
On authentication failure retain the snapshot and pending projection; report
the configuration failure without asking for credentials or authorization.
Stop COROS retries on HTTP 400 token-refresh failure. Keep failed/partial
status explicit. Done when readback verifies completion or a structured failure
preserves recoverable local evidence; never modify the training plan here.
