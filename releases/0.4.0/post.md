# Just Shipped 0.4.0

This release gives you more control over when a run stops and what it sends. A failed model call now fails the run, readiness findings can block a ship, and shipped bundles can live on a branch. There are also many smaller changes to the CLI and the studio.

## A silent model failure now fails the run

When a configured model produces nothing usable, the run now exits 5 and prints the redacted cause. Before, it exited 0. Nothing is written, so an existing bundle stays as it was.

To fall back to rules instead, pass --allow-rules-fallback or turn on the matching option under model.

## Readiness can block a ship

The ship and publish commands now take a check option that stops the run on readiness findings. Set it to off (the default), errors or warnings. A blocked ship sends nothing and exits with code 7. The check command can now read the bundle from the bundle branch.

Reviewers can also approve pieces from a pull request, with an approving review or an approve comment. Both are off by default. The README command table is corrected, and a short guide says which command to use when.

## Use the release note from the pull request

A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. If the note is only none, internal, n/a or skip, the change stays out of the public notes.

Tune this in the new author note block in the rules settings. The init command can also offer a pull request template snippet.

## Keep shipped bundles on a branch, or build the site from releases

The new outputs.keep setting saves each shipped bundle to a separate orphan branch or to a pull request. It never writes to the default branch.

The site command accepts --from-releases to build from bundle zips on Releases. If it finds no bundles, it now fails with a plain message unless you pass --allow-empty. The init command can also write a Pages workflow example.

## Keep unchanged pieces, retry fallbacks, rewrite one piece

- A re-run now keeps the text of pieces whose inputs did not change. A review setting or a generate option can switch this to rewriting. The fresh option still rewrites everything.
- The retry-fallbacks option of generate calls the model only for files that were written by rules.
- The new rewrite command rewrites a single piece, with an optional instruction.
- Text only slightly over a hard limit is now trimmed by rule.

## A launch checklist after drafts are created

The publish and ship commands now print "Shared as drafts" or "Drafts created" with one line per target. Then they print a launch checklist of what still needs a person.

- The checklist is stored in the bundle.
- The ship command posts it as a comment on the merged pull request. You can turn that off for one run.
- A strict option exits with code 7 when anything is left out.
- Typefully, Buffer, Mixpost, Postiz and Publer now record partial sends. A re-run creates only what is missing.
- The GitHub and Gitea release targets get an opt-in setting to create a draft release.

## Alt text, threads, draft links and engagement

- Images now get alt text, written by rules when each image is made. It is on by default and you can turn it off. You can edit it in the studio image editor.
- Social channels can send a post as a thread of 2 to 10 posts.
- Each scheduler records a link to its draft.
- Typefully has a new opt-in share link setting, off by default.
- Loops now reads engagement.

## Studio and CLI

- The studio can start a new release. When a model is configured, it shows the estimated cost first.
- In Settings you can add a source or target from first-party plugins. You can also edit languages, team notes, the review gate and basic video values.
- On the CLI, the new change and image commands (list, move, design, words) do what the studio does.
- The studio now reads your config from disk on every request. An open page shows a notice when the file changed.
- Each card shows one state. The kit offers a "Write it now" prompt for platforms with no piece.
- A rewrite appears as a proposal with old and new text side by side. Nothing is written until you choose Keep. A studio setting switches between proposing and writing directly.

## Preview and ship, rehearsed locally

- Run preview with no version and it works out the next one from conventional commits since the last semver tag. Turn this off in the release settings or with --no-infer-version.
- The preview comment's table now nests the commits, tickets and issues each pull request covers. A review setting keeps the old flat table.
- preview --local writes the comment to a file, with no push and no token.
- ship --plan shows what every target would do without sending anything.
- `justshipped pull <version>` fetches a bundle branch. `justshipped studio --from-branch <version>` fetches it and opens the studio.
- A failed git remote call now gives one plain message.
- The preview comment, the studio review screen and the bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- The check command also warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append. Append adds the new items without rewording your text.

## New targets, site search and image addresses

