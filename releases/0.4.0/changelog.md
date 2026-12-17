---
app: Just Shipped
version: 0.4.0
date: 2026-12-17
---

## New

- Kokoro voice plugin for clip voice-over

  A new first-party voice plugin, kokoro, reads each item aloud using a Kokoro-FastAPI server you run yourself. Choose it as the voice-over plugin in your video outputs settings. You can set the server address, voice, model, speed, timeout and an API key variable name. The cost line reads about $0.00.
- Read-only launch kit page

  The new justshipped kit command builds a release bundle into a static, read-only folder. It shows every piece as it will go out, its images, the readiness findings and the launch checklist. The GitHub Action gets a launch-kit input, off by default, that uploads the page as an artifact.
- Alt text, threads, draft links and more engagement data

  Images now get alt text, written by rules and editable in the studio, and schedulers send it where the service has a field for it. A channel can post a thread as one draft. Schedulers record a draft link in the publish record, Typefully has an opt-in share link setting (off by default), and Loops can now report engagement.
- Start releases in the studio, manage changes and images from the CLI

  The studio has a New release button that shows the estimated cost first, and Settings lets you add a source or target from first-party plugins. New CLI commands, justshipped change (list, move) and justshipped image (list, design, words), record the same edits as the studio.
- Readiness gate, approve from the pull request, clearer next command

  ship --check and publish --check can block a ship on readiness findings. They exit 7 before anything is sent. Reviewers can approve pieces from a pull request review or a /justshipped approve comment, both off by default, and review.status can post a commit status. The README now explains which command to use when.
- Use the release note written in the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now the starting text for that change. A note that is only none, internal, n/a or skip keeps the change out of public notes. A new block of rules settings controls the headings, skip words and length, and init can offer a pull request template snippet.
- Keep shipped bundles on a branch, or build the site from Releases

  The outputs.keep setting can now be none, branch or pr, so shipped bundles are not lost after ship. site --from-releases builds the site from bundle zips on Releases. site now fails when it finds no bundles unless you pass --allow-empty.
- List scheduler channels from the CLI

  justshipped channels <target> uses the target's configured key to list the channels or accounts it can see, then prints YAML to paste. With --write it adds the ids to your config and keeps its comments. It works for Buffer, Mixpost, Postiz, Publer and Typefully.
- Diff limits in Settings and visible-text hints

  Settings → Model now has a "Diff limits" group for the per-file, per-change and per-run limits. When diffs are sent, the writer also gets a short list of user-visible strings, routes and setting names found in the diff. Two model settings control it: one turns it on (default on) and one caps the entries per change.
- Rolling changelog file and fastlane store text

  Two new targets write files into your working tree with no network calls. changelog-file keeps a rolling changelog in a docs site. fastlane writes store text into the release notes and Play changelog files. Fastlane checks store limits before it writes anything.
- Search and filter on the changelog site

  The changelog site's index pages now have a search box and area, version and month filters that run in the browser. They are on by default. Turn them off with outputs.site.search.enabled or --no-search.
- Progress lines, verbose output and a log file

  generate, preview, ship and roundup print one progress line per stage on standard error. New global flags are --verbose, --quiet, --no-progress, --log <file> and --log-prompts. generate --show-prompts prints what would be sent to the model without calling it. Secrets are redacted from all of it.
- Request changes from the CLI and approve the Site feed

  justshipped review request-changes <piece>... records a change request the same way the studio does. The studio kit has an "Approve all that have no open findings" action, and MCP gets review tools. A new review setting controls whether the Site feed follows the changelog's approval, has its own approval, or is never held back.
- Rehearse preview and ship, open a preview in the studio

  preview --local writes the comment to a file without pushing or posting. ship --plan shows what every target would do and sends nothing. justshipped pull <version> and studio --from-branch <version> fetch the bundle branch and open it. A missing git remote now gets one plain message.
- Rename an item once, in every piece

  justshipped item list and justshipped item edit <item> with --title, --summary or --clear set a title or summary that every piece uses. The studio has a Rename button. A review setting for item renames chooses whether pieces are rewritten (the default) or only marked.
- Public addresses for release images

  The outputs.images.public setting can be none (default), release or site. With release, the Release targets upload images as assets and pass their addresses to later targets. With site, justshipped site copies the images and targets use outputs.site.url. doctor and check warn when a target needs an image address and none exists.
- Left out and unsure lists in the preview

  The preview comment and the studio now list changes that were left out of public notes, with reasons, and entries that are close calls. justshipped check gets an unsure-entries warning that never blocks. Settings control each list and the row cap.

## Improved

