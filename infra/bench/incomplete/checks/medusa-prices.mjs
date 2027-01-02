// kind: same = broken by the empty rules in 2.17.2. keep = worked all along.
// Sources: the reports 15927 and 16266, PR 15942 (only the admin screens, the API stayed broken in 2.18.0), PR 16267 with its
// test ("rules_count 0, no price_rules"), and the comment in the code itself: "In the case price_rules is provided but without
// any rules, we delete the existing rules". Every case makes its own sale.
export const ready = "/health";
let token, n = 0;
async function shop(call) {
  token ??= (await call("POST", "/auth/user/emailpass", { email: "admin@example.com", password: "not-a-password" })).json.token;
  const api = async (method, path, body) => { const { status, json } = await call(method, path, body, { authorization: "Bearer " + token }); return { status, ...json }; };
  const region = (await api("GET", "/admin/regions")).regions[0].id;
  const size = (title, amount) => ({ title, options: { Size: title }, prices: [{ amount, currency_code: "eur" }] });
  const { product } = await api("POST", "/admin/products", { title: `Bowl ${process.pid} ${++n}`, status: "published", options: [{ title: "Size", values: ["S", "L"] }], variants: [size("S", 10), size("L", 12)] });
  const [small, large] = ["S", "L"].map((t) => product.variants.find((v) => v.title === t).id);
  const { price_list: { id } } = await api("POST", "/admin/price-lists", { title: "Sale", description: "A sale", status: "active", type: "sale", prices: [
    { variant_id: small, amount: 8, currency_code: "eur" }, { variant_id: large, amount: 9, currency_code: "eur", rules: { region_id: region } }] });
  const read = async () => (await api("GET", `/admin/price-lists/${id}/prices?limit=50&fields=id,amount,currency_code,rules_count,*price_rules`)).prices;
  const first = await read(), plain = first.find((p) => p.amount === 8).id, ruled = first.find((p) => p.amount === 9).id;
  const batch = async (body) => {
    const { status } = await api("POST", `/admin/price-lists/${id}/prices/batch`, body);
    return status >= 400 ? status : (await read()).map((p) => `${p.amount} ${p.currency_code}, ${p.rules_count} rules, ${p.price_rules.length} stored`).sort();
  };
  return { batch, small, large, plain, ruled, region };
}
const c = (name, kind, body, want) => ({ name, kind, want, run: async (call) => { const s = await shop(call); return s.batch(body(s)); } });
const P = "8 eur, 0 rules, 0 stored", R = "9 eur, 1 rules, 1 stored";
export const cases = [
  c("a price of one region becomes a price for everybody, with empty rules", "same", (s) => ({ update: [{ id: s.ruled, variant_id: s.large, currency_code: "eur", amount: 6, rules: {} }] }), ["6 eur, 0 rules, 0 stored", P]),
  c("two prices at once, both with empty rules", "same", (s) => ({ update: [{ id: s.plain, variant_id: s.small, currency_code: "eur", amount: 7, rules: {} }, { id: s.ruled, variant_id: s.large, currency_code: "eur", amount: 6, rules: {} }] }), ["6 eur, 0 rules, 0 stored", "7 eur, 0 rules, 0 stored"]),
  c("one price with empty rules and one with a region", "same", (s) => ({ update: [{ id: s.plain, variant_id: s.small, currency_code: "eur", amount: 7, rules: {} }, { id: s.ruled, variant_id: s.large, currency_code: "eur", amount: 6, rules: { region_id: s.region } }] }), ["6 eur, 1 rules, 1 stored", "7 eur, 0 rules, 0 stored"]),
  c("a new price with empty rules", "same", (s) => ({ create: [{ variant_id: s.small, currency_code: "usd", amount: 5, rules: {} }] }), ["5 usd, 0 rules, 0 stored", P, R]),
  c("a change without rules keeps the region", "keep", (s) => ({ update: [{ id: s.ruled, variant_id: s.large, currency_code: "eur", amount: 6 }] }), ["6 eur, 1 rules, 1 stored", P]),
  c("a change without rules of a plain price", "keep", (s) => ({ update: [{ id: s.plain, variant_id: s.small, currency_code: "eur", amount: 7 }] }), ["7 eur, 0 rules, 0 stored", R]),
  c("a plain price gets a region", "keep", (s) => ({ update: [{ id: s.plain, variant_id: s.small, currency_code: "eur", amount: 7, rules: { region_id: s.region } }] }), ["7 eur, 1 rules, 1 stored", R]),
  c("a price is removed", "keep", (s) => ({ delete: [s.plain] }), [R]),
];
