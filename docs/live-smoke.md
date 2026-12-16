# Live smoke test and experimental targets

## What "experimental" means

A target marked **experimental** has been built against its service's published API documentation and tested against recorded responses, but has not yet passed a run against the live service. Real failure modes such as a missing auth scope or a plan limit are known from the documentation only.

The mark is a label and nothing more. An experimental target does exactly what it would do without the mark: the same requests, the same drafts-only rule, the same errors. No setting turns experimental targets off.

`justshipped plugins` shows the mark after the id, and its `--json` sets `"experimental": true` on the row (the key is absent otherwise):

```text
ID                        KIND      VERSION  CONFIGURED
resend (experimental)     target    0.3.0    yes
folder                    target    0.3.0    no
```

The experimental targets today:

| Target | Kind |
| --- | --- |
| `app-store`, `play` | Store text |
| `ghost`, `wordpress`, `devto`, `hashnode` | Blog |
| `resend`, `mailchimp`, `loops` | Email |
| `buffer`, `mixpost`, `postiz`, `publer`, `typefully` | Schedulers |

The forge Release targets, `pull-request`, `changelog-file`, `fastlane`, `webhook`, `folder` and `zip` are not marked.

## The live smoke test

`.github/workflows/live-smoke.yml` runs one smoke test per experimental target, against the real service, with sandbox keys the maintainer holds. It is separate from the normal test run on purpose: `bun run test`, `bun run test:bun`, `bun run verify` and the CI workflow never run it, and never touch the network.

The workflow is started by hand only (Actions → Live smoke test → Run workflow) from the default branch; a run from any other branch does nothing. It has no `pull_request` trigger, starts with no permissions and gives its one job `contents: read`, and pins every action by commit sha.

Pick one target or `all`. For each target, the script `scripts/live-smoke.ts`:

1. Checks the target's env vars. When any is unset, the target is **skipped** with one line naming the unset vars, and does not fail the run.
2. Writes a fixture bundle for Pebble, the invented app, labelled as a test in every piece: the title is `[Smoke test] Pebble 0.0.0-smoke: please delete` and every text says it is an automated test.
3. Publishes it through the target's normal publish path, as `justshipped publish` would. Every target only makes drafts or needs-approval items; nothing is posted, scheduled or sent. As a second guard, the script refuses any request to a send, schedule or test-send endpoint.
4. Records what it made (links and ids) and cleans up where the service's documented API deletes a draft, after reading the item and checking it is still a draft. Elsewhere it says what to delete or restore by hand.

The run ends with a table, printed and written to the job summary: per target **passed**, **failed** or **skipped**, what it made, and the cleanup. A failed target fails the job; a skipped one does not.

| Target | Cleanup |
| --- | --- |
| `ghost` | Deletes the draft post |
| `wordpress` | Moves the draft post to the trash |
| `resend` | Deletes the draft broadcast |
| `mailchimp` | Deletes the draft campaign (status `save`) |
| `mixpost` | Deletes each draft post |
| `typefully` | Deletes each draft |
| `app-store`, `play` | By hand: restore or clear the text it wrote on the editable version or draft release |
| `devto`, `hashnode`, `loops` | By hand: the service documents no draft delete |
| `buffer`, `postiz`, `publer` | By hand: Postiz deletes a whole post group and Publer can clear a whole workspace, so a person does it |

### Secrets and settings

Each target reads its key from the env var its plugin defaults to, and the ids it needs from `JS_SMOKE_*` vars. Add each as a **repository secret** under the same name; the workflow passes them to the script through `env:` only. Channel maps are JSON, as the target's `channels` setting, for example `{"bluesky": "123"}`.

| Target | Secrets | Ids (`JS_SMOKE_*`; optional in brackets) |
| --- | --- | --- |
| `app-store` | `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY` | `JS_SMOKE_APP_STORE_APP_ID`, `JS_SMOKE_APP_STORE_VERSION` (an editable version), [`JS_SMOKE_APP_STORE_PLATFORM`], [`JS_SMOKE_APP_STORE_LOCALE`] |
| `play` | `PLAY_SERVICE_ACCOUNT_JSON` | `JS_SMOKE_PLAY_PACKAGE_NAME`, [`JS_SMOKE_PLAY_TRACK`], [`JS_SMOKE_PLAY_LANGUAGE`] |
| `ghost` | `GHOST_ADMIN_API_KEY` | `JS_SMOKE_GHOST_URL` |
| `wordpress` | `WORDPRESS_USER`, `WORDPRESS_APP_PASSWORD` | `JS_SMOKE_WORDPRESS_URL` |
| `devto` | `DEVTO_API_KEY` | |
| `hashnode` | `HASHNODE_TOKEN` | `JS_SMOKE_HASHNODE_PUBLICATION_ID` |
| `resend` | `RESEND_API_KEY` | `JS_SMOKE_RESEND_FROM`, `JS_SMOKE_RESEND_SEGMENT_ID` |
| `mailchimp` | `MAILCHIMP_API_KEY` | `JS_SMOKE_MAILCHIMP_LIST_ID`, [`JS_SMOKE_MAILCHIMP_SERVER`] |
| `loops` | `LOOPS_API_KEY` | [`JS_SMOKE_LOOPS_MAILING_LIST_ID`] |
| `buffer` | `BUFFER_API_KEY` | `JS_SMOKE_BUFFER_CHANNELS` |
| `mixpost` | `MIXPOST_API_KEY` | `JS_SMOKE_MIXPOST_HOST`, `JS_SMOKE_MIXPOST_WORKSPACE`, `JS_SMOKE_MIXPOST_CHANNELS` |
| `postiz` | `POSTIZ_API_KEY` | [`JS_SMOKE_POSTIZ_HOST`], [`JS_SMOKE_POSTIZ_CHANNELS`] |
| `publer` | `PUBLER_API_KEY` | `JS_SMOKE_PUBLER_WORKSPACE_ID`, `JS_SMOKE_PUBLER_CHANNELS` |
| `typefully` | `TYPEFULLY_API_KEY` | `JS_SMOKE_TYPEFULLY_SOCIAL_SET_ID`, `JS_SMOKE_TYPEFULLY_CHANNELS` |

Use sandbox accounts: a test site, a test audience with no real subscribers, a scheduler workspace whose channels are test accounts, a store app version that is not submitted.

The script prints env var names, never values. A failure names the HTTP status, the method and the env vars to check; it never prints a response body. Nothing is uploaded as an artifact.

To run it locally against your own sandbox, set the same env vars and run:

```sh
bun --conditions=source scripts/live-smoke.ts --target resend
```

## Removing the mark

After a live run of a target passes, a person removes its mark in one pull request that links the run:

1. Delete the line `experimental: true,` from the target's `defineTargetPlugin` call in `plugins/target-<id>/src/index.ts`.
2. Remove the target from the list in `packages/cli/src/plugins.test.ts` (`EXPERIMENTAL`), from the experimental list above, and from the "Experimental" note in [`targets.md`](targets.md) or [`schedulers.md`](schedulers.md). Replace its "not yet run against the live service" sentence with the date it passed.
3. Keep its smoke test in `scripts/live-smoke-targets.ts` and in the workflow's `target` options, so it can be run again after a change.

A new target that has not been run against its service gets `experimental: true` and a smoke test in the same pull request: `scripts/live-smoke.test.ts` fails while an experimental target has none.
