---
app: Just Shipped
version: 0.4.0
date: 2026-12-16
---

## New

- Alt text, threads, draft links and engagement

  Images now get alt text, written by rules when each image is made. It is on by default, you can turn it off, and you can edit it in the studio image editor. Social channels can send a post as a thread of 2 to 10 posts, and each scheduler records a link to its draft. Typefully has a new opt-in share link setting, off by default, and Loops now reads engagement.
- Readiness can block a ship, and approve from the pull request

  ship and publish now take a check option that stops the run on readiness findings. You can set it to off (default), errors or warnings. A blocked ship sends nothing and exits with code 7, and check can now read the bundle from the bundle branch. Reviewers can approve pieces from a pull request with an approving review or an approve comment; both are off by default. The README command table is corrected, with a short guide on which command to use when.
- Use the release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes. Tune it in a new author note block in the rules settings; init can also offer a pull request template snippet.}
- Keep shipped bundles on a branch or build the site from releases

  The new outputs.keep setting can save each shipped bundle to a separate orphan branch or to a pull request, and never writes to the default branch. The site command accepts --from-releases to build from bundle zips on Releases, and it now fails with a plain message when it finds no bundles unless you pass --allow-empty. The init command can also write a Pages workflow example.
- Start releases and add targets in the studio

  The studio can now start a new release, showing the estimated cost first when a model is configured. Settings can add a source or target from first-party plugins, and also edit languages, team notes, the review gate and basic video values. On the CLI, the new change and image commands (list, move, design, words) do what the studio does.
- Preview works out the next version

  When you run preview with no version, it now works out the next one from conventional commits since the last semver tag. You can turn this off in the release settings or with a no-infer-version flag. The preview comment's table now nests the commits, tickets and issues each pull request covers, and a review setting keeps the old flat table.
- Changelog file and fastlane targets

  Two new targets write files into your working tree and make no network calls. The changelog-file target keeps a rolling changelog in a docs site, replacing the entry for a version on re-run. The fastlane target writes store text into fastlane folders and checks store limits before it writes.
- Search and filter on the changelog site

  The changelog site's index pages now have a search box and filters for area, version and month. They run in the browser and are on by default. Turn them off with the outputs.site.search settings or the --no-search option.
- Progress, verbose output and a log file

  The generate, preview, ship and roundup commands now print one line per stage on standard error as they run. New global options are --verbose, --quiet, --no-progress, --log with a file name, and --log-prompts. The --show-prompts option on generate prints what would be sent to the model without calling it. Secrets are redacted from all of it.
- Request changes from the CLI and approve a whole kit

  The new justshipped review request-changes command lets you request changes on pieces from the CLI. The studio kit can approve every piece with no open findings in one click, and MCP gets review tools. The review.feed_approval setting lets the Site feed be approved on its own, and review.mcp can make MCP read-only.
- Rehearse preview and ship locally

  preview --local writes the comment to a file without pushing or needing a token, and ship --plan shows what every target would do without sending anything. justshipped pull <version> fetches a bundle branch, justshipped studio --from-branch <version> fetches it and opens the studio, and a failed git remote call now gives one plain message.
- Rename an item once and see it in every piece

  Rename an item with the item edit command (options --title, --summary and --clear), or with Rename in the studio, and every piece uses the new name. The item list command shows the items. A new setting in the review block, with the values rewrite or mark, sets how files already using the old title are handled.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) says where release images get a public address. With release, the Release targets upload the images as assets and pass the addresses on to later targets; with site, the justshipped site command copies them. The doctor and check commands warn when a target needs an image address and nothing provides one.
- See what was left out and what is unsure

  The preview comment, studio review screen and bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- Warn when an edited file misses new changes

  The check command now warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append, which adds the new items without rewording your text.}
- List scheduler channels from the CLI

  New justshipped channels <target> uses the key your scheduler target is set up with to list the channels or accounts it can see, then prints the YAML to paste. Add --write to put the ids into your config. It works with Buffer, Mixpost, Postiz, Publer and Typefully, and only reads.

## Improved

- Keep unchanged pieces, retry fallbacks, rewrite one piece

  A re-run now keeps the text of pieces whose inputs did not change. A review setting or a generate option can switch this to rewriting, and the fresh option still rewrites everything. The retry-fallbacks option of generate calls the model only for files that were written by rules. The new rewrite command rewrites a single piece, with an optional instruction. Text only slightly over a hard limit is now trimmed by rule.
