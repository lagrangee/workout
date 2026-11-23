// @ts-nocheck
import test from "node:test";
import assert from "node:assert/strict";
import { FitBaseType, FitEncoder } from "fit-file-parser";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { decodeFitActivity } from "../src/fit-decoder.js";
import { summarizeFitRunning, normalizeFitRunningSummary } from "../src/fit-running-summary.js";
import { normalizeCorosActivity, safeAerobicActivity } from "../src/training-archive.js";
import { corosActivityNote, syncTrainingArchive } from "../src/training-archive-sync.js";

function runningFit() {
  const encoder = new FitEncoder({ protocolVersion: 0x20, profileVersion: 2300 });
  const field = (number, size, baseType, value) => ({ number, size, baseType, value });
  const ts = FitEncoder.toFitTimestamp(new Date("2024-01-15T00:00:00Z"));
  for (const [index, grade] of [0, 12.5, -2.5].entries()) {
    encoder.writeMessage(20, [field(253, 4, FitBaseType.Uint32, ts + index * 30), field(9, 2, FitBaseType.Sint16, grade * 100)], 0);
  }
  encoder.writeMessage(19, [
    field(9, 4, FitBaseType.Uint32, 100000), field(8, 4, FitBaseType.Uint32, 600000),
    field(21, 2, FitBaseType.Uint16, 125), field(45, 2, FitBaseType.Sint16, 1250),
  ], 1);
  encoder.writeMessage(18, [
    field(9, 4, FitBaseType.Uint32, 100000), field(8, 4, FitBaseType.Uint32, 600000),
    field(7, 4, FitBaseType.Uint32, 620000), field(14, 2, FitBaseType.Uint16, 2000),
    field(22, 2, FitBaseType.Uint16, 125), field(52, 2, FitBaseType.Sint16, 1250),
  ], 2);
  return encoder.close();
}

const context = { timezone: "UTC", targetDate: "2024-01-15", dataAsOf: "2024-01-16T00:00:00Z" };

test("native FIT total, laps and signed percent grades survive decoding and archive reload", () => {
  const cache = decodeFitActivity(runningFit()).running_summary;
  assert.equal(cache.total.distance_m, 1000);
  assert.equal(cache.total.duration_sec, 600);
  assert.equal(cache.total.total_duration_sec, 620);
  assert.equal(cache.total.average_pace_sec_per_km, 500);
  assert.equal(cache.total.average_speed_kmh, 7.2);
  assert.equal(cache.total.average_grade_percent, 12.5);
  assert.equal(cache.laps[0].average_grade_percent, 12.5);
  assert.equal(cache.laps[0].elevation_gain_m, 125);
  assert.deepEqual(cache.record_grade, { sample_count: 3, min_percent: -2.5, max_percent: 12.5 });
  const activity = normalizeCorosActivity({ labelId: "run", sportType: 101, fit_running_summary: cache }, context);
  assert.deepEqual(normalizeCorosActivity(JSON.parse(JSON.stringify(activity)), context).fit_running_summary, cache);
  const note = corosActivityNote(activity);
  assert.match(note, /FIT 总计/);
  assert.match(note, /FIT 计圈/);
  assert.match(note, /12.5 %/);
  assert.match(note, /-2.5 %/);
  assert.equal(safeAerobicActivity(activity).fit_running_summary, undefined);
});

test("missing incline, measured zero incline, developer fields and elevation remain distinct", () => {
  const absent = summarizeFitRunning({ sessions: [{ total_ascent: 200, total_distance: 2000 }], records: [] });
  const note = corosActivityNote(normalizeCorosActivity({ labelId: "run", sportType: 101, fit_running_summary: absent }, context));
  assert.match(note, /坡度：未记录/);
  assert.doesNotMatch(note, /平均坡度：0/);
  const zero = summarizeFitRunning({ sessions: [{ avg_grade: 0 }], records: [{ grade: 0 }] });
  assert.equal(zero.total.average_grade_percent, 0);
  assert.deepEqual(zero.record_grade, { sample_count: 1, min_percent: 0, max_percent: 0 });
  const developer = summarizeFitRunning({ field_descriptions: [{ field_name: "grade" }, { field_name: "avg_grade" }], sessions: [{ avg_grade: 88 }], records: [{ grade: 88 }] });
  assert.equal(developer.record_grade, null);
  assert.equal(developer.total.average_grade_percent, null);
  const sanitized = normalizeFitRunningSummary({ ...absent, total: { distance_m: -5, latitude: 40 }, gps: [{ lat: 40 }] });
  assert.equal(sanitized.total.distance_m, null);
  assert.doesNotMatch(JSON.stringify(sanitized), /latitude|gps/);
});

test("sync writes readable running totals and per-lap incline locally and excludes the cache from cloud", async () => {
  const archiveDir = await mkdtemp(join(tmpdir(), "running-summary-"));
  try {
    let published;
    const receipt = await syncTrainingArchive({
      archiveDir, targetDate: "2024-01-15", timezone: "UTC", now: new Date("2024-01-16T00:00:00Z"),
      workoutSource: { read: async () => ({ source_status: "none", sessions: [] }) },
      corosSource: { read: async () => ({ source_status: "complete", data_as_of: context.dataAsOf, activities: [{
        labelId: "run", sportType: 101, summary: { distance_km: 1, duration_sec: 600, sport_metrics: { running: { average_pace_sec_per_km: 600, average_cadence_spm: 100 } } },
        lap_groups: [{ group_type: -1, laps: [{ lap_index: 1, provider_metrics: { time: 600, distance: 100000 } }] }],
        fit_bytes: runningFit(),
      }] }) },
      publish: async (projection) => { published = projection; return { status: "complete", published_count: 1 }; },
    });
    assert.equal(receipt.status, "complete");
    const path = join(archiveDir, "data/coros/2024-01-15-run");
    const data = JSON.parse(await readFile(`${path}.json`, "utf8"));
    const note = await readFile(`${path}.md`, "utf8");
    assert.equal(data.fit_running_summary.total.average_grade_percent, 12.5);
    assert.match(note, /跑步 · 平均配速：10'00"\/km/);
    assert.match(note, /平均步频：100 spm/);
    assert.match(note, /### 总计/);
    assert.match(note, /### FIT 计圈/);
    assert.doesNotMatch(JSON.stringify(published), /fit_running_summary|average_grade_percent|record_grade/);
    // The outdoor run has the same readable totals without an indoor heading.
    const outdoor = corosActivityNote({ ...data, sport_type: 100 });
    assert.match(outdoor, /FIT 总计/);
    assert.doesNotMatch(outdoor, /## 跑步机坡度/);
  } finally { await rm(archiveDir, { recursive: true, force: true }); }
});
