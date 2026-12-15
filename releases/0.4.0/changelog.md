---
app: Just Shipped
version: 0.4.0
date: 2026-12-15
---

## New

- Cost estimate before a run, cheaper dry run

  When a model is set, generate --dry-run now stops after classify and group, prints the table, and prints a token and cost estimate for the write stages without calling the model. Use --dry-run=full, or set the model's dry run setting to full, for the old full run. Runs also record the cost and model that the Claude and Codex CLIs report in the release bundle data, and a run that failed before any cost was reported shows "unknown".
- Use the release note written in the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change, on GitHub, GitLab and Gitea/Forgejo. A note that is only a skip word (none, internal, n/a or skip by default) keeps the change out of the public notes. A new author-note settings block under rules controls this, and init can offer a pull request template snippet.
- Rename an item once for every piece

  The new justshipped item list and justshipped item edit commands (with --title, --summary and --clear) set a title or summary that every output reads, so you no longer edit each file by hand. The studio gets a Rename button beside Why? and Move. A review setting for item renames, with the values rewrite or mark, controls how files you edited are handled.
- Launch checklist after drafts are created

  The publish and ship commands now say "Shared as drafts" or "Drafts created" instead of "Published", and they print and store a launch checklist of what still needs a person. The --strict flag (or the publish.strict setting) exits 7 when anything is left out, and --no-checklist turns the checklist off. Re-runs after a partial failure create only what is missing, and the GitHub and Gitea release targets have an opt-in setting to create a draft Release.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) says where images get a public address. With release, the GitHub, GitLab and Gitea/Forgejo Release targets upload them as Release assets. With site, the justshipped site command copies them and targets use outputs.site.url. The doctor and check commands warn (images-no-public-address) when a target needs an image address and none is set.
- Preview lists what was left out and what is unsure

  The preview comment, the studio review screen and the bundle now show a "Left out" list with a reason for each change, and an "Unsure" list of close calls. The check command has a new unsure-entries warning that never blocks, and settings control whether each list shows and how many rows appear.
- Warn when an edited file misses new changes

  Each run now reports the release items that a file you edited does not mention. The check command shows an edited-file-missing-items warning (an error under --strict). A new review setting for edited files, with the values keep or append, lets the tool append new items in the file's own format without rewording your text. The default stays keep.
- Keep shipped bundles on a branch or build the site from releases

  The new outputs.keep setting (none, branch or pr) saves each shipped bundle to a branch (justshipped/bundles by default) or a pull request, never straight to the default branch. The site --from-releases option builds the site from bundle zips on Releases. The site command with no bundles now fails with a plain message unless you pass --allow-empty. The init command can write a Pages workflow example.
- List scheduler channels with your key

  The new justshipped channels command takes a target name, uses the key from that target's *_env setting to list the channels or accounts it can see, and prints the YAML to paste. Add --write to put the ids into your YAML config while keeping its comments and formatting. It works for Buffer, Mixpost, Postiz, Publer and Typefully, and uses read-only requests.

## Improved

- Tidier init and clearer target config errors

  The init command no longer writes the sample feature card template file unless you pass --template. The publish --plan command now shows an invalid target inline beside the valid plans, and the new --skip-invalid flag lets a real publish send the valid ones. A settings: key nested in a target gets a message saying to move it up. A new app.description key holds the app description, and app.audience is for who reads the notes.
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings and calls to action, and gives the same count on repeat runs over the same commits. You can remember an accepted sentence for later releases in the studio or with the justshipped review approve command. The new claim strictness setting takes off, standard or strict. A sentence you edited yourself is not flagged.
- Cleaner rules-only notes

  Rules-only drafts now drop trailing pull request numbers from item text and fold junk subjects like wip or misc. A commit and its revert cancel out, and the generate command labels the output "Rules-only draft" when no model was used.

## Fixed

- Failed model runs now fail instead of exiting 0

  If a configured model produces nothing usable, the run now exits 5, prints the redacted cause, and leaves the bundle untouched. Before, it exited 0 and could replace reviewed AI text with commit subjects. You can opt in to a rules fallback with --allow-rules-fallback or the matching model setting. After the first timeout or failed CLI start, the run makes no more model calls, and the check command has a new written-without-model finding.
- Catch approvals that can't reach CI and a model CLI that isn't ready

  The doctor and check commands (approvals-not-shared) now flag a setup where approvals are required, a CI workflow ships, and approvals are not shared on the branch. Workflows from init and the examples gain a manual-run trigger so you can re-run by hand. The doctor command also checks that the configured agent CLI model is installed and signed in, and says "could not check" when it can't tell.
- doctor catches silent CI and target set-up problems

  The doctor command now warns when release-please, Changesets or semantic-release opens its pull request or release with the default GitHub token, so your Just Shipped workflow never starts. Workflows from init stop cancelling release runs and avoid duplicate preview runs. The doctor and publish --plan commands now check targets the same way, with plain messages for missing values like repo.
- Clearer error when the version is unknown

  "Cannot tell the version" now names the last tag and prints two commands to copy: justshipped generate --to with that tag, and justshipped generate --version with the next version. With no tags, it says so and gives a command that works without tags. The exit code is unchanged, and the docs now say a release tag is not required.
