# Workout Tracker domain model

This context manages current training plans, workout execution records, and training data for independently authenticated athletes. Training goals, route background, and coaching analysis are outside the context.

## Language

**Athlete**:
An authenticated person who owns an isolated current plan, workout history, training data, and coach shares.
_Avoid_: User, household account, family member

**Athlete Settings**:
The Athlete's editable display name and IANA timezone. Units, language, week start, login identity, and scheduled training times are not Athlete Settings.
_Avoid_: Preferences, profile configuration

**Athlete Export**:
A complete, point-in-time JSON representation of one Athlete's portable plan and training records. It is a readable data-ownership artifact, not a database backup, restore package, or Plan Update Package.
_Avoid_: CSV export, database dump, plan import

**Training Archive**:
A local, read-optimized, derived archive that joins one Athlete-local Workout
read with explicitly scoped COROS aerobic telemetry for historical and weekly
analysis. It contains readable daily Markdown, sanitized COROS JSON sidecars,
and optional private FIT sidecars for trajectory analysis. Workout and COROS remain authoritative, and the archive is never imported into either source.
_Avoid_: source of truth, automatic backup, plan import, route database

**COROS Activity Archive**:
One sanitized local record for an in-scope COROS aerobic activity, identified by
the provider activity reference and sport type, with an activity summary and
separate lap groups. A private FIT sidecar may accompany it as trajectory
evidence. It may carry a user-supplied or user-confirmed route key, but it
never claims a provider route ID. A derived route assignment on a training
record may also carry `route_direction` as `forward` or `reverse`; the route
itself has no direction.
_Avoid_: Workout Session, provider route ID, public route export

**Coach Agent**:
An unauthenticated ChatGPT Agent that uses a Coach Share to discover and read one Athlete's plan and training data.
_Avoid_: Coach Viewer, coach account, administrator

**Coach Share**:
One permanent, read-only bearer capability owned by an Athlete, consisting of a self-describing README endpoint and its linked JSON API. It remains valid until that Athlete revokes or regenerates it, and only one Coach Share may be active per Athlete.
_Avoid_: Coach dashboard, coach login, expiring invitation

**Agent Token**:
A named, independently revocable bearer capability owned by an Athlete and sent in the `Authorization` header to the versioned Agent API. Each resolves exactly one Athlete and has `read` or `read_write` scope; it is separate from Coach Share. The bearer value is never placed in a URL or returned by status reads. The pre-existing unnamed Token remains a legacy `read_write` capability until separately revoked or rotated.
_Avoid_: Coach Share, session token, Athlete selector

**Current Plan**:
The Athlete's dated Planned Days plus immutable prescription/write history. A Current Plan read may expose the active seven-day write package for compatibility, but Schedule is the date authority.
_Avoid_: Plan library, shared plan

**Plan Seed**:
An optional initial Weekly Template assigned to one specific Athlete. It contains no conditional progression rules or coaching instructions and is never copied to another Athlete by default.
_Avoid_: Global default plan, shared template

**Weekly Template**:
The seven weekday slots accepted by the weekly write adapter. Applying it materializes exactly seven Athlete-local Planned Days beginning at `effective_from`; it does not repeat at read time. Each slot is explicitly a workout, Rest Day, or no-plan day.
_Avoid_: storage model, infinite repeat rule, progression program

**Plan Revision**:
An immutable, confirmed seven-day prescription batch written from a specified future date. It retains the full Weekly Template for provenance and Session snapshot creation. When dated write windows overlap, the later-confirmed revision wins only on the overlapping Planned Days.
_Avoid_: Edit event, autosave, selectable plan version

**Planned Day**:
The canonical Athlete-local schedule fact for one calendar date. It is a workout referencing one immutable prescription, a Rest Day, or no-plan. Its version changes only through a confirmed dated write.
_Avoid_: repeated template projection, Workout Session, calendar cache

**Plan Change**:
An immutable record of one confirmed weekly write, dated write, or dated move. It owns provenance for affected Planned Days but not prescription content or execution state.
_Avoid_: mutable audit note, Session correction

**Plan Update Package**:
A schema-versioned JSON value prepared outside the App that proposes one complete Weekly Template and a future effective date. The canonical v2 shape references the global Exercise Registry by `exercise_id`, selects one `execution_mode` per occurrence, and uses exact targets, normalized resistance, tempo strings, and ordered stable Sets. It contains no conditional progression rules or coaching instructions.
_Avoid_: Web plan edit, AI-generated in App, patch request

**Plan Update Batch**:
A transient, schema-versioned request that orders two to four complete Plan
Update Package v2 values on consecutive Monday effective dates. Validation
simulates the sequence, and one confirmed application appends all included
Plan Revisions atomically while incrementing the Athlete's training version
once. The batch is not stored as a plan object and does not change Weekly
Template structure; each member still writes only its own seven dated days.
_Avoid_: Multi-week plan, progression program, partial week patch

**Scheduled Workout**:
The read projection of one Planned Day on an Athlete-local date. It describes prescribed intent, may be a workout or Rest Day, and never owns execution state.
_Avoid_: Workout record, completed workout

**Recording Intent**:
An optional Plan-owned criterion for a Scheduled Workout whose actual aerobic
activity is recorded outside Workout. Version 1 names `coros`, one controlled
sport type, and one stable `route_key`. It lets a read model report whether
there is exactly one matching COROS Activity on the Scheduled Workout date;
it never turns that Activity into a Workout Session or merges their IDs.
_Avoid_: implicit same-date join, COROS activity ID, synthetic Session

