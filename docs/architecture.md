# Architecture and authority boundaries

Workout Tracker is one domain context with three deliberately different data
boundaries. Repository location does not change semantic ownership.

## Authoritative Workout state

Cloudflare D1 owns Athlete identity mappings, date-canonical Planned Days,
immutable Plan Changes and Plan Revisions, immutable
Workout Session snapshots, confirmed results, and access-capability records.
Mutations go through authenticated application or Agent interfaces and update
their canonical records atomically. Public schemas and contracts describe the
portable boundary; D1 row shapes remain an implementation detail.

The browser opens Today with a single Today read. Plan and progress data load
on their own surfaces. After canonical D1 cutover, Today and individual Session
routes select the date or Session rows they need. The Plan route reads the
relevant revisions without loading Session history. Scoped writes share the
same Athlete revision guard and D1 transaction as general writes.

Browser login uses signed, secure HttpOnly cookies. A successful Today read can
extend the 30-day inactivity window after seven days have elapsed since the
previous issuance. The absolute limit is 90 days from authentication. Renewal
cookies bind to the original login so a late response cannot replace the
identity established by another login.

Private mutations reuse the Athlete state already read for authentication in
that request, including its captured `state_revision`. The conditional write
still rejects a concurrent winner. Core canonical Plan and Session tables are
read with one D1 batch to avoid a network round trip for each table; optional
later-migration reads retain their compatibility handling.

Private and Agent API responses expose a coarse `Server-Timing` metric named
`workout`, measured around the awaited Worker request handler. It includes
authentication, reads, validation, and persistence performed by that handler;
network transit outside the handler is excluded. The metric contains only a
duration in milliseconds, with no Athlete, request, or training identifiers.

## Derived read models

Calendar, progress, Coach, Agent, and Athlete Export views are projections of
canonical Workout records. They may cache or paginate but do not become a
second write authority. A failed or stale mutation must not advance a derived
projection independently of its owning canonical state.

## Local Training Archive evidence

The Training Archive joins explicit Workout reads with configured provider
activity evidence into local Markdown and sanitized JSON. Private FIT sidecars
may be used only through ignored, opt-in local paths. The archive is
read-optimized and recoverable from its sources; it is neither a D1 backup nor
an import path. Cloud projections use an explicit allowlist and exclude route
coordinates and raw telemetry.

## Integration ownership

The Workout App, the Workout Skill, and the local Training Archive runtime
share this repository but have separate execution responsibilities:

| Surface | Owns |
| --- | --- |
| Workout App and authenticated APIs | Plans, Workout Sessions, execution timers, results, and application read models. Records may display an allowlisted aerobic projection. |
| Workout Skill | Bounded source selection, existing authorization, invocation of the archive runtime, and interpretation of its verified outcomes. |
| Local archive runtime | FIT decoding, unit conversion, local summary caches, Training Archive rendering, checkpoints, retries, and safe cloud publication. |
| Scheduler | The trigger, date rule, destination, and authorization supplied to a Skill invocation. |
| Daily Control | A lightweight, source-attributed training contribution to the wider Daily review, alongside other domains. |

The archive's `daily/YYYY-MM-DD.md` is a training-only date index. Daily
Control consumes that index and its linked records, preserves freshness and
partial-source limits, and writes its own lightweight Evidence. It does not
own a second training archive or a second FIT decoding/sync pipeline. A shared
scheduled trigger does not transfer these responsibilities between domains.
Workout and COROS retain their existing source authority.

### Code ownership

| Location | Execution boundary |
| --- | --- |
| `web/`, `src/http.js`, and the Plan/Session application modules | Browser and Worker application surfaces. |
| `src/training-archive-sync.js`, `src/training-source-snapshot.js`, `src/fit-decoder.js`, `src/training-archive-cloud-publisher.js` | Local archive acquisition, file I/O, decoding, recovery, and publication. |
| `src/fit-running-summary.js` | Standard FIT summary extraction during local decode; its pure allowlist normalizer also validates cached summaries in shared models. |
| `src/training-archive.js`, `src/training-records.js` | Shared normalization and projection functions used by application read models and local archive renderers; shared imports do not authorize local file or provider access. |
| `scripts/sync-training-archive-snapshot.mjs`, `scripts/migrate-training-archive-vault.mjs` | Local executable entry points over those modules. |
| `skills/workout/` | Agent workflow and references; calls the existing runtime instead of embedding another parser. |

Keep deterministic parsing, normalization, and persisted retry state in the
tested runtime. Keep caller decisions and evidence interpretation in the
Skill. Machine paths, credentials, and schedule instances remain local
operator configuration. Local archive changes are verified through archive
artifacts and receipts; a successful Worker deployment alone does not prove
that the local Skill/runtime flow works.

## Public source versus operator state

Source code, migrations, contracts, synthetic fixtures, and source checks are
portable repository material. Hostnames, D1 IDs, secret values, real Athlete
data, deployment receipts, rollback exports, and account observations belong
to the self-hosting operator. The public source gate never reads them.

An operator copies the production configuration example to an ignored file,
performs the live checks separately, and stores the resulting receipt outside
the repository. A green source gate does not claim a deploy, recovery rehearsal,
or production acceptance.
