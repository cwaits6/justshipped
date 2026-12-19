# Just Shipped 0.4.0

This release changes what you can keep, run and check. Bundles can live on a branch. One config can cover a monorepo. A configured model that produces nothing now fails the run instead of passing quietly.

## Keep shipped bundles on a branch, or build the site from releases

The new setting outputs.keep takes none, branch or pr. It saves each shipped bundle to a branch or a pull request. That way site, roundup, voice learn and engagement can still find it.

You can also run site --from-releases to build the site from bundle zips on Releases.

**Heads up:** site with no bundles now fails. Pass --allow-empty to allow it.

## Handle every app in a monorepo from one config

Add an optional apps: list. Each app gets its own overrides. The generate and check commands run every app, or only the ones you name with --app and an app id. Other commands refuse and tell you to use --config per app.

## A configured model that produces nothing now fails the run

Before, you got exit 0 and commit subjects. Now the run exits with 5 and prints the cause. If rules-written text is fine, pass --allow-rules-fallback or use the matching model setting. The check command also gets a written-without-model finding.

## Estimate cost before a run

With a model, generate --dry-run now stops after classify and group. It prints a cost estimate for the write stages. Use --dry-run=full for the old full run. Claude and Codex runs record the cost and model the CLI reports. They print "unknown" when none was reported.

## Readiness can block a ship

ship --check and publish --check can stop on readiness findings and exit 7. An approving review, or a "/justshipped approve" comment naming a piece, can now approve pieces from the pull request. The README now says which command to use when.

## See what still needs a person

The publish and ship commands now print "Shared as drafts" or "Drafts created", with a link per target. They also store a launch checklist. --strict exits 7 if anything was left out.

Scheduler targets that fail partway now create only what is missing on a re-run. GitHub and Gitea release targets can create a draft Release if you turn on a new opt-in setting.

## Voice-over in clips, and a Kokoro plugin

With video voice-over on and a voice plugin set, each item's summary is read aloud and mixed into its part of the clip. New settings cap the text length, pick mp3 or wav, and choose whether audio is cut or lengthened to fit. Audio is cached in the bundle, so a second run of the same release makes no call. --dry-run shows the voice-over cost.

The new first-party voice plugin kokoro reads voice-over from a Kokoro-FastAPI server you run yourself. Nothing is bundled or downloaded. The cost line reads about $0.00.

## Build a launch kit page

The new justshipped kit command takes a bundle and turns it into a read-only static page. It shows every piece as it will go out, plus images, readiness findings and the launch checklist. The GitHub Action gets a launch-kit input that uploads the page as an artifact.

## Two targets that write files, not network calls

- changelog-file keeps a rolling changelog in a docs site.
- fastlane writes store release notes into fastlane folders. It fails if a text is over a store limit.

## Less rework on re-runs

A re-run now keeps the text of pieces whose inputs did not change. A review setting controls this. generate --unchanged-pieces overrides it for one run.

generate --retry-fallbacks calls the model only for pieces written by rules. The new justshipped rewrite command, followed by one or more pieces, rewrites a single piece.

## Use the release note the author wrote

A "Release note" or "Release notes" section in a pull or merge request body is now the starting text for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes. A new block of settings under rules controls the headings and skip words.

## Scheduler improvements

- justshipped channels, followed by a target, lists the channels or accounts your key can see and prints the YAML to paste. --write puts the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.
- Images now get alt text. Each scheduler sends it where the service has a field for it.
- The setting outputs.social.threads lets a channel post a thread.
- Schedulers record a link to each draft.
- Engagement can now be read from Loops.

## Studio and CLI

The studio has a New release button. You can add a source or target in Settings. Settings also cover languages, team notes, the review gate and plain video values.

New CLI commands do what the studio does: justshipped change list|move and justshipped image list|design|words.

## doctor and check catch more

- They warn when approvals are required but not shared on the branch, since CI would send nothing.
- doctor checks that your agent CLI is installed and signed in.
- Workflows written by init gain a manual-run trigger so you can re-run by hand.

## Also in this release

- **What's new widget:** WhatsNew.mount(el, { role }) sorts items for that role first. With only the role, it leaves out the rest. Roles come from the roles you list on each app area in your config. whats-new.json now uses schema version 3.
- **Changelog site:** index pages get a search box and area, version and month filters. They are on by default. Turn them off with outputs.site.search or --no-search.
- **Progress and logs:** new global flags are --verbose, --quiet, --no-progress, --log with a file, and --log-prompts. generate --show-prompts prints what would go to the model without calling it.
- **Rehearse locally:** preview --local writes the comment to a file and posts nothing. ship --plan shows what each target would do. justshipped pull with a version, and studio --from-branch with a version, fetch a bundle branch.
- **Rename once:** justshipped item list and justshipped item edit with an item rename it for every piece. The studio has a Rename button too.
- **Review:** justshipped review request-changes with one or more pieces is new. So is justshipped review approve with a piece. The studio kit can approve all pieces that have no open findings.
- **Image addresses:** outputs.images.public takes none, release or site. It gives images a public address for targets that need one.
- **Preview and checks:**
  - Previews list what was left out and what is unsure.
  - preview with no version can infer the next one from conventional commits. Turn this off with --no-infer-version.
  - check warns with edited-file-missing-items when a hand-edited file misses new items.
- **Setup and notes:** init now asks what to set up, or takes flags or --yes. Rules-only notes are cleaner: no trailing pull request numbers, junk like wip folded away, and a commit and its revert cancel out.
- **Claim check:** fewer false alarms, with a strictness setting of standard, off or strict.
- **Release targets:** a merge layout setting offers append, collapse or public-first. The GitHub Release target keeps the old asset until the replacement uploads.
- **Changelog search and diffs:** Settings → Model has a "Diff limits" group in the studio. When sending diffs is on, changed UI strings, routes and setting names go to the writer as a short visible-text list.

There are smaller fixes too. Postiz thread drafts now replace later posts on a re-run. The plugins command shows real versions. The roundup command places releases by tag date, and --place-by bundle keeps the old rule. The "Cannot tell the version" error now names the last tag and prints two commands to copy.

Full project: https://github.com/cwaits6/justshipped