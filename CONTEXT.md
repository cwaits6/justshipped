# Context

The vocabulary used across code, docs, and issues. Use these words; avoid the alternatives listed.

## Core

- **Change**: one input item collected for a release: a commit, a pull or merge request, or a ticket. Every change is kept in the bundle, nothing is dropped. Not "entry" or "update".
- **Item**: a public-facing entry in the notes, made by grouping one or more changes that describe one user-visible feature or fix. Changes are inputs; items are outputs.
- **Author's note**: the release note the author of a pull or merge request wrote for the app's users, in a named section of its body (`rules.author_note`). The starting text of the change's item in every piece; a note that is only a skip word keeps the change out of the public notes. Collected text. Not a "release note override" or a "changelog entry".
- **Audience**: who a change matters to. Defaults are `public` and `internal`; an app can add its own (for example `admins`).
- **Folded**: a public change too minor to list on its own. Folded changes are summarized by the generic line.
- **Generic line**: the single catch-all sentence, such as "Bug fixes and performance improvements."
- **Security line**: the fixed line that security-related changes are always folded into. Their details never reach the writing model.
- **Embargoed**: a change excluded from all output until its embargo label is removed.
- **Claim**: the verdict on one written sentence: backed by a change (supported), not backed (unsupported), or decided by a person (accepted: their own edit, or an accepted sentence). An unsupported sentence is **flagged** for a person to check; nothing is blocked.
- **Accepted sentence**: a sentence a person accepted as true of the app, kept in the accepted-claims file (`justshipped.claims.json`, committed beside the config) and never flagged in any release. Compared in a normal form (case, emphasis and end punctuation aside). Not an "allowlist" or an "exception".
- **Impact**: how many people and events the error a change fixes reached, from an error tracker (`sentry`): counts and dates only, never the error's text. Shown only at or above the source's `min_users`, rounded ("about 1,200 people").
- **Requester**: a person a ticket source says asked for a change (a Linear customer, a Jira reporter, someone who opened or reacted to a GitHub issue), with a name, a handle, or an email only when the source gives one. Personal data: kept in memory and in the bundle's `internal/requesters/` only, never public. Not a "customer" or "user".
- **Requester note**: the short personal note for one requester that an item they asked for shipped, written from the item's own text with a greeting the tool adds; a person sends it. Not a "notification".
- **Area**: a part of the app an item touches (`streaks`, `reminders`, `billing`), by a short id from `app.areas`. Found from the paths and labels of the item's changes, or named by the model from that list only. The widget uses it to show each person the news about what they use, on their device. Not a "feature" (that is `rules.features`, for feature usage) or a "category".
- **Role**: a kind of person who uses the app (`coach`, `member`), by a short id listed on an area in `app.areas.<id>.roles`. An item in `whats-new.json` carries the roles of its areas, so the widget can put each person's news first by their role, on their device. Not an **audience** (`app.audiences`, which decides whether a change is public at all).
- **Decided by**: what settled a change's classification: `human`, `label`, `rule`, or `ai`. Every decision carries a one-sentence reason.

## Bundle

- **Release bundle** (or just **bundle**): the folder of plain files for one release (`release.json`, Markdown, PNGs). It is the source of truth. Downloading it is a complete result.
- **Override**: a human decision stored in the bundle that survives regeneration: a reclassification, an exclusion, edited text, or a person's own title and summary for an item (a **rename**, which every piece then uses).
- **Fingerprint**: what a generated piece, or an item's title and summary, was made from, as a hash recorded in `release.json`. While it is the same, a run keeps the piece's words and asks the model nothing for it (`review.unchanged_pieces`). Not a "cache key".
- **Written by**: who wrote the tool's text of a generated file, `ai` (the model) or `rules` (a rules-only renderer), recorded per file in `release.json` as `writtenBy`. Files written by rules are what `--retry-fallbacks` asks the model for again.
- **Generated-file hash**: the hash of each file as the tool wrote it. If a file no longer matches, a person edited it, and the edit becomes a text override.
- **Roundup**: one kit (post, social posts, newsletter snippet, images) made from the bundles of the releases over a period, in `<bundle_dir>/roundups/<name>/` with `roundup.json` as its manifest. Not a "digest" or "recap".
- **Version** (of a release, for an audience): the same release written for other readers than the app's users: the support memo `internal/support.md` and the developer notes `developer.md` (`outputs.versions`). Not a "variant" or "edition". Files under `internal/` never reach a public target.
- **Docs update**: a proposed edit to one page of the app's own docs (Markdown or MDX in the repository) that a release affects, written whole into the bundle under `docs-updates/` and opened with the others as one draft pull request (`outputs.docs`). Prose only. Not a "docs patch" or "docs sync".
- **Approval**: a teammate's verdict on one piece (approved, changes requested, or not reviewed), with the piece's comments, kept in the bundle's `reviews.json`. It is for the piece's content as approved: an edit sets it back to not reviewed. A piece may **follow** another's approval (the Site feed follows the changelog unless `review.feed_approval` says otherwise): it has no verdict of its own to set. A workflow aid, not access control.
- **Sidecar**: the `.json` next to each image recording the template and fields, so the image can be re-rendered without the AI.
- **Clip**: a short vertical or square video (`video/release-<shape>.mp4`) made on the machine from still frames and screenshots by a video plugin. Its sidecar lists the frames and how long each is shown, so it can be made again without the AI.
- **Flow**: a short list of browser steps (`goto`, `click`, `fill`, `wait`, `scroll`) a person wrote, in the config or in a pull request's `demo:` block, that shows one feature. Never written by a model. Not a "script" or "scenario".
- **Recorded demo**: a flow run on the preview with the demo account and recorded as `video/demos/<item>.webm`, cut into the clips after its item. Not a "screencast" or "demo video".
- **Voice-over**: an item's summary read aloud by a `voice` plugin over its part of a clip (`outputs.video.voice_over`). Not the **voice** (`voice:` in the config), which is how the writing sounds.
- **First language**: the first of `outputs.languages`. Its files have the plain paths; every other language is translated from its final text into a `<tag>/` folder of the bundle.

