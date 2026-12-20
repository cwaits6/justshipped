# Studio

The studio is a local web app for refining a bundle. It reads and writes the bundle folder with the same code as `justshipped generate`: there is no database, and the bundle stays on your computer. Two things send data out: writing a file again with a cloud model sends release information to that model (see [Security](security.md#what-is-sent-to-a-model)), and publishing sends the bundle to a target.

```sh
justshipped studio          # prints http://127.0.0.1:4800/?token=...
justshipped studio --open   # also opens the studio in the browser
justshipped studio --port 4900 --config pebble.config.yaml
```

Make the first bundle with **New release** in the studio, or with `justshipped generate`. Stop the studio with Ctrl+C.

Open the studio with the link it prints. The link carries a token made fresh each time the studio starts; the studio trades it for a cookie that only your browser holds, then shows the clean address. A request without that token or the cookie gets 401 from the studio's API, even on `127.0.0.1`. One limit: the browser also sends the cookie to other servers on `127.0.0.1` that it visits, whatever their port, so a local server you open in the same browser while the studio runs could receive it. Treat the printed link like a password until you stop the studio. A restarted studio has a new token: open its new link.

`--open` (and the MCP server's `studio` tool) does not put the token on the command line of the program that opens the browser, where another user on the computer could read it. It writes a small page into a new temporary folder only you can open, opens that page, which hands the token to the studio, and deletes it once used or when the studio stops.

## Screens

The studio opens on the newest release's **launch kit**. The rail on the left lists every release with its state ("Ready to share" or "Shared"), **New release**, then Brand kit and Settings. With no release yet, the page says "No releases yet" and offers **New release** too.

| Screen | What you do there |
| --- | --- |
| Launch kit | See every piece made for the release, each drawn the way its platform shows it: social posts with their images, the blog post and the newsletter with their header images, the changelog, App Store and Google Play text against their limits, Slack and Discord messages in a plain chat bubble with their character count and a **Copy** button that leads the card (they are only ever pasted by hand), the launch copy for Product Hunt, Hacker News and Reddit with one card per part (its count against the site's limit and a leading **Copy** button; each Reddit card reminds you to follow the subreddit's rules on self-promotion), and the site feed. Above the kit, **Is it ready?** lists what is still missing from the launch, the same list as `justshipped check` and the preview comment (see [Is it ready?](release-flow.md#is-it-ready)); it is read again after each edit and fixes nothing for you. When it says files were written by rules (`written-without-model`), **Try the model again** asks the model for those files only, as `justshipped generate --retry-fallbacks` does, and leaves the rest of the kit as it is. Each card shows one state (see [Card states](#card-states)), with flagged sentences counted beside it ("1 flagged"), how many comments it has, and Copy text, Download image and Refine. Once a review has started, the kit says how many pieces are approved (see [Reviewing with your team](#reviewing-with-your-team)). A platform turned on in Settings that this release has no piece for yet gets a line above the cards, "Bluesky post is on but not written yet for 1.2.0", with **Write it now** (see [Writing a piece you just turned on](#writing-a-piece-you-just-turned-on)). **Download all (.zip)** downloads the bundle; **Share…** shows what each target would do, sends drafts to the ones you pick, and has **Push to release**. **Choose platforms**, beside "Your kit", opens Settings at What to make. With [versions for each audience](outputs.md#versions-for-each-audience) turned on, **For your team** below the kit holds the notes for support and sales and the developer notes, each with Copy text and Refine (by hand: no rewrite). They are written in the first language only. The notes for support and sales are never part of **Share…** or **Download all**. |
| Refine | One piece at a time: its live preview on the left, its text on the right with a character count, **Rewrite** (shorter, warmer, more detail, or your own words), **Save**, **Reset to AI version** and, after a rewrite was kept, **Undo last rewrite**. A rewrite is shown beside the text it replaces until you keep or discard it (see [Rewrites: before and after](#rewrites-before-and-after)). A piece with an image has **Edit this image**: its **Designs** as thumbnails to pick from, and its headline, supporting line and other words, with the preview redrawn as you type. Click the words on the preview to jump to their box. When the image has a picture behind its words, **Picture behind the words** turns it off and on (a switch, so the space bar works too). With an image model set up (`outputs.images.backdrop`), **Make a new picture** asks it for one new picture for this image, saves it and draws the image again; the note under it says it uses your image model and may cost money, the button waits while the picture is made, and a failure is shown in plain words. **See it on** shows the image in the other places it appears: uncropped, in Instagram's profile grid, or as the card a shared blog post unfurls into. **Alt text** under the words is what a screen reader says for the image, built from its words and following them as you type until you edit it yourself (at most 1000 characters; see [Alt text](outputs.md#alt-text)). A social post written as a thread shows each post of the thread in order on its kit card and in Refine, each with its count against the platform's limit. **Update image** saves the design and the words and draws the image again, no AI needed; the kit card then shows it, and it is kept when the kit is made again. The changelog is edited paragraph by paragraph. When the open file was edited by hand and the release has moved on since, **Behind the release** lists the items in this release that this file does not mention, and the items it may still mention that the release no longer lists on their own (see [When an edited file falls behind](#when-an-edited-file-falls-behind)). **Review** approves the piece or asks for changes, and holds its comments (see [Reviewing with your team](#reviewing-with-your-team)). |
| What's in this release | Behind **Review →** on the kit: every change in one of four groups (Highlights, Also new, Bundled as the generic line, Not mentioned), each with **Why?** and **Move**. Security and embargoed changes stay put ("Kept private on purpose"). Above the groups sit two lists, folded until opened: **Unsure**, each change whose place or wording is a close call, with why, and **Left out**, each change that did not reach the notes, with its reason ([Left out and unsure](outputs.md#left-out-and-unsure)). They read the record in `release.json`, so a bundle made before it was recorded shows neither, and a change you have moved drops out of them at once. Titles and reasons are shown as plain text. The studio runs on your computer, so security changes are named here, as they are in the groups. **Rewrite with these choices** asks first, then makes the kit again the way `justshipped generate` does: all the text whose items or settings changed (a piece nothing changed for keeps its words, see [`review.unchanged_pieces`](config.md#review)), and every image drawn again. Your own edits are kept, text and image words alike. While the rewrite runs, the bar names the stage it is at ("Rewriting: Writing 9 items..."); afterwards it says "Done. The kit was rewritten with your choices." until you move another change. With an image model set up (`outputs.images.backdrop`), the question says new pictures may cost money: a picture the release already has is used again for free, and new ones stay within `max_per_run`. The kit cards and Refine then show the new images. |
| Renaming an item | On the same screen, each change that is listed in the notes on its own has **Rename** beside **Why?** and **Move**. It opens the item's name (one line, at most 120 characters) and its description (at most 600) for you to write yourself; a name of several lines, one with control characters, or one shaped like a credential is refused. **Save** records your words for the item (the same record `justshipped item edit` makes, in `release.json`), and the row says the kit uses them once it is rewritten. After **Rewrite with these choices**, every piece calls the item by your name: the changelog, the post, each social post, the store text, the email, the chat and launch copy, the image words and the translations; the model may shorten the words around the name, never the name. A piece you edited yourself is kept as you left it; when it still uses the old name, its Refine screen lists it under **Behind the release**, and the run and `justshipped check` say so too. **Use the tool's words** removes your words, and the next rewrite writes the tool's own again. A change kept private, held back or left out has no **Rename**. With `review.item_renames: mark` a rewrite keeps the tool's words and only reports the rename as not applied; see [config](config.md). |

Once a release is shared, its state is "Shared" and the kit says "Shared as drafts — nothing is posted until you say so". Under **Is it ready?** the kit then shows the **Launch checklist**: what still needs you. It is the same list `justshipped publish` and `justshipped ship` print and `ship` posts on the release's merged pull request (see [The launch checklist](targets.md#the-launch-checklist)):

- each draft a place made, with **Open** leading to it (and a scheduler's review link where it gives one);
- each piece to paste or upload by hand (Slack, Discord, Product Hunt, Hacker News, Reddit, the clips), with a **Copy** button for text;
- the store submission;
- the pieces held back because they are not approved, and the open warnings.

Tick a box when a step is done. Ticks are kept in the bundle's `launch-checklist.json`, so they are still there after a restart, after sharing again, and on the command line. The checklist never posts anything: it lists and links. Text and links in it come from the services and the bundle, so they are shown as plain text, and only a plain `http` or `https` address becomes a link. Which sections appear is set by `publish.checklist.sections`, and `publish.checklist.enabled: false` turns the checklist off (see [`publish`](config.md#publish)). A roundup's checklist is written to its folder and printed by `publish`; the studio does not show it.

When a place fails part-way through **Share…** (a scheduler that saved the X draft and was refused the Bluesky one, say), the drafts it had made are still recorded in `published.json` and listed on the checklist. Sharing to it again updates those drafts and creates only the ones that are missing.

**Roundups** (made with [`justshipped roundup`](outputs.md#roundups)) are listed in the rail under their own heading, below the releases, by their period in plain words ("November roundup", "Q4 roundup") with their state and the day they were made. A roundup opens on the same launch kit and refine screens as a release: its blog post, social posts and newsletter with their images. It has no changelog, store text, feed or review screen, since it is made from releases already reviewed. Editing, **Rewrite**, **Reset to AI version** and **Update image** work as for a release, and edits are kept when `justshipped roundup` runs again. **Share…** sends it the way `justshipped publish <roundup folder>` does: places that publish a release (GitHub, GitLab and Gitea Releases, the pull request, the App Store and Google Play) are shown as Not available, with why, and there is no **Push to release**. **Picture behind the words** and **Make a new picture** work on a roundup's images as on a release's: the picture is saved in the roundup's own `images/backdrops/` folder, and the note says it uses your image model and may cost money.

## New release

**New release** (`#/new`) makes a release's first bundle, as `justshipped generate` does, so a release can be started without a terminal. The page fills in the version and range the tool detects from your tags (the same as `generate` with no arguments); change any of them, or fill them in when nothing could be detected (the page says why, such as "HEAD has no release tag"). A version is a semantic version such as `1.4.0` or `2.0.0-beta.1` (a leading `v` is dropped); **From** and **To** are a tag, a branch or a commit. Anything else is refused before it reaches git or names a folder: a value starting with `-`, a range (`..`), spaces or other characters a ref does not have.

With an AI model set up, the page offers **Estimate cost** first. It asks the model to sort and group the changes, as `generate --dry-run` does, counts what the rest of the run would send, and shows "About $0.04 to $0.31." (or that the cost is not known, when a model it would call has no known price). Only then does **Generate (about $0.04 to $0.31)** appear. `studio.new_release.estimate: never` leaves the estimate out (see [`studio`](config.md#studio)); the page then says the run may cost money and shows **Generate**. Otherwise the studio makes no run that calls a model without the estimate for that version and range (as they resolve now: a new tag or a moved branch needs a new estimate) and the model settings it priced: if a model was set up after the page opened, **Generate** answers "Estimate the cost first." and the page offers **Estimate cost**. With no model the page says the release is written by rules at no AI cost. The run never starts without your click, and `model.max_estimated_cost` still applies to it as it does to `generate`.

While the run goes, the page shows its stage ("Sorting 12 changes..."); when it is done the studio opens the new release's launch kit. A failure is told in plain words, such as the release range not being found or the cost limit; a failure the studio cannot put plainly says to run `justshipped generate` in a terminal for the details, so no collected text and nothing git printed reaches the page. A version that already has a bundle is refused: open it and use **Rewrite with these choices** there. One release is made at a time, through the same queue as every other change to a bundle, and a second **Generate** while one runs is refused.

## Settings

**Settings** edits the config file. **What to make** comes first: each platform you post to (LinkedIn, Instagram, X, Bluesky, Mastodon, Threads, Facebook, Product Hunt, and any of your own from the config), the blog post, the newsletter, App Store and Google Play text, Slack and Discord messages, Product Hunt, Show HN and Reddit launch copy, the site feed, and images, each on or off. A piece that is off is not made at all, here, on the command line or in CI, because they all read the same config. Then **Languages, notes for the team and video**: the languages to write (`outputs.languages`, the first is written first and the others translated from it), the support memo and the developer notes (`outputs.versions`), and the plain values of video: on or off, the shapes and the longest clip (`outputs.video.enabled`, `shapes`, `max_seconds`). **Review** sets the review gate (`review.require_approval`), how the Site feed is approved, sharing approvals on the bundle branch, and what a run does with an edited file, a renamed item and an unchanged piece. Then app, voice, brand, rules, and each configured plugin's settings, drawn from the plugin's own schema.

In Settings → Model, **Diff limits** sets the three caps on what **Send diffs to the model** sends (`model.diff_limits`: the largest diff of one file, of one change, and the most diff text in one run, in bytes; 4000, 12000 and 100000 by default), with the rough cost beside them. **Words a user sees** turns the `visible` list on or off and sets how many entries one change keeps (`model.visible_text`, see [Configuration](config.md)). Both stay editable while diffs are off, so they can be set before turning it on, and say that they do nothing until it is. Each value is checked as the config checks it (a whole number more than 0; 1 to 50 entries) before anything is saved, and saving writes plain numbers and on/off values into the config file like any other setting.

**Add a source** (under "Where changes come from") and **Add a place to share** (under "Places to share") add one entry to the config: pick a plugin that ships with Just Shipped from the list, fill in its settings form, and **Add**. It is written to the file at once, after the list's other entries, with the file's comments kept; a list the file does not have yet starts from its default, so adding a source keeps `git`. A key is named by the environment variable that holds it (a setting ending in `_env`), never typed in: a value shaped like a credential, an env var name with other characters, and a setting named like a secret (`token`, `api_key`, `password`, ...) that does not end in `_env` are refused, and so is a setting the plugin does not have (a misspelt name would be saved and never used). Unsaved edits to the list's other entries stay, and **Save settings** sends them. A second entry of a plugin the list already has needs a name of its own. The list offers only first-party sources and targets that run no command; `exec` and plugins from npm are never offered, and the server refuses them whatever the page sends.

A settings save does not wait behind a rewrite, a **New release** or a share that is running: it is written at once, and a run that is going keeps the config it started with. The next run uses the saved settings. Comments in the YAML file are kept. A setting ending in `_env` shows whether that environment variable is set, never its value.

Settings never adds or changes a setting that runs a command or loads code, the add lists included: `plugin: exec` sources and targets (their `command`, `env`, `timeout_ms`, `max_output_bytes` and `capabilities`), a source or target plugin that does not ship with Just Shipped, `outputs.video.plugin` and `outputs.video.settings` (where `ffmpeg_path` lives), `outputs.video.voice_over`, the `outputs.images.backdrop` and `outputs.screenshots` plugins, recorded demo flows (`outputs.demos.flows`) and turning on `outputs.demos.from_pull_requests`, and `.tsx` and `.jsx` image templates. Saving such a change is refused with a message naming the setting, and nothing is written. Change them by editing `justshipped.config.yaml` by hand, so only someone who can change the repository's files decides what runs on this computer. Everything else saves as usual, and an entry like this already in the file is kept, sent back unchanged, or removed. The template editor's **list it in your settings** works for `.template.json` templates, which are read as data and never run.

In Settings → Voice, **Your voice profile** shows the notes on how you write that Just Shipped follows each time it writes (`justshipped.voice.md`, see [Learning your voice](config.md#learning-your-voice)). **Learn from my edits** sends the words you changed in past releases, with what they replaced, to your AI model and nowhere else, and shows the suggested profile as changes to yours: lines marked + are new, lines marked − would go. **Save this profile** saves it, **Edit before saving** puts it in the box to change first, and **Not now** drops it. The profile is saved on its own with **Save profile**, never with the rest of the settings and never without you asking. Settings never sets or changes `voice.profile`, the file **Save profile** writes to: change it by editing the config file by hand. **Save profile** writes only a `.md` file, never the config file, nothing under `.git` and nothing through a symlink, even when the config names such a path.

In Settings → Brand, **Find my brand** looks through your project for your logo, colors and fonts (the same search as [`justshipped brand`](config.md#finding-the-brand-in-the-repository)). Each value found is shown with a sample and where it was found ("Found in public/manifest.json"), with **Use this** for one value and **Use all** for every one. Picking a value only fills the form: nothing is saved until you save settings. When no brand is set, the launch kit shows one quiet line under "Your kit" pointing to Settings → Brand, saying whether a brand was found in the project.

## Card states

Each card on the launch kit, and the title of its Refine screen, shows one state. When more than one is true, the first in this order wins:

1. **Changes requested**: someone asked for changes in its Review box.
2. **Approved**: someone approved it. An approved piece no longer reads Needs a look or Edited: the approval is for the words as they are.
3. **Needs a look**: its text is empty, or over the platform's limit. The note under the preview says which.
4. **Edited**: you changed its text or its image's words, and the change is kept.
5. The plain state: **Ready**, or **Not reviewed** when `review.require_approval` is on and the piece is one to review.

Flagged sentences (sentences no change backs) are open findings, not a state: the card counts them beside its state ("2 flagged") and the note under the preview says to check them. A piece can be Edited with 1 flagged, or Approved with 1 flagged. Nothing here blocks sharing; `review.require_approval` decides what is sent.

## When the config file changes

The studio reads the config file again for each **Share…** plan and each share, for each rewrite, and each time a page asks for the settings. A change made outside the studio, in an editor or by a `git pull`, applies at once without a restart: a review gate a team lead just turned on holds back unapproved pieces in the next plan, and a target added to the file can be planned. If the file cannot be read, or is not valid, at that moment, the plan or the share says so ("justshipped.config.yaml cannot be used right now, so nothing was planned: ...", naming the setting and line, never the file's text) and nothing is sent. The studio never falls back to the config it started with. With no config file at all the studio uses the defaults it started with; a file that was there and is then removed is an error until it is back or the studio restarts.

An open page also says when the file changed since it loaded: "Settings changed in justshipped.config.yaml since this page opened. Reload to use them.", with **Reload** and **Dismiss**. It looks when the window gets focus and every 10 seconds while it is shown, by a hash of the file's bytes; the file's text is never sent for this. Saving in Settings brings no notice on the page that saved; any other open page shows it. [`studio.config_notice: false`](config.md#studio) turns the notice off; plans and shares read the file either way.

## Writing a piece you just turned on

Turning a platform on in Settings → What to make does not write its piece by itself. Back on the launch kit, each platform that is on and has no piece for the open release gets one line: "X post is on but not written yet for 1.2.0", with **Write it now**. It writes that piece only, through the same write as a piece's **Rewrite**, and saves it as written by the tool (not edited). Every other piece, edited or not, and its file and hash, is left as it is. Launch copy is written part by part. The blog post and launch copy are offered only when an item reaches their `min_importance`, as `generate` makes them. No image is drawn for the new piece: **Rewrite with these choices** or `generate` draws it. The site feed is made with the next full rewrite, and is not offered. Turning a platform on outside the studio counts too, once the page is reloaded.

## Rewrites: before and after

With [`studio.rewrite: propose`](config.md#studio) (the default), **Rewrite** on a piece or on a changelog paragraph writes nothing at first. The old text and the new text are shown side by side, as plain text, with how many tokens the rewrite used when the model says. **Keep** writes the new text to the file, marked as the model's rewrite; **Discard** drops it, and the file, its hash and `release.json` stay exactly as they were, so the piece is not marked edited. If the text changed since the rewrite was made, **Keep** is refused and nothing is written. Proposals are held by the running studio: a restart drops them.

**Undo last rewrite** puts back the text the last kept rewrite of the piece replaced, and the edit record it had: a piece undone to the tool's own text is no longer marked edited, and one undone to your own edit is your edit again. It is refused once the text changed after the rewrite. There is one undo per piece, and it lasts while the studio runs.

With `studio.rewrite: write`, **Rewrite** writes the new text to the file at once, as earlier versions did, says how many tokens it used, and offers **Undo last rewrite**. **Reset to AI version** writes at once with either value, after asking first. A roundup's rewrites are written at once, without the undo.

## Reviewing with your team

Each piece's refine screen has a **Review** box: **Approve**, **Request changes**, and a thread of comments. Pressing the state that is on sets the piece back to not reviewed. Type your name once in **Your name**: the browser remembers it, and it is stored with each approval and comment. Without a name typed, the name from `git config user.name` is offered.

- An approval is for the words that were approved. Editing the piece afterwards, here, in any editor or on GitHub, in any language or in its image's words, sets it back to not reviewed, and the box says so. Save an edit before approving it.
- Comments are shown as plain text. They are never sent to an AI model or to any place you share to, and they are not in **Download all** or the bundle zip.
- Everything is kept in `reviews.json` beside `release.json` (or `roundup.json`), on this computer only. No push puts it on the bundle branch, and Just Shipped never stages or commits it. If your bundle folder is inside the repository, add `reviews.json` to `.gitignore` to keep it out of your own commits too. Under the box, the studio says "Kept on this computer only."
- To review as a team through the release PR, turn on `review.share_on_branch` (see [`review`](config.md#review)). Then **Push to release**, `preview` and `ship` put `reviews.json` on the bundle branch with the rest of the bundle, and the box says so. The branch may be public: use a private repository for team comments.
- **Approve all that have no open findings**, under the approved count on the launch kit, approves every piece that has nothing open on it in one step. A piece with a flagged sentence nobody has checked, with an edited-file warning (it is [behind the release](#when-an-edited-file-falls-behind) or still uses an item's old name), or with changes requested is left for a person, even if it was edited since the changes were asked for. Afterwards the kit says how many pieces it approved and names each one it left, with why: "Approved 12 pieces. Left 2 for you: Blog post (changes requested), X post (1 flagged sentence)." Each approval is for the piece as it is at that moment, signed with your name, so a later edit sets it back like any approval. The button shows once a review has started or approvals are required, and goes away when every piece is approved.
- `justshipped review [bundle]` prints each piece's state, and `justshipped review approve <piece>... [--all] [--by <name>] [--bundle <bundle>]` approves pieces from the command line. It records the same approval this box does (the state, the name, the time and the piece's content), so it also clears the piece's "not backed by any change" warning in `check`. The name is `--by`, else `git config user.name`.
- `justshipped review request-changes <piece>... [--comment <text>] [--by <name>] [--bundle <bundle>]` sends pieces back from the command line, recorded as **Request changes** records it. `--comment` adds one comment to each piece named, as the comment box does: kept as you typed it, at most 4000 characters, shown as plain text, and never run or sent to a model or a target. A comment that is empty, too long or shaped like a credential is refused and nothing is recorded. There is no `--all` for it: name the pieces that need changes.
- **The Site feed** (`feed.xml`, `whats-new.json`) is made from the notes and has nothing of its own to refine, so by default it follows the changelog's approval: approving the changelog approves the feed as it is then, requesting changes on the changelog sends both back, and its card says "Follows the changelog's approval". The approval is still for the feed's own files: a change to the changelog or to a feed file afterwards sets the feed back to not reviewed, until the changelog is approved again. A changelog approved before this was introduced does not cover the feed until it is approved again. With [`review.feed_approval: own`](config.md#review) the feed is its own piece: **Approve** is on its card, **Review** on the card opens its Review box (approve, request changes, comments), and `justshipped review approve feed` works. With `none` it is not a piece to review and is never held back.
- **Sentences to check and later releases.** A flagged sentence that is true of the app whatever the release ("Pebble is a small habit tracker") can be remembered: press **Remember for later releases** beside it under "Sentences to check", or tick **Remember the flagged sentences for later releases** before you press **Approve**. The sentence goes into the [accepted-claims file](config.md#claims) beside your config and stops being flagged at once, in this release and every later one. Commit that file. The tick box is off unless you tick it: approving alone remembers nothing. A sentence you typed yourself is never flagged, so it needs neither.
- With `review.require_approval: true` in the config, sharing sends approved pieces only: in **Share…** a place whose piece is not approved is shown as not available and says which pieces it waits for, and `publish` and `ship` skip it the same way (see [`review`](config.md#review)). It reads the approvals in the bundle folder it runs on, so `publish` on this computer sees them. A run in CI (`ship`, or `publish` on a runner) sees them only with `review.share_on_branch` on; without it every piece waits, and the run says why.
- The clips (**Short videos**) are a piece too: with `review.require_approval` on they are held back until approved. They have no refine screen, so **Approve** is on their card in the launch kit. The approval is for the words on their frames; making the clips again with other words sets it back to not reviewed.
- Roundups are reviewed the same way, **Approve all that have no open findings** included (there only changes requested leaves a piece). A roundup has no changelog to approve.

Approvals are a workflow aid, not access control: anyone who can push the bundle branch or edit the bundle folder can change `reviews.json`.

## Image templates

Settings → **Image templates** (`#/templates`) lists the layouts your images are drawn with: the templates in your project's `templates/` folder and the ones `outputs.social.image_templates` lists, each marked "New images use it", "In use" or "Not in use yet". A template written in code (`.tsx`, `.jsx`) is listed and changed in its file.

To make one without code, **Duplicate** a built-in look (Card, Poster, Minimal, Summary) and give the copy a name. The editor shows a live preview with the words of your newest release and your brand kit, at each platform's size (Square, X, Bluesky and Mastodon, Threads and Instagram, LinkedIn, Facebook and the blog post, Product Hunt, the newsletter). Wide, square and tall images each have their own layout; the size you preview picks the one you change, and **Use this layout for every size** copies it to the others.

- **Words**: the runs of words in order (headline, supporting line, version, app name, the first three new things, or fixed words such as "New release"), moved up and down with buttons, added and removed. For each: where it sits (top, middle, bottom), the heading or body font, size, most lines, color, strength, bold and capital letters. Click the words on the preview to jump to their settings.
- **Look**: the background (one brand color, a gradient, or a picture file from your project under a shade), the picture behind the words on or off, the logo's corner and size and the app's name beside it, alignment, space around the edges and between words, and an accent shape.
- **Template**: the name shown in the studio, and whether it fits each platform's size or is drawn at its own size everywhere.

Colors, fonts and the logo are your brand kit's: the editor picks which of them each part uses, and changing them is done in Settings → Brand. Nothing is saved while you edit. **Review and save** shows the one file it writes, `templates/<name>.template.json`, and for a template that exists, exactly which lines change. It can also list the template in your settings, and draw new images with it first. A file that changed since you opened it is not overwritten. Images already made keep their look until they are drawn again.

## What is saved, and where

Everything you change is saved in the bundle itself:

- Moving a change stores an **override** in `release.json`.
- Editing text saves the file. Because it no longer matches its generated-file hash, it is a text override, exactly as if you had edited it in any editor.
- Comments and approvals are saved in `reviews.json`. It is not a generated file, so making the bundle again keeps it.

So the next `justshipped generate`, on your computer or in CI, keeps your decisions. `justshipped generate --fresh` discards them.

### When an edited file falls behind

A file you edited is kept whole, so it does not change when the release does. After **Rewrite with these choices**, or after a change is merged and the bundle is made again, an edited changelog can lack a new item, or still list one you moved to "Bundled as small fixes", while every unedited piece follows.

The Refine screen for that file, in any language, says so in a **Behind the release** box above the sentences to check:

- **Items in this release that this file does not mention**: new since your edit.
- **Items this file may still mention that the release no longer lists on their own**: removed, or bundled into the small fixes. An item that became private is counted, not named.

Titles come from commits and pull requests, so they are shown as plain text. If the list cannot be read, the screen says so with a **Try again** button instead of showing nothing. The list is the one `justshipped check` reports as `edited-file-missing-items`; the kit's "Is it ready?" shows that finding too. Edit the text and save to bring it up to date (the comparison then starts from the release as it is), or **Reset to AI version** to have it written again. With [`review.edited_files: append`](config.md#review), **Rewrite with these choices** adds the new items to an edited changelog instead of only listing them. See [the release flow](release-flow.md#when-an-edited-file-falls-behind).

Writing a file again needs a model. With no model, one output or one block is left unchanged, and a full regeneration writes by rules only. When a model is set up and its call fails during a full regeneration, the studio shows the cause and leaves the bundle as it was, unless `model.allow_rules_fallback` is on (see [When the model fails](config.md#when-the-model-fails)). A full regeneration draws the images with the same renderer as `generate`, and takes screenshots again when `outputs.screenshots` is set.

## Push to release

In the **Share…** box on the launch kit, **Push to release** commits the bundle's text files to the bundle branch `justshipped/<version>` and pushes with plain git and your own credentials. Files under `internal/` (the notes for support and sales) stay off the branch, which may be public. The team's `reviews.json` goes on it only with `review.share_on_branch` on. That is the branch `justshipped ship` publishes from: see [Release flow](release-flow.md).

When the push fails for a reason git names (no `origin` remote, a refused key or token, a host that cannot be reached, a branch that changed meanwhile, a branch rule), the box says it in one plain sentence, such as "Could not push: This repository has no `origin` remote, so there is nowhere to push. Add a remote, then try again." Git's own text and the remote's address are never shown in the browser. The sentences are listed under [When git fails](release-flow.md#when-git-fails).

### Open a preview's bundle

A release preview's bundle lives on its bundle branch, `justshipped/<version>`. To refine it in the studio, fetch it into the local bundle folder and open it in one step, from the app's repository:

```sh
npx justshipped studio --from-branch 1.2.0
```

The preview comment on the release pull request ends with this command, with the release's version filled in. When the preview ran with `--config <path>`, the command ends with the same `--config <path>`, so the studio opens the bundle folder that preview wrote. It fetches the branch from `origin`, writes its text files and pictures behind the words into `releases/1.2.0/`, starts the studio, and the printed link opens at that release. Images are drawn again from their sidecars when you regenerate or ship. Edit, then **Push to release** to send your edits back to the branch.

**A preview's bundle has no finished pictures until they are drawn.** The branch holds each image's details file (`images/<name>.json`, the template and its words) but not the PNG: `ship` draws the pictures later. The studio shows such an image as **Not drawn yet**, with a **Draw this image** button. It draws the picture from the details file, as `justshipped render` does, with no AI model and no cost, and then shows it. `justshipped render <bundle>` draws them all from the command line.

`justshipped pull 1.2.0` does the fetch alone (add `--json` for one JSON object). Either takes the version the comment names, or the release's tag (`v1.2.0`). Nothing is checked out: your working tree, `HEAD` and branches stay as they are, and only the bundle folder is written.

**Your edits are never overwritten silently.** If the bundle folder holds a file that differs from the branch's and is not simply an older copy of the branch, the fetch stops, changes nothing, names the files, and the studio does not start:

```
releases/1.2.0 has edits justshipped/1.2.0 does not have: changelog.md. Nothing was changed. Push them first (Push to release in the studio), or take the branch's copy with `justshipped pull 1.2.0 --take-branch`.
```

Push your edits first, or pass `--take-branch` (on `pull` or with `--from-branch`) to replace them with the branch's copy. A folder that only holds what the branch held earlier is brought up to date without the flag, and a file only your folder has is left where it is. There is no setting that turns this check off.

If your team starts the CLI another way, set [`review.studio_command.run`](config.md#review) (`bunx justshipped`, `pnpm exec justshipped`, `justshipped`) and the comment names that; `review.studio_command.comment: false` leaves the command out of the comment.

## Publishing from the studio

The studio runs the same targets as `justshipped publish` and records what they made in the same `published.json`, so a draft made in one place is updated, not duplicated, by the other. Scheduler targets only ever create drafts.

## How the posts did

Once a person has posted a draft, the launch kit shows its numbers (views, likes, shares, replies, clicks) on the piece's card, with a link to the post, and a line adding them up for the release. **Refresh numbers** asks the schedulers again: it only reads the posts recorded in `published.json`, and keeps the numbers in `engagement.json` on this machine. See "How the posts did" in [Targets](targets.md).

## Reaching it from another computer

By default the studio listens on `127.0.0.1`, this computer only. To listen elsewhere, pass `--host` with the address other computers will type to reach this one, and set a password; without the password it does not start:

```sh
STUDIO_PASSWORD=... justshipped studio --host 192.168.1.20
```

The browser then asks for the password (any user name); the printed link has no token in this mode. Requests whose `Host` or `Origin` does not name the address the studio is bound to are refused, which is the guard against other web pages reaching it. For the same reason `--host 0.0.0.0` listens on every address but answers 403 to a browser on another computer, whose requests name the computer's real address: bind to that address instead. See [Security](security.md#the-studio).

**The studio speaks plain HTTP.** It has no TLS of its own, so in this mode the password, and everything the studio shows, crosses the network in the clear: anyone who can watch the traffic (shared or open Wi-Fi, another device on the network) can read the password and use your studio with it. The studio prints a warning when it starts this way. Use it only on a network you trust, or put a reverse proxy that ends TLS in front of it.

### Behind a TLS proxy

Keep the studio on `127.0.0.1` (or another address only the proxy can reach), set a password, and let a reverse proxy serve it over HTTPS under its own name. Tell the studio that name with `--allowed-host`, so the browser's `Host` and `Origin` for it are accepted:

```sh
STUDIO_PASSWORD=... justshipped studio --host 127.0.0.1 --allowed-host studio.pebble.example.com
```

Point the proxy at `http://127.0.0.1:4800` and open `https://studio.pebble.example.com`. A name with no port is accepted on any port (the proxy's 443); `--allowed-host name:8443` accepts that port only. Repeat the option for more names. On `127.0.0.1` with no password, the studio wants its session token instead: open the printed link with the proxy's address in place of `http://127.0.0.1:4800`.

| Option | What it does |
| --- | --- |
| `--host <address>` | The address to listen on (default `127.0.0.1`). Any non-loopback address needs `STUDIO_PASSWORD`. |
| `--port <n>` | The port (default `4800`; `0` picks a free one). |
| `--allowed-host <name[:port]>` | Another name the studio is reached under, such as a TLS proxy's. Repeatable. |
| `--open` | Opens the printed link in the browser (not when `CI=true`). |
| `--config <path>` | The config file. |

The studio cannot be shown inside another web page: every answer carries `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'`.
