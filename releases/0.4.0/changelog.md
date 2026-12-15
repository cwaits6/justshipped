---
app: Just Shipped
version: 0.4.0
date: 2026-12-15
---

## New

- Rename an item once, everywhere

  The new command justshipped item edit sets a title or summary for an item once, using the options --title, --summary and --clear, and every piece uses it. justshipped item list shows the items, and the studio has a Rename button beside Why? and Move. A new review setting chooses whether renamed items rewrite kept files or only mark them.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) says where images get a public address. With release, images upload as assets of the GitHub, GitLab or Gitea/Forgejo Release. With site, justshipped site copies them. doctor and check warn when a target needs image addresses and nothing provides them.
- See what was left out and what is unsure

  The preview comment, the studio review screen and the bundle now list the Left out changes with a reason, and the Unsure entries that are close calls. justshipped check adds an unsure-entries warning that never blocks, even with --strict.
- A launch checklist after drafts are created

  publish and ship now say Shared as drafts or Drafts created, and print a launch checklist of what still needs a person, saved in the bundle. --strict exits 7 when anything is left out, and --no-checklist turns the checklist off. Scheduler targets that partly fail pick up where they stopped on a re-run. GitHub and Gitea Release targets have a new opt-in setting that creates a draft Release when none exists.
- Keep shipped bundles after ship

  The new outputs.keep setting (none, branch or pr) saves each shipped bundle to a branch or a pull request. Later roundup, voice learn, engagement and site runs can then find it. site --from-releases builds the site from bundle zips on Releases. site with no bundles now fails unless you pass --allow-empty.
- List scheduler channels from the command line

  justshipped channels with a target name uses your configured key to list the channels or accounts it can see, then prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully, and it only reads.
- Edited files now warn about missed changes

  When you hand-edit a file, later runs tell you which new items it does not mention. check reports edited-file-missing-items, and the studio Refine screen lists the gaps. A new review setting for edited files (keep or append) can add the new items without rewording your text.

## Improved

- Cleaner init and clearer target config errors

  init no longer writes the sample feature card template unless you pass init --template. publish --plan reports an invalid target next to the valid plans, and --skip-invalid lets a real publish send the rest. A settings: key nested in a target now gets a message saying to move it up. A new app.description key holds the app's description, separate from app.audience.
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings and calls to action, and it gives the same count on each run. You can remember an accepted sentence in an accepted-claims file, or with justshipped review approve and a piece name. A new setting sets claim strictness to standard, off or strict.
- Doctor flags approvals that can't reach CI and model CLIs that aren't ready

  doctor fails and check reports approvals-not-shared when approvals are required, CI ships, and sharing approvals on the branch is off. Workflows written by init now have a manual run trigger, so you can re-run them by hand. doctor also checks that your agent CLI model is installed and signed in.

## Fixed

- A failed model run now fails the run

  If a configured model produces nothing usable, the run exits 5, prints the cause with secrets removed, and writes nothing. Pass --allow-rules-fallback, or turn on the matching model setting, to let rules write only the pieces that have no text yet. After one timeout, no more model calls are made, and the model timeout setting now reaches the Claude Code and Codex plugins.
- Cleaner rules-only notes

  Rules-only notes no longer end items with a trailing pull request number. Junk commit subjects such as wip or fix are folded, and a commit and its revert cancel each other out. generate prints a Rules-only draft note when no model was used.
- Doctor catches silent CI and target set-up problems

  doctor warns when release-please, Changesets or semantic-release opens its pull request or release with the default GitHub token, which keeps your Just Shipped workflow from starting. Preview runs no longer double up on a pull request. doctor and publish --plan now check targets the same way, so doctor exits 2 on a config that publish rejects.
- Clearer error when the version is unknown

  The Cannot tell the version error now names the last tag. It prints two commands to copy: justshipped generate --to with that tag, and justshipped generate --version with the next version. With no tags, it says so and gives the command that works without them. The docs now say a release tag is not required.