- A launch checklist after drafts are created

  publish and ship now print "Shared as drafts" or "Drafts created" with one line per target, then a launch checklist of what still needs a person. The checklist is stored in the bundle, posted by ship as a comment on the merged pull request, and can be turned off for one run. A strict option exits with code 7 when anything is left out. Typefully, Buffer, Mixpost, Postiz and Publer now record partial sends, so a re-run creates only what is missing. The GitHub and Gitea release targets get an opt-in setting to create a draft release.
- Studio reads config changes and previews rewrites

  The studio now reads your config from disk on every request, and an open page shows a notice when the file changed. Each card shows one state, and the kit offers a "Write it now" prompt for platforms with no piece. A rewrite appears as a proposal with old and new text side by side, and nothing is written until you choose Keep. A studio setting lets you switch between proposing and writing directly.
- Cleaner merged Release body and safer asset uploads

  The GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body: append (the default), collapse the release tool's notes into a collapsed block, or put the public notes first. So the release is no longer described twice. With the outputs.credits setting on skip (the default), the credits line is dropped when every author is an owner or maintainer. The GitHub target now keeps the old asset until its replacement uploads.
- init asks what to set up

  The init command now asks about platforms, scheduler, model and whether to keep bundles in the repo. Each question has an option, and --yes takes the defaults. It adds a forge source for GitHub, GitLab and Gitea or Forgejo remotes, and looks for the Claude and Codex command line tools on your PATH. Without a terminal and without --yes it stops and tells you which options to pass.
- Cost estimates and a cheaper dry run

  With a model, a dry run of generate now stops after classify and group and prints a cost estimate for the write stages, instead of spending a full run. Ask for the full dry run with the dry-run=full option or the matching model setting. An optional setting can refuse a run whose estimate is over a set amount. Cost and model reported by the Claude and Codex CLIs are now recorded and printed, and shown as "unknown" when none was reported.

## Fixed

- A silent model failure now fails the run

  When a configured model produces nothing usable, the run now exits 5 and prints the redacted cause instead of exiting 0. Nothing is written, so an existing bundle stays as it was. Pass --allow-rules-fallback, or turn on the matching option under model, to fall back to rules.}
- Real plugin versions and smaller setup and voice fixes

  The plugins command now shows real plugin versions. The roundup command places releases by tag date, and --place-by bundle keeps the old rule. The voice learn command waits for enough edits (five by default, set with --min-edits or a voice setting). Typing "voice learn" as one word now suggests the spaced form, and the workflow init writes binds the key variable your config names.}
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings or calls to action, and it gives the same verdict across runs. Accept a sentence with the review approve command or the studio's "remember this for later releases". A new claim strictness setting offers standard, off and strict.
- Flag approvals that can't reach CI and a model CLI that isn't ready

  The doctor and check commands now flag the case where the require approval setting is on, the share on branch setting is off and CI ships. Workflows that init writes now include a manual run trigger so you can re-run by hand. The doctor command also checks that your agent CLI model is installed and signed in.}
- Cleaner rules-only notes

  Rules-only notes no longer end items with the pull request number in brackets. Junk commits such as wip are folded away, and a commit and its revert now cancel out. The generate command prints a "Rules-only draft" note when no model was used.}
- doctor catches silent CI and target problems

  The doctor command now warns when a release tool opens its pull request with the default token GitHub Actions provides, so your preview or ship workflow never starts. The example workflows cancel only superseded pull request runs, never a release run. The doctor and publish --plan commands now check targets the same way, with plain messages.}
- Tidier init and clearer target config errors

  init no longer writes the feature card template file unless you ask for it with the template option. A plan from publish now reports an invalid target beside the valid plans, and the opt-in skip-invalid flag lets a run send the valid ones. A settings key nested inside a target now gets a message saying to move it up a level. A new app description key holds the README paragraph, apart from the audience key.
- Clearer error when the version is unknown

  The "Cannot tell the version" error now names the last tag and prints two commands you can copy: generate with --to set to that tag for the last release, and generate with --version for unreleased work. With no tags, it says so and gives a command that works without them. The exit code is unchanged.
