// A new server: upload one photo, put it in an album, delete the photo, and open the Albums page.
const base = process.argv[2] + "/api";
let token;
async function call(method, path, body) {
  const form = body instanceof FormData;
  const answer = await fetch(base + path, {
    method, body: form || !body ? body : JSON.stringify(body),
    headers: { ...(token && { authorization: "Bearer " + token }), ...(body && !form && { "content-type": "application/json" }) },
  });
  const text = await answer.text();
  console.log(method, path, answer.status);
  return { status: answer.status, data: text && JSON.parse(text) };
}
const account = { email: "camera@example.com", password: "throwaway-pass" };
await call("POST", "/auth/admin-sign-up", { ...account, name: "Camera" });
token = (await call("POST", "/auth/login", account)).data.accessToken;
const photo = new FormData();
const at = new Date().toISOString();
for (const [key, value] of Object.entries({ deviceAssetId: "1", deviceId: "phone", fileCreatedAt: at, fileModifiedAt: at })) photo.append(key, value);
photo.append("assetData", new Blob([Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2Q==", "base64")]), "photo.jpg");
const asset = (await call("POST", "/assets", photo)).data.id;
await call("POST", "/albums", { albumName: "Camera", assetIds: [asset] });
if ((await call("GET", "/albums")).status !== 200) throw new Error("the page fails before the photo is deleted");
await call("DELETE", "/assets", { ids: [asset] });
const last = await call("GET", "/albums");
process.exitCode = last.status === 500 ? 0 : 1;
