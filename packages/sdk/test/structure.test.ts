import { expect, it } from "vitest";
import { httpRecord } from "../src/adapters/http.ts";
import { Redactor } from "../src/redaction.ts";

/** What leaves the app of a GET request, and the report about it. */
function send(search: string, keep: string[] = [], remapIds = false) {
  const redact = new Redactor("synthetic-key", { keep, remapIds });
  const { query } = redact.request(httpRecord("GET", "/api" + search, new Headers(), null), "trigger");
  return { query, report: redact.report(), all: JSON.stringify([query, redact.report()]) };
}
const q = (name: string, value: string) => "?" + new URLSearchParams([[name, value]]);

it.each(["where[roles][contains]", "where[person.roles][equals]", "a[b][]", "where[or][0][role][in][1]", "filter/sort", "sort order", "@type", "person.role"])(
  "keeps %s when the policy names it, and nothing of it otherwise", (name) => {
    expect(send(q(name, "driver"), ["query." + name]).query).toEqual({ [name]: "driver" });
    const without = send(q(name, "driver"));
    expect(without.query).toEqual({});
    expect(without.report.dropped).toEqual(["trigger.query.[invalid]"]);
    expect(without.all).not.toContain("driver");
  });

it("needs the name to the letter", () => {
  expect(send(q("a[b][]", "x"), ["query.a[b]", "query.a", "query.a.b"]).query).toEqual({});
});

it.each(["authorId", "author_id", "AUTHOR_ID", "coauthorIds"])("knows that %s is no secret", (name) => {
  expect(send(q(name, "a.123")).query).toEqual({ [name]: "a.123" });
  expect(send(q(name, "a.123"), [], true).query[name]).toMatch(/^id_[a-f0-9]{24}$/);
});

it("still drops the text of a harmless name that the policy does not have", () => {
  expect(send("?author=Jane&keywords=private").query).toEqual({});
  expect(send("?keywords=shoes", ["query.keywords"]).query).toEqual({ keywords: "shoes" });
});

it.each(["authorToken", "author_token", "authorAccessToken", "monkeyKey", "keywordSecret", "authorization", "author-pass", "authorPassword", "authorPassWord", "authorTo_ken",
  "APIKey", "apikey", "sessionid", "mysecretvalue", "authenticator", "where[password][equals]", "where[author][apiKey]", "user.auth",
  "card[number]", "security[code]", "where[cvv][equals]", "customer.iban"])("never sends %s, whatever the policy says", (name) => {
  const sent = send(q(name, "abc"), ["query." + name]);
  expect(sent.query).toEqual({});
  expect(JSON.stringify(sent.query)).not.toContain("abc");
});

it.each(["user[jane@example.com]", "user[__proto__][id]", "a.constructor.b", "a[prototype]", "user[%40]", "a[b", "a]b[", "a[4242424242424242]", "a[b]\n", "é[b]", "a[" + "b".repeat(200) + "]"])(
  "never sends the unsafe name %s, also not in the report", (name) => {
    const sent = send(q(name, "abc"), ["query." + name]);
    expect(sent.query).toEqual({});
    expect(sent.report).toMatchObject({ kept: ["trigger.body"], pseudonymised: [], dropped: ["trigger.query.[invalid]"] });
  });

it("replaces what is about a person, wherever the name says so", () => {
  const names = ["user[email]", "where[email][equals]", "where[name][contains]", "person.phone", "address[city]"];
  for (const name of names) {
    const sent = send(q(name, "Jane private"), ["query." + name]);
    expect(Object.keys(sent.query)).toEqual([name]);
    expect(sent.all).not.toContain("Jane");
  }
});

it.each(["Bearer abc", "4242 4242 4242 4242", "DE89370400440532013000", "DE89370400440532013001"])("never sends the value %s", (value) => {
  expect(send(q("where[note][equals]", value), ["query.where[note][equals]"]).query).toEqual({});
});

it("keeps every value of a name that is there more than once, or none", () => {
  const keep = ["query.roles", "query.ids[]"];
  expect(send("?roles=a&sort=x&roles=b", keep).query).toEqual({ roles: ["a", "b"] });
  expect(send("?ids[]=1&ids[]=2", keep).query).toEqual({ "ids[]": ["1", "2"] });
  expect(send("?roles=a", keep).query).toEqual({ roles: "a" });
  const sent = send("?roles=a&roles=Bearer%20abc", keep);
  expect(sent.query).toEqual({});
  expect(sent.report.dropped).toContain("trigger.query.roles");
});

it("is fast on names that are made to be slow", () => {
  const since = performance.now();
  for (const name of ["a" + "[".repeat(50_000), "a" + ".a".repeat(50_000), "a[" + " ".repeat(50_000)]) send(q(name, "x"), ["query." + name]);
  expect(performance.now() - since).toBeLessThan(500);
});