**Calendar**:
The authenticated, read-only date-browsing surface over an Athlete's Scheduled Workouts, Workout Sessions, and explicitly requested external Recording Evidence. It starts at the first effective Plan Revision date, reads one Athlete-local week at a time, and joins Session summaries by `session_key`; it never creates or executes a Session. Historical completed, partial, and skipped Sessions may expose the existing correction flow as a secondary action.
_Avoid_: Plan editor, execution surface, synthetic history

**Exercise**:
A global movement definition from the repository Exercise Registry. It has an
immutable `exercise_id`, a readable slug, a formal name with its own
`definition_version`, active/deprecated status, one Exercise Category, and
validated execution, target, resistance, and equipment capabilities. Plans
choose a registry Exercise by ID; the Athlete-owned occurrence, prescribed
Sets, and personal history remain in the Plan or Session.
_Avoid_: Athlete-scoped Exercise, database row, display name as identity

**Exercise Category**:
The controlled primary training intent of an Exercise: strength, endurance,
mobility, or recovery. Historical planned and completed work retains the
category it had when prescribed.
_Avoid_: Inferred category, tag, workout type

**Resistance**:
The structured resistance for a strength prescription or result: bodyweight, external weight, or assisted weight. Numeric resistance is always kg per implement, with quantity expressing multiple equal implements.
_Avoid_: Load unit, machine level, custom resistance

**Prescribed Set**:
One ordered repetitions-or-duration target within an exercise occurrence. It produces one Completion Item when unsided and separate left and right Completion Items when prescribed per side.
_Avoid_: Target set count, result row

**Workout Session**:
One Athlete's actual execution or explicit skip of exactly one Scheduled Workout. It owns the execution lifecycle and all recorded results, preserves the Athlete timezone used to assign its immutable Scheduled Workout date, and is never created for plan-free or ad-hoc training.
Training Intervals may cross local midnight; an existing in-progress Session
can pause and resume without changing that date.
_Avoid_: Scheduled Workout status, plan item, free workout

**Training Interval**:
One contiguous span of active training time within a Workout Session. Starting or resuming training opens a new interval; pausing, ending, or explicit expiry closes the active interval, and the Session's actual duration is the sum of its closed intervals. An in-progress Session may therefore be paused with no open interval until the Athlete resumes it.
_Avoid_: Workout Session, wall-clock gap, rest countdown

**Training Plan Snapshot**:
An immutable copy of a Scheduled Workout captured when its Workout Session is created by starting or skipping, preserving the exact planned Blocks, exercise occurrences, Prescribed Sets, Completion Items, structured targets, tempo, and rest. Actual results are recorded separately.
_Avoid_: Prescription snapshot, current plan, workout result

**Actual Training Data**:
The Athlete-entered results for prescribed work in a Workout Session, including completion checks, performance values, timestamps, and notes. It cannot add unprescribed exercises; substitutions and extra work may appear only in the session-level note, and the latest corrected values never alter the Training Plan Snapshot.
_Avoid_: Planned target, correction history, free-form exercise log

**Endurance Telemetry**:
Distance, pace, heart rate, elevation, moving time, stopped time, and similar measurements owned by an Athlete's watch. The App neither records nor summarizes this data.
_Avoid_: Endurance Log, watch-data import

**Session Status**:
The sole current execution state of a Workout Session: in-progress, completed only at 100 percent, partial when saved below 100 percent, or skipped only before training starts. Same-day partial and skipped Sessions may return to in-progress without losing their identity or Training Plan Snapshot.
_Avoid_: Separate outcome, manually selected status, Scheduled Workout status

**Rest Day**:
A Scheduled Workout date intentionally containing no training. It creates no Workout Session and is neutral in completion, duration, count, and streak metrics.
_Avoid_: Completed rest session, recovery workout

**Completion Item**:
One independently checkable unit of prescribed work generated from a Prescribed Set: one unsided set or one set-side combination. Block headings and rest periods are not Completion Items.
_Avoid_: Exercise, workout block, logged result

**Completion Rate**:
The average completion percentage of an Athlete's due, non-rest Scheduled Workouts within a stated period. Future and rest workouts are excluded; skipped and overdue unstarted workouts contribute zero.
_Avoid_: Attendance rate, completed-session count

**Training Streak**:
The count of consecutive scheduled training dates completed at 100 percent. Rest Days and no-plan dates are neutral; partial, skipped, and any past-date workout below 100 percent break the streak, while today's in-progress workout remains pending.
_Avoid_: Consecutive calendar days, attendance streak

**Strength Training Day**:
One Athlete-local date on which a completed or partial Workout Session contains at least one completed strength Completion Item. A date counts at most once regardless of the number of strength exercises.
_Avoid_: Strength exercise count, set count

**Session RPE**:
An optional 0-to-10 rating of the Athlete's overall perceived effort for one completed or partial Workout Session. Missing ratings and other Session Statuses are excluded from averages.
_Avoid_: Heart rate, RIR, technique score

**Exercise Feedback**:
One optional free-text observation about one snapshotted exercise occurrence within a Workout Session. It applies across all its sets and sides, is usually absent, and is not a scored body or symptom record.
_Avoid_: Per-set note, Body Feedback, Symptom Log
