/**
 * Returns the UTC hour bucket string for a timestamp.
 * e.g. "2026-02-28T10" for any timestamp within that hour.
 * @param {number|Date} ts - timestamp in ms or Date object
 * @returns {string}
 */
function getHourBucket(ts) {
  const d = new Date(ts);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}T${hh}`;
}

/**
 * Returns the UTC day bucket string for a timestamp.
 * e.g. "2026-02-28" for any timestamp within that day.
 * @param {number|Date} ts
 * @returns {string}
 */
function getDayBucket(ts) {
  const d = new Date(ts);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Returns the epoch ms for the start of an hour bucket.
 * @param {string} hourBucket e.g. "2026-02-28T10"
 * @returns {number}
 */
function hourBucketToMs(hourBucket) {
  return new Date(hourBucket + ":00:00Z").getTime();
}

/**
 * Returns the epoch ms for the start of a day bucket.
 * @param {string} dayBucket e.g. "2026-02-28"
 * @returns {number}
 */
function dayBucketToMs(dayBucket) {
  return new Date(dayBucket + "T00:00:00Z").getTime();
}

/**
 * Parses a time range from query parameters.
 * Supports:
 *   - from + to  (ISO datetime strings, e.g. "2026-02-28T10:00:00Z")
 *   - window + unit (e.g. window=6&unit=hours or window=7&unit=days)
 *
 * Rule: use hourly aggregates when range < 48 h OR unit === "hours".
 *
 * @param {object} query - req.query object
 * @returns {{ fromMs: number, toMs: number, useHourly: boolean }}
 */
function parseTimeRange(query) {
  const now = Date.now();
  let fromMs, toMs;

  if (query.from && query.to) {
    fromMs = new Date(query.from).getTime();
    toMs = new Date(query.to).getTime();
  } else if (query.window && query.unit) {
    const windowNum = parseInt(query.window, 10);
    if (isNaN(windowNum) || windowNum <= 0) {
      throw new Error("window must be a positive integer");
    }
    toMs = now;
    if (query.unit === "hours") {
      fromMs = now - windowNum * 3600 * 1000;
    } else if (query.unit === "days") {
      fromMs = now - windowNum * 86400 * 1000;
    } else {
      throw new Error('unit must be "hours" or "days"');
    }
  } else {
    // Default: last 24 hours
    fromMs = now - 24 * 3600 * 1000;
    toMs = now;
  }

  if (isNaN(fromMs) || isNaN(toMs)) {
    throw new Error("Invalid time range parameters");
  }

  const rangeMs = toMs - fromMs;
  const useHourly = rangeMs < 48 * 3600 * 1000 || query.unit === "hours";

  return { fromMs, toMs, useHourly };
}

module.exports = { getHourBucket, getDayBucket, hourBucketToMs, dayBucketToMs, parseTimeRange };
