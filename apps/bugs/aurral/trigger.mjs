// A new user signs in and opens their own profile. Exits 0 when that answers 500.
const api = process.argv[2] + "/api";
const account = { username: "maya", password: "Str0ng-Passw0rd!x" };
const post = (path, body) => fetch(api + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const onboarded = await post("/onboarding/complete", { authUser: account.username, authPassword: account.password });
if (!onboarded.ok && onboarded.status !== 403) throw new Error("onboarding: " + onboarded.status);
const login = await post("/auth/login", account);
if (!login.ok) throw new Error("login: " + login.status);
const res = await fetch(`${api}/people/${account.username}`, { headers: { authorization: "Bearer " + (await login.json()).token } });
console.log("GET /api/people/maya", res.status, (await res.text()).slice(0, 160));
process.exitCode = res.status === 500 ? 0 : 1;
