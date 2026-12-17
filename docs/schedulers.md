# Scheduler keys and ids

What each scheduler target needs, and where it comes from. Every one of them only saves drafts: see the drafts-only rule in [`targets.md`](targets.md).

Keys are secrets. Put each in an environment variable (a CI secret, or your shell for a local run) and give the config only the variable's **name**. Ids are not secrets and go in the config.

Mixpost, Postiz, Publer and Typefully upload a post's images themselves. Buffer takes an image only by public address: see [Buffer](#buffer) and [Public image addresses](targets.md#public-image-addresses).

The settings, addresses and headers below are what the plugins use. Where a key is created in each service's own app comes from that service and can change: check it against the service's current documentation.

Every scheduler here is **experimental**: none has yet been run against its live service, and `justshipped plugins` marks each one so. The mark is a label only. See [Live smoke test and experimental targets](live-smoke.md) for what it means, how the opt-in live smoke test makes a test draft in each, and how the mark comes off.

## List the ids with your key

You do not need `curl` to find the ids. Add the scheduler to `targets` with what you already know (for most, only `plugin`), put the key in its environment variable, and run:

```sh
justshipped channels publer
```

The argument is the target's id: its `id`, or its plugin name when it has none. The command asks the service which channels or accounts the key can see, using the key named by the entry's `api_key_env`, and prints each one's name, network and id, then the YAML for the entry:

```text
> Channels the publer key can see

Pebble (workspace_id: 66f0pebblews)
  NAME           NETWORK    ID             CHANNEL
  Pebble         twitter    66f0pebblex    x
  Pebble         linkedin   66f0pebbleli   linkedin
  Pebble boards  pinterest  66f0pebblepin  -

targets:
  - plugin: publer
    workspace_id: 66f0pebblews
    channels:
      x: 66f0pebblex
      linkedin: 66f0pebbleli

Set these on the publer entry in justshipped.config.yaml, keeping its other settings, or run again with --write.
```

- **It only lists.** It sends read requests and nothing else: no draft is created and nothing is scheduled or published. The shared contract test holds every scheduler's listing to that (see the drafts-only rule in [`targets.md`](targets.md)).
- **The config is not changed** unless you add `--write`. With it, the ids are written into the entry in your YAML config file. Comments, order and formatting outside the entry stay as they are (if the entry cannot be replaced in place, the whole file is written again with the same content and comments but evened-out spacing), a mapping the entry already has is kept (and reported), and nothing is written unless the result passes the plugin's own settings check. The file is replaced in one step, and if it changed while the command ran, nothing is written and you are asked to run it again. A JSON config is not edited: paste the ids by hand.
- **What gets mapped.** A bundle channel is mapped when exactly one usable account is on that network. Two accounts on one network, an account that is disabled or needs reconnecting, and a network the bundle has no channel for (`-` in the table) are listed and left for you to map by hand.
- **Several workspaces.** When the key sees more than one workspace, organization or social set, each is printed with its own YAML. `--write` then needs to know which: set that one setting (such as `workspace_id`) on the entry and run it again, which also lists only that one.
- **The key is never printed**, and neither is a response body: an error names the status and the variable. Names come from the service and are printed as plain text with control characters removed; only ids made of plain characters go into the YAML.
- `--json` prints the listing as one JSON object.

A target that is not a scheduler, a `plugin: exec` target and a plugin from npm without a listing are told so, and nothing is sent.

The listing requests come from each service's public API documentation (December 2026) and, like the rest of the scheduler code, are untested against the live services. Each section below names the requests its plugin sends.

A first run is safest with `--plan`, which reads the bundle and the config and sends nothing:

```sh
justshipped publish --to typefully --plan
```

## Buffer

| Needed | Where it goes |
| --- | --- |
| API key | `BUFFER_API_KEY`, or the variable `api_key_env` names. Created in your Buffer account's API settings |
| Channel id per network | `channels`, bundle channel to Buffer channel id |

Buffer's API is GraphQL at `https://api.buffer.com`, with the key as a bearer token. A channel's id is the id Buffer's API gives each connected channel of your organization. Start from the plugin alone and list them:

```yaml
targets:
  - plugin: buffer
```

```sh
justshipped channels buffer
```

It sends two read queries, never a mutation: `account { organizations { id name } }`, then `channels(input: { organizationId })` for each organization, reading each channel's `id`, `name`, `displayName`, `service`, `isLocked` and `isDisconnected`. Each organization is printed on its own. A channel Buffer marks as locked or disconnected is listed with that note and is not mapped. The entry then looks like this:

```yaml
targets:
  - plugin: buffer
    channels:
      x: 6650f1a2pebblex
      linkedin: 6650f1a2pebbleli
    image_base_url: https://pebble.example.com/releases
```