- init asks what to set up

  init now asks about platforms, scheduler, model and where bundles live. Each question has a flag, and --yes takes the defaults. It adds a GitHub, GitLab or Gitea/Forgejo source when it recognizes your origin, and it looks for claude and codex on your PATH. Without a terminal and without --yes, it stops and tells you what to pass.
- Cost estimate and a cheaper dry run

  With a model, generate --dry-run now stops after classify and group and prints an estimate for the write stages instead of paying for them. Use --dry-run=full, or set the model's dry run setting to full, for the old behavior. Cost and model reported by the Claude and Codex CLIs are recorded, and an unknown cost prints "unknown", not "$0.00".
- Launch checklist after drafts are created

  publish and ship now say "Shared as drafts" or "Drafts created" and print a launch checklist of what still needs a person. --strict exits 7 when anything is left out, and clips wait until the video piece is approved. Release targets also say plainly when the Release is missing, and GitHub and Gitea get an opt-in setting to create a draft Release (off by default).
- Inferred version for previews and a nested change table

  With no version given or detected, preview works out the next one from conventional commits and says so in its output. Turn that off with --no-infer-version or the matching release setting. The preview table now nests the commits and issues a pull request covers. A review setting for the change table keeps the old flat table.
- Keep unchanged pieces, retry fallbacks, rewrite one piece

  Re-runs now keep text for pieces whose inputs did not change, set by a review setting or generate --unchanged-pieces. generate --retry-fallbacks calls the model only for files written by rules. New justshipped rewrite <piece>... with an optional --instruction rewrites a single piece. Text slightly over a hard limit is trimmed by rule.
- Tidier merged Release body and safer asset uploads

  The GitHub, Gitea and GitLab Release targets take a merge layout setting: append, collapse, or public notes first. That way the release is not described twice. A credits setting can skip the credits line when every author is an owner or maintainer. The GitHub target now uploads a replacement asset before it deletes the old one.
- Warn when an edited file misses new changes

  Each run now reports the items a kept, hand-edited file does not mention. check gets an edited-file-missing-items warning and the studio Refine screen lists them. Set the review setting for edited files to append to have new items added in the file's own format without touching your text.
- Clearer error when the version is unknown

  The "Cannot tell the version" error now names the last tag and prints two commands to copy: justshipped generate --to <last tag> and justshipped generate --version <next>. With no tags, it says so. The docs now state that a release tag is not required.

## Fixed

- A configured model that produces nothing now fails the run

  If your configured model gives nothing usable, the run exits 5, prints the redacted cause and leaves the bundle untouched. Pass --allow-rules-fallback, or turn on the matching model setting, to let rules write the missing pieces. After a timeout, later model calls are skipped, and check reports a new written-without-model finding.
- Studio reads config changes at once and previews rewrites

  The studio now reads the config from disk on each request and shows a notice when the file changed. Each card shows one state, and a rewrite appears as a side-by-side proposal that you Keep or Discard. After you turn on a platform, the kit offers "Write it now" for the missing piece.
- Plugin versions, roundup dates and small setup fixes

  plugins now shows real versions, and a command typed as "voice learn" suggests the spaced form. roundup places releases by tag date, with --place-by bundle for the old rule. voice learn gets a minimum-edits setting (default 5) and --min-edits, and the workflow init writes now binds the key variable your config names.
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings and calls to action, and it keeps a sentence's earlier verdict while the text is unchanged. You can remember accepted sentences in an accepted-claims file, and justshipped review approve <piece> records an approval from the CLI. A new strictness setting offers off, standard and strict.
- Doctor flags unshared approvals and a model CLI that is not ready

  doctor and check now flag the case where required approvals are on, CI ships, and sharing approvals on the branch is off, which would send nothing. Generated workflows get a manual-run trigger so you can re-run by hand. doctor also checks that your agent CLI is installed and signed in.
- Cleaner rules-only notes

  Rules-only notes no longer carry a trailing pull request number in item text. Junk subjects such as "wip" are folded away, and a commit and its revert cancel out. generate prints a "Rules-only draft" note when no model was used.
- doctor catches silent CI and target set-up problems

  doctor warns when a release tool opens its pull request or release with the default token GitHub gives workflows, which leaves your preview or ship workflow waiting. Preview runs are no longer doubled, because in-progress runs are cancelled for pull requests. doctor and publish --plan now check targets the same way.
- Tidier init output and clearer target config errors

  init no longer writes a feature card template unless you pass --template. publish --plan reports an invalid target inline, and --skip-invalid or a matching publish setting lets a real run send the valid ones. A nested settings: key gets a clear fix message, and the new app.description key holds the app description instead of app.audience.
