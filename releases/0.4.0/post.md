# Just Shipped 0.4.0

This release changes what happens when a model fails, adds a readiness gate, makes dry runs cheaper, and adds two new targets. Some defaults changed, so read the first items before you upgrade.

## A silent model failure now fails the run

If a configured model produces nothing usable, the run now exits 5 and prints the redacted cause. Before, it exited 0. Nothing is written, so an existing bundle stays as it was. If you want the old fallback to rules, pass --allow-rules-fallback or turn on the matching option in the model settings.

## Readiness gate and approving from the pull request

Run ship --check or publish --check, or set the readiness config option to errors or warnings. A ship with findings then stops before anything is sent and exits 7. The default is off.

You can also approve pieces from the pull request. An approving review, or a "/justshipped approve" comment, now works. Two new review settings turn this on. Both are off by default, and the author needs write access.

The README now also says which command to use when.

## Cost estimate before a run, and a cheaper dry run

With a model set, a dry run of the generate command now stops after the classify and group steps. It prints a token and cost estimate for the write steps and makes no model call for them. To get the old full dry run, pass --dry-run=full or set the dry run option in the model settings to full.

Cost and model id reported by the Claude and Codex CLIs are now recorded and printed. They show as "unknown" when none was reported.

## Unchanged pieces are kept on re-run

A re-run now keeps the text of any piece whose inputs have not changed. The review setting for unchanged pieces picks keep (the default) or rewrite. The --unchanged-pieces option on generate overrides it for one run.

- --retry-fallbacks on generate calls the model only for files written by rules.
- The new rewrite command redoes one piece, with an optional --instruction.
- Text slightly over a hard limit is now trimmed at a sentence or word boundary. A setting in the outputs block controls how much overage is allowed.
- Files you edited are never rewritten.

## Preview works out the next version

Run the preview command with no version and none detected. It now works out the next version from the conventional commits since the last semver tag. It says so in its output and comment. Turn this off with --no-infer-version or the matching release setting.

The comment's table now nests the commits, tickets and issues a pull request covers under it. Set the review setting for the change table to flat to keep the old table.

## Start releases in the studio, manage changes and images from the CLI

The studio has a New release button. It checks the version and range, shows an estimated cost first when a model is set, and shows progress. In Settings you can add a source or target, and edit languages, team notes, the review gate and plain video values.

The CLI adds a change command (list and move) and an image command (list, design and words). They record the same things the studio does.

## Changelog file and fastlane targets

Two new targets write files into your working tree and make no network calls.

- The changelog-file target keeps a rolling changelog in a docs site. It replaces the entry for a version on re-run.
- The fastlane target writes store text into fastlane folders. It fails if any text is over the store limits.

## Use the release note from the pull request

A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes. Tune it in the new author note block in the rules settings. The init command can also offer a pull request template snippet.

## A launch checklist of what still needs a person

The publish and ship commands now print "Shared as drafts" or "Drafts created", with one line per target. They also save a launch checklist in the bundle.

- --strict exits 7 when anything is left out.
- --no-checklist turns the checklist off.
- The studio gets an Approve toggle on the video card.
- If a send partly fails, a re-run creates only what is missing.
- The GitHub and Gitea release targets can create a draft Release through a new opt-in setting, off by default.

## Keep shipped bundles on a branch, or build the site from releases

The new outputs.keep setting can save each shipped bundle to a separate orphan branch or to a pull request. It never writes to the default branch.

The site command accepts --from-releases to build from bundle zips on Releases. It now fails with a plain message when it finds no bundles, unless you pass --allow-empty. The init command can also write a Pages workflow example.

## Also in this release

- **Site search:** the changelog site's index pages get a search box and filters for area, version and month. They are on by default. Turn them off with the outputs.site.search settings or --no-search.
- **Progress and logs:** generate, preview, ship and roundup print one line per stage on standard error. New global options are --verbose, --quiet, --no-progress, --log with a file name, and --log-prompts. --show-prompts on generate prints what would be sent to the model without calling it. Secrets are redacted.
- **Review from the CLI:** the new justshipped review request-changes command requests changes on pieces. The studio kit can approve every piece with no open findings in one click. MCP gets review tools.
- **Local rehearsal:** preview --local writes the comment to a file with no push and no token. ship --plan shows what every target would do without sending anything. justshipped pull with a version fetches a bundle branch. justshipped studio --from-branch with a version fetches it and opens the studio.
- **Rename once:** item edit (with --title, --summary and --clear) or Rename in the studio changes the name in every piece. item list shows the items.
- **Release images:** the new outputs.images.public setting (none, release or site) says where release images get a public address. The doctor and check commands warn when a target needs one and nothing provides it.
- **Left out and unsure:** the preview comment, studio review screen and bundle now list changes that were left out, with a reason, and close calls. The check command adds an unsure-entries warning that never blocks.
- **Edited files:** check warns with edited-file-missing-items when a file you edited misses items added later. A new review setting can be keep (the default) or append.
- **Scheduler channels:** justshipped channels with a target name lists the channels or accounts your scheduler key can see and prints YAML to paste. --write puts the ids into your config. It works with Buffer, Mixpost, Postiz, Publer and Typefully, and only reads.
- **Release bodies and uploads:** the GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body: append (the default), collapse the release tool's notes, or put the public notes first. The GitHub target keeps the old asset until its replacement uploads.
- **init:** it now asks about platforms, scheduler, model and whether to keep bundles in the repo. --yes takes the defaults.
- **Studio:** it reads your config fresh on each plan and publish. A rewrite is now a proposal with old and new text side by side, and nothing is written until you choose Keep.
- **Claim check:** it no longer flags questions, greetings or calls to action, and it gives the same verdict across runs.
- **Rules-only notes:** they no longer end items with the pull request number, junk commits like wip are folded away, and a commit and its revert cancel out.
- **doctor:** it warns when a release tool opens its pull request with the default GitHub Actions token, so your workflow never starts. It also flags approvals that can't reach CI and checks that your agent CLI model is installed and signed in.
- **Version errors:** the "Cannot tell the version" error now names the last tag and prints two commands you can copy. The exit code is unchanged.

Full project: https://github.com/cwaits6/justshipped