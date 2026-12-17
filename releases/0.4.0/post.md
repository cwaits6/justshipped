# Just Shipped 0.4.0

This release adds a read-only launch kit, voice-over for clips, and a readiness gate for ships. It also changes a few defaults, so read "Behavior changes" before you upgrade.

## Behavior changes

- **A configured model that produces nothing now fails the run.** The run exits 5, prints the redacted cause, and leaves the bundle untouched. Pass --allow-rules-fallback, or turn on the matching model setting, to let rules write the missing pieces. After a timeout, later model calls are skipped. check reports a new written-without-model finding.
- **generate --dry-run is cheaper.** With a model, it stops after classify and group and prints an estimate for the write stages. Use --dry-run=full, or set the model's dry run setting to full, for the old behavior. An unknown cost now prints "unknown", not "$0.00".
- **site fails when it finds no bundles.** Pass --allow-empty to allow that.

## Launch kit and readiness

- **justshipped kit** builds a release bundle into a static, read-only folder. It shows every piece as it will go out, its images, the readiness findings and the launch checklist. The GitHub Action has a new launch-kit input, off by default, that uploads the page as an artifact.
- **ship --check and publish --check** can block a ship on readiness findings. They exit 7 before anything is sent.
- **Approve from the pull request.** Reviewers can approve pieces from a pull request review or with a /justshipped approve comment. Both are off by default. The review.status setting can post a commit status.
- **Launch checklist.** publish and ship now say "Shared as drafts" or "Drafts created" and print what still needs a person. With --strict, they exit 7 when anything is left out. Clips wait until the video piece is approved. Release targets say plainly when the Release is missing. GitHub and Gitea get an opt-in setting to create a draft Release.

## Voice-over, alt text and threads

- **Kokoro voice plugin.** The new first-party kokoro plugin reads each item aloud using a Kokoro-FastAPI server you run yourself. Choose it as the voice-over plugin in your video outputs settings. You can set the server address, voice, model, speed, timeout and an API key variable name. The cost line reads about $0.00.
- **Alt text.** Images now get alt text, written by rules and editable in the studio. Schedulers send it where the service has a field for it.
- **Threads and draft links.** A channel can post a thread as one draft. Schedulers record a draft link in the publish record. Typefully has an opt-in share link setting, off by default. Loops can now report engagement.

## Studio and CLI

- **New release button.** The studio has a New release button that shows the estimated cost first. Settings lets you add a source or target from first-party plugins.
- **New commands.** justshipped change (list, move) and justshipped image (list, design, words) record the same edits as the studio.
- **init asks what to set up.** It asks about platforms, scheduler, model and where bundles live. Each question has a flag, and --yes takes the defaults. It adds a GitHub, GitLab or Gitea/Forgejo source when it recognizes your origin. It also looks for claude and codex on your PATH. Without a terminal and without --yes, it stops and tells you what to pass.
- **justshipped channels <target>** lists the channels or accounts your configured key can see and prints YAML to paste. With --write it adds the ids to your config and keeps its comments. It works for Buffer, Mixpost, Postiz, Publer and Typefully.

## Release notes from your pull requests

A "Release note" or "Release notes" section in a pull or merge request body is now the starting text for that change. A note that is only none, internal, n/a or skip keeps the change out of public notes. A new block of rules settings controls the headings, skip words and length. init can offer a pull request template snippet.

## Keeping bundles

The outputs.keep setting can now be none, branch or pr, so shipped bundles are not lost after ship. site --from-releases builds the site from bundle zips on Releases.

## Also in this release

**New**
- Settings → Model has a "Diff limits" group. When diffs are sent, the writer also gets a short list of user-visible strings, routes and setting names found in the diff.
- Two new targets, changelog-file (a rolling changelog in a docs site) and fastlane (store text, checked against store limits before it writes). Neither makes network calls.
- The changelog site has a search box and area, version and month filters. Turn them off with outputs.site.search.enabled or --no-search.
- generate, preview, ship and roundup print one progress line per stage on standard error. New global flags: --verbose, --quiet, --no-progress, --log <file> and --log-prompts. generate --show-prompts prints what would be sent to the model without calling it. Secrets are redacted.
- justshipped review request-changes <piece>... records a change request. The studio kit has "Approve all that have no open findings". A new review setting controls how the Site feed is approved.
- preview --local writes the comment to a file without pushing or posting. ship --plan shows what every target would do and sends nothing. justshipped pull <version> and studio --from-branch <version> fetch the bundle branch and open it.
- justshipped item list and justshipped item edit <item> (with --title, --summary or --clear) set a title or summary that every piece uses.
- outputs.images.public can be none (default), release or site, so release images get a public address.
- The preview comment and the studio list changes left out of public notes, and close calls. check gets an unsure-entries warning that never blocks.

**Improved**
- With no version given or detected, preview works out the next one from conventional commits. Turn that off with --no-infer-version. The preview table now nests the commits and issues a pull request covers.
- Re-runs keep text for pieces whose inputs did not change (generate --unchanged-pieces). generate --retry-fallbacks calls the model only for files written by rules. justshipped rewrite <piece>... rewrites a single piece, with an optional --instruction.
- The GitHub, Gitea and GitLab Release targets take a merge layout setting: append, collapse, or public notes first. The GitHub target uploads a replacement asset before it deletes the old one.
- Each run reports items a hand-edited file does not mention. check gets an edited-file-missing-items warning.
- The "Cannot tell the version" error now names the last tag and prints two commands to copy: justshipped generate --to <last tag> and justshipped generate --version <next>.

**Fixed**
- The studio reads the config from disk on each request, and a rewrite shows as a side-by-side proposal that you Keep or Discard.
- plugins shows real versions. roundup places releases by tag date (--place-by bundle for the old rule). voice learn gets --min-edits (default 5).
- The claim check no longer flags questions, greetings and calls to action. A new strictness setting offers off, standard and strict. justshipped review approve <piece> records an approval from the CLI.
- doctor and check flag required approvals that can never reach CI, and doctor checks that your agent CLI is installed and signed in. doctor also warns when a release tool opens its pull request or release with the default workflow token, which leaves your workflow waiting. Preview runs are no longer doubled.
- Rules-only notes drop trailing pull request numbers and junk subjects such as "wip". A commit and its revert cancel out.
- init no longer writes a feature card template unless you pass --template. publish --plan reports an invalid target inline, and --skip-invalid lets a real run send the valid ones. The new app.description key holds the app description instead of app.audience.

Full project: https://github.com/cwaits6/justshipped