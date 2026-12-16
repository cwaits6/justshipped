---
app: Just Shipped
version: 0.4.0
date: 2026-12-16
---

## New

- Voice-over in video clips

  Turn on the video voice-over option and set up a voice plugin. Each shown item's summary is then read aloud and mixed into its part of each clip. New settings cap the text length, pick mp3 or wav, and choose whether audio is cut or lengthened to fit. A dry run (--dry-run) reports the voice-over cost, and a second run of the same release makes no new call.
- Launch kit page from a release bundle

  The new justshipped kit command builds a static, read-only page with every piece, its images, the readiness findings and the launch checklist. The GitHub Action has a new launch-kit input (off by default) that uploads the page as an artifact and links it in the preview comment.
- Alt text, threads, draft links and more engagement data

  Images now get alt text written by rules, and scheduler targets send it where the service has a field for it. The outputs.social.threads setting lets a channel send its post as a thread. Each scheduler records a draft link, and Loops can report engagement.
- Start releases in the studio, manage changes from the CLI

  The studio has a New release button and can add a source or target in Settings. The CLI gets the change command (list and move) and the image command (list, design and words), so you can move changes and edit images without the studio.
- New targets: changelog-file and fastlane

  The changelog-file target keeps a rolling changelog in a docs site, and the fastlane target writes store text into fastlane folders. Both only write files in your working tree. The fastlane target checks store limits before it writes anything.
- Readiness gate, approve from the pull request, clearer next steps

  The --check option on ship and publish can block a send on readiness findings. A blocked ship sends nothing and exits 7. Reviewers can approve pieces from the pull request with a review or a /justshipped approve comment, both off by default. The README now says which command to use when.
- Cost estimate and cheaper dry run

  With a model, a dry run of generate now stops after classify and group, then prints an estimate for the write stages. Use --dry-run=full to keep the old full run. Cost and model reported by the Claude and Codex CLIs are recorded and shown. A run that failed before reporting cost prints "unknown".
- Use the release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is used as the author's note for that change. A note that is only a skip word, such as none, keeps the change out of public notes. Settings live in a new block under rules for author notes.
- Rename an item once for every piece

  The item command (list and edit) lets you set a new title or summary for an item, and every piece uses it. The studio has a Rename button beside Why? and Move. A review setting chooses whether other pieces are rewritten (the default) or only marked.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) gives images a public address. With release, Release targets upload them as Release assets. With site, the site build copies them into the site. The doctor and check commands warn when a target needs an image address and nothing provides one.
- Launch checklist after drafts are created

  The publish and ship commands now print "Shared as drafts" or "Drafts created", plus a launch checklist of what still needs a person. With --strict, they exit 7 when anything is left out. Several schedulers now record partial sends, so a re-run creates only what is missing.
- Keep shipped bundles on a branch

  The outputs.keep setting can store each shipped bundle on a branch or in a pull request. That way the site, roundup, voice learn and engagement commands can still find it. The site command with --from-releases builds from Release zips. Running site with no bundles now fails unless you pass --allow-empty.
- List scheduler channels from the CLI

  The new channels command takes a scheduler target. It uses the key that target names to list its channels, then prints the YAML to paste. With --write, it puts the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.
- Diff limits in studio Settings and visible-text hints

  Settings → Model now has a Diff limits group for the per-file, per-change and per-run limits. When diffs are sent, changed button text, routes and setting names go to the writer as a short list. Two new model settings turn this list on or off and cap how many entries each change gets.
- Inferred version for preview and a nested change table

  The preview command with no version now works out the next version from conventional commits since the last semver tag, and says so. Turn this off with the release setting for version inference or pass --no-infer-version. The preview table now nests covered commits under their pull request. Set the review change table setting to flat for the old table.
- Search and filter on the changelog site

  The changelog site's index pages get a search box and area, version and month filters. They run in the browser and are on by default. Use the outputs.site.search setting or the --no-search flag to change that.
- Progress, verbose output and a log file

  The generate, preview, ship and roundup commands print a line per stage on standard error. New flags: --verbose, --quiet, --no-progress, --log <file> and --log-prompts. Running generate with --show-prompts prints what would be sent to the model without calling it.
