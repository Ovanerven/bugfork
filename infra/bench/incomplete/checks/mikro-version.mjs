// kind: same = the same cause, broken before any fix. keep = works before, and has to keep working.
// Sources: the report #8226, its fix in PR 8227 with the tests of that fix, the follow-up PR 8228 with its tests, and running
// 7.1.14, 7.1.15-dev.14 (the first fix) and 7.1.15-dev.15 (with the follow-up).
export const ready = "/health";
const post = (path, body) => (call) => call("POST", path, body).then(({ status, json }) => (status === 200 ? json : status));
const rows = (path, ...keys) => (call) => call("GET", path).then(({ json }) => json.map((r) => keys.map((k) => r[k]).join(" ")));
const c = (name, kind, want, ...steps) => ({ name, kind, want, run: async (call) => { const got = []; for (const step of steps) got.push(await step(call)); return got.at(-1); } });
// The bug's own trigger asks for load 900 of van 1 first. Each check uses a row of its own, or reads the version it starts from.
const bump = (path, set, all) => async (call) => {
  const before = (await call("GET", path)).json[0];
  const { status } = await call("POST", path + (all ? "/change-all" : "/change"), { ...(all ? {} : { id: before.id }), set });
  const after = (await call("GET", path)).json[0];
  return [status, Object.keys(set).every((k) => after[k] === set[k]), after.version - before.version];
};
const stale = (path, set) => async (call) => {
  const { id, version } = (await call("GET", path)).json[0];
  return post(path + "/change", { id, version: version - 1, set })(call);
};
/** Two changes of the same row at the same moment: one of them has to lose. */
const race = (path, one, two) => async (call) => {
  const { id } = (await call("GET", path)).json[0];
  const answers = await Promise.all([one, two].map((set) => call("POST", path + "/change", { id, set })));
  return answers.map(({ status, json }) => (status === 200 ? (json.conflict ? "conflict" : "changed") : status)).sort();
};
export const cases = [
  // The version of a van is in the table that all vehicles share, its load is not.
  c("the version goes up when only the load changes", "same", [200, true, 1], bump("/vans", { load: 950 })),
  c("load and plate in one change", "same", [200, true, 1], bump("/vans", { load: 960, plate: "V-103" })),
  c("the load of all vans at once", "same", [200, true, 1], bump("/vans", { load: 1000 }, true)),
  c("two people change the load of a van together", "same", ["changed", "conflict"], race("/vans", { load: 1 }, { load: 2 })),
  c("the axles of a truck", "same", [200, true, 1], bump("/trucks", { axles: 4 })),
  // The other way round: the version is in the table of the drills, the label is not. This goes wrong without an error.
  c("the version goes up when only the label of a drill changes", "same", [200, true, 1], bump("/drills", { label: "Old drill" })),
  c("two people change the label of a drill together", "same", ["changed", "conflict"], race("/drills", { label: "A" }, { label: "B" })),
  c("the power of all drills at once", "same", [200, true, 1], bump("/drills", { watt: 700 }, true)),
  // The stamp of a rental. Still broken after the first upstream fix.
  c("the days of a rental, with a new stamp", "same", ["Jansen 5 2"], post("/rentals/change", { id: 1, set: { days: 5, stamp: 2 } }), rows("/rentals", "customer", "days", "stamp")),
  c("a rental that changes without a new stamp is refused", "same", { conflict: true }, post("/rentals/change", { id: 1, set: { customer: "De Vries" } })),
  // Worked all along.
  c("the plate of a truck", "keep", [200, true, 1], bump("/trucks", { plate: "T-202" })),
  c("the power of one drill", "keep", [200, true, 1], bump("/drills", { watt: 800 })),
  c("an old version on the screen is refused", "keep", { conflict: true }, stale("/vans", { plate: "V-104" })),
];
