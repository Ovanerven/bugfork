// kind: same = the same cause, broken before any fix. keep = works before, and has to keep working.
// Sources: the report #484 with its other expressions, the report #480 with its list of places and dates, PR 485 (5.11.0) that repairs
// only the step back, PR 482 (5.12.0) that repairs the step forward, and running 5.10.7, 5.11.0 and 5.12.0.
export const ready = "/health";
const ask = (path, body, key) => async (call) => { const { status, json } = await call("POST", path, body); return status === 200 ? json[key] : status; };
const last = (name, kind, cron, office, at, want) => ({ name, kind, want, run: ask("/jobs/last", { cron, office, at }, "last") });
const next = (name, kind, cron, office, at, want) => ({ name, kind, want, run: ask("/jobs/next", { cron, office, at, count: want.length }, "next") });
export const cases = [
  last("the last run on a Saturday", "same", "0 12 * * 6", "nuuk", "2024-04-01T00:30:00Z", "2024-03-30T14:00:00.000Z"),
  last("the last run on two days of the month", "same", "0 12 29,30 * *", "nuuk", "2024-04-01T00:30:00Z", "2024-03-30T14:00:00.000Z"),
  last("the same a year later", "same", "0 12 29 * *", "nuuk", "2025-03-31T00:30:00Z", "2025-03-29T14:00:00.000Z"),
  last("the last run in another office in Greenland", "same", "0 12 29 * *", "ittoqqortoormiit", "2025-03-31T00:30:00Z", "2025-03-29T14:00:00.000Z"),
  last("the last run in Pyongyang, where half an hour is missing", "same", "0 12 4 * *", "pyongyang", "2018-05-05T14:45:00Z", "2018-05-04T03:30:00.000Z"),
  // Forward in time the same day is skipped, without an error. Still broken after the first upstream fix.
  next("the next runs over the change of the clock", "same", "0 12 * * *", "nuuk", "2024-03-30T01:00:00Z", ["2024-03-30T14:00:00.000Z", "2024-03-31T13:00:00.000Z", "2024-04-01T13:00:00.000Z"]),
  next("the next runs in another office in Greenland", "same", "0 12 * * *", "ittoqqortoormiit", "2025-03-29T01:30:00Z", ["2025-03-29T14:00:00.000Z", "2025-03-30T13:00:00.000Z"]),
  // Worked all along.
  last("the last daily run", "keep", "0 12 * * *", "nuuk", "2024-04-01T00:30:00Z", "2024-03-31T13:00:00.000Z"),
  last("the last run in Amsterdam", "keep", "0 12 30 * *", "amsterdam", "2024-04-01T00:30:00Z", "2024-03-30T11:00:00.000Z"),
  next("the next runs in Amsterdam, over the change of its clock", "keep", "0 12 * * *", "amsterdam", "2024-03-30T01:00:00Z", ["2024-03-30T11:00:00.000Z", "2024-03-31T10:00:00.000Z", "2024-04-01T10:00:00.000Z"]),
  next("a job in the hour that is missing", "keep", "30 23 * * *", "nuuk", "2024-03-29T12:00:00Z", ["2024-03-30T01:30:00.000Z", "2024-04-01T00:30:00.000Z", "2024-04-02T00:30:00.000Z"]),
];
