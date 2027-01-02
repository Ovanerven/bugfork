// kind: same = broken by the first upstream fix (PR 11269, 0.3.23), worked in 0.3.22. keep = what that first fix was for, or never broke.
// Sources: PR 11269, the report #11514 (which says "might happen with other array types"), PR 11532 that repairs it, and running 0.3.24 and 0.3.25.
export const ready = "/health";
// The value that changed, and by how much the version went up: that has to happen only for a real change.
const c = (name, kind, id, set, want) => ({ name, kind, want, run: async (call) => {
  const before = (await call("GET", "/shops")).json.find((s) => s.id === id), { status, json } = await call("POST", "/shops/change", { id, set });
  return status === 200 ? [json[Object.keys(set)[0]], json.version - before.version] : status;
} });
const at = "2026-12-02T07:00:00.000Z", later = "2026-12-05T07:00:00.000Z";
export const cases = [
  // Shop 1 has no lists yet.
  c("the first closed days of a shop", "same", 1, { closed: ["2026-12-31"] }, [["2026-12-31T00:00:00.000Z"], 1]),
  c("the first deliveries of a shop", "same", 1, { deliveries: [at] }, [[at], 1]),
  c("remove the hours", "keep", 2, { opens: null }, [null, 1]),
  c("hours again after they were removed", "same", 2, { opens: ["07:00:00"] }, [["07:00:00"], 1]),
  // Shop 3 has them all.
  c("the same deliveries again is no change", "keep", 3, { deliveries: [at] }, [[at], 0]),
  c("one more delivery", "keep", 3, { deliveries: [at, later] }, [[at, later], 1]),
  c("other hours", "keep", 3, { opens: ["07:30:00"] }, [["07:30:00"], 1]),
  c("the same hours again is no change", "keep", 3, { opens: ["07:30:00"] }, [["07:30:00"], 0]),
  c("the day that the shop opened, no list", "keep", 3, { opened: "2026-01-01" }, ["2026-01-01", 1]),
];
