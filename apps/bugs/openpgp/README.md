# openpgp: PGP messages to an RSA key stop decrypting after a Node security release

Issue: https://github.com/openpgpjs/openpgpjs/issues/1732
Fix (openpgp 5.11.1): https://github.com/openpgpjs/openpgpjs/compare/v5.11.0...v5.11.1

**What the user sees:** an encrypted order webhook gets HTTP 500, "Error decrypting message: Decryption error".
**Cause:** Node 20.11.1 (CVE-2023-46809) refuses RSA PKCS#1 v1.5 private decryption, and openpgp 5.11.0 does not fall back to its own code.

Run it from the repo root (the shared image first, see ../README.md):

    apps/bugs/openpgp/build.sh
    node --experimental-transform-types apps/bugs/shared/e2e.ts openpgp

Production and replay run `node:20.11.1-alpine3.19`, development `node:20.11.0-alpine3.19`. The code is the same.

**Real:** openpgp 5.11.0 from npm (LGPL-3.0+) and the two Node images.
**Ours:** the small Express service in `app/`, the order data and the integration in `app/bugfork.js`.
`upstream.patch` is the whole 5.11.0 to 5.11.1 change of the readable build, without the version strings.
In the image openpgp is in `/app/packages/openpgp` with only `dist/node/openpgp.js`, and `main` points there, not at the minified file.

**Keys:** the build makes a throwaway key pair and one sample message, outside `/app`. No key is committed or bundled.
The key stage is shared, so through the build cache both images hold the same key; without the cache the development run fails.
A real customer's message could not be decrypted this way, because replay would not have the production key.
**Redaction:** the bundle keeps the encrypted message (`body.message`) and the library's error message.
The SDK drops text shaped like a bank account number, and about 1 in 8 encrypted messages is by chance. The build picks a sample that is not.

**Would a container be enough?** Yes. The Node version in the image decides it; no VM is needed to see this bug.