Buffer takes images by public address only. A draft carries its images when one of these gives them an address, in this order:

1. `image_base_url` on the target: where you serve the bundle's files yourself. It always wins.
2. [`outputs.images.public`](targets.md#public-image-addresses) set to `release` (the forge Release target uploads the images as assets of your Release, and Buffer links those) or `site` (`justshipped site` copies them into your changelog site, and Buffer links them under `outputs.site.url`).

With neither, the draft is saved without its images and the run names both settings; `doctor` warns about it beforehand.

```yaml
outputs:
  images:
    public: release
targets:
  - plugin: github-release   # listed before buffer: it uploads the images
    repo: example/pebble
  - plugin: buffer
    channels:
      x: 6650f1a2pebblex
```

- With `release`, a Release that is still a draft has no public address for its assets: the Buffer drafts are made without images and the run says so. Publish the Release and run `justshipped publish` again.
- With `release`, a repository that is not public gives its assets no public address either, and publishing the Release does not change that: the Buffer drafts are made without images and the run says so. Set `outputs.images.public` to `site`, or `image_base_url` on the target, and run `justshipped publish` again.
- With `release`, when Buffer is listed before the Release target in a `publish` run and no earlier run recorded the images' addresses, the run says the images have no address yet and names the fix. When an earlier run did record them, Buffer links those and the run warns that the Release target may replace them. `ship` writes the Release first.
- With `site`, the image loads in Buffer only once the site is built and deployed with this release. The run and the launch checklist say so; the address is not fetched to check.
- An image is linked, never uploaded to Buffer's own media library.

On a re-run, each recorded post's status is read first, and only a post Buffer still calls a draft is edited. A post someone has scheduled or sent is left as it is with a warning, and its id stays recorded. A post that is gone gets a new draft. When the key may not read posts (Buffer's App Clients cannot), the post is left as it is with a warning that reading it needs a personal API key.

## Mixpost

| Needed | Where it goes |
| --- | --- |
| Access token | `MIXPOST_API_KEY`, or the variable `api_key_env` names. Created in your Mixpost instance's access token settings |
| Instance address | `host`: the address Mixpost is served under, including its path, such as `https://mixpost.pebble.example.com/mixpost` |
| Workspace uuid | `workspace`. It is the part of the address after `/mixpost/` when the workspace is open |
| Account id per network | `channels`, bundle channel to the account's numeric id |

The plugin calls `<host>/api/<workspace>/posts`. `host` cannot be looked up, so set it first, then list the rest:

```yaml
targets:
  - plugin: mixpost
    host: https://mixpost.pebble.example.com/mixpost
```

```sh
justshipped channels mixpost
```

It sends `GET <host>/api/workspaces`, then `GET <host>/api/<workspace>/accounts` for each workspace, and prints each account's numeric id. An account Mixpost marks as not authorized is listed as needing reconnecting and is not mapped. An instance whose version does not list workspaces answers `404`: the command then says to set `workspace` by hand (the part of the address after the instance path when the workspace is open) and run it again, which lists that workspace's accounts. The entry then looks like this:

```yaml
targets:
  - plugin: mixpost
    host: https://mixpost.pebble.example.com/mixpost
    workspace: 0d9c8f4e-pebble
    channels: { x: "1", mastodon: "4" }
```

## Postiz

| Needed | Where it goes |
| --- | --- |
| API key | `POSTIZ_API_KEY`, or the variable `api_key_env` names. Shown in Postiz's settings, under the public API |
| Instance address | `host`, only for a self-hosted instance. The default is the cloud API |
| Integration id per network | `channels`, bundle channel to integration id |

Postiz calls a connected account an integration. List them (for a self-hosted instance, set `host` on the entry first):

```yaml
targets:
  - plugin: postiz
```

```sh
justshipped channels postiz
```

It sends one request, the same one `publish` reads integrations with: `GET https://api.postiz.com/public/v1/integrations`, or `GET <host>/api/public/v1/integrations` on a self-hosted instance, with the key sent bare (no `Bearer`). A disabled integration is listed and not mapped. The entry then looks like this:

```yaml
targets:
  - plugin: postiz
    channels:
      x: cm4pebblex0001
      bluesky: cm4pebblebs0002
```

Each integration id may be mapped to one channel only.

On a re-run, the plugin reads the posts list once (`GET /posts`, a year either side of now; Postiz has no read for a single post) and only updates a post whose state is `DRAFT`. A queued, published or failed post is left as it is with a warning, and its id stays recorded. A post not in that list gets a new draft and the old one is never changed, so a post more than a year away from now gets a second draft rather than an update.

## Publer

| Needed | Where it goes |
| --- | --- |
| API key | `PUBLER_API_KEY`, or the variable `api_key_env` names. Created in Publer's settings, under API access |
| Workspace id | `workspace_id` |
| Account id per network | `channels`, bundle channel to account id |

