# Just Shipped 0.4.0

This release adds voice-over for video clips, a launch kit page, two new targets and a readiness gate for ships. It also changes what happens when a model run fails, so read the first item before you upgrade.

## Failed model runs now fail

If a configured model produces nothing usable, the run now exits 5 with the redacted cause. The bundle stays untouched. Before, pieces could quietly fall back to rules.

To allow that fallback again, pass --allow-rules-fallback or turn on the matching model setting. After a timeout, the run makes no more model calls.

## Gate a send on readiness

The --check option on the ship and publish commands can block a send on readiness findings. A blocked ship sends nothing and exits 7.

Reviewers can also approve pieces from the pull request, with a review or a "/justshipped approve" comment. Both are off by default.

## Launch checklist after drafts are created

The publish and ship commands now print "Shared as drafts" or "Drafts created". They also print a launch checklist of what still needs a person. With --strict, they exit 7 when anything is left out.

Several schedulers now record partial sends, so a re-run creates only what is missing.

## Launch kit page

The new justshipped kit command builds a static, read-only page from a release bundle. It holds every piece, its images, the readiness findings and the launch checklist.

The GitHub Action has a new launch-kit input, off by default. It uploads the page as an artifact and links it in the preview comment.

## Voice-over in video clips

Turn on the video voice-over option and set up a voice plugin. Each shown item's summary is read aloud and mixed into its part of each clip.

New settings cap the text length, pick mp3 or wav, and choose whether audio is cut or lengthened to fit. A dry run (--dry-run) reports the voice-over cost. A second run of the same release makes no new call.

## New targets: changelog-file and fastlane

- The changelog-file target keeps a rolling changelog in a docs site.
- The fastlane target writes store text into fastlane folders. It checks store limits before it writes anything.

Both only write files in your working tree.

## Cheaper dry runs, with a cost estimate

With a model, a dry run of the generate command now stops after classify and group. It then prints an estimate for the write stages. Use --dry-run=full to keep the old full run.

Cost and model reported by the Claude and Codex CLIs are recorded and shown. A run that failed before reporting cost prints "unknown".

## Keep unchanged pieces, rewrite one piece

Re-runs keep the text of pieces whose inputs did not change. A review setting or the --unchanged-pieces flag controls this.

Running generate with --retry-fallbacks calls the model only for files written by rules. The new rewrite command rewrites a single piece. Text slightly over a hard limit is trimmed by rule.

## Rename an item once, for every piece

The item command (list and edit) sets a new title or summary for an item, and every piece uses it. The studio has a Rename button beside Why? and Move. A review setting chooses whether other pieces are rewritten (the default) or only marked.

## Studio and CLI

- The studio has a New release button. In Settings, you can add a source or target.
- The new change command (list and move) and image command (list, design and words) let you manage changes and images without the studio.
- The new channels command takes a scheduler target, lists its channels and prints the YAML to paste. With --write, it puts the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.

## Images and social posts

- Images now get alt text written by rules. Scheduler targets send it where the service has a field for it.
- The outputs.social.threads setting lets a channel send its post as a thread.
- Each scheduler records a draft link, and Loops can report engagement.
- The new outputs.images.public setting (none, release or site) gives images a public address. With release, Release targets upload them as Release assets. With site, the site build copies them into the site.
- The doctor and check commands warn when a target needs an image address and nothing provides one.

## Keep shipped bundles on a branch

The outputs.keep setting can store each shipped bundle on a branch or in a pull request. The site, roundup, voice learn and engagement commands can then still find it.

Running site with --from-releases builds from Release zips. Running site with no bundles now fails unless you pass --allow-empty.

## Release notes from the pull request

A "Release note" or "Release notes" section in a pull or merge request body is used as the author's note for that change. A note that is only a skip word, such as none, keeps the change out of public notes. Settings live in a new block under rules.

## Rehearse locally and see more in the preview

- Running preview with --local writes the comment to a file and posts nothing.
- Running ship with --plan shows what every target would do. Ship now validates all target settings before it pushes anything.
- The pull command and studio --from-branch open a preview's bundle in the studio.
- The preview command with no version works out the next version from conventional commits since the last semver tag, and says so. Turn this off with --no-infer-version or the release setting for version inference.
- The preview table nests covered commits under their pull request. Set the review change table setting to flat for the old table.
- The preview comment and the studio review screen list changes left out of public notes, with reasons, plus close calls. The check command gets an unsure-entries warning that never blocks.
- The check command and the preview warn with edited-file-missing-items when a hand-edited file misses items added since your edit. Set the review setting for edited files to append to add them without changing your text. The default, keep, leaves the file alone.

## Progress and logs

The generate, preview, ship and roundup commands print a line per stage on standard error. New flags: --verbose, --quiet, --no-progress, --log (which takes a file) and --log-prompts. Running generate with --show-prompts prints what would be sent to the model without calling it.

## Setup and CI checks

- The init command now asks about platforms, scheduler, model and where to keep bundles. Each question has a flag, and --yes takes the defaults. It adds a forge source for GitHub, GitLab or Gitea/Forgejo origins and looks for claude and codex on your PATH. Without a terminal, pass --yes or the flags.
- Init no longer writes the sample feature card template unless you pass --template. Workflows from init now include a manual run trigger.
- The doctor command warns when a release tool opens its pull request or release with the default GitHub token, which stops your Just Shipped workflow from running. Preview runs no longer cancel a release run.
- The doctor and check commands flag approvals that are required and shipped by CI but not shared on the branch. Doctor also checks that the configured agent CLI is installed and signed in.
- Doctor and publish --plan now validate targets the same way. Publish --plan reports an invalid target inline, and --skip-invalid can send the rest.

## Also in this release

- **Studio:** it re-reads the config on each request and shows a notice when the file changes. A rewrite appears as old and new text side by side, and nothing is written until you click Keep. Settings → Model has a new Diff limits group. When diffs are sent, changed button text, routes and setting names go to the writer as a short list.
- **Changelog site:** index pages get a search box and area, version and month filters. They are on by default. Use the outputs.site.search setting or the --no-search flag to change that.
- **Release targets:** a merge layout setting (append, collapse or public first) keeps a release from being described twice. A credits setting can drop the credits line when only maintainers are credited. The GitHub Release target keeps the old asset until its replacement has uploaded.
- **Claim check:** it no longer flags questions, greetings and calls to action. You can remember accepted sentences from the CLI or the studio. A new strictness setting offers standard, off and strict.
- **Rules-only notes:** no more trailing pull request numbers. Junk commits of one or two words, such as wip, are folded away, and a commit and its revert cancel out. The generate command labels output "Rules-only draft" when no model was used.
- **Unknown version:** the error now names the last tag and prints two commands to copy: generate --to with that tag, and generate --version with the next version. The docs now say a release tag is not required.
- **Small fixes:**
  - The plugins command shows real versions.
  - The roundup command dates releases by tag date. Use --place-by bundle for the old rule.
  - The voice learn command waits for enough edits: 5 by default, set by a new voice setting or --min-edits.
  - The workflow init writes binds the model key variable your config names.
  - A nested settings key now gets a message saying to move it.
  - A new app.description key holds the app description, apart from app.audience.

Full project: https://github.com/cwaits6/justshipped