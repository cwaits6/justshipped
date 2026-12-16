# Just Shipped 0.4.0

This release makes shipping safer, lets you rehearse runs before anything leaves your machine, and adds two new file targets. A few defaults changed, so read the first items before you upgrade.

## A silent model failure now fails the run

If a configured model produces nothing usable, the run now exits 5 and prints the redacted cause. Before, it exited 0. Nothing is written, so an existing bundle stays as it was.

To fall back to rules, pass --allow-rules-fallback, or turn on the matching option under model.

## Launch checklist after drafts are created

The publish and ship commands now print "Shared as drafts" or "Drafts created" instead of "Published". You get one line per target and a launch checklist of what still needs a person. The checklist is stored in the bundle. --no-checklist turns it off.

- With --strict (or the publish.strict setting), the command exits 7 when anything is left out.
- The check command has a new finding, pieces-not-approved, for unapproved pieces.
- A re-run after a partial failure creates only what is missing.

## Readiness gate and approval from the pull request

Run ship --check or publish --check, or set the readiness config option to errors or warnings. A ship with findings then stops before anything is sent and exits 7. The default is off.

An approving review on the pull request, or a /justshipped approve comment, can now approve pieces. Two new review settings turn this on. Both are off by default, and the author needs write access.

The README now says which command to use when.

## Rehearse preview and ship

- The preview command with --local writes the comment body to a file and prints its path. It pushes nothing, posts nothing and needs no token.
- The ship command with --plan shows what each target would do.
- A normal ship now checks every target's settings before it pushes the bundle branch.
- The pull command with a version fetches the bundle branch.
- The studio command with --from-branch and a version fetches the branch and opens the studio. Local edits are never overwritten unless you pass --take-branch.
- A missing git remote now gives one plain message. Git's own text appears only with --verbose.

## Two new targets: changelog-file and fastlane

Both write files into your working tree and make no network calls.

- The changelog-file target keeps a rolling changelog in a docs site. Re-running replaces the entry for that version.
- The fastlane target writes store text into fastlane folders. It fails if any text is over the store limits.

## Search and filter on the changelog site

Index pages now have a search box and filters for area, version and month. They run in the browser and are on by default. Turn them off with --no-search or in the site's search settings.

Index pages now allow a small script, so their content security policy is a little looser. Release pages and the 404 page keep the old policy.

## Use the release note from the pull request

A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes.

Tune this in the new author note block in the rules settings. The init command can also offer a pull request template snippet.

## Rename an item once, everywhere

A new title or summary you set for an item now carries into every piece, so you no longer edit each file by hand. Use the justshipped item list and justshipped item edit commands, or Rename in the studio.

The item renames setting in the review section decides whether pieces still using the old name are rewritten or only marked.

## Public addresses for release images

The new outputs.images.public setting gives release images a public address, through your Release or through your site.

- **Release:** images upload as assets of the GitHub, GitLab or Gitea/Forgejo Release.
- **Site:** the justshipped site command copies them, and targets use outputs.site.url.

The doctor and check commands warn when a target needs an image address and nothing provides one.

## Keep shipped bundles, build the site from releases

The new outputs.keep setting can save each shipped bundle to a separate orphan branch or to a pull request. It never writes to the default branch.

The site command accepts --from-releases to build from bundle zips on Releases. It now fails with a plain message when it finds no bundles, unless you pass --allow-empty. The init command can also write a Pages workflow example.

## List scheduler channels from the CLI

The new justshipped channels command takes a scheduler target and uses the key you configured to list the channels or accounts it can see. It then prints the YAML to paste. Add --write to put the ids into your config.

It works for Buffer, Mixpost, Postiz, Publer and Typefully, and only reads.

## Keep unchanged pieces, retry fallbacks, rewrite one piece

- A re-run now keeps the text of pieces whose inputs did not change. Switch this off with the unchanged pieces setting in the review section, or for one run with the --unchanged-pieces option on generate.
- The --retry-fallbacks option on generate calls the model only for files written by rules.
- The new justshipped rewrite command rewrites one piece.
- Text slightly over a hard limit is now trimmed at a sentence or word boundary. The trim over limit setting in the outputs section sets the margin.