The API is at `https://app.publer.com/api/v1`, with the header `Authorization: Bearer-API <key>`. List the workspaces and their accounts:

```yaml
targets:
  - plugin: publer
```

```sh
justshipped channels publer
```

It sends `GET /workspaces`, then `GET /accounts` with the `Publer-Workspace-Id` header for each workspace. With `workspace_id` already set, only that workspace's accounts are read. The entry then looks like this:

```yaml
targets:
  - plugin: publer
    workspace_id: 66f0pebblews
    channels: { x: 66f0pebblex, linkedin: 66f0pebbleli }
```

A re-run updates a draft's text only: Publer's update call does not take images.

## Typefully

| Needed | Where it goes |
| --- | --- |
| API key | `TYPEFULLY_API_KEY`, or the variable `api_key_env` names. Created in Typefully's settings, under API |
| Social set id | `social_set_id`: the account (social set) the drafts are made in |
| Platform per channel | `channels`, bundle channel to one of `x`, `linkedin`, `threads`, `bluesky`, `mastodon` |

The API is at `https://api.typefully.com`, with the key as a bearer token. List the social sets and the platforms each has an account on:

```yaml
targets:
  - plugin: typefully
```

```sh
justshipped channels typefully
```

It sends `GET /v2/social-sets` (50 a page, at most 50 social sets), then `GET /v2/social-sets/<id>/` for each, and lists every platform the social set has an account on. `channels` takes the platform's name, so the id column repeats it. A Substack account is listed and not mapped: this target makes no Substack drafts. The entry then looks like this:

```yaml
targets:
  - plugin: typefully
    social_set_id: "12345"
    channels: { x: x, bluesky: bluesky }
```

Typefully answers `402` when the account's plan does not include creating drafts through the API; the target then says so.

Each draft's link in Typefully (`private_url`) is recorded and listed on the [launch checklist](targets.md#the-launch-checklist). When Typefully also answers with a public review link (`share_url`), it is listed beside the draft as "Typefully public review link for <channel>".

### A public review link (`share_link`)

`share_link: true` asks Typefully for a public share link to each draft (`share: true` on the create and update request), so a teammate without the repository or the Typefully account can see the post as it will look. Off by default, and with it off `share` is never sent, so a draft someone shared by hand in Typefully stays shared and its link is still recorded.

**What turning it on exposes:** anyone who has the link can read the draft's unpublished text and images, without signing in, until the draft is unshared in Typefully. The link is kept only in the bundle's `published.json` and shown in the `publish` output, the studio and the launch checklist; it is never written to a public file of the bundle, the zip or a model prompt. A launch checklist posted on a public pull request does show it, so leave this off for a public repository.

```yaml
targets:
  - plugin: typefully
    social_set_id: "12345"
    channels: { x: x, bluesky: bluesky }
    share_link: true
```

## Alt text, threads and review links

Built against each service's published API documentation (December 2026) and **not yet run against the live services**.

**Alt text.** Every image's sidecar holds its alt text (`alt`, see [`outputs.images.alt_text`](config.md)). Each scheduler sends it where its service documents a field for it, cut at a word to that service's limit, with control characters removed and nothing shaped like a credential:

| Service | Field | Limit |
| --- | --- | --- |
| Typefully | `alt_text` on `POST /media/upload` | 1000 |
| Buffer | `assets[].image.metadata.altText` | 1000 (Buffer documents none) |
| Mixpost | `alt_text` on the media upload | 255 |
| Postiz | `alt` on each `value[].image[]`, for Bluesky and Mastodon only, whose providers read it | 1000 |
| Publer | Not sent: its docs name two different fields (`media[].alt_text` and `media[].caption`) | |

**Threads.** A channel set to `thread` in [`outputs.social.threads`](config.md) has a thread file beside its post (`social/<channel>.thread.md`). A scheduler that takes a thread makes it as **one draft**; nothing is posted or scheduled. The draft's first post is the single post as it stands (`social/<channel>.md`), then the thread file's later posts, so an edit made only to the single post still reaches the draft. One that does not sends the single post and says so in its output (`note: ...`).

| Service | Thread as one draft | Falls back to the single post |
| --- | --- | --- |
| Typefully | `posts[]` of the platform, for X, Threads, Bluesky and Mastodon | LinkedIn (not documented as a thread) |
| Buffer | `metadata.<network>.thread[]`, the first entry the post's own text, for X, Bluesky, Threads and Mastodon | every other network |
| Mixpost | One `content[]` block per post, for X, Threads, Bluesky and Mastodon | every other network (Mixpost makes a later block a comment, or drops it) |
| Postiz | One `value[]` item per post, for X, Threads, Bluesky and Mastodon; a re-run replaces the later posts through the draft's `group` (see below) | every other network |
| Publer | No thread documented | every network |

