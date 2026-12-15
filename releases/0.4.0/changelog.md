---
app: Just Shipped
version: 0.4.0
date: 2026-12-15
---

## New

- Request changes and approve whole kits

  You can now request changes from the command line with the review request-changes command, and add a comment, a name or a bundle. The studio kit has "Approve all that have no open findings". A new setting lets the Site feed follow the changelog's approval, have its own approval, or never be held back. New MCP review tools come with a setting to make them read-only.
- Rehearse preview and ship locally

  Preview can now run locally: it writes the comment to a file and pushes and posts nothing. Ship can print a plan of what each target would do. The pull command and the studio command with --from-branch fetch a bundle branch and open it in the studio, and a local copy with edits is never overwritten unless you ask. A missing git remote now gets one plain message, and git's own text shows only with --verbose.
- Use the release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now the starting text for that change in every piece. GitHub, GitLab and Gitea/Forgejo are supported. A note that is only a skip word, such as none or internal, keeps the change out of the public notes. A new setting block controls this, and init can offer a pull request template snippet.
- Carry a renamed item into every piece

  The item list and item edit commands let you set a new title or summary once, or clear it, and every piece uses it. The studio has Rename beside Why? and Move on "What's in this release". A new setting chooses whether kept files that still use the old title are rewritten or only marked.
- Public addresses for release images

  A new images setting under outputs lets release images get a public address, either from the Release or from your site. With the Release choice, the Release targets upload the images as assets. With the site choice, the site command copies them. Targets such as Buffer can then take images, and doctor and check warn when no address is available.
- Warn when an edited file misses new changes

  Each run now reports the items an edited file does not mention. The check command shows an edited-file-missing-items warning, and the studio Refine screen lists the items. A new review setting can append new items in the file's own format without rewording your text. The default still keeps the file as you left it.
- Keep shipped bundles on a branch

  A new outputs setting can save each shipped bundle to a branch or open a pull request that adds it. The roundup, voice learn, engagement and site commands can read bundles from there. The site command can also build from bundle zips on Releases with --from-releases. Site now fails when it finds no bundles, unless you pass --allow-empty.
- See what was left out and what is unsure

  The preview comment and the studio review screen now list the changes left out of the public notes, with reasons, and the entries that are close calls. The check command adds an unsure-entries warning that never blocks. Settings control each list, the row cap and whether the model may mark entries unsure.
- List scheduler channels with your key

  The new channels command takes a target, lists the channels or accounts your configured key can see, and prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully, and it only reads.

## Improved

- Estimate cost before a run

  With a model, a dry run of generate now stops after classify and group, and prints a token and cost estimate for the write stages. Use --dry-run=full, or set the model's dry run option to full, to get the old full run. Cost and model reported by the Claude and Codex CLIs are recorded and shown. A failed run shows "unknown" instead of "$0.00".
- List what still needs a person after drafts

  Publish and ship now say "Shared as drafts" or "Drafts created" instead of "Published". They print a launch checklist with draft links, copy-only pieces, held-back pieces and open warnings. With --strict they exit 7 when anything is left out, and a re-run after a partial failure creates only what is missing.
- Tidier init and clearer target errors

  Init no longer writes the feature card template unless you pass --template. Publish --plan reports an invalid target next to the valid plans, and the new --skip-invalid flag lets a real publish send the rest. A nested settings key in a target now gets a message saying to move it. A new app description setting holds the app description, and the audience setting is for who reads the notes.
- Flag approvals that can't reach CI

  Doctor and check (approvals-not-shared) now warn when approval is required, a CI workflow ships, and approvals are not shared on the branch. Workflows written by init gain a manual run trigger so you can re-run by hand. Doctor also checks that the configured agent CLI model is installed and signed in.

## Fixed

- Fail when a configured model produces nothing

  If a configured model produces nothing usable, the run now exits 5 and prints the cause with secrets removed, and nothing is written. Use --allow-rules-fallback, or turn on the model's rules fallback option, to let rules write the pieces that have no text yet. After a timeout, no more model calls are made, and check reports written-without-model.
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings and calls to action, and it gives the same count on every run over the same commits. An accepted-claims file remembers sentences you approve, and the review approve command records approval from the CLI. A new claim strictness setting offers standard, off and strict.
- Cleaner rules-only notes

  Rules-only drafts no longer end items with a pull request number in parentheses. Junk commits such as "wip" are folded away. A commit and its revert cancel out, and a revert of a change outside the release shows as "Removed: ...". Generate prints a "Rules-only draft" note when no model was used.
- Doctor catches silent CI and target failures

  Doctor warns when a release pull request opened with the default GitHub Actions token will not start your preview or ship workflow, and the action docs have an example that avoids the problem without a personal token. Preview workflows no longer run twice per update. Doctor and publish --plan now check targets the same way.
- Clearer error when the version is unknown

  "Cannot tell the version" now names the last tag and prints two commands to copy: generate with --to and the last tag, and generate with --version and the next version. With no tags, it says so and gives the command that works without them. The docs now say a release tag is not required.
