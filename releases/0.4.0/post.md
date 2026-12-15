# Just Shipped 0.4.0

This release makes runs safer and easier to rehearse. A model that returns nothing now fails the run. You can preview and ship without a token. And init asks you what to set up. Here are the changes that matter most.

## A model that produces nothing now fails the run

If a configured model gives nothing usable, the run now exits 5. It prints the redacted cause and leaves the bundle untouched. Before, it exited 0 and wrote commit subjects as public text.

Pass --allow-rules-fallback to let rules write the missing pieces. You can also turn on the matching option in the model block of your config. After one timeout, the run stops calling the model.

## Check cost before you spend it

With a model, generate --dry-run now stops after classify and group. It prints a cost estimate for the write stages instead of running them. Use --dry-run=full for the old full run. Setting the dry run option in the model block to full does the same.

Cost and model reported by the Claude Code or Codex CLI are now recorded. They show "unknown" when none was reported.

## Rehearse preview and ship locally

- preview --local writes the comment to a file and needs no token.
- ship --plan shows what every target would do without sending anything.
- The pull command and studio --from-branch bring a preview's bundle into the studio. --take-branch takes the branch's copy over your local edits.

## init asks what to set up

Run in a terminal, init now asks which platforms, scheduler, model and bundle choice you want. Each question has a flag, and --yes takes the defaults.

For a GitHub, GitLab or Gitea/Forgejo origin, it adds the forge source. --forge none skips it. It also checks your PATH for the claude and codex commands.

init no longer writes a feature card template unless you pass --template.

## Write the release note in the pull request

A "Release note" or "Release notes" section in a pull or merge request body is now the starting text for that change in every piece. A note that is only none, internal, n/a or skip keeps the change out of the public notes.

The author note settings in the rules block control headings, skip words and length. init can offer a pull request template snippet.

## Rename an item once

The new item list and item edit commands set a name that every piece uses. item edit takes --title, --summary and --clear. The studio has a Rename button beside Why? and Move on "What's in this release".

A new item renames setting in the review block (rewrite or mark) controls what happens to files you edited by hand.

## Review from the CLI

- review request-changes records a change request the same way the studio does.
- The studio kit gets "Approve all that have no open findings".
- A new feed approval setting in the review block lets the Site feed follow the changelog, have its own approval, or never be held back.
- A review tools setting for MCP can be full or read-only.

## Public addresses for release images

The new outputs.images.public setting takes none, release or site. With release, images are uploaded as assets of your GitHub, GitLab or Gitea/Forgejo Release. With site, targets use the images the site command copies.

doctor and check warn when a target needs an image address and nothing provides one.

## Launch checklist after drafts are created

publish and ship now say "Shared as drafts" or "Drafts created". They print a launch checklist of what still needs a person. --strict exits 7 when anything is left out. --no-checklist turns the checklist off.

A re-run after a partial failure creates only what is missing. GitHub and Gitea targets get an opt-in setting to create a draft Release when none exists.

## Keep shipped bundles on a branch

The outputs.keep setting (none, branch or pr) stores each shipped bundle on a branch or in a pull request. That way site, roundup, voice learn, engagement and re-runs can still find it.

site --from-releases builds the site from bundle zips on your Releases. The site command with no bundles now fails unless you pass --allow-empty.

## See what was left out, and what is unsure

The preview comment and the studio review screen now list changes left out of the public notes, with a reason. They also list entries that are close calls. check adds an unsure-entries warning that never blocks, even with --strict.

## Edited files that miss new changes

check now warns with edited-file-missing-items when a file you edited by hand does not mention items added since. The preview comment and the studio Refine screen list them too.

Set the edited files option in the review block to append to have new items added in the file's own format. The default, keep, leaves the file alone.

## Scheduler channels from the CLI

The new channels command takes a target name and uses that target's configured key to list the channels or accounts it can see. It then prints the YAML to paste. --write puts the ids into your config.

It works for Buffer, Mixpost, Postiz, Publer and Typefully, and only reads.

## Fewer false alarms from the claim check

The claim check no longer flags questions, greetings and calls to action. It gives the same count on each run over the same commits. You can remember an accepted sentence for later releases. review approve records the same approval as the studio. A new strictness setting offers standard, off and strict.

## Better doctor and CI checks

- doctor fails, and check reports approvals-not-shared, when approvals are required, a CI workflow ships, and sharing approvals on the branch is off.
- Workflows that init writes now have a manual run trigger.
- doctor checks that your agent CLI model is installed and signed in.
- doctor warns when release-please, Changesets or semantic-release opens its pull request or release with the default GitHub token. In that case your Just Shipped workflow never starts.
- Preview runs no longer run twice per update, and release runs are never cancelled.
- doctor and publish --plan now check targets the same way and give plain messages for missing values.

## Smaller fixes

- **Rules-only notes are cleaner.** Items no longer end with a trailing pull request number. Junk commit subjects such as wip are folded away. A commit and its revert cancel out. generate prints a "Rules-only draft" note when no model was used.
- **Target errors are clearer.** publish --plan now reports an invalid target beside the valid plans. --skip-invalid lets a real publish send the rest.
- **New config key.** app.description holds the README paragraph. app.audience stays for who reads the notes.
- **Unknown version errors help more.** "Cannot tell the version" now names the last tag. It prints two commands to copy: generate with --to and that tag for the last release, and generate with --version for unreleased work. With no tags, it says so and gives a command that works without them. The exit code is unchanged.