On a re-run, Buffer, Typefully and Mixpost send the whole thread again as one field of the draft, so the old thread is replaced. Postiz keeps each later post of a thread as a post of its own, tied to the opening post by a `group`. When Postiz already holds a draft for the channel, a re-run sends the whole thread with the opening post's id and the draft's `group`, read from the same `GET /posts` as its state: Postiz updates the opening post in place, saves the later posts under a new group, and deletes the posts left in the old one, so one copy of each post remains. If Postiz lists no group for the draft, or one another listed post shares, only the opening post is updated, with a warning that the later posts were not changed. A recorded draft Postiz no longer lists is made again in full.

**Review links.** Each scheduler records, per draft, the best link its service offers, in `published.json` only:

| Service | Link | Setting |
| --- | --- | --- |
| Typefully | The draft in Typefully (`private_url`), and a public review link with `share_link` | `share_link` (default off) |
| Buffer | Buffer's API gives no address per draft: the Buffer app, `https://publish.buffer.com` | `review_url`: a page of your own (https) instead |
| Mixpost | Mixpost's REST API gives no address per post: none, unless set | `app_url`: your Mixpost dashboard (https) |
| Postiz | Postiz documents no address per post: none, unless set | `app_url`: your Postiz app (https) |
| Publer | Publer answers a job id, not an address: the Publer app | `app_url` (default `https://app.publer.com`) |
| Loops | The campaign in Loops | |

Only a plain https address is recorded or shown as a link; anything else a service answers is dropped.

## When a scheduler fails part-way

Each scheduler saves one draft per channel. When a later channel is refused, the drafts already saved are recorded in `published.json` (the target reports them with the failure), the run exits 6 and names them, and the next run updates those drafts and creates only the missing ones. Postiz saves all its channels in one request, so only drafts from an earlier run are on record after a failed one. See [Re-runs](targets.md#re-runs).

## How the posts did

`justshipped engagement` reads back the numbers of the posts each scheduler made (see "How the posts did" in [`targets.md`](targets.md)). It uses the same key as the drafts. What each service offers, from its public API documentation (December 2026; untested against the live services):

| Service | Supported | What is read |
| --- | --- | --- |
| Buffer | Yes | The `post(input: { id })` query: `status`, `sentAt`, `externalLink` and `metrics { type value unit }`. `impressions` are views, `reactions` likes, `reposts` and `shares` shares, `comments` replies, `clicks` clicks; percentages are skipped. Buffer gives post numbers only to a **personal API key** (App Clients cannot read them), pulls them once a day, and stops updating them after 30 days (20 for X). |
| Mixpost | Yes | `GET <host>/api/<workspace>/posts/<uuid>` for the status, `published_at` and each account's `external_url`, then `GET .../posts/<uuid>/analytics`, of which only `summary.totals` (`views`, `likes`, `comments`, `shares`) is kept. Needs a Mixpost version with the post analytics endpoint. |
| Postiz | Partly | `GET /public/v1/analytics/post/<id>?date=90`. Postiz names each number by a label for people ("Impressions", "Likes", "Comments") that differs by network, with no fixed list, so labels are matched by their words and one that matches none is left out. Postiz documents no single-post address, so no link is kept. Its analytics endpoint allows 30 requests an hour, so one refresh sends at most 25; on a rate limit it stops, keeps the posts it read, and the rest are asked about first on the next refresh. |
| Publer | No | Publer's post insights are only a list by account and date range (`/analytics/<account>/post_insights`), and its docs do not say whether their ids are the ids of posts made through the API; matching by text or date would be a guess. Its single-post endpoint gives no numbers for posts made through Publer. |
| Typefully | No | Not built. Typefully's official API reference (`https://api.typefully.com/v2/openapi.json`, 2.0.0, and `https://typefully.com/docs/api`, read 2026-12-15) lists no analytics endpoint; one is described only by a third-party site, so it is not used until Typefully documents it. |
| Loops (email) | Yes | `GET https://app.loops.so/api/v1/campaigns/<id>/metrics` for the campaign the `loops` target recorded (never a draft to a person who asked). `opens` are kept as `impressions` and `clicks` as `clicks`, both all-time totals counted per send; sends, unsubscribes and bounces are not kept. A campaign not sent yet answers 400 with "Campaign has not been sent." and has no numbers; any other 400 fails the read, naming only the status. Loops allows 60 reads a minute, so one refresh asks about at most 25. Its numbers cover the network `email`. |

`engagement` says which networks each service's numbers cover (`numbers for: x, bluesky`, `email`), and `engagement.json` keeps the same list per target (`covers`). Learned ranking counts a Loops campaign's numbers under the channel `email`.