## Release flow

- **Release PR**: the pull request a release tool opens to prepare a version (release-please, Changesets), or any PR labeled for preview.
- **Preview**: generating the bundle before release and showing it on the release PR.
- **Bundle branch**: `justshipped/<version>`, where the bundle's text files and pictures behind the words live while being refined. Never the release tool's own branch.
- **Keep branch**: `justshipped/bundles` by default (`outputs.keep.branch`), a branch of its own where each shipped bundle stays after the ship when `outputs.keep.mode` is `branch`, one folder per version. Not the bundle branch, which is deleted after the ship.
- **Refine**: editing the bundle, on GitHub or in the studio.
- **Ship**: after the release is published: write the Release body, attach the bundle zip, and create scheduler drafts. What it makes are **drafts** (or files, or a Release body): the tool's output never calls that "published".
- **Single-shot mode**: generate and ship in one run, with no preview (tag push or release published).
- **Launch checklist**: the list of what still needs a person after the targets ran: each draft with its link, each piece to paste by hand, the store submission, the pieces held back and the open warnings. Printed by `publish` and `ship`, kept in the bundle (`launch-checklist.json`, `launch-checklist.md`), ticked in the studio, posted on the release pull request. It only lists; it never posts. Not a "to-do list" or "next steps".
- **Left out**: a change that did not reach the public notes: internal, folded, security, embargoed, excluded, or with no item made from it. Each is recorded with its one-sentence reason in `release.json` (`leftOut`) and listed in the preview comment and the studio. Not "skipped" or "dropped": every change is kept in the bundle. A piece not sent is **held back**, never "left out".
- **Unsure**: a change whose classification or wording is a close call, recorded in `release.json` (`unsure`) with a reason from a fixed set: a rule signal, or the classifying model's mark on its own verdict. Shown as a fixed sentence, never the model's words. Nothing is blocked on it. Not "uncertain" or "low confidence".
- **Held back**: a piece not sent because it is not approved under `review.require_approval`. Named once per run. Not "left out" in output a person reads.

## Parts

- **Source**: a plugin that collects changes (git, GitHub, GitLab, Gitea/Forgejo), resolves the tickets and error reports they name (Linear, Jira, Shortcut, GitHub Issues, Sentry), or counts feature usage (PostHog).
- **Feature usage**: aggregate counts (times and distinct people) of the analytics events `rules.features` maps to a feature, used to rank items. Counts only, never a person. Not "analytics data" or "metrics".
- **Model**: a plugin that talks to an AI provider.
- **Renderer**: a plugin that makes images (templates, screenshots).
- **Target**: a plugin that sends a bundle somewhere (Release body, pull request, webhook, folder, zip, social scheduler). A scheduler target may only create drafts or needs-approval posts.
- **Studio**: the local web app, started with `justshipped studio`, for refining a bundle.
- **Changelog site**: the static site `justshipped site` builds from every bundle, for any static host. Not a "blog" or "release page".
- **Widget**: the "What's new" custom element (`<justshipped-whats-new>`) an app adds to its own pages; it reads the site's `whats-new.json`.
- **Channel**: a social network a post is written for (X, LinkedIn, Bluesky, ...), each with its own length limit.
- **Engagement**: how a post the tool made did once a person posted it, read back from the scheduler that made it (`justshipped engagement`): counts only (views, likes, shares, replies, clicks), kept in `engagement.json`. Never the audience's words. Not "analytics" (that is feature usage) or "metrics".
- **Adoption**: whether use of an area moved after a release: people and events of the area's configured analytics `events` in equal windows before and after it, counts only (`justshipped engagement`). Kept in the learned file. Not "retention" or "analytics".
- **Launch copy**: the text for a launch posted by hand on Product Hunt (tagline, description, maker's first comment), Hacker News (a "Show HN" title and first comment) or Reddit (title and body), one file per part under `launch/`. Copy only: no target ever sends it, and it is not a social post. Not a "launch post" or a "channel".
- **Learned file**: `justshipped.learned.json` beside the voice profile: per area and per item kind, how earlier releases' posts did and whether use moved, as numbers and ids, and a verdict for each. With `outputs.learn_from_engagement` on it moves an item's importance at most one step. Local only. Not a "model" or "profile".
- **Chat copy**: the announcement written for a Slack workspace (`chat/slack.md`) or a Discord server (`chat/discord.md`), in that app's own formatting, for a person to paste. Copy only: no target ever sends it. Not a "chat post" or a "channel".