- The new changelog-file target keeps a rolling changelog in a docs site. It replaces the entry for a version on re-run.
- The new fastlane target writes store text into fastlane folders. It checks store limits before it writes.
- Both targets write files into your working tree and make no network calls.
- The changelog site's index pages now have a search box and filters for area, version and month. They are on by default. Turn them off with the outputs.site.search settings or the --no-search option.
- The new outputs.images.public setting (none, release or site) says where release images get a public address. With release, the Release targets upload the images as assets and pass the addresses on to later targets. With site, the justshipped site command copies them. The doctor and check commands warn when a target needs an image address and nothing provides one.

## Progress, logs and cost

- The generate, preview, ship and roundup commands now print one line per stage on standard error.
- New global options: --verbose, --quiet, --no-progress, --log with a file name, and --log-prompts. Secrets are redacted from all of it.
- generate --show-prompts prints what would be sent to the model without calling it.
- With a model, a dry run of generate now stops after classify and group. It prints a cost estimate for the write stages instead of spending a full run. Ask for the full dry run with dry-run=full or the matching model setting.
- An optional setting can refuse a run whose estimate is over a set amount.
- Cost and model reported by the Claude and Codex CLIs are now recorded and printed. They show as "unknown" when none was reported.

## Review and items

- `justshipped review request-changes` requests changes on pieces from the CLI.
- The studio kit can approve every piece with no open findings in one click. MCP gets review tools.
- A new review setting lets the Site feed be approved on its own. review.mcp can make MCP read-only.
- item edit (with --title, --summary and --clear), or Rename in the studio, renames an item in every piece. item list shows the items. A new setting in the review block, rewrite or mark, sets how files that already use the old title are handled.
- `justshipped channels <target>` uses the key your scheduler target is set up with to list the channels or accounts it can see. It prints the YAML to paste. Add --write to put the ids into your config. It works with Buffer, Mixpost, Postiz, Publer and Typefully, and only reads.

## Setup and Release targets

- The init command now asks about platforms, scheduler, model and whether to keep bundles in the repo. Each question has an option, and --yes takes the defaults.
- It adds a forge source for GitHub, GitLab and Gitea or Forgejo remotes, and looks for the Claude and Codex command line tools on your PATH.
- Without a terminal and without --yes, it stops and tells you which options to pass.
- The GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body. Pick append (the default), collapse the release tool's notes into a collapsed block, or put the public notes first. The release is no longer described twice.
- With outputs.credits on skip (the default), the credits line is dropped when every author is an owner or maintainer.
- The GitHub target now keeps the old asset until its replacement uploads.

## Fixes

- **Claim check:** It no longer flags questions, greetings or calls to action, and it gives the same verdict across runs. Accept a sentence with the review approve command or the studio's "remember this for later releases". A new claim strictness setting offers standard, off and strict.
- **Rules-only notes:** Items no longer end with the pull request number in brackets. Junk commits such as wip are folded away, and a commit and its revert cancel out. The generate command prints a "Rules-only draft" note when no model was used.
- **CI checks:**
  - The doctor command warns when a release tool opens its pull request with the default token GitHub Actions provides, so your preview or ship workflow never starts.
  - The doctor and check commands flag the case where the require approval setting is on, the share on branch setting is off and CI ships.
  - The doctor command also checks that your agent CLI model is installed and signed in.
  - Workflows that init writes now include a manual run trigger. The example workflows cancel only superseded pull request runs, never a release run.
  - The doctor and publish --plan commands now check targets the same way, with plain messages.
- **Smaller fixes:**
  - The plugins command shows real plugin versions.
  - The roundup command places releases by tag date. --place-by bundle keeps the old rule.
  - voice learn waits for enough edits (five by default, set with --min-edits or a voice setting). Typing "voice learn" as one word now suggests the spaced form.
  - The workflow init writes binds the key variable your config names.
- **Config and init:**
  - init no longer writes the feature card template file unless you ask for it with the template option.
  - A plan from publish now reports an invalid target beside the valid plans. The opt-in skip-invalid flag lets a run send the valid ones.
  - A settings key nested inside a target now gets a message saying to move it up a level.
  - A new app description key holds the README paragraph, apart from the audience key.
- **Unknown version:** The "Cannot tell the version" error now names the last tag. It prints two commands you can copy: generate with --to set to that tag for the last release, and generate with --version for unreleased work. With no tags, it says so and gives a command that works without them. The exit code is unchanged.

Full project and source: https://github.com/cwaits6/justshipped