## More visibility while you work

- The generate, preview, ship and roundup commands print one line per stage on standard error.
- New global flags: --verbose, --quiet, --no-progress, --log (names a log file) and --log-prompts.
- The --show-prompts option on generate prints what would be sent to the model without calling it.
- The preview comment, the studio review screen and the bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.

## Setup and review

- The init command now asks about platforms, scheduler, model and where to keep bundles, and writes your answers. Each question has a flag, and --yes takes the defaults. It adds the forge source for GitHub, GitLab and recognisable Gitea/Forgejo remotes. It also looks for the claude and codex tools on your PATH.
- The new justshipped review request-changes command lets you request changes on pieces from the CLI.
- The studio kit can approve every piece with no open findings in one click.
- MCP gets review tools. The review.mcp setting can make MCP read-only.
- The feed approval setting in the review section lets the Site feed be approved on its own.
- The check command now warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append, which adds the new items without rewording your text.

## Studio

A running studio now reads the config from disk on each request and shows a notice when the file changed. After you turn a platform on, it offers "Write it now" for the missing piece. Each card shows one state. A rewrite is a proposal with old and new text side by side until you choose Keep or Discard.

## Releases and cost

- The GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body. Pick append (the default), collapse the release tool's notes into a collapsed block, or put the public notes first. The release is no longer described twice.
- With the outputs.credits setting on skip (the default), the credits line is dropped when every author is an owner or maintainer.
- The GitHub target keeps the old asset until its replacement uploads.
- With a model, a dry run (generate --dry-run) now stops after sorting and grouping. It prints an estimate of tokens and cost for the write stages. Use --dry-run=full, or set the dry run setting under model to full, for the old full run.
- Claude and Codex cost and model are now recorded as the CLI reports them. A run that failed before reporting shows "unknown".

## Fixes

- **Claim check:** it no longer flags questions, greetings or calls to action, and it gives the same verdict across runs. Accept a sentence with the review approve command or the studio's "remember this for later releases". A new claim strictness setting offers standard, off and strict.
- **Rules-only notes:** items no longer end with the pull request number in brackets. Junk commits such as wip are folded away. A commit and its revert cancel out. The generate command prints a "Rules-only draft" note when no model was used.
- **CI checks:** the doctor command warns when a release tool opens its pull request with the default token GitHub Actions provides, so your preview or ship workflow never starts. The example workflows cancel only superseded pull request runs, never a release run. The doctor command and publish --plan now check targets the same way, with plain messages.
- **Approvals and model CLI:** the doctor and check commands flag the case where the require approval setting is on, the share on branch setting is off and CI ships. Workflows that init writes now include a manual run trigger. The doctor command also checks that your agent CLI model is installed and signed in.
- **Plugins, roundup and voice:**
  - The plugins command shows real plugin versions.
  - The roundup command places releases by tag date. --place-by bundle keeps the old rule.
  - The voice learn command waits for enough edits: five by default, set with --min-edits or a voice setting.
  - Typing "voice learn" as one word now suggests the spaced form.
  - The workflow init writes binds the key variable your config names.

## Smaller changes

- When the "Cannot tell the version" error appears, it now names the last tag. It prints two commands you can copy: generate with --to and the last tag for the last release, and generate with --version and the next version for unreleased work. With no tags, it says so and gives a command that works without them. The exit code is unchanged. The docs now say a release tag is not required.
- The init command no longer writes the feature card template file unless you ask for it with --template.
- A plan-only publish (publish --plan) reports an invalid target inline beside the valid ones. The --skip-invalid option, or the skip invalid setting under publish, lets a real publish send the rest.
- A settings: key nested in a target now gets a message saying to move it up.
- The new app.description key holds the app description, kept apart from app.audience.

Source and issues: https://github.com/cwaits6/justshipped