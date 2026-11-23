// @ts-check

// Only standard FIT fields with explicit units enter this local read cache.
// Developer fields and high-frequency samples remain in the private FIT file.
const FIELDS = Object.freeze({
  distance_m: "total_distance",
  duration_sec: "total_timer_time",
  total_duration_sec: "total_elapsed_time",
  elevation_gain_m: "total_ascent",
  elevation_loss_m: "total_descent",
  average_heart_rate_bpm: "avg_heart_rate",
  max_heart_rate_bpm: "max_heart_rate",
  average_power_w: "avg_power",
  average_grade_percent: "avg_grade",
});
const METRIC_KEYS = [...Object.keys(FIELDS), "average_pace_sec_per_km", "average_speed_kmh"];

/** @param {unknown} value @returns {number|null} */
function number(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** @param {Record<string, any>} message */
function messageMetrics(message = {}) {
  const metrics = Object.fromEntries(Object.entries(FIELDS).map(([key, field]) => [key, number(message[field])]));
  const speed = number(message.enhanced_avg_speed ?? message.avg_speed);
  metrics.average_speed_kmh = speed !== null && speed >= 0 ? speed * 3.6 : null;
  metrics.average_pace_sec_per_km = speed !== null && speed > 0 ? 1000 / speed : null;
  return metrics;
}

/** Build a bounded, GPS-free cache during the existing single FIT decode.
 * @param {Record<string, any>} decoded
 */
export function summarizeFitRunning(decoded) {
  const developerNames = new Set((decoded.field_descriptions ?? []).map((/** @type {any} */ field) => field.field_name));
  /** @param {any} message */
  const standardMetrics = (message = {}) => messageMetrics(Object.fromEntries(Object.entries(message).filter(([key]) => !developerNames.has(key))));
  const total = standardMetrics(decoded.sessions?.at(-1));
  const laps = (decoded.laps ?? []).slice(0, 1000).map((/** @type {any} */ lap, /** @type {number} */ index) => ({ lap_index: index + 1, ...standardMetrics(lap) }));
  // Only a native record grade is accepted; a developer field with the same
  // name has unverified semantics and must not be promoted.
  const developerGrade = developerNames.has("grade");
  const grades = developerGrade ? [] : (decoded.records ?? []).map((/** @type {any} */ record) => number(record.grade)).filter((/** @type {number|null} */ grade) => grade !== null);
  return normalizeFitRunningSummary({
    schema_version: 1,
    total,
    laps,
    record_grade: grades.length ? {
      sample_count: grades.length,
      min_percent: grades.reduce((/** @type {number} */ min, /** @type {number} */ grade) => Math.min(min, grade), Infinity),
      max_percent: grades.reduce((/** @type {number} */ max, /** @type {number} */ grade) => Math.max(max, grade), -Infinity),
    } : null,
  });
}

/** Sanitize on archive reload as well as initial decode.
 * @param {any} value
 */
export function normalizeFitRunningSummary(value) {
  if (!value || value.schema_version !== 1) return null;
  /** @param {any} input */
  const metrics = (input) => Object.fromEntries(METRIC_KEYS.map((key) => {
    const candidate = number(input?.[key]);
    return [key, candidate !== null && (key === "average_grade_percent" || candidate >= 0) ? candidate : null];
  }));
  const grade = value.record_grade;
  const minimum = number(grade?.min_percent);
  const maximum = number(grade?.max_percent);
  return {
    schema_version: 1,
    source: "fit_standard_fields",
    total: metrics(value.total),
    laps: (Array.isArray(value.laps) ? value.laps : []).slice(0, 1000).map((/** @type {any} */ lap, /** @type {number} */ index) => ({ lap_index: index + 1, ...metrics(lap) })),
    record_grade: Number.isInteger(grade?.sample_count) && grade.sample_count > 0 && minimum !== null && maximum !== null && maximum >= minimum
      ? { sample_count: grade.sample_count, min_percent: minimum, max_percent: maximum }
      : null,
  };
}
