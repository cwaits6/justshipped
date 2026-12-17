# Outputs

A run writes one **release bundle**: a folder of plain files, `releases/<version>/` by default ([`outputs.bundle_dir`](config.md#outputs)). The folder is the source of truth, and downloading it is a complete result. [`examples/pebble/releases/2.0.0/`](../examples/pebble/releases/2.0.0/) is a full sample.

## Files

| File | Turned on by | What |
| --- | --- | --- |
| `release.json` | always | Every collected change with its classification and one-sentence reason, the items, the generic and security lines, the model and tokens used, your overrides, a hash of each generated file, the sentences checked against the changes ([Sentences to check](#sentences-to-check)), and what was left out of the public notes and what was a close call ([Left out and unsure](#left-out-and-unsure)). Schema: `release.schema.json` in `@justshipped/sdk/schemas`. |
| `changelog.md` | always | The public changelog entry: items under New, Improved and Fixed, with the generic line and the security line as the last entries under Fixed, then the credits when `outputs.credits.changelog` is on. `outputs.changelog_template` swaps in your own layout. |
| `post.md` | `outputs.post.enabled`, a model, and an item of at least `outputs.post.min_importance` | A longer post for an important release. It has no rules-only version. |
| `social/<channel>.md` | `outputs.social.channels` | One post per channel, kept within the channel's limit: `x` 280, `bluesky` 300, `producthunt` 260, `threads` 500, `mastodon` 500, `instagram` 2200, `linkedin` 3000, `facebook` 63206. |
| `social/<channel>.thread.md` | `outputs.social.threads.<channel>: thread` and two or more headline items | The same post as a thread: an opening post, one post per item (at most `outputs.social.thread_max_items`), and a closing post with the link, separated by lines of `---`, each within the channel's limit. Written in the first language only. |
| `store/app-store.txt`, `store/play.txt` | `outputs.store` | "What's New" text, within 4000 and 500 characters. |
| `email.md` | `outputs.email` | A newsletter snippet. The [email targets](targets.md#email-targets) save it as a draft in Resend, Mailchimp or Loops. |
| `chat/slack.md`, `chat/discord.md` | `outputs.chat` | An announcement to paste into a Slack workspace or a Discord server, in each app's formatting, within 4000 and 2000 characters. Copy only: see [Slack and Discord](#slack-and-discord). |
| `launch/product-hunt/tagline.txt`, `description.txt`, `first-comment.md` | `outputs.launch.channels: [product-hunt]` and an item of at least `outputs.launch.min_importance` | Product Hunt launch copy: a tagline (60 characters), a description (260) and the maker's first comment. Copy only: see [Launch copy](#launch-copy). |
| `launch/hacker-news/title.txt`, `first-comment.txt` | `outputs.launch.channels: [hacker-news]` and an item of at least `outputs.launch.min_importance` | A plain "Show HN: ..." title (80 characters) and the maker's first comment, in plain text, with Hacker News's tone rules checked. |
| `launch/reddit/title.txt`, `body.md` | `outputs.launch.channels: [reddit]` and an item of at least `outputs.launch.min_importance` | A Reddit post: a title (300 characters) and a Markdown body (40,000). |
| `whats-new.json` | `outputs.feed.json` | The release as JSON for an in-app "What's New" screen, each item with the [`app.areas`](config.md#app) it touches and those areas' `roles`. Schema: `whats-new.schema.json` (version 3; version 1 files, from before areas, and version 2, from before roles, still read). |
| `feed.xml` | `outputs.feed.rss` | An Atom feed of this release and the other bundles in the bundle folder, newest 20. |
| `images/<template>-<channel>.png` | `outputs.images.enabled` and a social post | One image per social post, at its platform's size. |
| `images/<template>-blog.png`, `images/<template>-newsletter.png` | `outputs.images.enabled` and the post or the email | The blog post's share image and the newsletter's header. |
| `images/<template>-<name>.json` | the image beside it | The image's **sidecar**: the template, the size and the text it was drawn from, the other designs it was offered in, and its alt text (`alt`). |
| `video/release-vertical.mp4`, `video/release-square.mp4` | `outputs.video.enabled` and ffmpeg installed | Short clips, 15 to 30 seconds, with their sidecars and frames beside them. See [Short videos](#short-videos). |
| `video/demos/<item>.webm` | `outputs.demos` flows, `outputs.screenshots` and `outputs.video.enabled` | A recording of a feature in your running app, cut into the clips after its item. See [Recorded demos](#recorded-demos). |
| `internal/support.md` | `outputs.versions.support.enabled` | Notes for support and sales: what changed in plain words, what customers may ask, and known limits. Never sent to a public place: see [Versions for each audience](#versions-for-each-audience). |
| `developer.md` | `outputs.versions.developer.enabled` | Notes for developers who build on the app: breaking changes with migration steps, API and behavior changes. May name pull requests and files. |
| `internal/requesters/<item>.json` | `outputs.requesters.enabled` | Short personal notes for the people who asked for an item, and comments for the issues it closed, for a person to send. Personal data: never public, never on the bundle branch, not hashed in `release.json`. See [Tell the people who asked](#tell-the-people-who-asked). |
| `docs-updates/<page>` | `outputs.docs.enabled` and a model | An edited copy of each page of your own docs that the release affects, at the page's path in the repository. Opened as one draft pull request by the target `outputs.docs.target` names. See [Docs updates](#docs-updates). |
| `published.json` | a publish | What each target made: links and ids. Not a generated file; a regeneration leaves it alone. |

To host every release as a changelog site, with a "What's new" widget for your app, see [Changelog site](site.md).

With rules only (`--no-ai`, or no key and no `model.provider` in the config), every enabled output except the post is still written, from the conventional commit descriptions. `generate` says so above its table: this is the rules-only draft, and a run with a model rewrites it. A few small rules keep that draft publishable:

- **No pull request numbers.** The `(#12)` a squash merge puts at the end of a subject is left out of every piece. The change in `release.json` keeps its title and its link to the pull request.
- **Subjects that say nothing are folded.** A commit or pull request whose subject has no conventional type and fewer than three words, such as `wip`, `fix` or `update stuff`, is not listed on its own. It counts toward the generic line, and its reason in `release.json` says why. To list one anyway, reclassify it in the studio or give it the public label. Words are not counted in a subject written in a script that puts no spaces between them, such as Chinese, Japanese or Thai; such a subject is listed as before.
- **A change and its revert cancel out.** When a release holds both a commit and the commit that reverts it, neither appears in any output, with or without a model. The revert is matched by git's own line in its message (`This reverts commit <sha>`), by the line a pull request's body carries when it reverts another (`Reverts example/pebble#12`), or, when the message names nothing, by its subject (`Revert "<subject>"`). A revert of one commit of a pull request that holds several cancels nothing: both stay listed. A revert of a revert brings the first change back. Both stay in `release.json`, excluded, with the reason. A subject only ever pairs a revert with a change that came before it: a change that is reverted and then lands again is listed.
- **A revert of something from an earlier release is a removal.** It is listed as `Removed: <what was reverted>`.

A pre-release bundle skips social and store outputs, the Slack and Discord copy and the launch copy, unless [`release.prerelease`](config.md#release) turns them on (`social` covers the chat and launch copy).

## Changes, items and lines

- Every collected **change** is kept in `release.json`, whatever was decided about it.
- Public changes are grouped into **items**, the entries people read.
- An item's text starts from the **author's note** when one of its changes has one: the release note its author wrote in a named section of the pull or merge request ([Release note section](config.md#release-note-section)). A model may change its length and tone for each piece but is told not to contradict it. Without a model the note is the item's title and summary in place of the commit subject. Several notes in one item are kept in the order of the item's changes: the title comes from the first, the others follow in the summary. With no note, the text starts from the commit or pull request subject as before.
- A note that is only a skip word ("none", "internal", "n/a", "skip") keeps its change out of the public notes, with that as the reason recorded in `release.json`.
- A file you edited still wins over a note, as it does over any generated text.
- A public change too minor to list is **folded** into the generic line ("Bug fixes and performance improvements.").
- Security changes are always folded into the fixed security line. Their details are never sent to the writing model.
- Items are ranked by importance. With [`outputs.learn_from_engagement`](config.md#outputs) on, what earlier releases showed may move an item one step, never more (see [What worked](#what-worked)); [feature usage](config.md#feature-usage) may then raise it one more.
- A change with the embargo label is left out of every written output (the changelog, post, social and store text, email, Slack and Discord copy, feeds and images) until the label is removed. `release.json` still records it, title and body included, as it records every change, and the [webhook payload](webhook.md) carries `release.json` in full.

To move a change to another group without the studio:

```sh
justshipped change list                       # every change by group, numbered
justshipped change move 4 highlights          # by number or id: highlights, more, small or unlisted
```

A move records the same override in `release.json` the studio's **Move** records, through the same code, so a move made in either place is the same move. The pieces follow on the next run, and the command prints it. A security change, an embargoed change and one a label or rule left out cannot be moved (as in the studio); an unknown change or group is refused with the valid ones listed. Both commands take `--bundle`, `--config` and `--json`.

## The model record

`release.json` records the run's model in `model` (`null` with `--no-ai`): the `provider`, the `classify` and `write` model ids as configured (`default` when the provider picks its own, as the subscription CLIs do), and the `tokens` used.

When the provider itself reports what its calls cost or which model answered, that is recorded beside them in `model.reported`, and left out when nothing was reported:

```json
"model": {
  "provider": "claude-code",
  "classify": "default",
  "write": "default",
  "tokens": { "input": 49120, "output": 4457 },
  "reported": {
    "costUsd": 0.4312,
    "models": { "classify": ["claude-sonnet-5-5"], "write": ["claude-sonnet-5-5"] }
  }
}
```

- `costUsd` is the sum of what each call reported, in US dollars. The Claude Code CLI reports it; Codex does not. On a subscription it is what the calls would have cost at list price, not a charge.
- `models` lists the ids of the models that answered, for the classify side (classify, group, claims) and the write side (everything else), at most 8 each.
- Only a number and ids shaped like a model id are taken from a provider's output. An id with an `@`, a space, a credential's prefix or a long unbroken run of letters and digits is dropped. No account name, email address, session id or token is read, recorded or printed.

## Left out and unsure

Every run, with or without a model, records two lists in `release.json` for a person to review. Both hold change ids, never titles; look a change up in `changes` by its id.

**`leftOut`**: each change that did not reach the public notes, in collected order, with a `kind` and its `reason`. A commit its pull request covers is not listed: the pull request stands for it.

| Kind | What it means |
| --- | --- |
| `embargoed` | It has the embargo label. |
| `security` | A security change: only the security line stands for it. |
| `excluded` | Excluded by a label, by a revert in the same release, or by a person. |
| `internal` | Its audience is not `public`. |
| `folded` | Public but too minor to list: the generic line stands for it. |
| `no-item` | Public, but no item was made from it, such as a ticket no listed change links to. |

The `reason` is the one sentence already recorded with the change's classification. When a model decided the change, that sentence is the model's, so treat it as untrusted text.

**`unsure`**: each change whose classification or wording is a close call, with a `reason` code and `by` (`rule` or `model`). One reason per change. A security, embargoed or excluded change is never in it, nor one a person or a label decided.

| Reason | By | When | What a reader is shown |
| --- | --- | --- | --- |
| `model-gave-no-answer` | rule | The model's answer for the change could not be used, so it was marked internal. | The model gave no usable answer for it, so it was kept out of the notes by default. |
| `short-subject` | rule | No rule matched it and its subject has fewer than three words, so it was folded. | It is bundled with the small fixes only because its subject says little. |
| `no-rule-matched` | rule | No rule matched it and it has no conventional type, so it is listed by default (rules only). | No rule matched it, so it is listed by default. |
| `audience` | model | The model marked its own verdict: it could not tell whether the app's users can notice the change. | The model was unsure whether the app's users can notice it. |
| `importance` | model | The model could not tell how much the change matters. | The model was unsure how much it matters. |
| `unclear` | model | The model found the change's description too vague. This is the mark for wording that may be off. | The model found its description unclear, so the wording may be off. |
| `importance-at-threshold` | rule | A change the model listed at exactly [`rules.min_public_importance`](config.md#rules), or one folded one step below it. | Its importance sits right at the line between listed on its own and bundled with the small fixes. |

- **Rules only** fills `leftOut`, and fills `unsure` from the rule signals. A change the rules list gets the same importance as every other, so the threshold signal marks only folded changes there.
- **With a model**, the classifier may also mark a verdict with `audience`, `importance` or `unclear`. It picks from those three codes; any other value is dropped for that change, and its free text is never shown as the reason. [`review.unsure.model: false`](config.md#review) asks the model exactly what it was asked before the mark existed.
- **Where they are shown**: the [preview comment](release-flow.md#what-the-preview-comment-shows) (security and embargoed changes counted, not named), the studio's ["What's in this release"](studio.md#screens) screen, and `justshipped check`, which reports the count of unsure changes as the warning `unsure-entries`. Nothing is blocked on either list.
- **After a move in the studio**, the record is one step behind until the kit is rewritten, so every reader leaves out a change a person has decided since.
- **Older bundles** have neither key. They read as before and show no lists; the next `generate` records them. An empty array means the run recorded the list and found none.

## What worked

`justshipped engagement` reads how a release's posts did into its `engagement.json`. When `outputs.learn_from_engagement` is on, or an area of [`app.areas`](config.md#app) lists analytics `events`, it also reads **adoption** (use of those events in equal windows of up to 28 days before and after the release, counts only, from `posthog`) and rebuilds the **learned file**, `justshipped.learned.json`, beside the voice profile. The file is not part of any bundle: it holds, for the newest 20 releases, each one's item kinds and area ids, post totals and adoption, and a verdict per area and per item kind (did well, did poorly, no clear signal). Numbers, ids, kinds, versions and times only; it never reaches a target, a zip, the bundle branch or a prompt. A file that fails validation is ignored with one warning; it is written atomically.

With the setting on, `generate` moves an item one step up when its kind or one of its areas did well and none did poorly (or one step down, the mirror), never past 1 or 5, and never an item a person or a label decided. Each change of a moved item gets a fixed sentence after its reason in `release.json`, for example: "Ranked one step higher from earlier releases: the reminders area and new items did well." Off (the default), the file is not read and ranking is unchanged.

In the studio, the launch kit shows a **What worked** panel with each area (by its configured name) and kind, its verdict, the change in use and how its posts did against the average, and whether ranking uses it. **Refresh numbers** rebuilds the file. See [`outputs.learn_from_engagement`](config.md#outputs) for the thresholds.

## Sentences to check

Every sentence of the changelog, post, social posts, store text, email, Slack and Discord copy and launch copy is checked against the changes it was written from. A sentence no change backs is **flagged** for you to look at. Nothing is blocked or rewritten.

- **Rules, always.** A number ("40%", "3x", "10,000 users"), a claim word (faster, now supports, all, every, never, always, thousands) or a quoted name ("Focus mode") must appear in the title or body of a change of an item the sentence is about. "Faster" is also backed by words such as speed or performance, and by its stem in a change's title: "opens faster" or "fast" backs "faster", "quick" backs "quicker". The version, the release's year, the number of items, the generic line and the security line are never flagged, and a security or embargoed change never backs a sentence.
- **The author's note.** A sentence that restates the release note of a shown change, or one sentence of it (case, emphasis and end punctuation aside), is backed by that change, at every level, and is not sent to the model, so no model can flag it. A number or a name in the note backs a sentence as the body does.
- **Which item a sentence is about.** The items its paragraph or list entry names by title, and each item that shares two or more content words with the sentence, compared by stem ("opens" and "opened" are "open"), counting the item's title and the titles of its changes. So "The weekly review also opens faster now" is checked against the change "weekly review opens faster with many habits" even in a paragraph about another item. A sentence about no item is checked against every shown change. Stems are for English; other languages compare word for word.
- **The model, when there is one.** One call on the classify model names, for each sentence, the changes that back it, or says why none does. It counts against `model.max_tokens` (stage `claims`), sees only what the notes may show, and is skipped with `--no-ai`. It can add flags but never clear one the rules made. A reply that marks a sentence unbacked while its own reason says no backing is needed is taken as backed.
- **Known facts.** The checker is given what is known apart from the changes: the app's name, the version, the release date, [`app.audience`](config.md#app), `app.description` and `app.site`. A sentence that restates `app.audience` or `app.description` (whole, or one of its sentences) or the site's address word for word is never flagged, and the model is told that a sentence that only restates a known fact needs no change.
- **Not claims.** A question ("Need a break from a habit?"), a greeting or thanks ("Thanks for using Pebble!"), an announcement that the version is out ("Pebble 1.2.0 is here!") and a call to action ("Update today to try it.") state no fact, so they are not flagged and not sent to the model. A greeting or a call to action counts only while it is made of everyday words, the app's name, the version and links: "Try the new offline mode today." names a feature, so it is checked like any other sentence. A question or an announcement that holds a number or a claim word ("Did you know sync is 3x faster?") is still checked.
- **Your own sentences.** In a file you edited, a sentence that was not in the text your edit replaced is yours: it is recorded as `accepted` by a `person` and never flagged. The other sentences of the file are checked as before. A rewrite you asked the model for in the studio is not your edit. A sentence the rules or the model already gave a verdict in that file is never taken for yours, so when a model words the file differently on the next run, its earlier sentences that you left in place keep their flags. One limit: for an edit made outside the studio, the replaced text is what `generate` writes for that file on its next run, so an older model sentence that never got a verdict (a question or a greeting, or any sentence of a bundle made with `claims.level: off`) can read as yours when the model words the file differently that time.
- **The same answer each run.** A model's verdict (also when the rules back the sentence too) is kept for a sentence that is in the same file word for word and is still checked against the same changes and known facts, at the same level. Such a sentence is not sent again, so the same commits give the same flags, and a second run costs the claims stage little or nothing. `--fresh` keeps nothing and asks about every sentence again.
- **Accepting a sentence for every release.** `justshipped claims add "<sentence>"` (or **Remember for later releases** in the studio) puts a sentence that is true of the app in the [accepted-claims file](config.md#claims), committed beside your config. It is not flagged in this release or any later one. `justshipped claims list` prints the file.
- **How strict.** [`claims.level`](config.md#claims) is `off`, `standard` (the default, described here) or `strict`, which flags every sentence that no change and no known fact backs, questions and greetings included. `generate --claims <level>` sets it for one run.
- **Where you see them.** `generate` prints how many sentences are flagged. The preview comment lists them with the reason. In the studio a piece with one says "Needs a look", and its refine screen underlines each sentence under "Sentences to check", with the reason when you point at it or move to it with Tab.
- **Clearing a flag** once you have checked the sentence: edit it or take it out; approve its piece, in the studio or with `justshipped review approve <piece>`; or accept the sentence for every release.
- **Stored** in `release.json` as `claims`: the file, the sentence and where it is in the file, its status (`supported`, `unsupported`, or `accepted` when a person decided it), which changes back it, and why not. `claimsLevel` records the level. A save in the studio checks that file again.

Only the first language is checked; translations are made from its checked text.

## Your edits are kept

`release.json` stores a hash of each file as it was generated. When a file no longer matches, a person edited it, and the next run keeps it and says so. This holds for every generated text file, sidecars included.

```sh
justshipped generate           # keeps edited files and overrides
justshipped generate --fresh   # discards them and starts over
```

A kept file does not follow the release. When a change is merged after your edit, the run names the items the file does not mention, and `--edited-files append` (or `review.edited_files: append`) adds them to an edited changelog: see [When an edited file falls behind](release-flow.md#when-an-edited-file-falls-behind).

A file an earlier run generated and the new run no longer produces (say you removed a channel) is deleted, unless you edited it.

A piece nobody edited keeps its words too while nothing it is made from has changed: its items, your settings and voice, and the prompt version. The run says `Kept ... as it was` and makes no model call for it ([`review.unchanged_pieces`](config.md#review); `--unchanged-pieces rewrite` or `--fresh` to write everything again). To write one piece again on purpose, use `justshipped rewrite social/linkedin.md --instruction "shorter"`, or **Rewrite** in the studio. A model's text that is still a few characters over a platform's hard limit after its two rewrites is trimmed by rule at a sentence or a word ([`outputs.trim_over_limit`](config.md#outputs)), and the run says so.

## Renaming an item

An item's name is in every piece: the changelog, the post, each social post, both store texts, the newsletter, the Slack and Discord copy, the launch copy, the images, the feed, every translation, roundups, the support memo and the developer notes. Editing it in one file leaves the other name everywhere else. To change it once, give the item your own title, your own summary, or both:

```sh
justshipped item list                                   # the items, numbered
justshipped item edit 2 --title "Pause a habit"         # by number, id, or exact title
justshipped item edit 2 --summary "A paused habit keeps its streak until you come back."
justshipped item edit 2 --clear                         # back to the tool's own words
```

Both commands take `--bundle` and `--json` like the others. In the [studio](studio.md), **Rename** on the "What's in this release" screen records the same thing. After an edit the command names the files that will change and the ones you edited that will not, and prints the command to run (none for a bundle outside `outputs.bundle_dir`, which `generate` does not write; with `--json`, `command` is then `null`, and `needsConfig` is set when your `--config` path has to be added to it). The next `generate` then writes every piece with your words:

- **Rules only** (`--no-ai`, or no model): your title and summary are used word for word. In the developer notes, which list changes, the item's changes become one line under your title with their references.
- **With a model**: your title is the item's fixed name. The model may shorten the words around it to fit a channel's limit, or leave the item out of a short post, but may not rename, reword or abbreviate it. A piece that goes back to the earlier name is sent back to the model, and kept with a warning if it still does after two tries. A title you gave is not rewritten; when you gave only a title, the model writes the summary to match it, and the other way round. A translation translates your name once and uses that wording throughout the language.

What is recorded, in `release.json`:

- an override of kind `item` with your `title` and `summary`, the item's `changeIds` at the time you edited it, and `generated`, the tool's own words yours replaced;
- on the item, `overridden: ["title"]`, `["summary"]` or both, once a run has written your words.

Both are additions: a bundle written before this still reads. A tool older than this change cannot read a bundle that holds an `item` override. `generate --fresh` discards it with every other edit.

**Your words are trusted as wording, not as markup or instructions.** A title is one line of at most 120 characters, a summary at most 600 (line breaks become spaces). Control characters and text shaped like a credential are refused, and the refusal never repeats what you typed. They are escaped wherever any other text is (the feed's XML, mentions in chat copy), and in a prompt they sit only inside a data block. `release.json` is checked again on every run: a rename written into it by hand that would be refused is dropped, with a warning that does not print it.

**The claim check leaves them alone.** A sentence that is your title or your summary is recorded as decided by a person and never flagged, at `standard` and at `strict`, and a number or a word such as "everywhere" inside them is not held against a longer sentence that repeats them. What the tool writes around your words is still checked. See [Sentences to check](#sentences-to-check).

**A file you edited is still kept whole.** A rename never rewrites it. When a kept file still uses the title you replaced, the run, `justshipped check` (`edited-file-old-item-name`, a warning) and the studio name the file and both titles: change the name there by hand, or have the file written again. See [When an edited file falls behind](release-flow.md#when-an-edited-file-falls-behind).

**The rename follows the item's changes, not its id.** A model may group the same changes under another item on a later run:

- The rename goes to the item that holds the most of its changes, and on a tie to the one holding the change recorded first.
- **Split**: when its changes end up in several items, that item keeps your words and the tool writes the others. The run says so, and you can rename the others too.
- **Merge**: when two renamed items become one, the rename that shares more changes with the merged item wins, and on a tie the one you made last. The other stays on record, is not applied, and is reported.
- When none of its changes is listed on its own any more (bundled into the small fixes, made private, or gone), the rename stays on record, is reported as not applied, and applies again if one is listed again. `item edit --clear` removes one that is on an item, with any that lost a merge to it; `generate --fresh` removes them all.

**Rewrite now, or only mark.** By default the next run rewrites every generated piece. With [`review.item_renames: mark`](config.md#review) (or `--item-renames mark` on `generate`, `preview` and `ship`) the run keeps the rename on record but writes every piece with the tool's own words, and says the rename is not applied (`item-rename-not-applied` in `check`), so the kit never carries two names; `generate --item-renames rewrite` applies it.

Not covered: which changes an item holds cannot be edited here, and a rename is made in the first language (a translation is made from it). When a pull request also supplies its own release note for an item, your rename here wins.

## Images

Images are made by default (`outputs.images.enabled`). Each social post gets an image of the release's most important item at its platform's size, and the blog post and the newsletter each get a header when they are made:

| Piece | Size | Shape |
| --- | --- | --- |
| X | 1600 × 900 | 16:9 |
| Bluesky, Mastodon | 1200 × 675 | 16:9 |
| LinkedIn | 1200 × 627 | 1.91:1 |
| Facebook | 1200 × 630 | 1.91:1 |
| Instagram, Threads | 1080 × 1350 | 4:5 portrait |
| Product Hunt | 1270 × 760 | gallery |
| Blog post | 1200 × 630 | share image |
| Newsletter | 1200 × 600 | header |

A channel of your own is drawn at the template's own size, else 1080 × 1080. The table lives in the core (`packages/core/src/outputs/sizes.ts`), with a source for each size.

### Alt text

Each image's sidecar holds its alt text in `alt` (`outputs.images.alt_text`, on by default), written when the image is made: for a card, the app, version, title and summary it shows ("Pebble 1.4.0: Rest days. Streaks survive a rest day."); for a screenshot, the page it shows, in a sidecar of its own (`images/screenshot-<n>.json`); for a video frame, the words on it. It is built by rules from those words, never by a model reading the picture, kept to one line of at most 1000 characters, with control characters and anything shaped like a credential left out. Edit a social, share or header image's alt text in the studio (**Edit this image → Alt text**) or in its sidecar, and a screenshot's or a video frame's in its sidecar; the edit is kept when the bundle is made again. Turned off, the sidecar holds `alt: ""` and no target sends alt text. Another language's sidecar gets the alt text built from its translated words; one you wrote yourself is kept as it is.

Every image is drawn from one template: the first entry of `outputs.social.image_templates`, else the built-in `feature-card`. These sizes apply to a template whose `meta` says `responsive: true`: it gets the image's `width` and `height` and lays itself out for them. The built-in `feature-card` and `release-summary` do; they put the words beside a version panel on a wide image, stack them on a tall one, and lead with the words on a square. A template without `responsive: true` is drawn at its own `meta` size for every piece, as before, so an older custom template is never squeezed into a shape it was not made for.

### Designs to pick from

Each image is offered in a few designs (`outputs.images.variations`, default 3; `1` turns this off). With a model, one call per release acts as art director: given your brand, the release's items and the list of images, it proposes for every image a template and one of its layouts, a short headline, a supporting line, the item to feature, and how much of your accent color to use. Templates still draw everything, so the text stays sharp and editable. Anything the reply gets wrong (a template or item it was not offered, a headline over 80 characters) is replaced by a design made by rule, and with `--no-ai`, no provider, or a failed call, every design is made by rule from the templates' layouts and your most important items. The call's tokens are counted as the `art` stage.

Variations need an app template that lays itself out for any size (`responsive: true` in its `meta`, as the built-in ones and Pebble's do). If the first `image_templates` entry is not responsive, such as an older copy written by `init`, each image keeps a single design drawn from it, whatever `variations` says.

The choices are your own template (the first `image_templates` entry), any other responsive template you list, and the built-in `feature-card` (layouts `panel`, `poster`, `minimal`) and `release-summary` (`list`, `spotlight`, `cards`). A template offers layouts with `variants` in its `meta` and reads the chosen one from the `variant` field, and `emphasis` (`bold` or `quiet`) from the field of that name.

The first design is the one drawn. The others are kept in the image's sidecar under `variations`, with `variation` naming the one in use, so the studio can show them without asking the model again. `render`, `ship` and the zip draw only the design in use. Picking another design, in the studio, with `justshipped image`, or by editing the sidecar, is an edit like any other and is kept when the bundle is made again.

```sh
justshipped image list                                   # each image, its designs and its words
justshipped image design 1 3                             # draw image 1 in its third design
justshipped image words images/feature-card-bluesky.png --set title="Streaks that stick"
```

`image design` and `image words` save the sidecar exactly as the studio's **Update image** does, through the same code, and draw the image again (without a renderer, the next `justshipped render` draws it). The sidecar's other keys, its picture behind the words included, are kept. Alt text the rules wrote from the old words is written again from the new ones, as the studio's editor does; alt text a person wrote, or none (`alt_text: false`), is kept. Like any edit, it sets the piece holding the image back to not reviewed. `--set` takes the image's word fields only (`image list` shows them); `variant`, `emphasis` and `screenshot` are choices a design makes, so they are refused as words. `image list` numbers the first language's images first, then each other language's (such as `fr/images/...`), and leaves out a sidecar holding text shaped like a credential, as the studio does. An unknown image, field or design number is refused with the valid ones listed. The commands take `--bundle`, `--config` and `--json`.

### A picture behind the words

With an image model set up, an image can have a picture painted behind its words. It is off unless you turn it on, because each picture is a paid call to the image provider:

```yaml
outputs:
  images:
    backdrop:
      plugin: openai            # the image model plugin
      settings:
        api_key_env: OPENAI_API_KEY   # the default; the key's name, never its value
        model: gpt-image-2            # the default
        quality: medium               # low, medium, high or auto
      max_per_run: 4            # the default: at most this many new pictures per run
```

When it is on, the art director also writes, for each design, a short description of a picture to paint: abstract shapes or a calm scene in your brand's colors that suit the featured item. The description is checked before it is sent (one line, 300 characters at most, and refused if it asks for writing, a logo, an address, a version, your app's name or anything unsafe) and wrapped in fixed instructions: no text, letters, numbers, logos, watermarks or recognizable people, and your brand palette. Only that prompt goes to the image provider. No change, commit or item text is sent directly, but the description is written by a model that read the release's items, so it may reflect the featured item ("a calm sunrise over a streak of stones"); see [What is sent to an image model](security.md#what-is-sent-to-an-image-model).

One picture is made per image, not per design, to keep the cost down, and a run makes at most `max_per_run` new ones. When there are more images, the rest are drawn without a picture and the run warns once. A picture the bundle already has is used again at no cost, so making the bundle again only pays for images that have none; delete a picture, or make a new one in the studio, to replace it. A failed call (a missing key, a refused prompt) warns once, asks for no more pictures in that run, and every image is still drawn. With `--no-ai`, no text model, or a failed art-direction call there is no description, so no picture is asked for.

A picture is saved as `images/backdrops/<image name>.png` and the image's sidecar names it in a `backdrop` field (and keeps the description as `backdropPrompt`). Removing the field draws the image without it. Only a file inside the bundle's `images/backdrops/` folder is ever drawn: a sidecar that names any other path is drawn without a picture, with a warning. The provider's picture is at its nearest supported size (1024×1024, 1536×1024 or 1024×1536 for OpenAI); the template crops it to fill the image.

The built-in `feature-card` and `release-summary` draw the picture full-bleed under a veil of the layout's own background color, deepest toward the words. The veil is worked out so every word keeps WCAG AA contrast (4.5:1) over any picture, even pure black or white, so pictures read as a tinted, atmospheric backdrop rather than a photo. Without a picture they look exactly as before. A custom template gets the picture as a `backdrop` prop (a PNG data URL) beside `fields` and `brand`, and may ignore it.

The bundle branch carries the pictures with the text files, so `preview` and `ship` restore them and draw each image with its picture. A picture is carried only from `images/backdrops/`, as a real PNG file (no symlink), up to 8 MiB each and 32 MiB per bundle; one over a cap stays off the branch with a warning, and an image drawn from the branch is then drawn without it. Rendered images and screenshots never go on the branch: they are drawn again or kept in the zip.

A `templates/feature-card.tsx` that an earlier `justshipped init` wrote is a copy of the old template and has no `responsive` flag. To have it drawn at each platform's size, add `responsive: true` to its `meta` and read `width` and `height` beside `fields` and `brand` to scale its type and spacing, or replace the file with the new [`feature-card.tsx`](../plugins/renderer-satori/templates/feature-card.tsx), which does both.

When a bundle is made again, each image keeps the file name it already had (an older bundle's `images/<template>-<n>.png`), so a change you made to its sidecar still applies. Built-in templates are `feature-card`, `release-summary` and `screenshot-frame`, and `clip-title`, `clip-item` and `clip-outro` for the frames of [short videos](#short-videos). A custom template is a `.tsx` file in your repository that exports `meta` and a default function returning JSX; `justshipped init --template` writes one to start from. The [Pebble example](../examples/pebble/) uses the built-in `feature-card` with its own brand and no template of its own. Colors, fonts and logo come from [`brand`](config.md#brand). A template also gets `brand.logoAspect`, the logo's width over its height, so it can draw a wordmark at its own proportions and leave the typed name out beside it, as the built-in templates do.

Templates cannot import modules, and a render never loads anything from the network: images inside a template must be data URLs.

`justshipped render [bundle]` draws every image again from its sidecar with no AI call. Use it after changing brand colors, a template, or a sidecar's text. It takes a [roundup](#roundups) folder too. `ship` does the same before it attaches the zip, because the bundle branch carries sidecars and pictures behind the words but no rendered PNGs.

Screenshots of your running app are optional: they come from a separate renderer that needs a browser (Playwright), configured under `outputs.screenshots`. Nothing else depends on it.

### A feature's screenshot on its card

Screenshots are taken before the images are designed. When an item has one, the built-in `feature-card` shows it: in a phone frame when the capture is taller than it is wide, and in a browser window when it is wider. The card keeps your logo, the title, the summary and the version, at every size. On a wide card the device sits beside the words and runs off the bottom edge; on a square card it is shown whole; on a tall card it sits below the words. Each layout (`panel`, `poster`, `minimal`) and `emphasis` keeps its own colors. Without a screenshot the card is drawn as before: a branded announcement with your logo and the version.

The image's sidecar names the capture in a `screenshot` field (`images/screenshot-<n>.png`). Removing the field draws the card without it. Only a file named like that, inside the bundle, is ever drawn; a sidecar that names any other path is drawn without a screenshot, with a warning. Screenshots do not go on the bundle branch, so a card drawn again from the branch (by `preview` or `ship`) warns and is drawn without its screenshot; `render` on the bundle folder, where the screenshots are, draws them.

A template reads the screenshot by listing `screenshot` in its `meta.fields`, and gets it as a `screenshot` prop (a PNG data URL) with `screenshotAspect`, its width over its height. A template that does not list the field never gets one.

## Short videos

Short clips for Reels, Shorts, TikTok and LinkedIn, made on your machine from the release's frames and screenshots. No AI video model and no network: the frames are drawn from templates and put together by [ffmpeg](https://ffmpeg.org/download.html), which you install yourself. Off by default:

```yaml
outputs:
  video:
    enabled: true
    shapes: [vertical, square]   # the default: 1080×1920 and 1080×1080
    max_seconds: 30              # the default; a clip runs at least 15 seconds
    plugin: ffmpeg               # the default
    settings:
      ffmpeg_path: /opt/homebrew/bin/ffmpeg   # optional: default `ffmpeg` on PATH
      timeout_ms: 120000                       # the default: ffmpeg is stopped after this
```

Each clip opens on a title frame (your app, the version and the top item), shows your most important items one frame each (up to five, as many as fit in `max_seconds`) with an item's screenshot after it when there is one, and ends on a frame with your version and site. Frames crossfade into each other, the title and screenshots zoom in slowly, and there is no sound unless you turn on a [voice-over](#voice-over). The frames are drawn by the built-in `clip-title`, `clip-item` and `clip-outro` templates in your brand's colors, fonts and logo. Long text is drawn smaller rather than cut off, and an item with a long summary shows its first sentence. Clips are made in the first language of `outputs.languages` only; a translated language gets none.

| File | What |
| --- | --- |
| `video/release-vertical.mp4`, `video/release-square.mp4` | The clips: H.264; AAC audio only with a [voice-over](#voice-over) |
| `video/release-<shape>.json` | The clip's sidecar: each frame and how long it is shown |
| `video/frames/<shape>-<nn>.png` and `.json` | The frames, each with its own sidecar like any image |

`justshipped doctor` says whether ffmpeg is found. Without it the run warns once (`No clip was made: ffmpeg was not found on PATH`) and the bundle is still written, sidecars and frames included. Install ffmpeg (`brew install ffmpeg`, `apt-get install ffmpeg`, or a build from ffmpeg.org) and run `justshipped render` to make the clips from the sidecars, with no AI call. Editing a frame's sidecar changes its words; editing the clip's sidecar changes the order or how long a frame is shown. Both are kept when the bundle is made again.

ffmpeg is run with a fixed command line and a fixed filter, in a temporary folder that holds only the frames under numbered names. Nothing from your changes, commits or a model ever reaches its command line, and a clip's sidecar can only name its own frames and the bundle's screenshots. It is stopped after `timeout_ms` or when the run is cancelled.

The bundle branch carries the sidecars but not the frames or the MP4s, so `ship` draws the frames again and makes the clips again when ffmpeg is installed on the machine that ships (on GitHub Actions: `sudo apt-get install -y ffmpeg` before the run). The studio's kit shows each clip that was made in a **Short videos** card, to play and download.

## Recorded demos

A clip can show a feature itself, running in your app, instead of only a title frame. For an item with a **flow** (a short list of browser steps you write), the screenshot renderer opens your preview deployment with the demo account, runs the steps while the browser records a video, and saves it as `video/demos/<item>.webm`. The clip cuts to the recording right after the item's frame (and its screenshot, if it has one), with a slow zoom toward the element the last step clicked or filled and the item's title as a caption at the bottom. Off by default. It needs [screenshots](#images) (`outputs.screenshots`, Playwright and Chromium) and [short videos](#short-videos) (ffmpeg):

```yaml
outputs:
  screenshots:
    plugin: playwright
    base_url_env: PREVIEW_URL          # the preview deployment, by env var name
    login: { url_path: /login, email_env: DEMO_EMAIL, password_env: DEMO_PASSWORD }
  video:
    enabled: true
  demos:
    flows:
      - id: new-habit
        description: Add a habit from the habit list   # helps the model pick the flow
        steps:
          - goto: /habits
          - click: text=New habit
          - fill: { selector: 'input[name="name"]', value: Drink water }
          - wait: 500
          - click: "role=button[name='Add habit']"
    from_pull_requests: false   # the default; see below
    max_per_run: 3              # the default, 1 to 5: each recording starts a browser
    max_seconds: 8              # the default, 3 to 20: the longest one recording runs
```

**Steps.** Each step is an object with one key, and a flow has 1 to 12 of them:

| Step | Does |
| --- | --- |
| `goto: /path` | Opens a path on the preview. Only a path: one leading `/`, no host, no `.` or `..` segment, no encoded `/`, `\` or `.`. |
| `click: <selector>` | Clicks the first element the selector finds. |
| `fill: { selector, value }` | Types `value` (up to 200 characters, shown in the recording, so never a secret) into the first field the selector finds. |
| `wait: <ms>` | Waits, 0 to 5000 ms. |
| `scroll: <px>` | Scrolls the page by -5000 to 5000 pixels. |

A selector is CSS (`input[name="name"]`, `button.primary`), or one of Playwright's `text=`, `role=`, `data-testid=` and `css=` forms, chained with `>>` if you like. Other selector engines (`xpath=`, `internal:` and the like) are refused. A flow that does not start with `goto` starts on `/`.

**Which item gets which flow.** Steps only ever come from a person, never from a model or from commit, ticket or other collected text. In order:

1. With `from_pull_requests: true`, a `demo:` block in the body of one of the item's merged pull or merge requests, written as YAML (or in a fenced block marked `demo`):

   ```text
   demo:
     - goto: /habits
     - click: text=New habit
   ```

   It is read strictly: at most 4 KB, no YAML anchors or repeated keys, every step exactly as above, and anything wrong drops the whole block. A body with two blocks has none. A blank line ends the block unless the next step is indented, and a block inside another fenced block (an example in a `markdown` block) is not read. A security, embargoed or excluded change's body is never read. Off by default, because anyone who can edit a pull request's description writes the steps the demo account runs: see [Security](security.md#recorded-demos).
2. A `demo: <flow id>` line in such a pull request body, naming one of the config's flows (`demo: new-habit`). Only the id is read; the steps are the config's.
3. The grouping model, which is shown each flow's id and `description` and may name one for an item. An id the config does not have is dropped.

Up to `max_per_run` items are recorded, most important first. A person can drop an item's recording in the studio (below); it stays dropped when the release is made again.

**What is recorded.** The demo account logs in first, in a browser context of its own that is not recorded, and the recording starts logged in. The page is laid out at half the clip's size and drawn at twice, so the recording is sharp at 1080×1920; a square clip fits it inside its frame on the brand's ink. Every request a page makes to another origin (fonts, analytics, images from a CDN) is refused before it is sent, so a page that needs them may look different in the recording. A redirect is never followed to another origin, service workers are off, each step has 10 seconds, and the whole flow `max_seconds`: a step still waiting then fails the flow. As with screenshots, a preview on `app.site` is refused unless `allow_production: true`.

| File | What |
| --- | --- |
| `video/demos/<item>.webm` | The recording, named from the item's id |
| `video/release-<shape>.json` | Each clip's sidecar names the recording, where to zoom (`focus`, 0 to 1 of the picture) and how long it is shown |
| `video/frames/<shape>-<nn>.png` and `.json` | The caption laid over the recording, drawn by the built-in `clip-caption` template |

`release.json` lists the recordings in `outputs.demos` and each item's flow as `demo` (a flow id or the pull request it came from, never the steps).

**When it cannot record.** Nothing about a recording fails the run, and the clips are always made. A missing browser or package, a preview URL that is not set, or a renderer that cannot record is one warning (said once, even when screenshots warn about the same thing) and no recordings. A flow that fails (an element that is not there, a page that leaves the preview, the time limit) is one warning naming its file, and that item's clip goes without it. The bundle branch does not carry recordings, so `render` and `ship` on another machine make the clips without them, with one warning each. `justshipped doctor` warns when flows are set without `outputs.screenshots` or with video off.

**In the studio.** The **Short videos** card plays each recording under the clips, with **Drop demo** beside it. Dropping one asks first, then records the choice in the bundle (an override that survives regeneration), takes the recording out of each clip's sidecar, deletes it, and makes the clips again when ffmpeg is available (otherwise `justshipped render` makes them). Flows themselves are edited in the config file by hand: the studio's settings never add or change `outputs.demos.flows` or turn on `from_pull_requests`.

## Voice-over

A clip can have each item read aloud over its part of the clip: its summary (its title when a rules-only run wrote no summary), by a `voice` plugin, mixed in by `video-ffmpeg`. It is off by default and needs clips on:

```yaml
outputs:
  video:
    enabled: true
    voice_over:
      plugin: kokoro                         # a voice plugin (see below)
      settings:
        base_url: http://localhost:8880      # the plugin's own settings: where, voice, model, speed
        voice: af_heart
      max_characters: 300                    # the default: the most of one summary sent (20 to 2000)
      format: mp3                            # the default: the one container accepted back (mp3 or wav)
      fit: cut                               # the default: cut or lengthen
```

This is not the writing voice (`voice:`).

**What you can plug in today.** The first-party voice plugin is `kokoro`: it sends each item's text to a [Kokoro](https://github.com/remsky/Kokoro-FastAPI) text-to-speech server that you run yourself (open source, Apache-2.0). The tool bundles and downloads nothing for it: no model, no container. Its settings are `base_url` (default `http://localhost:8880`), `voice` (default `af_heart`), `model` (default `kokoro`), `speed` (0.25 to 4, default 1), `timeout_ms` (default 120000) and an optional `api_key_env` for a server or proxy that wants a bearer token; see [its README](../plugins/voice-kokoro/README.md). Any other provider is an npm package made with `defineVoicePlugin` from `@justshipped/sdk` ([Plugin guide](plugins.md#voice-plugins)), installed in your project and named by its package name in `plugin`, like an npm source or target. The single-file executable cannot load npm packages, and the exec protocol does not carry voice plugins yet, so there run `justshipped` with `npx`. Voice, model, speed and any key are the plugin's own `settings`; the settings above are the tool's, the same for every plugin.

**Run the server.** On your own machine, or a host you control:

```sh
docker run --rm -p 127.0.0.1:8880:8880 ghcr.io/remsky/kokoro-fastapi-cpu:latest
```

The project advises pinning a release tag rather than `:latest`. The `127.0.0.1:` part keeps the port off the network, since the server asks for no key by default; that needs Docker Engine 28.0.0 or later, as earlier versions let other hosts on the same local network reach a port published on `127.0.0.1`. With the server on another host, publish the port only on an interface you choose (a proxy with a token in front of it is safer), set `base_url` to it, and prefer `https`: the text (and a token, if you set one) is sent to that address. When the server cannot be reached, times out or answers an error, the run warns once, naming the status and the server's address (never the answer's body), and the clips are made without voice-over.

**What is sent.** For each item the clips show, one call: the item's text as the speech input, its language (the first of `outputs.languages`; clips are made in that language only) and `format`. Nothing else, and the text never reaches a command line, a file name or a prompt. An item with a security, embargoed or excluded change is never sent, nor an item the clips leave out before any voice-over is made (with `fit: lengthen`, see below). The text is one line, cut at a sentence end (else a word) to:

- `fit: cut` (the default): what fits the item's part of the clip at about 15 characters a second, and never more than `max_characters`. The clip keeps its timing exactly; a voice-over longer than its part is cut at the part's end with a short fade.
- `fit: lengthen`: up to `max_characters`. The item's frame is held until its part covers the voice-over, up to a minute and within `max_seconds`: an item that no longer fits is left out, as for any long clip, and the first item is always kept (its voice-over cut where the clip must end). The clip is planned after the voice-overs come back, so an item left out this way has already been sent, and counts in the cost.

**What comes back.** The plugin's audio is untrusted bytes: it must be `format`'s container (checked by its first bytes and its MIME type), at most 10 MiB, and say a length from 1 ms to 60 s. Anything else is one warning and no more calls in that run; the clips are made without the rest. `video-ffmpeg` checks the container and size again before ffmpeg reads it, under a name it makes itself (`voice-002.mp3`), never one from the plugin, and tells ffmpeg the container rather than letting it guess from the bytes. Each voice-over starts with its item's frame, is mixed to AAC at 128 kb/s, and the clip's length does not change. Mixing needs ffmpeg 4.4 or later (for `amix normalize=0`, which keeps each voice at its own level); when the video plugin cannot mix a clip's voice-overs, that clip is made again without them, with one warning, and the other clips are still made.

| File | What |
| --- | --- |
| `video/voice/<item>.mp3` or `.wav` | An item's voice-over, named from the item's id |
| `video/voice/<item>.json` | What it reads and how: the text, language, plugin, format, a hash of the plugin's settings, length and the model the plugin named |
| `video/release-<shape>.json` | Each item's frame names its voice-over (`voice`) and how much of it plays (`voiceMs`) |

**Cached like pictures.** A voice-over already in the bundle for the same text, language, plugin, format and plugin settings is used again with no call, so a second run of the same release pays nothing; a changed summary, or a changed voice, model or speed in the plugin's settings, is read again. `render` and `ship` never call the voice plugin: they mix the files the bundle holds. That holds when `ship` generates the bundle itself ([single-shot mode](release-flow.md#single-shot-mode), no bundle branch): it uses only the voice-overs already in the bundle folder, and warns once that the clips go without the rest; run `preview` or `generate` first to make them. The bundle branch carries the voice-overs like the pictures behind the words, each one checked for its container, up to 2 MiB each and 16 MiB together; one over a cap is left off with a warning, and a clip made from the branch goes without it (one warning). Nothing is written under `internal/`.

**Cost.** A dry run (`--dry-run`) never calls the voice plugin (a configured model may still be called, as in any dry run) and says what a real run sends: `Voice-over by justshipped-voice-pebble: a real run sends up to 412 characters for 3 items, about $0.0062.` when the plugin gives a price (its optional `estimateUsd`), else `...; not included in the estimate (the plugin gives no price).` `--json` reports it as `voiceOver` (`plugin`, `items`, `characters`, `costUsd`, `sent`). Voice-overs used again are not counted. With a model, the estimate is made before the summaries are written, so an item with no summary yet is counted at the most it may send (its `max_characters`, or what fits its part with `fit: cut`). A priced voice-over counts toward `model.max_estimated_cost`, even when the text model has no known price; an unpriced one does not. `kokoro` prices at $0 (a server you run has no per-character price), so its line reads `..., about $0.00.` and it adds nothing to the estimate.

**When it cannot.** Apart from the cost limit above (a priced voice-over that takes a run with a model over `model.max_estimated_cost` stops it before anything is written, as any estimate over the limit does), nothing about a voice-over fails the run, and the clips are always made. With `voice_over` set and no plugin of that name (or settings it refuses), one warning, and the clips are made without it, as before this existed. A missing key or a provider error is one warning (from the plugin, naming the variable, never its value) and no further calls. The studio's settings never add or change `voice_over`.

## Slack and Discord

Announcement copy for a Slack workspace and a Discord server, to paste into a channel yourself. Both are off by default:

```yaml
outputs:
  chat:
    slack: true     # chat/slack.md
    discord: true   # chat/discord.md
```

- **Copy only.** Neither Slack nor Discord has drafts: a message sent by a bot or a webhook is live in the channel at once, and a scheduled message is scheduling. So no target sends these files anywhere, and no setting makes one; the webhook target leaves them out of its payload, and the email targets read `email.md` only. The folder and zip targets copy them with the rest of the bundle, to a place of your own.
- **Slack** gets text for the message box, since pasting is the only way it is used: a bold headline (`*Pebble 2.0.0 is out*`), at most five `•` items, one per line, and `Read more: https://pebble.example.com` as a bare URL. Slack has no headings. Link syntax for Slack's API (`<url|text>`) and entities (`&amp;`) would show as typed in the composer, so neither is used: a `<url|text>` the model writes becomes `text: url`, and `&`, `<` and `>` stay as they are. Within 4000 characters, the most Slack advises for one message.
- **Discord** gets Discord Markdown: a `##` heading, at most five items as a list with **bold** titles, and a `[Read more](<https://pebble.example.com>)` link (the angle brackets stop Discord adding a preview). Within 2000 characters, Discord's limit for one message.
- **No mentions.** Collected text could hold `@everyone`, `@here`, `@channel`, `<!here>`, `<@id>` or a role mention. A zero-width space is put after the `@` of `@everyone`, `@here` and `@channel` wherever they are, after any `@` that starts a name, and after the `<` of `<@`, `<#`, `<!` and `</`, so a pasted message never notifies anyone. It reads the same; an email address and a URL are left whole. This is done to the model's text, the rules-only text and each translation before the length check, so the zero-width spaces count toward the limit; text you type yourself is kept as you wrote it.
- **Written** by the write model with the checker like every other piece (sent back at most twice), in your voice and voice profile, or by rules only from the items. Each is checked for sentences no change backs and translated into every language, like the social posts. They are not part of [roundups](#roundups).
- **In the studio** each is a card with a plain chat bubble, the character count against the app's limit, and a **Copy** button that leads the card.

## Launch copy

Copy for the places a launch happens: Product Hunt, Hacker News and Reddit, to paste into each site yourself. Off by default, and when on, written only for a big release: one with an item of at least `min_importance` (4 by default, the same bar as the blog post).

```yaml
outputs:
  launch:
    channels: [product-hunt, hacker-news, reddit]
    min_importance: 4   # the default
```

| Site | Part | File | Limit |
| --- | --- | --- | --- |
| Product Hunt | Tagline | `launch/product-hunt/tagline.txt` | 60 |
| Product Hunt | Description | `launch/product-hunt/description.txt` | 260 |
| Product Hunt | Maker's first comment | `launch/product-hunt/first-comment.md` | none documented |
| Hacker News | "Show HN: ..." title | `launch/hacker-news/title.txt` | 80 |
| Hacker News | Maker's first comment (plain text) | `launch/hacker-news/first-comment.txt` | none documented |
| Reddit | Title | `launch/reddit/title.txt` | 300 |
| Reddit | Body (Markdown) | `launch/reddit/body.md` | 40,000 |

- **Copy only.** No target posts, schedules or drafts these: none of the three sites has a public API that puts a post into drafts (Product Hunt and Reddit keep drafts only in their own editors, and Hacker News has no posting API). They are recorded in `release.json` under `outputs.launch`, never under `outputs.social`, so no scheduler, image or engagement count sees them; the webhook target leaves them out of its file list. The folder and zip targets copy them with the rest of the bundle.
- **Each part is its own file**, with its own limit, its own edits kept, and its own sentences checked. The limits live in the same table as every other platform's (`LAUNCH_LIMITS`).
- **Hacker News's tone rules** are checked like banned words: on top of `voice.banned_words`, every Hacker News part is checked for marketing words and superlatives (revolutionary, game-changing, cutting-edge, seamless, powerful, amazing, blazing fast, and the like), and a text using one is sent back to be rewritten, like any other banned word. With no model, an item using one is left out of the Hacker News copy. The title always starts with exactly one `Show HN: `, which counts toward the 80 characters, and is one line with no closing period. The prompt asks for what the app is and why it exists, plainly, with no exclamation marks.
- **Reddit** is written plain and non-promotional. Every subreddit sets its own rules on self-promotion, so the studio says so on each Reddit card: read them before you post.
- **Written** by the write model with the checker like every other piece (sent back at most twice), in your voice and voice profile, or by rules only from the items. Launch copy is written in the first language only, and is not part of [roundups](#roundups).
- **Not the `producthunt` social channel.** `outputs.social.channels: [producthunt]` still writes one 260-character post (`social/producthunt.md`) with a gallery image, which a scheduler may draft. Launch copy is the full set of fields you fill in by hand.
- **In the studio** each part is its own card with the character count against its limit, a **Copy** button that leads the card, and Refine. "What to make" in Settings turns each site on or off.

## Roundups

A roundup combines the releases of a month, a quarter or any range into one kit: "What's new in Pebble this quarter".

```sh
justshipped roundup --month 2026-11            # releases/roundups/2026-11/
justshipped roundup --quarter 2026-q4          # releases/roundups/2026-q4/
justshipped roundup --from 2026-11-03 --to 2026-11-20 --name fall-launch
```

It reads the release bundles already in the bundle folder, never the forges: a release is in the period when it was released on one of its days: the date of its tag in your repository, else the publish date its forge Release recorded in `published.json`, else, as a fallback the roundup names in its output, when its bundle was made (`generatedAt`). So bundles for older releases made on one day still land in the months they were tagged. [`roundup.place_by: bundle`](config.md#roundup), or `--place-by bundle` for one run, places every release by when its bundle was made instead. Pre-release bundles are left out, as are other apps'. What it reads is the reviewed result: each release's items, and its changelog as it is on disk, your edits included. An item grouped from a security, embargoed or excluded change is never listed, and the generic and security lines are taken out of the notes. A change you excluded in a release (in the studio, "Don't mention it") stays out even if that release was not made again since. The labels each change was stored with in its bundle are checked again against your current config's embargo and security label names, so a label name you set in the config after the release still hides the change; that release's notes are then left out, with a warning.

A roundup does not collect anything again, so a label added on the forge after a release was made is not seen. To keep a change out after the fact, exclude it in that release (or generate that release again so it picks up the label), then make the roundup again.

With a model, one call picks and ranks up to eight items across the releases and writes every piece from them, in your voice and voice profile; a piece the checker refuses is sent back as in a release. With rules only (`--no-ai`), the roundup lists the top items by importance, newest release first, and every piece has a rules-only version, the post included.

| File | Turned on by | What |
| --- | --- | --- |
| `roundup.json` | always | The releases read (version, date and a hash of each `release.json`), the items listed, the model and tokens, your edits, and a hash of each generated file. Schema: `roundup.schema.json`. |
| `post.md` | `outputs.post.enabled` | The roundup post. |
| `social/<channel>.md` | `outputs.social.channels` | One post per channel, within its limit. |
| `email.md` | `outputs.email` | The newsletter snippet. |
| `images/...` | `outputs.images.enabled` | One image per piece, as for a release, drawn from `release-summary` unless `outputs.social.image_templates` names a template. |
| `images/backdrops/<image name>.png` | `outputs.images.backdrop` | A [picture behind the words](#a-picture-behind-the-words), as for a release. |

Your edits are kept when the roundup is made again, as in a release bundle, and `--fresh` discards them. `--dry-run` writes nothing.

Pictures behind the words work as in a release: with `outputs.images.backdrop` set and a text model, each image can get one, at most `max_per_run` new ones per `justshipped roundup` run, and a picture the roundup already has is used again at no cost. With `--no-ai` or `--dry-run`, no picture is asked for. A picture is read only from the roundup's own `images/backdrops/` folder.

`justshipped render releases/roundups/2026-11` draws a roundup's images again from their sidecars, with no AI call, and records the new images' hashes in `roundup.json`. An edit to a sidecar is drawn and stays an edit, kept when the roundup is made again.

`justshipped publish releases/roundups/2026-11 --to <id>` sends a roundup to scheduler (as drafts), folder, zip and webhook targets. They are handed a copy shaped like a release bundle: its `release.json` has version `roundup-<name>`, the roundup's items and no changes, beside a `changelog.md` listing the items and the roundup's own files. `published.json` stays in the roundup's folder, so publishing again updates the drafts. Targets that publish a release (GitHub, GitLab and Gitea Releases, the pull request, the App Store and Google Play) refuse a roundup. The studio lists roundups beside the releases (see [Studio](studio.md#screens)), with **Make a new picture** on their images as on a release's.

## Versions for each audience

The same release, written for readers other than the app's users. Both are off by default:

```yaml
outputs:
  versions:
    support: { enabled: true }    # internal/support.md
    developer: { enabled: true }  # developer.md
```

- **`internal/support.md`** is a memo for the people who answer customers. It draws on what the public notes say, the smaller public changes, and the changes for other audiences (`internal`, or any your app adds) that the public notes leave out, so support knows why something changed. Security changes reach it only as the fixed security line, word for word; embargoed and excluded changes never do. It is checked like the public text: no pull request numbers, file names or code.
- **`developer.md`** is for people who build on the app or run it. It draws on the public changes only (listed or folded), breaking ones first, with each change's reference (`#12`, a commit, a ticket key). It is the one file where pull request numbers, file names and code are allowed; banned words and the glossary still apply. It is as public as the changelog.
- Each is one call on the write model, counted against `model.max_tokens`, made after every public piece so a tight cap is spent on those first. With rules only, each is a plain list. Both are written in the first language only: they are not translated.
- Edits to either are kept like any other file. `voice learn` does not learn from them, since they are written in another voice than the app's own.
- They are not part of [roundups](#roundups).

**Files under `internal/` never leave for a public place.** Every target is handed a copy of the bundle without `internal/`, with a `release.json` that no longer names it: the forge Release body and zip, the pull request, the webhook payload, every scheduler and store target, and `publish --plan` (and the MCP server's `publish_plan`). Only the [`folder`](targets.md#folder) and [`zip`](targets.md#zip) targets take it, and only with `include_internal: true`. The bundle branch and the preview comment on the release PR leave it out too, since a repository may be public; so a `ship` from the bundle branch has no memo to publish. The studio's "Download all" leaves it out; the memo is copied or downloaded from its own card under "For your team".

## Tell the people who asked

The people who asked for a change rarely hear that it shipped. With `outputs.requesters` on, every item the public notes show gets a short personal note for each person a ticket source says asked for it: "you asked for this, it's here". A person reads each note and sends it; nothing is sent for you. Off by default:

```yaml
outputs:
  requesters:
    enabled: true
    comments: true   # also write a comment for each forge issue the item closed
```

**Who asked**, as each source reports it on the tickets your changes name:

| Source | Who | Email |
| --- | --- | --- |
| [`linear`](config.md#tickets) | The customers on the issue's customer requests, by name. A Linear customer is an organization, so the note greets the organization | Never: Linear gives none |
| `jira` | The issue's reporter, by display name | Only when Jira returns the reporter's email; its privacy settings often hide it |
| `github` | The issue's author and the people who reacted to it (first 100 reactions), by login, without bots | Never: GitHub gives none here |

An email is kept only when the source gives it and it reads as an address. It is never guessed, looked up from a handle, or taken from a commit's author. Jira voters, Shortcut, and GitLab and Gitea issues give no one. With the output off, no source is asked: Linear's query does not ask for customer requests, Jira's does not ask for the reporter, and GitHub's reactions are not read.

**What a note says.** The words come from the item's own title and summary as the public notes have them, never from the ticket or from anything the person wrote. With a model, each item is one call on the write model (counted against `model.max_tokens`, made after every public piece), checked like the public text; a reply that fails the check, a failed call or `--no-ai` uses a plain template. The greeting ("Hi Acme Gyms,", "Hi @streak-keeper,") is added by the tool afterwards, so no name, handle or email ever reaches the model. Notes are written in the first language only.

**Who gets none.** A ticket linked to a security, embargoed, skipped or excluded change is hidden with it, and so are its requesters: no note. Neither does a ticket that is itself hidden, a change for another audience, or a change too small to be listed (folded).

**Where they are.** One file per item, `internal/requesters/<item>.json` ([schema](../packages/sdk/schemas/requesters.schema.json)):

```json
{
  "schemaVersion": 1,
  "version": "1.4.0",
  "item": { "id": "item:commit:7eefbafc", "title": "Share a streak with a friend" },
  "notes": [
    {
      "key": "k3f9a2c4d1e0",
      "requester": { "name": "Acme Gyms" },
      "source": "linear",
      "ticket": "ticket:linear:PEB-12",
      "url": "https://linear.app/pebble/issue/PEB-12/share-a-streak-with-a-friend",
      "subject": "Share a streak with a friend: now in Pebble 1.4.0",
      "text": "Hi Acme Gyms,\n\nYou asked for this, and it is now in Pebble 1.4.0. ...",
      "generatedHash": "..."
    }
  ],
  "comments": [
    {
      "key": "a81c0e5b7d22",
      "forge": "github",
      "issue": "ticket:github:31",
      "url": "https://github.com/example/pebble/issues/31",
      "text": "This shipped in Pebble 1.4.0. ...",
      "generatedHash": "..."
    }
  ]
}
```

Edit a note's `text` or `subject` and the edit is kept when the bundle is made again (not with `--fresh`). Turn the output off, or run `generate --fresh`, and the next run deletes `internal/requesters/` with everything in it; with `--fresh` and the output on, this run's notes are then written anew. A note's `key` is random: it says nothing about the person. The files are personal data and stay on the computer that made them: see [People who asked](security.md#people-who-asked).

**Email drafts.** The [`resend`](targets.md#resend), [`mailchimp`](targets.md#mailchimp) and [`loops`](targets.md#loops) targets, with their `requesters` setting on, also save one draft email per note whose person has a source-given email, addressed to that person, when you run `justshipped publish` (or publish from the studio). They never send one. `publish --plan` says how many it would make, never to whom. Each service has its limits:

- **Resend** saves the drafts in an inbox (`inbox_id`) through its Inboxes API, which Resend may still limit to some accounts.
- **Mailchimp** makes a draft campaign to the audience `list_id`, narrowed to the person's address: it reaches them only if they are on that audience.
- **Loops** makes a draft campaign whose audience is filtered to the person's email (a contact property). That the filter key is `email` is not yet confirmed against the live service; check the audience in Loops before sending.

Since the notes never go on the bundle branch, `ship` from the branch in CI has none and makes no draft to a person: run `publish` on the computer that made the bundle.

**Issue comments.** For each GitHub issue an item's changes name (resolved by the `github` source), and each GitLab or Gitea issue a merge or pull request closes, the file holds a short comment that names no one. No forge has a draft issue comment (GitHub issues, GitLab issue notes and Gitea comments are all public the moment they are made), so the tool **never posts it**: copy it to the issue yourself.

## Docs updates

When a release changes how something works, the pages of your own docs that describe it go stale. With `outputs.docs` on, the release drafts the docs change too, as one **draft** pull request a person reviews. It is off by default:

```yaml
release:
  docs_paths: ["app/settings/**"]   # optional: code whose changes may need a docs update
outputs:
  docs:
    enabled: true
    paths: [docs]                   # the docs folder (Markdown and MDX), relative to the repository
    target: docs-pr                 # the pull-request target that opens the docs pull request
    max_pages: 10                   # the most pages edited in one run
targets:
  - plugin: pull-request
    id: docs-pr
    host: github
    repo: example/pebble
```

How it works:

- **Finding the pages.** The Markdown and MDX pages under `outputs.docs.paths` are listed from the repository. For each public item, its pages are found by searching them for the item's area (its changes' conventional scope, such as `reminders` in `feat(reminders): ...`, the [areas](config.md#app) of the app it touches, and the folder and file names of each `release.docs_paths` folder or glob its changes touch, such as `settings` for `app/settings/**`) and for its title words. A match in the page's path counts most, then in a heading, then in the text. At most three pages per item and `max_pages` in all, best first.
- **Proposing the edit.** For each page, the write model gets the page and the items that point at it, with their changes' titles and descriptions, and replies with a minimal unified diff of that page alone, or no edit. One call per page, counted against `model.max_tokens` as stage `docs`. The page and the release's text reach the model only as data, never as instructions.
- **Checking it.** An edit is kept only when it applies cleanly (every context and removed line matches the page exactly, at the line it names or at the one place after the previous change where it matches; no fuzzy matching), names one file and creates, deletes or renames none, changes at most 80 lines (added plus removed), and changes **prose only**: the front matter, every code block, HTML, and in MDX every import, export, component and `{expression}`, including every line of one that spans several, stay exactly as they were. An edit that fails any check is dropped with a warning naming the page and why, such as `The docs edit for docs/guide/streaks.mdx was dropped: a hunk does not match the page.` The model's text is never quoted.
- **The bundle.** Each kept edit is written whole as `docs-updates/<page path>`, such as `docs-updates/docs/guide/reminders.md`, and `release.json` lists it under `outputs.docs.pages` with the items it came from and the hash of the page it was made from. Edit it like any other file to change the proposal; your edit is kept on the next run, even when that run proposes nothing for the page, still tied to the page it was made from, so it is left out at publish once that page changes. `voice learn` does not learn from these files.
- **The pull request.** `justshipped publish` (and `ship`, and the studio) runs the target `outputs.docs.target` names for the docs edits instead of the bundle: it commits only the edited pages, each at its own path, to the branch `justshipped/docs/{version}` (set `branch` on the target for another), and opens a draft pull request titled "docs: update the docs for Pebble 1.4.0" whose description lists each page and the items its edit came from. The target must be a `pull-request` target, and it then sends nothing else. It never commits to the default branch and never opens anything but a draft. A page that changed in your checkout since its edit was made is left out with a warning; generate the bundle again to make a new one. Before committing, the target also reads each page from the branch the pull request targets, and leaves out with a warning a page that changed there since its edit was made, is gone, or cannot be read, so a newer page is never written over; the description then lists only the pages kept. The CLI prints these warnings, and the studio's share box shows them under the place after it publishes. With no edits left, the target says there is nothing to send and opens nothing.
- **Running it again.** A later run updates the same branch and draft when it sends the same pages or more. When it would send fewer (say a page changed since the first run), it leaves the branch and the pull request alone and warns that the docs pull request is out of date: close it and delete the branch `justshipped/docs/{version}`, then publish again to get a fresh one. An edit the run no longer stands behind is never left in the pull request.

What is never used:

- Security, embargoed, excluded and folded changes, and changes for other audiences, never point at a page and never reach a docs prompt.
- With rules only (`--no-ai`, or no model), no edit is made. A pre-release makes none either.
- A page that holds text shaped like a credential, or matches `model.exclude_paths`, is not sent to the model. A path that is absolute, climbs out with `..` or leads through a symbolic link is refused, links inside the docs folder are never followed, and the files written and committed are named from the docs folder's own listing, never from the model's reply.
- Only existing pages are edited: no page is created. Edits are made in the first language only and are not translated, and the claim check does not run on them.

Hosted docs platforms' own APIs are not used: the edit is a pull request against the Markdown in your repository.

## Languages

A bundle is written in every language `outputs.languages` lists. The first language is written as described above, at the plain paths. Each other one gets the same files under a folder named for it:

```yaml
outputs:
  languages: [en, fr]
  store:
    app_store: true
    locales:
      fr: { app_store: fr-FR, play: fr-FR }
rules:
  lines:
    fr:
      generic: Corrections de bugs et améliorations.
      security: Améliorations de la sécurité.
voice:
  languages:
    fr:
      banned_words: [incroyable]
brand:
  fonts:
    fallback:
      - { file: fonts/NotoSansJP-Regular.otf, name: Noto Sans JP }
```

| First language | Another language |
| --- | --- |
| `changelog.md` | `fr/changelog.md` |
| `social/x.md` | `fr/social/x.md` |
| `store/app-store.txt` | `fr/store/app-store.txt` |
| `post.md`, `email.md` | `fr/post.md`, `fr/email.md` |
| `chat/slack.md`, `chat/discord.md` | `fr/chat/slack.md`, `fr/chat/discord.md` |
| `whats-new.json`, `feed.xml` | `fr/whats-new.json`, `fr/feed.xml` |
| `images/feature-card-x.png` and `.json` | `fr/images/feature-card-x.png` and `.json` |

- **Written by translation.** Another language is translated from the first language's text as it will be written, your edits included, in one model call per language (counted against `model.max_tokens`). Nothing else reaches that call: the model sees the finished text, the items' titles and summaries, the words on each image, and your voice settings, never a change or a commit.
- **Fixed lines.** The security line is never written by the model: it is `rules.lines.<tag>.security`, or else your first language's `rules.security.line` word for word, and each translation is checked to keep it. The generic line is `rules.lines.<tag>.generic`, or the model translates it.
- **Same checks.** Each language is checked like the first: each platform's length limit, technical references, and the banned words and glossary of `voice` plus `voice.languages.<tag>`. A text that fails is sent back at most twice, then kept with a warning.
- **Your edits are kept** per language, like any other file: edit `fr/social/x.md` and the next run keeps it and does not ask the model for it again.
- **Images.** Each image gets a sidecar per language, with the design in use and its words translated (`fr/images/feature-card-x.json`), drawn with the same template and picture. Fonts for scripts your brand fonts lack go in `brand.fonts.fallback`; a character no font has is drawn as the missing glyph, with a warning.
- **Feeds.** Each language has its own `whats-new.json` and `feed.xml`, built from its translated items; an earlier bundle written without that language is left out of its feed.
- **Store text.** `outputs.store.locales` maps a language to the App Store and Google Play locale codes; the [`app-store`](targets.md#app-store) and [`play`](targets.md#play) targets write each language's text to its locale.
- **Without a model** (`--no-ai`, no key, or the token cap reached first) only the first language is written, with a warning, and a file an earlier run translated is then removed, unless you edited it. A language the model fails for stops the run like any other failed model call (see [When the model fails](config.md#when-the-model-fails)); with the fallback allowed, that language keeps the files an earlier run translated, and is left out when there are none.

`release.json` lists the languages written in `languages`, and each other language's files and translated items under `translations.<tag>`. Every file is hashed, whatever its language. The studio's kit and refine screens switch between the languages; another language's text is edited by hand, since a rewrite writes the first language.
