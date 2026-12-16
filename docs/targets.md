# Targets

A target sends a finished release bundle somewhere. Targets are listed under `targets` in `justshipped.config.yaml` and run with `justshipped publish` (every target, or the ones `--to` names) and by `justshipped ship` (the Release first, then every other target).

```yaml
targets:
  - plugin: github-release
  - plugin: folder
    path: ../pebble-site/releases
  - plugin: typefully
    social_set_id: "12345"
    channels: { x: x, bluesky: bluesky }
```

Each entry names a `plugin`. Everything else in the entry is that plugin's settings. An entry's id is its `id`, or else its plugin name; give two entries of the same plugin different ids:

```yaml
targets:
  - plugin: webhook
    id: site-hook
    url_env: PEBBLE_SITE_HOOK
  - plugin: webhook
    id: chat-hook
    url_env: PEBBLE_CHAT_HOOK
```

**Settings are flat.** A target's settings sit directly in its entry, beside `plugin`. There is no `settings:` key:

```yaml
targets:
  # Right
  - plugin: folder
    path: ../pebble-site/releases
  # Wrong: `path` is not read here
  - plugin: folder
    settings:
      path: ../pebble-site/releases
```

`publish`, `ship` and `doctor` say so by name: ``targets (folder): put `path` directly in the target entry, not under `settings:`. A target's settings are written flat, beside `plugin` ``. `justshipped check` and the launch checklist say the same sentence in their finding for that target. A nested block is reported even when the target would run without it, since it would otherwise be ignored without a word. A plugin whose own settings include a `settings` key, and an `exec` target (its program is handed the entry as written), are left alone.

`justshipped publish --to site-hook,chat-hook` runs those two. `--plan` says what each target would do and changes nothing. A scheduler's plan sends no request at all; a Release target's plan reads the release from its forge, to say what it would replace.

## Experimental targets

A target marked **experimental** has not yet passed a run against its live service: it was built against the service's published API documentation and recorded responses. The mark is a label only; the target works the same. `justshipped plugins` shows it after the id. Today that is `app-store`, `play`, `ghost`, `wordpress`, `devto`, `hashnode`, `resend`, `mailchimp`, `loops` and every scheduler (`buffer`, `mixpost`, `postiz`, `publer`, `typefully`). How they are tested against the live services, and how the mark comes off, is in [`live-smoke.md`](live-smoke.md).

## When a target is not valid

A target whose entry is not valid (a required setting missing, an unknown plugin, an id used twice, a `--to` id nothing has) makes the config not valid, and the exit code is 2.

- `publish --plan` plans each target on its own. The valid ones show their plan; the invalid one is listed in its place with what is wrong, and one that cannot be planned (its service refused the read, say) shows `failed:` without stopping the ones after it:

  ```text
  ❯ Plan for releases/1.2.0
  out: Copy the bundle to ../pebble-site/releases/1.2.0
  github-release: not valid, so there is no plan for it
    - targets (github-release): no repository found: GITHUB_REPOSITORY is not set and no `origin` remote names one. Set `repo: owner/name` on the github-release target
  ```

  With `--json`, that target's entry in `targets` has `invalid` (a list of sentences) in place of `plan`, and `complete` is `false`.
