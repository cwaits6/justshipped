# Just Shipped 0.4.0

This release tells you more about what it did and what it skipped. You can rename an item in one place, see what was left out, and get a checklist after drafts are created. A failed model run now stops the run instead of quietly falling back.

## Rename an item once, everywhere

The new command justshipped item edit sets a title or summary for an item once, and every piece uses it. It takes the options --title, --summary and --clear. Run justshipped item list to see the items. The studio has a new Rename button beside Why? and Move.

A new review setting decides what a rename does to files you kept. It can rewrite them, or only mark them.

## Public addresses for release images

The new outputs.images.public setting says where images get a public address. Its values are none, release or site.

- With release, images upload as assets of the GitHub, GitLab or Gitea/Forgejo Release.
- With site, justshipped site copies them.

doctor and check warn when a target needs image addresses and nothing provides them.

## See what was left out and what is unsure

The preview comment, the studio review screen and the bundle now list the Left out changes, each with a reason. They also list the Unsure entries, which are the close calls.

justshipped check adds an unsure-entries warning. It never blocks, even with --strict.

## A launch checklist after drafts are created

publish and ship now say Shared as drafts or Drafts created. They print a launch checklist of what still needs a person, and save it in the bundle.

- --strict exits 7 when anything is left out.
- --no-checklist turns the checklist off.
- Scheduler targets that partly fail pick up where they stopped when you re-run.
- GitHub and Gitea Release targets have a new opt-in setting that creates a draft Release when none exists.

## Keep shipped bundles after ship

The new outputs.keep setting saves each shipped bundle to a branch or a pull request. Its values are none, branch or pr. Later roundup, voice learn, engagement and site runs can then find the bundle.

site --from-releases builds the site from bundle zips on Releases. Running site with no bundles now fails unless you pass --allow-empty.

## List scheduler channels from the command line

Run justshipped channels with a target name. It uses your configured key to list the channels or accounts it can see, then prints the YAML to paste. Add --write to put the ids into your config.

It works for Buffer, Mixpost, Postiz, Publer and Typefully. It only reads.

## A failed model run now fails the run

If a configured model produces nothing usable, the run exits 5. It prints the cause with secrets removed and writes nothing.

To let rules fill in instead, pass --allow-rules-fallback or turn on the matching model setting. Rules then write only the pieces that have no text yet.

After one timeout, no more model calls are made. The model timeout setting now also reaches the Claude Code and Codex plugins.

## Edited files warn about missed changes

When you hand-edit a file, later runs tell you which new items it does not mention. check reports edited-file-missing-items, and the studio Refine screen lists the gaps.

A new review setting for edited files, with the values keep or append, can add the new items without rewording your text.

## Smaller improvements

- **Init and target errors:** init no longer writes the sample feature card template unless you pass init --template. publish --plan reports an invalid target next to the valid plans, and --skip-invalid lets a real publish send the rest. A settings: key nested inside a target now gets a message telling you to move it up. A new app.description key holds the app's description, separate from app.audience.
- **Claim check:** it no longer flags questions, greetings and calls to action, and it gives the same count on every run. You can remember an accepted sentence in an accepted-claims file, or with justshipped review approve and a piece name. A new setting sets claim strictness to standard, off or strict.
- **Approvals and model CLIs:** doctor fails, and check reports approvals-not-shared, when approvals are required, CI ships, and sharing approvals on the branch is off. Workflows written by init now have a manual run trigger, so you can re-run them by hand. doctor also checks that your agent CLI model is installed and signed in.

## Fixes

- **Rules-only notes:** items no longer end with a trailing pull request number. Junk commit subjects such as wip or fix are folded. A commit and its revert cancel each other out. generate prints a Rules-only draft note when no model was used.
- **CI and target set-up:** doctor warns when release-please, Changesets or semantic-release opens its pull request or release with the default GitHub token, which keeps your Just Shipped workflow from starting. Preview runs no longer double up on a pull request. doctor and publish --plan now check targets the same way, so doctor exits 2 on a config that publish rejects.
- **Unknown version:** the Cannot tell the version error now names the last tag. It prints two commands to copy: justshipped generate --to with that tag, and justshipped generate --version with the next version. With no tags, it says so and gives the command that works without them. The docs now say a release tag is not required.

Full project: https://github.com/cwaits6/justshipped