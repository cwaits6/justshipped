---
app: Just Shipped
version: 0.4.0
date: 2026-12-15
---

## New

- init asks what to set up

  When you run init in a terminal, it now asks which platforms, scheduler, model and bundle choice you want. Each question has a flag, and --yes takes the defaults. For a GitHub, GitLab or Gitea/Forgejo origin it adds the forge source (--forge none skips it), and it checks your PATH for the claude and codex commands.
- Request changes and approve whole kits from the CLI

  The new review request-changes command records a change request the same way the studio does. The studio kit gets "Approve all that have no open findings". A new feed approval setting in the review block lets the Site feed follow the changelog, have its own approval, or never be held back. A review tools setting for MCP can be full or read-only.
- Rehearse preview and ship locally

  preview --local writes the comment to a file and needs no token. ship --plan shows what every target would do without sending anything. The pull command and studio --from-branch bring a preview's bundle into the studio, and --take-branch takes the branch's copy over your local edits.
- Estimate cost before a run

  With a model, generate --dry-run now stops after classify and group and prints a cost estimate for the write stages instead of running them. Use --dry-run=full, or set the dry run option in the model block to full, for the old full run. Cost and model reported by the Claude Code or Codex CLI are now recorded, and show "unknown" when none was reported.
- Use the release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now the starting text for that change in every piece. A note that is only none, internal, n/a or skip keeps the change out of the public notes. The author note settings in the rules block control headings, skip words and length, and init can offer a pull request template snippet.
- Rename an item once for every piece

  The new item list and item edit commands (with --title, --summary and --clear) set a name that every piece uses. The studio has a Rename button beside Why? and Move on "What's in this release". A new item renames setting in the review block (rewrite or mark) controls what happens to files you edited by hand.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) says where images get a public address. With release, images are uploaded as assets of your GitHub, GitLab or Gitea/Forgejo Release. With site, targets use the images the site command copies. doctor and check warn when a target needs an image address and nothing provides one.
- Launch checklist after drafts are created

  publish and ship now say "Shared as drafts" or "Drafts created" and print a launch checklist of what still needs a person. --strict exits 7 when anything is left out, and --no-checklist turns the checklist off. A re-run after a partial failure creates only what is missing, and GitHub and Gitea targets get an opt-in setting to create a draft Release when none exists.
- Keep shipped bundles on a branch

  The outputs.keep setting (none, branch or pr) stores each shipped bundle on a branch or in a pull request, so site, roundup, voice learn, engagement and re-runs can still find it. site --from-releases builds the site from bundle zips on your Releases. site with no bundles now fails unless you pass --allow-empty.
- See what was left out and what is unsure

  The preview comment and the studio review screen now list changes left out of the public notes, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks, even with --strict.
- Warn when an edited file misses new changes

  check now warns with edited-file-missing-items when a file you edited by hand does not mention items added since. The preview comment and the studio Refine screen list them too. Set the edited files option in the review block to append to have new items added in the file's own format. The default, keep, leaves the file alone.
- List scheduler channels from the CLI

  The new channels command takes a target name, uses that target's configured key to list the channels or accounts it can see, then prints the YAML to paste. --write puts the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully, and only reads.

## Improved

- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings and calls to action, and it gives the same count on each run over the same commits. You can remember an accepted sentence for later releases, and the review approve command records the same approval as the studio. A new strictness setting offers standard, off and strict.

## Fixed

- Fail the run when a model produces nothing

  If a configured model gives nothing usable, the run now exits 5, prints the redacted cause and leaves the bundle untouched. Before, it exited 0 and wrote commit subjects as public text. Pass --allow-rules-fallback, or turn on the matching option in the model block, to let rules write the missing pieces. After one timeout, the run stops calling the model.
- Tidier init and clearer target errors

  init no longer writes a feature card template unless you pass --template. publish --plan now reports an invalid target beside the valid plans, and --skip-invalid lets a real publish send the rest. A new app.description key holds the README paragraph, and app.audience stays for who reads the notes.
- Warn about approvals CI can't see and a model CLI that isn't ready

  doctor fails, and check reports approvals-not-shared, when approvals are required, a CI workflow ships, and sharing approvals on the branch is off. Workflows that init writes now have a manual run trigger so you can re-run by hand. doctor also checks that your agent CLI model is installed and signed in.
- Cleaner rules-only notes

  Rules-only notes no longer end items with a trailing pull request number. Junk commit subjects such as wip are folded away, and a commit and its revert cancel out. generate prints a "Rules-only draft" note when no model was used.
- doctor catches silent CI and target set-up failures

  doctor now warns when release-please, Changesets or semantic-release opens its pull request or release with the default GitHub token, so your Just Shipped workflow never starts. Preview runs no longer run twice per update, and release runs are never cancelled. doctor and publish --plan now check targets the same way and give plain messages for missing values.
- Clearer error when the version is unknown

  "Cannot tell the version" now names the last tag and prints two commands to copy: generate with --to and that tag for the last release, and generate with --version for unreleased work. With no tags, it says so and gives a command that works without them. The exit code is unchanged.
