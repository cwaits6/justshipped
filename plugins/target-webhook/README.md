# @justshipped/plugin-target-webhook

Target plugin `webhook`: posts `release.json` and the bundle's text outputs as one JSON payload, signed with HMAC-SHA256 over the raw body.

The payload, headers, settings, and how to verify the signature are in [`docs/webhook.md`](../../docs/webhook.md). The payload's schema is `WebhookPayload` in `@justshipped/sdk`.

- The secret is read from the env var named by `secret_env` and is only ever used as the HMAC key.
- Logs, the plan, and errors name the URL's origin only: a hook URL's path is often a credential.
- The `Idempotency-Key` header is the same for every delivery of one app and version.