- `publish` and `ship` stop before anything is sent. This is the default, so a typo never sends half a launch.
- With `publish --skip-invalid`, or [`publish.skip_invalid: true`](config.md#publish) in the config (which `ship` reads too), the valid targets run and each invalid one is named as not sent, with why. The first line says "Partly sent", `published.json` gets no entry for it, and the exit code is still 2. Fix the entry and run again: targets that already ran update what they made.

## What a run prints

`publish` and `ship` say what was made, not that anything was "published": a scheduler, a blog, an email service and a store only ever get a draft, and a person posts it.

```
> Drafts created for releases/1.2.0: nothing is posted until you say so
✓ github-release: wrote the Release body, Release https://github.com/example/pebble/releases/tag/v1.2.0
✓ folder: copied to ../pebble-site/releases
✓ typefully: 2 drafts (x, bluesky)
    Typefully draft for x https://typefully.com/?d=101
    Typefully draft for bluesky https://typefully.com/?d=102
Sent 6 of 6 pieces.

Launch checklist: what still needs a person
Drafts to review and post:
  [ ] Typefully draft for x https://typefully.com/?d=101 (typefully)
  [ ] Typefully draft for bluesky https://typefully.com/?d=102 (typefully)
To paste or upload by hand:
  [ ] Paste the Slack message: pbcopy < 'releases/1.2.0/chat/slack.md'

✓ releases/1.2.0/launch-checklist.md
✓ releases/1.2.0/published.json
```

- **The first line** is "Drafts created for ..." when every target ran and some left drafts, "Files written for ..." when only file targets ran (`folder`, `zip`, and `changelog-file` or `fastlane` without `pull_request`), "Sent ..." otherwise, and **"Partly sent ..."** whenever a piece was held back, a target was skipped or sent nothing, or a target failed. When the only targets that ran sent nothing (a pull request the [`pull-request`](#pull-request) checks refused, say), it is "Nothing sent for ...". A partial run never prints the line of a full one.
- **One line per target** says what it made, with its link (several links go on the lines below it). `–` marks a target that was skipped (and why), that ran and sent nothing ("not sent", and why, in the target's words), or that was not run because an earlier one failed; `✗` marks the one that failed, with what it made before failing.
- **"Sent N of M pieces."** counts the pieces the targets you asked for send between them (the changelog, each social post, the blog post and so on) and how many a target that finished was handed. With [`review.require_approval`](config.md#review) the pieces held back are named once: under the checklist's "Held back" heading, or on this line when the checklist is off.
- **The launch checklist** follows; see [below](#the-launch-checklist).
- **`note:` lines** under a target say what it did differently from what the bundle asked, such as a thread sent as the single post because the service takes no thread.

### Exit codes

| Code | When |
| --- | --- |
| 0 | Every target asked for ran. Pieces not approved yet may have been held back: the first line then says "Partly sent" and `--json` has `"complete": false` |
| 7 | With `--strict`, or [`publish.strict`](config.md#publish) in the config: a piece was held back, or a target was skipped or sent nothing. Everything that could be sent was still sent |
| 6 | A target failed. The targets before it ran, the ones after it did not, and what was made is recorded for the next run |
| 2 | The config is not valid. Nothing was sent, unless `--skip-invalid` let the valid targets run: see [When a target is not valid](#when-a-target-is-not-valid) |

A script that must know everything went out should pass `--strict`, or read `complete` from `--json`.

### `--json`

`publish --json` prints one object. `bundle`, `plan` and `targets` are as they have always been; `sent`, `pieces`, `heldBack`, `complete` and `checklist` were added. An entry of `targets` may now also have `failed` (why it failed; its `links` and `ids` hold what it made first) or `notRun: true`, or `invalid` (why its config is not valid: nothing was planned for it or sent to it), or `notSent` (it ran and sent nothing, such as a refused pull request: why; its pieces are not counted in `sent`). When a target fails, the same object is printed on standard output with `"complete": false` and the exit code is 6, or 2 when `--skip-invalid` (or `publish.skip_invalid: true`) also left out a target whose config is not valid: the config error is reported first. `ship --json` keeps its keys and adds `targets`, `sent`, `pieces`, `heldBack`, `complete`, `checklist` and, when it posted the checklist, `checklistCommentUrl`.

## The launch checklist

After the drafts are created there is still work only a person can do. `publish` and `ship` print it, and keep it in the bundle as `launch-checklist.md` (to read) and `launch-checklist.json` (with what has been ticked):

| Section | What it lists |
| --- | --- |
| `drafts` | Each draft a target made, with its link (and, with [`outputs.images.public: site`](#public-image-addresses), a note on a draft whose images load only once the site is deployed): scheduler drafts, a blog or newsletter draft, a draft pull request, a draft Release. Where a scheduler gives a review link for a draft (Typefully's `share_url`, when the draft is shared), it is listed beside the draft |
| `copy` | Each piece no target sends: the Slack and Discord messages, the Product Hunt, Hacker News and Reddit copy, and the clips to upload. For text, the terminal prints a copy command (`pbcopy < 'releases/1.2.0/chat/slack.md'`) for you to run |
| `store` | Submit the version for review in App Store Connect or the Play Console: after the `app-store` or `play` target set the text as a draft, or with the file to paste when no store target is configured |
| `held_back` | The pieces left out because they are not approved yet |
| `warnings` | The open [`justshipped check`](release-flow.md#is-it-ready) findings |

- The list is built from the bundle as it stands (its files, `published.json`, the approvals), not from one run, so `publish`, `ship` and the studio write the same list, and a later run keeps what you ticked for the items still on it.
- **Ticking.** The [studio](studio.md) shows the checklist once a release is shared, with a box per item; ticks are kept in `launch-checklist.json`. `ship` posts the list as a comment on the release's merged pull request, where the boxes can be ticked too (a later `ship` run writes the comment again from the bundle's own ticks).
- **Where the comment goes.** A forge Release has no comments, so `ship` looks up the merged pull request the released commit came from (the release pull request) and comments there, with the workflow's own token. The ship job needs `pull-requests: write` for it (the example workflows grant it); without that permission the comment is refused, which is a warning: the ship still succeeds and the checklist is printed and stored. On a published release or a tag push the released commit is the run's own; on a manual run (`workflow_dispatch`) it is the commit the release tag names in the checkout, never the head of the branch the run started from, so the comment cannot land on a later pull request. With no such pull request (a tag pushed by hand), or no such tag in the checkout, nothing is posted. The comment is as public as the pull request: it carries each draft's link, and a Typefully review link (`share_url`) is a public address anyone holding it can open.
- **Settings.** [`publish.checklist`](config.md#publish) chooses the sections and their order, turns the comment off, sets the copy command, or turns the checklist off. `publish --no-checklist` skips it for one run.
- **It only lists.** The copy command is printed, never run; nothing on the list is posted, scheduled or sent by the tool. Links and names come from the services and the bundle, so they are shown as plain text in the terminal, escaped in the comment and the studio, and only an `http(s)` address becomes a link. A link shaped like a credential is left out.
- Neither file is handed to a target or put in a zip. Like `published.json`, both go on the bundle branch when `ship` keeps it.

## The drafts-only rule

A person reviews everything before it goes public. A scheduler target (Buffer, Mixpost, Postiz, Publer, Typefully) only ever saves a **draft**, or a post that waits for approval. No setting makes one publish, schedule or queue a post, and a re-run never changes a post a person has already scheduled or published: it is left as it is, with a warning.

A shared contract test discovers every scheduler plugin in the repository and fails if any request one sends could publish or schedule. A new scheduler is under that test without being added to a list. The same test holds each scheduler's channel listing (`justshipped channels`, below) to reading: it fails on any method but GET (Buffer: anything but its two fixed read queries, with at most an organization id), a body, another address, or a path that is not one of the service's lists, and on a scheduler that neither lists its channels nor is named as one that cannot.

The [`app-store`](#app-store) and [`play`](#play) targets are held to the same rule: they only set text on a version or release nobody has submitted or rolled out yet. Their own contract test fails on any request to a submission, review or release endpoint, and on any write but that text. For Play it also fails on any change to a release's status, rollout fraction or version codes, on a new or dropped release, on another track, and on a commit that could send changes for review.

The [`ghost`](#ghost) target only saves a **draft** post. Its contract test fails on any post sent with a status other than `draft`, on a `published_at`, `newsletter` or `email_segment` field or query, and on any request but reading a post, creating or updating one, and uploading an image.

The [`wordpress`](#wordpress) target is held to the same blog-draft test: it fails on any post with a status other than `draft`, on a `date`, `date_gmt`, `password`, `sticky` or `author` field, on any query on a write (such as `_method`), and on any request but reading a post (`context=edit`), creating or updating one, and uploading an image.

The [`devto`](#devto) target only saves an **unpublished** article. Its contract test fails on any article sent without `published: false`, on Markdown that starts a front matter block (which dev.to would read, and which could publish it), on a `published_at`, series or organization field, on any query but paging the account's article list, and on any request but listing the account's articles, creating an article and updating one.

The [`hashnode`](#hashnode) target only saves a **draft**. Hashnode's API is GraphQL, one address for everything, so its contract test reads the operation each request holds: it fails on any operation but reading a draft (`draft`), reading a post (`post`), creating a draft (`createDraft`) and updating one (`updateDraft`), each alone in its document and under its own operation name, so `publishDraft`, `publishPost`, `updatePost`, `removePost`, a schedule or a review submission fails, even renamed or aliased. It also fails on a draft field but the title, the Markdown, tags and a cover image address (no `publishedAt`, `settings`, series or author), and on Markdown that starts a front matter block.

The [`changelog-file`](#changelog-file) and [`fastlane`](#fastlane) targets write files into the working tree and send nothing: no request, no upload, no submission. With `pull_request` they send their files through the [`pull-request`](#pull-request) target's own code, which only opens a **draft** pull request. The contract test runs both for real and fails if either makes a request, writes outside its path, or writes a word from `internal/`.

The email targets, [`resend`](#resend), [`mailchimp`](#mailchimp) and [`loops`](#loops), only save a **draft** campaign or broadcast. A person sends it. Their contract test fails on any request but the few each one needs (reading the draft, creating it, writing its content), on any query, on any `status`, `send`, `scheduled_at`, `scheduling`, `schedule_time` or test-recipient field, on a Mailchimp campaign of any type but `regular`, and on any request to another address. So Resend's send endpoint, Mailchimp's send, schedule and test actions, and Loops' preview (test) and campaign update endpoints all fail it.

There is no Slack or Discord target. Neither service has drafts: a message sent by a bot or an incoming webhook is live in the channel at once, and a scheduled message is scheduling, which this rule rules out. So [`outputs.chat`](outputs.md#slack-and-discord) writes copy for a person to paste, and no target sends it: the [`webhook`](#webhook) target leaves it out of its payload, the email targets read `email.md` only, and only the [`folder`](#folder) and [`zip`](#zip) targets copy it, with the rest of the bundle, to a place of your own. The same holds for the Product Hunt, Hacker News and Reddit [launch copy](outputs.md#launch-copy) (`outputs.launch`): there is no target for those sites.

## Files for the team stay private

Files under `internal/` (the [support memo](outputs.md#versions-for-each-audience)) are never handed to a target, so no target can send them: each one gets a copy of the bundle without that folder, and a `release.json` that no longer names it. The `folder` and `zip` targets take it only with `include_internal: true`. A contract test runs every target in the repository against a bundle with a memo and fails if any is handed, sends or writes a word of it.

## Re-runs

After a publish, `published.json` in the bundle records what each target made:

```json
{
  "schemaVersion": 1,
  "targets": {
    "typefully": {
      "publishedAt": "2026-05-04T12:00:00.000Z",
      "links": [{ "label": "Typefully draft for x", "url": "https://typefully.com/?d=101" }],
      "ids": { "x": "101", "bluesky": "102" }
    }
  }
}
```

On the next run each target is handed its own `ids` as its `existing` setting, so a scheduler updates the drafts it made and creates none. An `existing` you set in the config wins over the file, channel by channel.

**A failure part-way.** When a scheduler fails after saving some drafts (the draft for one channel saved, the next one refused), the ids of the drafts it had made are recorded all the same, added to the ones from earlier runs. The run exits 6 and its output names the drafts that were made; the next run updates those and creates only what is missing. The same holds in the studio. Three limits:

- **Postiz** saves every channel in one request, so there is no "part-way" inside it: a failed request records only the drafts an earlier run made. If Postiz saved some drafts before answering with an error, the next run makes those again.
- **Publer** answers a create with a job, not an id; a draft whose id could not be read back is not recorded, as before.
- A run that is killed between a draft being saved and the target returning records nothing for that target. Check the scheduler before running again, or name the draft under `existing`.

The ids are only known where `published.json` is. `justshipped publish` reads and writes it in the bundle folder on disk, so keep that folder between runs. When a target fails during `justshipped ship`, the bundle is committed to the bundle branch with `published.json` in it (the branch is created if there was none), and the next `ship` run starts from there. After a ship that succeeded the branch is deleted and the file goes with the checkout: shipping the same version again by hand (`workflow_dispatch`) creates new scheduler drafts, unless `existing` in the config names the old ones or [`outputs.keep.mode: branch`](release-flow.md#keeping-bundles) is on, which keeps `published.json` with the bundle and hands it back to the next ship.

The other targets are idempotent by their nature: a Release body is replaced between its markers, the zip asset is replaced, a pull request is updated, and a folder or zip is overwritten. A webhook is sent again on every run, with the same `Idempotency-Key` for one app and version: [the receiver must drop the repeats](#webhook).

## Secrets

A setting ending in `_env` is the **name** of an environment variable. The value is read at run time and is never written to the bundle, the log or `published.json`.

## Public image addresses

Some services take an image only as a public address and never as an upload. The bundle is hosted nowhere by default, so without help their drafts carry no image and a person uploads each PNG by hand. [`outputs.images.public`](config.md#outputs) says where the release's images get an address of their own:

| Value | Where the images go | The address a target links |
| --- | --- | --- |
| `none` (default) | Nowhere. As before, only a target's own `image_base_url` (or `main_image`, `cover_image`) gives it an address | |
| `release` | The forge Release target (`github-release`, `gitlab-release`, `gitea-release`) uploads them as assets of the Release it writes | The asset's own download address, as the forge answers it |
| `site` | [`justshipped site`](site.md) copies them into the changelog site | [`outputs.site.url`](site.md#settings) plus `releases/<version>/<the image's bundle path>` |

Nothing here uses a service run by the project: the images go to your own Release or your own site.

The targets that take an image only by address, and the setting on each that wins over `outputs.images.public`:

| Target | Image | Its own setting |
| --- | --- | --- |
| [`buffer`](#schedulers) | each social post's images | `image_base_url` |
| [`resend`](#resend), [`mailchimp`](#mailchimp) | the newsletter's header image | `image_base_url` |
| [`webhook`](#webhook) with `images: url` | every image's `url` in the payload | `image_base_url` |
| [`devto`](#devto) | the cover image: the blog post's share image | `main_image` |
| [`hashnode`](#hashnode) | the cover image: the blog post's share image | `cover_image` |

The schedulers that upload (`mixpost`, `postiz`, `publer`, `typefully`), `ghost` and `wordpress` are not affected, and `loops` still takes only images it hosts.

- **An explicit address always wins.** A target with its own `image_base_url` (or `main_image`, `cover_image`) uses it, whatever the setting says.
- **Which images.** The social posts' images, the blog post's share image and the newsletter's header, in every language: the pictures a piece of the bundle names. A screenshot or a backdrop no piece names is not given an address, and never a file under `internal/`. Paths and asset names come from the bundle's own file list, never from collected or written text. An asset is named after its bundle path, kept to letters, digits, `.`, `_` and `-` (`images/social-x.png` becomes `images-social-x.png`).
- **`release`: order matters, and is said.** `ship` writes the Release first, so the targets after it have the addresses. `publish` runs targets in the config's order: list the Release target before the targets that need the addresses. A target that runs before it is told so in a warning that names the fix (and `--plan` shows it before anything is sent); its draft is made without the image, never with a link that will not load. The addresses are kept in `published.json` under the Release target's entry (`images`), so a later `publish --to buffer` finds them.
- **`release`: a draft Release has no public address.** Its assets answer only to a login, and on GitHub their address changes when the draft is published. The images are still uploaded, the run says the Release is a draft, and later targets make their drafts without images. Publish the Release, then run `justshipped publish` again: the assets are replaced, not doubled, and the drafts are updated with their images.
- **`release`: the repository must be public.** The Release target reads the repository once (GitHub: `private`; Gitea: `private` and `internal`, a repository whose owner is private; GitLab: `visibility` and the package registry's access level). A repository that is not public, or that could not be read, hands on no address, and the run says which. Use `site` or `image_base_url` then. An instance that asks every visitor to sign in whatever the repository's visibility (Gitea's `REQUIRE_SIGNIN_VIEW`, GitHub Enterprise Server's private mode) is not detected: use `site` or `image_base_url` there too.
- **`site`: the address may not answer yet.** The site is built and deployed after the drafts are made, so an image in a draft loads only once `justshipped site` has run with this release and the result is deployed. The run says so once, and the [launch checklist](#the-launch-checklist) says it on each such draft's line. The address is never fetched to check. A release kept on the [keep branch](release-flow.md#keeping-bundles) has no rendered images there, so build the site where the bundle's images are (or with `--from-releases`, whose zips hold them, in a repository that keeps no branch: a bundle restored from the keep branch wins over the zip of the same version).
- **Addresses are checked before they are handed on.** Only an `https` address with no login, query or fragment is used or recorded: a signed link, which carries a token, is dropped with a warning.
- A roundup's images get no address from this setting: set `image_base_url` on the target.
- An [`exec`](#exec-a-target-in-any-language) target or a plugin from npm is not handed the addresses yet.
- [`doctor`](getting-started.md) warns (`images`) and [`check`](release-flow.md#is-it-ready) reports `images-no-public-address` when a configured target takes images by address only and nothing gives them one.

```yaml
outputs:
  images:
    public: release   # none (default), release or site
targets:
  - plugin: github-release
    repo: example/pebble
  - plugin: buffer      # after the Release target
    channels:
      x: 6650f1a2pebblex
```

Built against each forge's published API documentation and recorded responses, like the targets themselves; no scheduler has been checked fetching these addresses from a live forge. On GitLab an image is a file of the project's generic package registry, linked from the release as an `image` link. GitLab's documentation says anyone can pull a package of a public project; it does not say which media type the file is served with, and whether a given service accepts the registry's download address as an image has not been tried. A re-run writes the file to the same address; where the group allows duplicate generic packages (GitLab's default), GitLab keeps the earlier upload in the package beside the new one, as it does for the bundle zip, and the release still has one link per image.

## Forge releases

These write the Release body between `<!-- justshipped:start -->` and `<!-- justshipped:end -->` and attach the bundle zip. They update a release that already exists. None publishes a release or creates a tag, and none creates a release unless you turn on `create_draft_release`, which makes a draft and nothing more.

**When the tag has no release** the target stops and says so, with the command that makes one:

```
No release for tag "v1.2.0" in example/pebble. Create it with: gh release create v1.2.0 --draft (or set create_draft_release: true on this target).
```

Gitea and Forgejo name `tea release create --tag v1.2.0 --draft`, and GitLab `glab release create v1.2.0`. A tag with characters a shell could read as more than a name is shown as `<tag>`. A draft release you made for the tag is found and written to (GitHub and Gitea do not answer for a draft by its tag, so the target looks through the release list for it), and it stays a draft.

**`create_draft_release: true`** (GitHub and Gitea/Forgejo; off by default) makes the missing release, as a **draft**:

- It sends one `POST .../releases` with `tag_name`, `name` and `draft: true`, then writes the body and attaches the zip as usual. The link is recorded as "Draft Release" and listed on the [launch checklist](#the-launch-checklist): publishing it is yours to do.
- It never publishes a release, never sends `draft: false`, never changes whether a release is a draft, and never creates or moves a tag or a ref. On GitHub, a draft for a tag that does not exist yet creates that tag only when a person publishes the draft. A contract test holds both targets to this.
- A re-run finds the draft it made (its id is in `published.json`, else in the release list) and updates it; it never makes a second one. `--plan` says "create a draft Release (new)" and creates nothing.
- GitLab has no draft releases, and creating a release there creates the tag when it is missing, so `gitlab-release` has no such setting.

**`merge_layout`** says how `mode: merge` lays out a body that already holds a release tool's notes (release-please, semantic-release, GitHub's generated notes: the developer notes). Without a setting a reader gets the same release twice, once as commit-style bullets and once in prose. All three forges render `<details>`, so every value works on each:

| Value | Body |
| --- | --- |
| `append` (default) | The developer notes, then ours. The layout before this setting |
| `collapse` | The developer notes folded into a closed `<details>` block titled by `developer_notes_title` (default "Developer changelog"), then ours |
| `public_first` | Ours, then the developer notes |

```yaml
targets:
  - plugin: github-release
    repo: example/pebble
    merge_layout: collapse
    developer_notes_title: Commits   # optional
```

- **Re-runs.** Only the block between the `justshipped` markers is ours. `collapse` writes its wrapper between `<!-- justshipped:developer:start -->` and `<!-- justshipped:developer:end -->`, and a re-run takes the notes back out of it, so the notes are never wrapped twice and switching to another layout lays them out again. `append` still replaces our block where it stands, so going back to `append` from `public_first` leaves ours first.
- **The developer notes are data.** They are never read for meaning. In `collapse` the few things that could end the block early or swallow its end are made inert: a `<details>`, `</details>`, `<pre>`, `<script>`, `<style>` or `<textarea>` tag has its `<` written as `&lt;` (it looks the same), an unclosed `<!--`, `<?` or `<![CDATA[` is escaped the same way, and a code fence left open at the end is closed. `collapse` and `public_first` drop any `justshipped` marker text from the notes, so it cannot move our block on the next run. `replace` mode ignores the layout.

**Credits.** The Release body thanks the authors of the release's changes (`outputs.credits.release_body`, on by default). When everyone it would thank is a known owner or maintainer of the repository, the line is left out: a one-person project is not thanked for its own release. [`outputs.credits.maintainers_only: always`](config.md#outputs) keeps it (each Release target's `credits_maintainers_only` setting; `ship` and `publish` pass the config's value to `github-release`; set it on a Gitea or GitLab entry itself). Only `github` changes say who is a maintainer, from the `author_association` of each pull request the source already reads (owner, organization member or collaborator); an author whose role is unknown, such as a commit's or a change from a Gitea or GitLab source, is thanked as before. Outside contributors are always thanked.

**Replacing an asset.** A re-run replaces the zip and each image asset of the same name without taking down an address an earlier run handed on:

- **GitHub** refuses a second asset of a name. With an earlier asset there, the new one is uploaded as `justshipped-upload-<name>` first; only after that upload succeeds is the earlier asset deleted and the new one renamed. A failed upload (for example HTTP 413) leaves the earlier asset and its address as they were. If the rename fails, the run says so, naming the temporary asset: the earlier asset is gone and its address answers 404 until the next run, which removes the temporary asset and uploads the file again. An asset with no earlier one of its name is uploaded under its name directly.
- **Gitea and Forgejo** accept a second attachment of a name, so the new one is uploaded first and the earlier one deleted after. The address handed on is by tag and name, which answers throughout.
- **GitLab** writes the same generic package file and updates the release link in place; a failed upload writes nothing, and the earlier file keeps answering.

### `github-release`

| Setting | Default | What |
| --- | --- | --- |
| `repo` | `GITHUB_REPOSITORY`, else the `origin` remote | `owner/name` |
| `token_env` | `GITHUB_TOKEN` | Env var holding a token that can write releases |
| `api_url` | `https://api.github.com` (`GITHUB_API_URL` in a workflow) | API root; an Enterprise server uses `https://<host>/api/v3`. `https` only, with no credentials, `?` or `#` |
| `tag` | `v<version>` | The release's tag. `ship` passes the real one |
| `attach_zip` | `true` | Attach the bundle zip as a release asset |
| `mode` | `merge` | `merge` keeps a release tool's notes; `replace` writes only ours |
| `merge_layout` | `append` | How `merge` lays out the body: `append`, `collapse` or `public_first` (see above) |
| `developer_notes_title` | `Developer changelog` | The title of the `collapse` layout's folded block |
| `credits_maintainers_only` | [`outputs.credits.maintainers_only`](config.md#outputs) (`skip`) | `skip` leaves the credits line out when everyone it would thank is a known maintainer; `always` keeps it |
| `create_draft_release` | `false` | When the tag has no release, create a **draft** one (see above). Never a published release, never a tag |
| `image_assets` | `false`; `true` with [`outputs.images.public: release`](#public-image-addresses) | Upload the release's social, blog and newsletter images as assets, each under its own type, and hand their addresses to the targets after this one. A re-run uploads the new asset under a temporary name, then deletes the earlier one and renames the new one (see above) |

```yaml
targets:
  - plugin: github-release
    repo: example/pebble
    create_draft_release: true   # optional: make a draft Release when the tag has none
```

### `gitlab-release`

| Setting | Default | What |
| --- | --- | --- |
| `project` | (required) | Project path with its groups (`example/pebble`), or the numeric id |
| `host` | `https://gitlab.com` | Where GitLab is served |
| `token_env` | `GITLAB_TOKEN` | Env var holding a token that can write releases and packages |
| `tag`, `attach_zip`, `mode`, `merge_layout`, `developer_notes_title`, `credits_maintainers_only` | as above | The zip is stored as a generic package and linked from the release |
| `image_assets` | `false`; `true` with [`outputs.images.public: release`](#public-image-addresses) | Store each image as a file of the same generic package and link it from the release as an `image` link. A re-run writes the same file and updates the link in place. GitLab has no draft releases, so only the project's visibility and its package registry's access level decide whether the addresses are handed on |

```yaml
targets:
  - plugin: gitlab-release
    project: example/pebble
```

### `gitea-release`

For Gitea and Forgejo.

| Setting | Default | What |
| --- | --- | --- |
| `repo` | (required) | `owner/name` |
| `host` | (required) | The instance, such as `https://codeberg.org` |
| `token_env` | `GITEA_TOKEN` | Env var holding a token that can write releases |
| `tag`, `attach_zip`, `mode`, `merge_layout`, `developer_notes_title`, `credits_maintainers_only`, `create_draft_release` | as above | |
| `image_assets` | `false`; `true` with [`outputs.images.public: release`](#public-image-addresses) | Upload the images as attachments of the release. A re-run uploads the new attachment, then deletes the earlier one of the same name |

```yaml
targets:
  - plugin: gitea-release
    repo: example/pebble
    host: https://codeberg.org
```

## `pull-request`

Commits the bundle to a branch through the host's API and opens a **draft** pull request with the changelog. A re-run updates the same branch and description.

The description has the changelog and a table of the changes a public page may list. Security, embargoed and excluded changes, and changes for the team or for developers, are left out and only counted ("3 other changes are not listed here"), because the pull request may have more readers than the repository being released. Without `copy`, the whole bundle is committed, and its `release.json` records every change; set `copy` when the target repository is more public than the source.

A re-run only reuses what the target made itself:

- **The branch.** After each run the target records the commit it left the branch at as `head` in `published.json`. A re-run reuses the branch only when it still points at that commit. When the branch already exists and there is no recorded `head` (the branch was there before the first run, or `published.json` was not kept), or someone has pushed to it since, the target warns, leaves the branch alone, and neither opens nor updates a pull request. It never rebuilds or force-pushes a branch. Delete the branch, or set another `branch`, and run again. Commits still end with a `Justshipped-Target: pull-request` trailer, but only for people reading the branch: the target does not trust it, nor who wrote a commit. A branch made by a version of the target that did not record its head is left alone once; delete it.
- **The pull request.** An open pull or merge request from the branch is updated only when it is a draft, was opened by the token's account, and its head is the target's commit. Otherwise the target warns, commits nothing to the branch, and neither updates it nor opens another, so a pull request someone marked ready for review keeps the diff they reviewed. One whose head repository the host does not name counts as someone else's. With a GitHub Actions `GITHUB_TOKEN`, the draft and head are checked before the commit and the account is taken from the commit the run just made, so a re-run with nothing new to commit leaves the description as it is and warns.

The link is labelled "Draft pull request" only when the host reports a draft.

The default `branch` is also the name of the bundle branch that `justshipped preview` writes and `justshipped ship` deletes. When the pull request goes to the repository that is being released, set a `branch` of its own, such as `release-notes/{version}`; `ship` refuses the clash.

| Setting | Default | What |
| --- | --- | --- |
| `host` | (required) | `github`, `gitlab` or `gitea` |
| `repo` | (required) | `owner/name`; on GitLab the full project path |
| `api_url` | the public GitHub or GitLab API | API root. A Gitea server must set it |
| `token_env` | `GITHUB_TOKEN`, `GITLAB_TOKEN` or `GITEA_TOKEN` | Env var holding a token |
| `base` | the default branch | Branch the pull request targets |
| `branch` | `justshipped/{version}` | Branch the files are committed to |
| `copy` | | Bundle file to repository path, `{version}` allowed. Without it the whole bundle is committed |
| `bundle_dir` | `releases/{version}` | Repository folder for the whole bundle when `copy` is not set |
| `title` | `docs: release notes for <app> <version>` | The commit message, and the pull request title when the run opens the pull request (a re-run updates the description only), one line |
| `body` | the changelog and the table | The pull request description |
| `existing` | from `published.json` | `branch`, `head`: the branch and the commit an earlier run left it at; `pull_request`: its number |

```yaml
targets:
  - plugin: pull-request
    host: github
    repo: example/pebble-site
    copy:
      changelog.md: content/changelog/{version}.md
```

When [`outputs.docs.target`](outputs.md#docs-updates) names a `pull-request` target, that target opens the docs pull request instead: it commits only the edited docs pages, at their own paths, to `justshipped/docs/{version}` unless its entry sets `branch`, with a description listing each page and the items its edit came from. Its `copy`, `title`, `body` and `docs_bases` are set by the docs updates and cannot be changed in its entry. It reads each page from the base branch first and leaves out one that changed there since its edit was made, and on a re-run it leaves an existing docs branch alone when the run would send fewer pages than the branch carries (see [Docs updates](outputs.md#docs-updates)). Use another `pull-request` entry for the release notes.

## `webhook`

One signed `POST` per run. Settings, headers and body are in [`webhook.md`](webhook.md). With `images: url`, each image's address is `image_base_url` plus its path, else the one [`outputs.images.public`](#public-image-addresses) gives it.

**The receiver must drop repeats.** Every run of `publish` or `ship` posts again, with the same body and the same `Idempotency-Key` header (`justshipped-<app>-<version>`) for one app and version; the tool keeps no record that would stop a second delivery. A receiver that acts on a delivery (posts to a channel, starts a build) must remember the keys it has handled and ignore, or replace, a delivery whose key it has seen.

```yaml
targets:
  - plugin: webhook
    url_env: PEBBLE_HOOK_URL
    secret_env: PEBBLE_HOOK_SECRET
```

## `folder`

Copies the bundle's files into a folder. Files already there are overwritten; files the bundle does not have are left alone.

A symlink at a destination file or folder name is refused before anything is copied, whether or not what it points at exists, and each file is written without following a link at its name.

| Setting | What |
| --- | --- |
| `path` | Destination folder, relative to the working directory or absolute. It may not be inside the bundle |
| `include_internal` | Also copy `internal/` (the support memo). Off by default; leave it off for a folder anyone outside the team can open |

## `zip`

Writes the whole bundle as `<app>-<version>-bundle.zip`, replacing a file of that name.

A symlink at the zip's name or at a folder on the way to it is refused, whether or not what it points at exists, and the zip is written without following a link at its name.

| Setting | What |
| --- | --- |
| `path` | Folder the zip is written to. It may not be inside the bundle |
| `include_internal` | Also put `internal/` (the support memo) in the zip. Off by default |

```yaml
targets:
  - plugin: folder
    path: ../pebble-site/releases/latest
  - plugin: zip
    path: dist
```

## `changelog-file`

Keeps a rolling changelog page in a docs site, such as one built with a static docs generator: each release's entry goes into one Markdown or MDX file. It writes the file in the working tree, for the job's next step to commit, or with `pull_request` sends it as a draft pull request. Roundups are not written (a roundup is refused, like the other release-only targets).

Each entry sits between two markers named after the version (`<!-- justshipped:changelog:1.4.0:start -->` and `:end -->`; in MDX, `{/* ... */}` comments). A re-run for the same version replaces that entry where it is and never adds a second one, whatever `position` says. A version with characters other than letters, digits, `.`, `_`, `+`, `@` and a single `-` has them written as `%` and hex in its marker (`1.4.0--beta` is `1.4.0-%2Dbeta`), so two versions never share a marker. A file with the start marker but no end marker, or with another entry's marker inside the entry, is refused and left alone. The file is written to a new file beside it that then replaces it, so a failed write leaves the old one whole, and a publish that finds the file changed since it read it fails rather than drop the other change. Text outside the entries (front matter, an introduction, a footer) is kept, and so are the file's `\r\n` line endings.

**With `format: mdx`, nothing in a release note runs.** The entry is collected text. In MDX `{`, `}` and `<` would start an expression or a component, and `import` or `export` at the start of a line would start an ES module, so all four are written as character references (`&#123;`, `&#125;`, `&lt;`, `&#105;mport`), which MDX shows as the characters. A closed fenced code block whose fence starts the line is kept as written, since MDX reads it as text; inline code is escaped too, so it shows the references. A fence that is not closed has its first character written as a reference (`&#96;`), so it cannot turn the rest of the file into code. When a fence could open anywhere else (indented, in a list item or in a quote), no code block is kept: every fence is broken that way and every line escaped. With `format: md` the entry is written as the bundle has it. In both, marker text in the changelog is broken up so it cannot end the entry early.

**The path stays in the repository.** Without `pull_request`, `path` is relative to the working directory and is refused, before anything is written, when it resolves outside the repository (the nearest folder at or above the working directory that holds `.git`), also through a symlink; when a symlink on the way points at nothing; when the file itself is a symlink; and when it is inside the bundle. The file is written without following a link at its name.

**As a pull request.** `pull_request` takes the [`pull-request`](#pull-request) target's `host`, `repo`, `api_url`, `token_env` and `base`, plus `branch`, `title` and `body`. The file is read from the base branch, the entry merged in, and the result committed to `branch` with every check the `pull-request` target makes: an existing branch is reused only at the commit this target recorded, only a draft the token's account opened is updated, and nothing but a draft is opened. `path` is then a path in that repository (no `..`, not absolute), which may be another repository than the one being released, and nothing is written to the working tree. A setting on this target was chosen over pairing it with a `pull-request` target, because that target commits bundle files only and this file is not in the bundle.

| Setting | Default | What |
| --- | --- | --- |
| `path` | (required) | The changelog file |
| `format` | `md` | `md` or `mdx` (escapes the entry, above) |
| `position` | `top` | Where a version's first entry goes: `top` (before the other entries) or `bottom` (after them). A file with no entry gets it after its text |
| `heading` | `## {version} ({date})` | The entry's heading, one line. `{version}`, `{date}` (the release's, `YYYY-MM-DD`) and `{app}` are filled in |
| `front_matter` | | Keys and values (text, number or true/false) written as YAML front matter only when the file is created; never added to a file that is already there. Text values take the same placeholders as `heading` |
| `title` | | A line written under the front matter only when the file is created, such as `# Changelog` |
| `language` | the bundle's first | Which language's changelog to write |
| `pull_request` | | Send the file as a draft pull request instead (above). `branch` defaults to `justshipped/changelog/{version}`, `title` to `docs: changelog entry for <app> <version>`, `body` to the changelog and the classification table |
| `existing` | from `published.json` | With `pull_request`: the branch, head and pull request an earlier run made |

```yaml
targets:
  # Pebble's docs site, in the same repository: the job commits the file.
  - plugin: changelog-file
    path: docs/changelog.mdx
    format: mdx
    heading: "## Pebble {version} ({date})"
    front_matter:
      title: Changelog
      description: What is new in Pebble, https://pebble.example.com
      sidebar_position: 2
  # Or the docs site in another repository, as a draft pull request.
  - plugin: changelog-file
    id: site-changelog
    path: src/content/changelog.md
    pull_request:
      host: github
      repo: example/pebble-site
```

## `fastlane`

Writes the bundle's App Store and Google Play "What's New" text into the folders [fastlane](https://docs.fastlane.tools/) reads, one file per language under each store's own locale code, so a team that ships with fastlane picks it up in its own lane. Nothing is uploaded or submitted: the team's lane does that, so the drafts-only rule holds. Only the release notes file is written; nothing else in the metadata folder is touched, and fastlane's `default.txt` is not written.

| Store | File | fastlane |
| --- | --- | --- |
| App Store | `<path>/<locale>/release_notes.txt` | `deliver` reads `release_notes.txt` from `<metadata_path>/<language>/`, with `metadata_path` defaulting to `./fastlane/metadata` ([deliver](https://docs.fastlane.tools/actions/deliver/)) |
| Google Play | `<path>/<android_dir>/<locale>/changelogs/<version code>.txt` | `supply` reads `<locale>/changelogs/<versionCode>.txt`, the file name exactly the version code, from its metadata folder, `fastlane/metadata/android` in its example layout ([supply](https://docs.fastlane.tools/actions/supply/)) |

**Limits.** Every text is checked before anything is written, counted as a person sees characters. The App Store allows 4000 characters of "What's New" ([Apple](https://developer.apple.com/help/app-store-connect/reference/platform-version-information)); Google Play allows 500 Unicode characters of release notes per language ([Google](https://support.google.com/googleplay/android-developer/answer/9859348)). A text over its store's limit fails the target with the language, the locale, the count and the limit, for example `play: the de text (de-DE) is 612 characters; Google Play allows 500`, and no file is written for any language. These limits were checked against the pages above on 2026-12-15.

**Locale codes.** For each language the target takes, in order: `locales.<language>.<store>` from its settings, the locale the bundle records for it ([`outputs.store.locales`](outputs.md#languages)), then a built-in default. The default is the language tag itself when the store lists it, else a fixed choice for the language (`en` → `en-US`, `es` → `es-ES`, `fr` → `fr-FR`, `pt` → `pt-BR`, `zh-Hans` → `zh-Hans` on the App Store and `zh-CN` on Play, `zh-Hant` → `zh-Hant` and `zh-TW`, `he` → `he` and `iw-IL`, `nb` → `no` and `no-NO`), else the store's only code for the language (`de` → `de-DE`, `ja` → `ja` on the App Store and `ja-JP` on Play). The App Store codes are fastlane deliver's "Available language codes" ([deliver](https://docs.fastlane.tools/actions/deliver/)); the Play codes are Google's list ([Google](https://support.google.com/googleplay/android-developer/answer/9844778)). A language with no code is skipped with a warning naming the setting to add. A code the store does not list fails the target; a code is matched without case and written in the store's spelling (`de-de` → `de-DE`), and two languages that land on one code fail the target.

**The version code.** Play's file is named after the version code, from `version_code`, or from the env var `version_code_env` names (for a code only the build knows; its value is never printed, and one that is not a whole number fails the target naming the variable). Without one, no Play file is written; the App Store files still are, and the plan, a warning and the outcome's `play` id say why. With `pull_request` and nothing left to write, no pull request is opened. With [`review.require_approval`](config.md#review), the target waits only for the text of the stores its `stores` setting names. There is no command-line flag: set the env var for a one-off.

**Paths** are confined like `changelog-file`'s: in the repository, through no symlink out of it, never in the bundle, and each file written without following a link at its name. Every file's path is checked before the first is written.

| Setting | Default | What |
| --- | --- | --- |
| `path` | `fastlane/metadata` | fastlane's metadata folder |
| `android_dir` | `android` | The folder under `path` that holds supply's metadata. Relative, no `..` |
| `stores` | `[app_store, play]` | Which stores' text to write |
| `locales` | | A bundle language → `app_store` and `play` locale codes; wins over the bundle's and the defaults |
| `version_code` | | The Play version code (a whole number from 1 to 2100000000) |
| `version_code_env` | | Name of the env var holding the version code. Not with `version_code` |
| `pull_request` | | Send the files as one commit in a draft pull request instead, as for [`changelog-file`](#changelog-file). `branch` defaults to `justshipped/fastlane/{version}` |
| `existing` | from `published.json` | With `pull_request`: the branch, head and pull request an earlier run made |

```yaml
targets:
  - plugin: fastlane
    version_code_env: PEBBLE_VERSION_CODE
    locales:
      pt: { app_store: pt-PT, play: pt-PT }
```

## `app-store`

Puts the bundle's App Store text (`store/app-store.txt`) into App Store Connect as the "What's New" text of the version you are preparing. A person submits the version for review in App Store Connect; this target never does.

It finds the app's version whose version string is the bundle's version (or its `version_map` entry) on `platform`. Only a version that has not been submitted is edited: `PREPARE_FOR_SUBMISSION`, `DEVELOPER_REJECTED`, `REJECTED`, `METADATA_REJECTED` or `INVALID_BINARY`. It reads that version's localizations and sets `whatsNew` on the one for each language's locale, and on nothing else. Every localization is found before any is written, so a missing one writes nothing. When the text there already matches, nothing is written, so a re-run changes nothing.

It never creates a version, submits for review, releases, or changes any other field (description, keywords, builds, pricing, screenshots). When there is no such version, or it is waiting for or in review, `--plan` says so and `publish` stops with that message: create the version in App Store Connect first. The very first version of an app has no What's New, and App Store Connect refuses it.

| Setting | Default | What |
| --- | --- | --- |
| `app_id` | (required) | The app's Apple ID, the number in its App Store Connect address |
| `platform` | `IOS` | `IOS`, `MAC_OS`, `TV_OS` or `VISION_OS` |
| `locale` | | The App Store localization the first language's text is written to. Unset: the locale `outputs.store.locales` maps that language to, else `en-US` |
| `version_map` | | Bundle version to App Store version string, when the two differ |
| `key_id_env` | `ASC_KEY_ID` | Env var holding the API key's id |
| `issuer_id_env` | `ASC_ISSUER_ID` | Env var holding the team's issuer id |
| `private_key_env` | `ASC_PRIVATE_KEY` | Env var holding the contents of the key's `.p8` file. Line breaks written as `\n` are read as line breaks |

Make a team API key in App Store Connect (Users and Access, Integrations) with the App Manager role. Each run signs a short-lived token (ES256, 10 minutes) with it; the key and the token are never logged, written, or put in an error. Requests go only to `https://api.appstoreconnect.apple.com`.

The first language's text (`store/app-store.txt`) goes to `locale`. In a bundle written in [more than one language](outputs.md#languages), each other language's text (`fr/store/app-store.txt`) goes to the App Store locale [`outputs.store.locales`](config.md#outputs) maps it to (`fr: { app_store: fr-FR }`); a language with none is skipped with a note, and two languages set to the same locale stop the run before any request. The App Store takes at most 4000 characters per locale, the limit the store output is written within.

This target was built against Apple's published API reference and recorded responses. It has not yet been run against the live App Store Connect API. **Experimental**: see [what that means](live-smoke.md).

```yaml
targets:
  - plugin: app-store
    app_id: "1234567890"
    locale: en-US
```

## `play`

Puts the bundle's Google Play text (`store/play.txt`) into Google Play Console as the release notes of a **draft** release on a track. A person rolls the release out in Play Console; this target never does.

Each run opens an edit, reads the track, and picks the draft release: the one whose version codes include `version_code`, or, with no `version_code`, the draft with the highest version code. It sets that release's notes for each language's Play language and sends the track back exactly as it was read otherwise: every other field, release and language is kept, and the target checks that before it sends. Then it commits the edit with `changesNotSentForReview=true`, so nothing is sent for review. When the notes there already match, nothing is written and the edit is deleted, so a re-run changes nothing.

It never creates a release, changes a status, a rollout fraction (`userFraction`) or version codes, or touches a release that is `inProgress`, `halted` or `completed`, another track, the store listing, or a build. When the track has no draft release, or `version_code` names a release that is not a draft, `--plan` says so and `publish` stops with that message: create the draft release in Play Console first. The edit is deleted whenever the run stops or fails, so none is left open. `--plan` opens an edit only to read the track, and deletes it.

| Setting | Default | What |
| --- | --- | --- |
| `package_name` | (required) | The app's package name, such as `com.example.pebble` |
| `track` | `production` | The track: `production`, `beta`, `alpha`, `internal`, or a custom track's name |
| `language` | | The Play language the first language's notes are written to. Unset: the locale `outputs.store.locales` maps that language to, else `en-US` |
| `version_code` | | The version code of the draft release to edit. Unset: the newest draft on the track |
| `service_account_env` | `PLAY_SERVICE_ACCOUNT_JSON` | Env var holding the contents of a service account's JSON key file |

Make a service account in Google Cloud, create a JSON key for it, and invite its email in Play Console (Users and permissions) with permission to manage releases for the app. Each run signs a short-lived assertion (RS256, 10 minutes) with the key and trades it at Google's OAuth endpoint for an access token scoped to the Android Publisher API. The key file, the assertion and the token are never logged, written, or put in an error. Requests go only to `https://oauth2.googleapis.com/token` and `https://androidpublisher.googleapis.com`, with redirects refused; the key file's own `token_uri` is not used.

The first language's text (`store/play.txt`) goes to `language`. In a bundle written in [more than one language](outputs.md#languages), each other language's text (`fr/store/play.txt`) goes to the Play language [`outputs.store.locales`](config.md#outputs) maps it to (`fr: { play: fr-FR }`), all in the one track write; a language with none is skipped with a note, and two languages set to the same Play language stop the run before any request. Play takes at most 500 characters per language, the limit the store output is written within.

This target was built against Google's published Android Publisher API reference and recorded responses. It has not yet been run against the live Google Play Developer API. **Experimental**: see [what that means](live-smoke.md).

```yaml
targets:
  - plugin: play
    package_name: com.example.pebble
    track: production
    language: en-US
```

## `ghost`

Saves the bundle's blog post (`post.md`) as a **draft** post in Ghost. A person publishes it, and chooses whether to email it to members, in Ghost; this target never does.

The post's leading `#` heading becomes the post's title (else the bundle's title for the post, else the app and version) and the rest is sent as HTML. Raw HTML in the Markdown is dropped, links keep only `http`, `https` and `mailto` addresses, and an image keeps only an `https` address; any other is shown as its alt text. Only the first language's post is sent.

On a re-run it updates the draft it made (its id is in `published.json`, or set `existing: { post: <id> }`). When that post is no longer a draft, because someone published, scheduled or sent it, it is left as it is with a warning, and nothing is written. When the post is gone, a new draft is made.

| Setting | Default | What |
| --- | --- | --- |
| `url` | (required) | The site's address, or its admin address where that differs, such as `https://pebble.example.com`. A site in a subfolder includes it (`https://pebble.example.com/blog`); leave off `/ghost`. `https` only, or `http` for `localhost` |
| `admin_key_env` | `GHOST_ADMIN_API_KEY` | Env var holding the Admin API key (`<id>:<secret>`) |
| `tags` | | Tag names the draft gets. Ghost makes a tag it does not have. Unset: tags are left as they are |
| `upload_image` | `false` | Upload the blog post's share image and set it as the draft's feature image. Each run uploads it again |
| `existing` | from `published.json` | `post`: the id of the draft an earlier run made |

Make a custom integration in Ghost Admin (Settings, Integrations) and copy its Admin API key. Each request carries a short-lived token (HS256, 5 minutes) signed with it; the key and the token are never logged, written, or put in an error. Requests go only to `url`, with redirects refused.

This target was built against Ghost's published Admin API documentation and recorded responses. It has not yet been run against a live Ghost site. **Experimental**: see [what that means](live-smoke.md).

```yaml
targets:
  - plugin: ghost
    url: https://pebble.example.com
    tags: [Release notes]
```

## `wordpress`

Saves the bundle's blog post (`post.md`) as a **draft** post in WordPress through its REST API. A person publishes it in WordPress; this target never publishes, schedules, or submits a post for review.

The post's leading `#` heading becomes the title (else the bundle's title for the post, else the app and version), with any `<` or `>` left out, as themes print titles as HTML. The rest is sent as HTML, made the same way as for [`ghost`](#ghost): raw HTML dropped, links only `http`, `https` and `mailto`, images only `https`. Square brackets in the title and the post are sent as character references (`&#91;` and `&#93;`), so text shaped like a shortcode shows as written and never runs. Only the first language's post is sent.

On a re-run it updates the draft it made (its id is in `published.json`, or set `existing: { post: <id> }`). When that post is no longer a draft, because someone published, scheduled, submitted it for review or made it private, it is left as it is with a warning, and nothing is written. When the post is gone or in the trash, a new draft is made.

With `upload_image`, the post is read again after the image upload, right before the write: if it was published or scheduled meanwhile it is left alone with a warning, and if it was edited meanwhile the run stops and writes nothing. WordPress's REST API has no conditional update, so a change made in the moment between that last read and the write is not caught, and the write would turn a just-published post back into a draft. Avoid publishing the post in WordPress while this target runs. When that last read stops the write, the image just uploaded is left in the media library, unused but public by its URL; the warning or error names its id and its media library link so a person can delete it. The target never deletes anything.

| Setting | Default | What |
| --- | --- | --- |
| `url` | (required) | The site's address, such as `https://pebble.example.com`. A site in a subfolder includes it (`https://pebble.example.com/blog`); leave off `/wp-json` and `/wp-admin`. `https` only, or `http` for `localhost` |
| `user_env` | `WORDPRESS_USER` | Env var holding the WordPress username |
| `app_password_env` | `WORDPRESS_APP_PASSWORD` | Env var holding that user's Application Password |
| `categories` | | Category ids the draft gets. Unset: categories are left as they are |
| `tags` | | Tag ids the draft gets. Unset: tags are left as they are |
| `upload_image` | `false` | Upload the blog post's share image to the media library and set it as the draft's featured image. Each run uploads it again. A media file is public by its URL once uploaded, even while the post is a draft |
| `existing` | from `published.json` | `post`: the id of the draft an earlier run made |

Make an Application Password in WordPress (Users, Profile, Application Passwords) for an Author, Editor or Administrator account. Every request carries it as HTTP Basic auth, which is why `url` must be `https`; the username and password are never logged, written, or put in an error. Requests go only to `url`, under `/wp-json/wp/v2`, with redirects refused. The site needs its REST API on and pretty permalinks (the `/wp-json/` address). WordPress.com OAuth, pages and XML-RPC are not supported.

This target was built against WordPress's published REST API documentation and recorded responses. It has not yet been run against a live WordPress site. **Experimental**: see [what that means](live-smoke.md).

```yaml
targets:
  - plugin: wordpress
    url: https://pebble.example.com
    categories: [3]
```

## `devto`

Saves the bundle's blog post (`post.md`) as an **unpublished** article on dev.to. A person publishes it on dev.to; this target never does.

The post's leading `#` heading becomes the article's title (else the bundle's title for the post, else the app and version) and the rest is sent as Markdown, which dev.to takes as it is. dev.to reads front matter at the start of an article's Markdown and lets it set fields such as `published`, so every front matter block at the start of the post is removed, and a post that would still start one has its first line rewritten so it shows the same but cannot. Every article is sent with `published: false`. Only the first language's post is sent.

On a re-run it updates the draft it made (its id is in `published.json`, or set `existing: { article: <id> }`). It finds that article in the account's own list of articles (`GET /api/articles/me/all`, since the single-article endpoint answers only for published ones). When the article is published, or set to publish later, it is left as it is with a warning, and nothing is written. When it is gone, a new draft is made.

dev.to has no image upload in its API, so the article gets a cover image only by address: `main_image` when set, else the blog post's share image when [`outputs.images.public`](#public-image-addresses) gives it an address, else none.

| Setting | Default | What |
| --- | --- | --- |
| `api_key_env` | `DEVTO_API_KEY` | Env var holding the dev.to API key |
| `tags` | | Up to four tags, letters and digits only. Unset: tags are left as they are |
| `canonical_url` | | The post's original address, when it is also on the app's own site. `https` only |
| `main_image` | | The `https` address of a cover image |
| `existing` | from `published.json` | `article`: the id of the draft an earlier run made |

Make an API key on dev.to under Settings, Extensions, "DEV Community API Keys". It is sent in the `api-key` header, only to `https://dev.to`, with redirects refused; it is never logged, written, or put in an error. Series and organizations are not supported.

This target was built against Forem's published API documentation and recorded responses. It has not yet been run against the live dev.to API. **Experimental**: see [what that means](live-smoke.md).

```yaml
targets:
  - plugin: devto
    tags: [release, changelog]
    canonical_url: https://pebble.example.com/blog/pebble-1-2-0
```

## `hashnode`

Saves the bundle's blog post (`post.md`) as a **draft** on a Hashnode publication through Hashnode's GraphQL API. A person publishes it on Hashnode; this target never publishes, schedules, or submits a draft for review.

The post's leading `#` heading becomes the draft's title (else the bundle's title for the post, else the app and version) and the rest is sent as Markdown, with every front matter block at its start removed, the same way as for [`devto`](#devto). Only the first language's post is sent. Every query is a fixed document with the values passed as variables: no text from the release is ever put into a query.

On a re-run it updates the draft it made (its id is in `published.json`, or set `existing: { draft: <id> }`), after reading it. When that draft is scheduled or submitted for review, it is left as it is with a warning, and nothing is written. When it is no longer a draft, the target asks for a post with the same id: when there is one, someone published it, so it is left as it is with a warning; when there is none, the draft is gone and a new one is made. Hashnode's documentation does not say whether a published draft's post keeps the draft's id; if it does not, a published draft is taken as gone and a second draft is made, and the published post is still never touched.

There is no image upload: the draft gets a cover image only by address: `cover_image` when set, else the blog post's share image when [`outputs.images.public`](#public-image-addresses) gives it an address, else none.

| Setting | Default | What |
| --- | --- | --- |
| `publication_id` | (required) | The id of the Hashnode publication (blog) the draft goes to, 24 hex digits |
| `token_env` | `HASHNODE_TOKEN` | Env var holding a Hashnode Personal Access Token |
| `tags` | | Up to 15 tag slugs (lowercase letters, digits and dashes). Hashnode makes a tag it does not have. Unset: tags are left as they are |
| `cover_image` | | The `https` address of a cover image |
| `existing` | from `published.json` | `draft`: the id of the draft an earlier run made |

Make a Personal Access Token on Hashnode under Account Settings, Developer. Hashnode's API needs the publication to be on Hashnode Pro; without it every request fails with `FORBIDDEN`. The token is sent in the `Authorization` header, only to `https://gql-beta.hashnode.com/` (the address Hashnode's API documentation now points to; the older `https://gql.hashnode.com` answers with a redirect), with redirects refused; it is never logged, written, or put in an error. An error names the operation and the HTTP status or GraphQL error code, never a message from Hashnode. Series, newsletters and co-authors are not supported.

This target was built against Hashnode's published GraphQL schema and recorded responses. It is untested against the live Hashnode API. **Experimental**: see [what that means](live-smoke.md).

```yaml
targets:
  - plugin: hashnode
    publication_id: "6740f0e1b2c3d4e5f6071829"
    tags: [release-notes]
```

## Email targets

[`resend`](#resend), [`mailchimp`](#mailchimp) and [`loops`](#loops) save the bundle's newsletter snippet (`email.md`, from the [email output](outputs.md)) as a **draft** in an email tool. A person reviews and sends it there; these targets never send, schedule or send a test of one. Only the first language's snippet is sent, and nothing under `internal/`.

The same rules hold for all three:

- The subject is the `subject` setting, else the snippet's leading `#` heading, else the bundle's title for it, else the app and version (`Pebble 1.2.0`).
- The body is the snippet's Markdown made into HTML the same way as for [`ghost`](#ghost): raw HTML dropped, links only `http`, `https` and `mailto`, images only `https`. A plain-text part is made from the same Markdown. Text that the tool would read as a personalization tag (`{{{contact.*}}}` in Resend, `*|TAG|*` in Mailchimp, `{contact.*}` in Loops) is written so that it shows the same but fills nothing.
- The header image is linked, never uploaded. Its address is `image_base_url` (the `https` address the app serves the bundle's files from) plus the image's bundle path when that is set, else the address [`outputs.images.public`](#public-image-addresses) gives it (a Release asset, or the changelog site). With neither, the draft has no header image and the run says so. Loops takes only images it hosts, so its drafts have no header image.
- On a re-run each one updates the draft it made (its id is in `published.json`, or set `existing`). When that draft has been sent, scheduled or is sending, it is left as it is with a warning, and nothing is written. When it is gone, a new draft is made.
- When Mailchimp or Loops creates a new campaign but its content cannot be written, the run fails, but the empty draft is kept and its id is recorded in `published.json`, so the next run fills in that same draft rather than making another. The error names the campaign and its link; delete it in the tool if it is not wanted. Nothing is ever deleted by the target.
- The key is read from the `*_env` variable and sent only to the service's own API address, with redirects refused. It is never logged, written, or put in an error; errors name the method, path and status only.
- An unsubscribe link and the sender's postal address are left to the email tool: add them there before sending if the account does not add them itself.

These targets were built against each service's published API documentation and recorded responses. They have not yet been run against the live services. **Experimental**: see [what that means](live-smoke.md).

**Drafts to the people who asked.** With [`outputs.requesters`](outputs.md#tell-the-people-who-asked) on and a target's `requesters` setting on, `publish` also saves one draft email per person who asked for a shipped change and whose ticket source gave an email (only Jira does, and only when its privacy settings let it), addressed to that person alone. The same rules hold: drafts only, never sent; a re-run updates each draft, leaves one a person has sent, and makes a new one when it is gone; their ids are kept in `published.json` under `requester:<key>`, a random key that names no one. Only these three first-party targets are handed a requester, and only on the computer that made the bundle: the notes never go on the bundle branch, so a `ship` from the branch makes none.

### `resend`

Creates a draft broadcast with `POST /broadcasts` and, on a re-run, reads it (`GET /broadcasts/{id}`) and updates it with `PATCH /broadcasts/{id}` while its status is `draft`. It never sends `send` or `scheduled_at`, and never calls `POST /broadcasts/{id}/send`.

| Setting | Default | What |
| --- | --- | --- |
| `api_key_env` | `RESEND_API_KEY` | Env var holding a Resend API key with full access |
| `segment_id` | (required) | The segment the broadcast goes to. Resend calls audiences segments now; `audience_id` is taken as the older name for it |
| `from` | (required) | The sender, on a domain verified in Resend: `news@pebble.example.com` or `Pebble <news@pebble.example.com>` |
| `subject` | from the snippet | The subject |
| `reply_to` | | Where replies go |
| `image_base_url` | | Where the app serves the bundle's files, for the header image. Wins over [`outputs.images.public`](#public-image-addresses) |
| `requesters` | `false` | Also save a draft to each person who asked (see above), in the inbox `inbox_id` |
| `inbox_id` | | The Resend inbox the drafts to the people who asked are saved in. Needed with `requesters` |
| `existing` | from `published.json` | `broadcast`: the id of the draft an earlier run made |

With `requesters`, each person's draft is made with `POST /inboxes/{inbox_id}/drafts` (`to`, `subject`, `html`, `text`), read on a re-run with `GET /inboxes/{inbox_id}/drafts/{id}`, and updated with `PATCH` until it is sent (a sent draft has an `email_id` and is left alone). A broadcast goes to a whole segment, so the inbox is the only way Resend has to make a draft for one person; its Inboxes API may be limited to some accounts.

```yaml
targets:
  - plugin: resend
    segment_id: 78261eea-8f8b-4381-83c6-79fa7120f1cf
    from: Pebble <news@pebble.example.com>
    image_base_url: https://pebble.example.com/releases/1.2.0
```

### `mailchimp`

Creates a regular campaign with `POST /3.0/campaigns` (Mailchimp saves it with the status `save`, its draft) and sets its HTML and plain text with `PUT /3.0/campaigns/{id}/content`. On a re-run it reads the campaign (`GET /3.0/campaigns/{id}`) and, while its status is `save`, updates its settings with `PATCH /3.0/campaigns/{id}` and its content again. It never calls `/actions/send`, `/actions/schedule`, `/actions/test` or any other action.

| Setting | Default | What |
| --- | --- | --- |
| `api_key_env` | `MAILCHIMP_API_KEY` | Env var holding a Mailchimp API key. Its data center is read from the key's suffix (`-us6`) |
| `server` | from the key | The data center, such as `us6`, when the key has no suffix |
| `list_id` | (required) | The audience the campaign goes to |
| `from_name` | the audience's | The sender's name |
| `reply_to` | the audience's | Where replies go. Mailchimp needs one before the campaign can be sent |
| `subject` | from the snippet | The subject, also used as the campaign's title |
| `image_base_url` | | Where the app serves the bundle's files, for the header image. Wins over [`outputs.images.public`](#public-image-addresses) |
| `requesters` | `false` | Also save a draft campaign to each person who asked (see above) |
| `existing` | from `published.json` | `campaign`: the id of the draft an earlier run made |

With `requesters`, each person's draft is a regular campaign to `list_id` with `recipients.segment_opts` narrowing it to one address (`EmailAddress` is the address). It reaches the person only if they are on that audience; Mailchimp may show it with no recipients otherwise.

The key is sent as HTTP Basic auth to `https://<dc>.api.mailchimp.com` only.

```yaml
targets:
  - plugin: mailchimp
    list_id: 57afe96172
    from_name: Pebble
    reply_to: news@pebble.example.com
```

### `loops`

Uses Loops' content API, which its documentation marks as open alpha and which must be on for the team. It creates a draft campaign with `POST /api/v1/campaigns` (a name, and the mailing list when set, never `scheduling`), then writes the email's subject, sender and body with `POST /api/v1/email-messages/{id}`, passing the content revision Loops gave so an edit made in Loops meanwhile is not overwritten (Loops answers 409 and the run stops). On a re-run it reads the campaign (`GET /api/v1/campaigns/{id}`) and, while its status is `Draft`, reads its email (`GET /api/v1/email-messages/{id}`) and writes it again. It never calls the preview (test send) endpoint or the campaign update endpoint, which is where Loops schedules and sends.

Loops takes its body as LMX, its own XML markup, not HTML. The snippet's Markdown is written as LMX tags (`H1` to `H3`, `Paragraph`, lists, `Quote`, `CodeBlock`, `Divider`, `Strong`, `Em`, `Strike`, `Code`, `Link`); raw HTML is dropped, images are written as their alt text, and braces are written as character references so no `{contact.*}` variable is filled. Whether Loops reads a character reference for a brace as a literal brace has not been checked against the live service.

| Setting | Default | What |
| --- | --- | --- |
| `api_key_env` | `LOOPS_API_KEY` | Env var holding the Loops API key |
| `mailing_list_id` | | The mailing list the campaign goes to. Unset: chosen in Loops. Set when the draft is created only |
| `from_name` | Loops' | The sender's name |
| `from_email` | Loops' | The sender's address before the `@`; Loops adds the team's sending domain |
| `reply_to` | | Where replies go |
| `subject` | from the snippet | The subject, also used as the campaign's name |
| `requesters` | `false` | Also save a draft campaign to each person who asked (see above) |
| `existing` | from `published.json` | `campaign`: the id of the draft an earlier run made |

With `requesters`, each person's draft campaign is created with an `audienceFilter` that matches the contact whose `email` equals theirs, set only when it is made (the campaign update endpoint is never called), and its email is written like the newsletter's. Whether Loops accepts `email` as the filter's key has not been checked against the live service: look at the campaign's audience in Loops before sending.

```yaml
targets:
  - plugin: loops
    from_name: Pebble
    from_email: news
```

Each draft campaign's link in Loops is recorded in `published.json` and listed on the launch checklist. Once a person has sent the campaign, `justshipped engagement` reads its opens and clicks with `GET /api/v1/campaigns/{id}/metrics` (see [How the posts did](#how-the-posts-did)); the drafts to people who asked are never read. This was built against Loops' published API documentation and has not yet been run against the live service.

## Schedulers

Each makes one draft per social post in the bundle, for the channels its `channels` setting maps. A channel with no mapping is skipped. Where to find each key is in [`schedulers.md`](schedulers.md).

Every scheduler target is **experimental**: none has yet been run against its live service. See [what that means](live-smoke.md).

The ids do not have to be looked up by hand. With the key in its environment variable, `justshipped channels <target>` lists the channels or accounts the key can see (name, network, id) and prints the YAML for the entry; `--write` puts the ids into your YAML config file, keeping its comments and any mapping it already has. It only reads, and never prints the key. See ["List the ids with your key"](schedulers.md#list-the-ids-with-your-key).

| Plugin | Required | Key (`api_key_env` default) | `channels` maps a bundle channel to |
| --- | --- | --- | --- |
| `buffer` | | `BUFFER_API_KEY` | a Buffer channel id |
| `mixpost` | `host`, `workspace` | `MIXPOST_API_KEY` | a Mixpost account id (a number) |
| `postiz` | | `POSTIZ_API_KEY` | a Postiz integration id |
| `publer` | `workspace_id` | `PUBLER_API_KEY` | a Publer account id |
| `typefully` | `social_set_id` | `TYPEFULLY_API_KEY` | a Typefully platform: `x`, `linkedin`, `threads`, `bluesky`, `mastodon` |

Other settings:

| Plugin | Setting | Default | What |
| --- | --- | --- | --- |
| `buffer` | `image_base_url` | | Public `https` address the bundle's files are served from. It wins over [`outputs.images.public`](#public-image-addresses); with neither, drafts carry no images |
| `mixpost` | `host` | | The address the instance's API sits under, such as `https://mixpost.pebble.example.com/mixpost` |
| `postiz` | `host` | `https://api.postiz.com` | A self-hosted instance's address |
| `postiz` | `provider_settings` | | Extra provider settings per bundle channel |
| `publer` | `api_url` | `https://app.publer.com/api/v1` | |
| `typefully` | `api_url` | `https://api.typefully.com` | |
| `typefully` | `share_link` | `false` | Ask for a public share link to each draft. Anyone with the link can read the unpublished draft: see [`schedulers.md`](schedulers.md#a-public-review-link-share_link) |
| `buffer` | `review_url` | the Buffer app | The https page recorded as each draft's link |
| `mixpost`, `postiz` | `app_url` | | Your dashboard's https address, recorded as each draft's link |
| `publer` | `app_url` | `https://app.publer.com` | The https page recorded as each draft's link |
| all | `existing` | from `published.json` | Bundle channel to the id of a draft from an earlier run |

Each scheduler sends an image's alt text where its service takes it, makes a channel's thread (`outputs.social.threads`) as one draft where it can, and says in a `note:` line when it sent the single post instead. Which service takes what is in [`schedulers.md`](schedulers.md#alt-text-threads-and-review-links). The alt text, threads and review links were built against the services' published API documentation and have not yet been run against the live services.

```yaml
outputs:
  social: { channels: [x, bluesky] }
targets:
  - plugin: mixpost
    host: https://mixpost.pebble.example.com/mixpost
    workspace: 0d9c8f4e-pebble
    channels: { x: "1", bluesky: "2" }
```

### How the posts did

After a person posts a draft, `justshipped engagement [bundle]` (or **Refresh numbers** on the studio's launch kit) asks the schedulers that support it how each post the tool made did, and keeps the numbers in `engagement.json` in the bundle. Only the posts recorded in `published.json` are asked about, the ones asked about longest ago first (answered or not), at most 50 per run (Postiz: 25, under its hourly limit), with GET requests (Buffer: one GraphQL read query per post); nothing is posted, edited or deleted. Only counts are kept (views, likes, shares, replies, clicks), with the post's address and when it went out: never a reply, a name or anything about the audience. Without a key a scheduler warns once and the others go on.

| Plugin | Numbers | Read with |
| --- | --- | --- |
| `buffer` | views, likes, shares, replies, clicks | the `post` query by id (needs a personal API key) |
| `mixpost` | views, likes, shares, replies | `GET /posts/{uuid}` and `GET /posts/{uuid}/analytics` |
| `postiz` | whichever its labels name | `GET /analytics/post/{id}?date=90` |
| `publer` | not supported | |
| `typefully` | not supported | |
| `loops` | opens (as views), clicks | `GET /api/v1/campaigns/{id}/metrics` |

The output names the networks each target's numbers cover (`numbers for: email`), and `engagement.json` keeps them as `covers`. The Loops read was built against Loops' published API documentation and has not yet been run against the live service.

Why two are not supported is in [`schedulers.md`](schedulers.md). `engagement.json` is never handed to a target, put on the bundle branch, or included in the zip, and it reaches no prompt unless `outputs.learn_from_engagement` is on: see [`config.md`](config.md).

## `exec`: a target in any language

`plugin: exec` runs a program of yours as the target. It is started with the `command` array as given, never through a shell, receives one JSON request on stdin and answers with one JSON response on stdout. The protocol's schemas are `exec-request.schema.json` and `exec-response.schema.json` in `@justshipped/sdk/schemas`; [`examples/exec-python-target`](../examples/exec-python-target) is a complete target in Python.

| Setting | Default | What |
| --- | --- | --- |
| `command` | (required) | The program and its arguments, as a list |
| `id` | `exec` | The target's id; needed when there is more than one |
| `timeout_ms` | `120000` | How long one call may take |
| `env` | | More environment variables to pass, by name |
| `max_output_bytes` | 64 MiB | The most the program may print |
| `capabilities` | all off | For a target: `drafts`, `approval`, `media`, `channels` |

Every other key in the entry is handed to the program as its settings. The program gets a minimal environment plus the variables its top-level `*_env` settings and `env` name.

```yaml
targets:
  - plugin: exec
    id: team-chat
    command: [python3, tools/pebble_chat.py]
    room: releases
    token_env: PEBBLE_CHAT_TOKEN
```

The same entry works under `sources` for a source in any language.

## Plugins from npm

Any other `plugin` name is taken as an npm package installed in the project. Its default export (or an export named `plugin`) must be a plugin made with `defineTargetPlugin` or `defineSourcePlugin` from `@justshipped/sdk`.

```yaml
targets:
  - plugin: justshipped-plugin-pebble
    room: releases
```

This works when `justshipped` runs on Node or Bun beside a `node_modules` folder (`npx justshipped`, or the package installed in the project). The single-file executable has no `node_modules` to load from: it stops with an error that says so. There, run the plugin through `plugin: exec` instead.

A plugin from npm is code that runs with the same access as the tool itself. Install only what you trust.

The [plugin guide](plugins.md) shows how to write one, with a worked target and its tests.
