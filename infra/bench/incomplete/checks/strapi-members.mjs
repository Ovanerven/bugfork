// kind: same = broken by more than 500 related entries in 5.31.1. keep = worked all along.
// Sources: the reports 25198 and 24471 and PR 25390: "add, update, delete items with more than 500 relations at once", with
// "api, document service, entity manager", and "make sure all the relations made it in". The first fix, for 24471, was only in the
// migration, and 5.31.1 has it. Every case makes its own branch or group.
export const ready = "/_health";
const post = (call, path, data) => call("POST", path, { data });
async function many(count, make) {
  const out = Array(count);
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => { while (next < count) { const i = next++; out[i] = await make(i); } }));
  return out;
}
const made = new WeakMap();
/** 600 members without a branch, made once for each running app. */
const members = (call) => {
  if (!made.has(call)) made.set(call, many(600, async (i) => (await post(call, "/api/members", { number: 1000 + i, name: "Extra " + i })).json.data.documentId));
  return made.get(call);
};
const answer = async (call, { status, json }, path) => {
  if (status >= 400) return status;
  const list = (await call("GET", `${path}/${json.data.documentId}?with=members`)).json.data.members.map((m) => m.number);
  return [status, list.length, new Set(list).size];
};
/** A branch with this many members, which then moves. Every member must still be there, once. */
const move = (count) => async (call) => {
  const branch = (await post(call, "/api/branches", { city: "Delft" })).json.data.documentId;
  await many(count, (i) => post(call, "/api/members", { number: 10_000 + i, name: "Member " + i, branch }));
  const moved = await call("PUT", "/api/branches/" + branch, { data: { city: "Breda" } });
  return [moved.json?.data?.city ?? null, await answer(call, moved, "/api/branches")];
};
export const cases = [
  { name: "a branch with 501 members moves", kind: "same", run: move(501), want: ["Breda", [200, 501, 501]] },
  { name: "a new branch that takes over 600 members", kind: "same", run: async (call) => answer(call, await post(call, "/api/branches", { city: "Delft", members: await members(call) }), "/api/branches"), want: [200, 600, 600] },
  { name: "a new group with 600 members", kind: "same", run: async (call) => answer(call, await post(call, "/api/groups", { title: "All", members: await members(call) }), "/api/groups"), want: [200, 600, 600] },
  { name: "an existing group gets 600 members", kind: "same", run: async (call) => {
    const { documentId } = (await post(call, "/api/groups", { title: "All" })).json.data;
    return answer(call, await call("PUT", "/api/groups/" + documentId, { data: { members: await members(call) } }), "/api/groups");
  }, want: [200, 600, 600] },
  { name: "600 members join a group that has one", kind: "same", run: async (call) => {
    const first = (await post(call, "/api/members", { number: 1, name: "First" })).json.data.documentId;
    const { documentId } = (await post(call, "/api/groups", { title: "All", members: [first] })).json.data;
    return answer(call, await call("PUT", "/api/groups/" + documentId, { data: { members: { connect: await members(call) } } }), "/api/groups");
  }, want: [200, 601, 601] },
  { name: "a branch with 600 letters moves", kind: "same", run: async (call) => {
    const branch = (await post(call, "/api/branches", { city: "Delft" })).json.data.documentId;
    const letters = await many(600, async (i) => (await post(call, "/api/letters", { subject: "Letter " + i, branch })).json.data.documentId);
    const { status } = await call("PUT", "/api/branches/" + branch, { data: { city: "Breda" } });
    const cities = await many(600, async (i) => (await call("GET", `/api/letters/${letters[i]}?with=branch`)).json.data.branch?.city);
    return [status, cities.filter((c) => c === "Breda").length];
  }, want: [200, 600] },
  { name: "a list of 600 members is imported", kind: "same", run: async (call) => {
    const { status, json } = await post(call, "/api/members/import", Array.from({ length: 600 }, (_, i) => ({ number: 5000 + i })));
    return [status, json?.count ?? null];
  }, want: [200, 600] },
  { name: "a branch with 500 members moves", kind: "keep", run: move(500), want: ["Breda", [200, 500, 500]] },
  { name: "a branch with 3 members moves", kind: "keep", run: move(3), want: ["Breda", [200, 3, 3]] },
  { name: "a group keeps the order of its members", kind: "keep", run: async (call) => {
    const ids = (await members(call)).slice(0, 4).reverse(), { documentId } = (await post(call, "/api/groups", { title: "Four", members: ids })).json.data;
    return (await call("GET", `/api/groups/${documentId}?with=members`)).json.data.members.map((m) => m.number);
  }, want: [1003, 1002, 1001, 1000] },
];