- Rehearse preview and ship locally

  Running preview with --local writes the comment to a file and posts nothing. Running ship with --plan shows what every target would do. Ship now validates all target settings before it pushes anything. The pull command and studio --from-branch open a preview's bundle in the studio.
- Left out and unsure lists in the preview

  The preview comment and the studio review screen now list changes left out of the public notes, with reasons, and entries that are close calls. The check command gets an unsure-entries warning that never blocks. Settings control each list and the row cap.
- Warn when an edited file misses new changes

  The check command and the preview now warn with edited-file-missing-items when a hand-edited file does not mention items added since your edit. Set the review setting for edited files to append to add the new items without changing your text. The default, keep, leaves the file as it is.

## Improved

- Keep unchanged pieces and rewrite one piece

  Re-runs keep the text of pieces whose inputs did not change. A review setting or the --unchanged-pieces flag controls this. Running generate with --retry-fallbacks calls the model only for files written by rules. The new rewrite command rewrites a single piece, and text slightly over a hard limit is trimmed by rule.
- Cleaner merged Release body and safer asset uploads

  The Release targets take a merge layout setting (append, collapse or public first) so a release is not described twice. A credits setting can drop the credits line when only maintainers are credited. The GitHub Release target now keeps the old asset until its replacement has uploaded.
- init asks what to set up

  The init command now asks about platforms, scheduler, model and where to keep bundles. Each question has a flag, and --yes takes the defaults. It adds a forge source for GitHub, GitLab or Gitea/Forgejo origins. It also looks for claude and codex on your PATH. Without a terminal, pass --yes or the flags.

## Fixed

- Failed model runs now fail

  A configured model that produces nothing usable now makes the run exit 5 with the redacted cause, and the bundle stays untouched. Pass --allow-rules-fallback, or turn on the matching model setting, to let pieces with no text fall back to rules. After a timeout, no more model calls are made in that run.
- Studio reads config live and previews rewrites

  The studio now re-reads the config from disk on each request and shows a notice when the file changes. Each card shows one state. A rewrite is shown as a proposal with old and new text side by side, and nothing is written until you click Keep. Setting a platform on offers "Write it now" for its missing piece.
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings and calls to action. It keeps its verdict while a sentence is unchanged. You can remember accepted sentences with CLI commands or in the studio, and the review approve command records a piece's approval. A new strictness setting offers standard, off and strict.
- Doctor flags unshared approvals and unready model CLIs

  The doctor and check commands now flag a setup where approvals are required and CI ships, but approvals are not shared on the branch. Doctor also checks that the configured agent CLI is installed and signed in. Workflows from init now include a manual run trigger for re-runs by hand.
- Cleaner rules-only notes

  Rules-only notes no longer end with pull request numbers in parentheses. Junk commits with one or two words, such as wip, are folded away. A commit and its revert cancel out. The generate command labels its output "Rules-only draft" when no model was used.
- Doctor catches silent CI and target set-up problems

  The doctor command warns when a release tool opens its pull request or release with the default GitHub token, which stops your Just Shipped workflow from running. Preview runs no longer cancel a release run. Doctor and publish --plan now validate targets the same way.
- Clearer error when the version is unknown

  "Cannot tell the version" now names the last tag and prints two commands to copy: generate --to with that tag, and generate --version with the next version. With no tags it says so. The docs now say a release tag is not required.
- Real plugin versions and small setup fixes

  The plugins command shows real versions. The roundup command dates releases by tag date by default, and --place-by bundle gives the old rule. The voice learn command now waits for enough edits (5 by default, set by a new voice setting, or --min-edits). The workflow init writes now binds the model key variable your config names.
- Tidier init and clearer target errors

  The init command no longer writes the sample feature card template unless you pass --template. Publish --plan reports an invalid target inline beside the valid ones, and --skip-invalid can send the rest. A nested settings key now gets a message saying to move it. A new app.description key holds the app description, apart from app.audience.
