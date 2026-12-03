const {
  getHourBucket,
  getDayBucket,
  hourBucketToMs,
  dayBucketToMs,
  parseTimeRange,
} = require("./usage-buckets");

describe("getHourBucket", () => {
  test("truncates to the hour in UTC", () => {
    const ts = new Date("2026-02-28T10:37:15.000Z").getTime();
    expect(getHourBucket(ts)).toBe("2026-02-28T10");
  });

  test("midnight UTC", () => {
    // 2026-01-01T00:00:00.000Z
    expect(getHourBucket(1767225600000)).toBe("2026-01-01T00");
  });

  test("end of day UTC", () => {
    // 2026-01-01T23:59:59.999Z
    expect(getHourBucket(1767311999999)).toBe("2026-01-01T23");
  });

  test("accepts a Date object", () => {
    const d = new Date("2026-03-15T14:45:00Z");
    expect(getHourBucket(d)).toBe("2026-03-15T14");
  });
});

describe("getDayBucket", () => {
  test("truncates to the day in UTC", () => {
    const ts = new Date("2026-02-28T10:37:15.000Z").getTime();
    expect(getDayBucket(ts)).toBe("2026-02-28");
  });

  test("midnight UTC stays on same day", () => {
    expect(getDayBucket(new Date("2026-06-30T00:00:00Z"))).toBe("2026-06-30");
  });

  test("one ms before midnight moves to previous day", () => {
    expect(getDayBucket(new Date("2026-06-29T23:59:59.999Z"))).toBe("2026-06-29");
  });
});

describe("hourBucketToMs", () => {
  test("returns epoch ms of the start of that UTC hour", () => {
    expect(hourBucketToMs("2026-02-28T10")).toBe(
      new Date("2026-02-28T10:00:00Z").getTime()
    );
  });
});

describe("dayBucketToMs", () => {
  test("returns epoch ms of midnight UTC of that day", () => {
    expect(dayBucketToMs("2026-02-28")).toBe(
      new Date("2026-02-28T00:00:00Z").getTime()
    );
  });
});

describe("parseTimeRange", () => {
  const fixedNow = new Date("2026-02-28T12:00:00Z").getTime();

  beforeEach(() => {
    jest.spyOn(Date, "now").mockReturnValue(fixedNow);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("window=6&unit=hours uses hourly aggregates", () => {
    const result = parseTimeRange({ window: "6", unit: "hours" });
    expect(result.useHourly).toBe(true);
    expect(result.toMs).toBe(fixedNow);
    expect(result.fromMs).toBe(fixedNow - 6 * 3600 * 1000);
  });

  test("window=24&unit=hours uses hourly aggregates", () => {
    const result = parseTimeRange({ window: "24", unit: "hours" });
    expect(result.useHourly).toBe(true);
  });

  test("window=7&unit=days uses daily aggregates", () => {
    const result = parseTimeRange({ window: "7", unit: "days" });
    expect(result.useHourly).toBe(false);
    expect(result.fromMs).toBe(fixedNow - 7 * 86400 * 1000);
  });

  test("window=2&unit=days (48h) uses daily aggregates", () => {
    const result = parseTimeRange({ window: "2", unit: "days" });
    expect(result.useHourly).toBe(false);
  });

  test("window=1&unit=days (24h < 48h) uses hourly aggregates", () => {
    const result = parseTimeRange({ window: "1", unit: "days" });
    expect(result.useHourly).toBe(true);
  });

  test("from/to datetime strings", () => {
    const from = "2026-02-28T06:00:00Z";
    const to = "2026-02-28T12:00:00Z";
    const result = parseTimeRange({ from, to });
    expect(result.fromMs).toBe(new Date(from).getTime());
    expect(result.toMs).toBe(new Date(to).getTime());
    expect(result.useHourly).toBe(true);
  });

  test("from/to spanning > 48h uses daily aggregates", () => {
    const from = "2026-02-20T00:00:00Z";
    const to = "2026-02-28T00:00:00Z";
    const result = parseTimeRange({ from, to });
    expect(result.useHourly).toBe(false);
  });

  test("default (no params) uses last 24 hours with hourly aggregates", () => {
    const result = parseTimeRange({});
    expect(result.useHourly).toBe(true);
    expect(result.fromMs).toBe(fixedNow - 24 * 3600 * 1000);
  });

  test("invalid unit throws error", () => {
    expect(() => parseTimeRange({ window: "6", unit: "minutes" })).toThrow(
      'unit must be "hours" or "days"'
    );
  });

  test("invalid from/to throws error", () => {
    expect(() => parseTimeRange({ from: "bad-date", to: "also-bad" })).toThrow(
      "Invalid time range parameters"
    );
  });

  test("window=0 throws error", () => {
    expect(() => parseTimeRange({ window: "0", unit: "hours" })).toThrow(
      "window must be a positive integer"
    );
  });
});
