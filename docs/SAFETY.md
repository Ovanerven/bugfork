# Safety and privacy

These are engineering notes. They are not legal advice or a compliance certification.

## No production snapshot

Only a signed, redacted bundle leaves the app. The service takes the point inside the rebuilt microVM, after the fingerprint matches. Production keeps running and is never snapshotted. The demos use synthetic data only.

## Data minimisation (GDPR)

- Query only the rows that belong to the failing user or tenant. The SDK cannot find ownership in arbitrary rows.
- The SDK drops unknown free text and request headers by default. IDs, numbers, booleans and ISO dates stay.
- Direct identifiers become deterministic fakes. Pseudonyms still need access controls.
- Error messages become `[redacted]` unless you allow `error.message`.
- Review allowlists, paths, metadata and the redaction report before you enable delivery.
- Without a request to describe, or with data it cannot read, the SDK sends nothing and reports to `onError`.

## Payment data and secrets

- The SDK drops card numbers, CVV, IBAN, authorization headers, cookies and recognized secret fields before it signs the bundle.
- Card values become a brand plus test last-four digits.
- Secret and payment filters take priority over `policy.keep`.
- Do not copy production secrets into state providers, image layers, URLs, logs or commands. Pattern matching cannot find every sensitive value.

## Retention and erasure

- The default TTL is 7 days (`BUGFORK_TTL_DAYS`). The sweeper removes captured data, points and forks.
- Register `subjectIds` in the SDK adapter. To erase one person, run `bugfork purge --subject <hashedId>`. Get the hashed ID from `hashSubject(id, hmacKey)` in the SDK.
- Check purge failures and run purge again. Audit history and minimal metadata of expired records stay.

## Isolation and audit

- Egress is off for replay and for each fork.
- Model API keys stay on the client, outside the microVM.
- The guest gets a new seed token.
- The audit log records actor, time, capsule and operation: open, fork, command, write, reset and purge. Protect that log.
- Treat tool output from the agent as untrusted.

Details: [SDK redaction policy](../packages/sdk/README.md#default-v1), [service API and CLI](../packages/service/README.md).
