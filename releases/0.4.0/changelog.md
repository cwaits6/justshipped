---
app: Just Shipped
version: 0.4.0
date: 2026-12-15
---

## New

- Launch checklist after drafts are created

  The publish and ship commands now print "Shared as drafts" or "Drafts created" instead of "Published", with one line per target and a link. They also write a launch checklist into the bundle, as a JSON file and a Markdown file, listing what still needs a person: review links, copy-only pieces, the store step, held-back pieces and open warnings. Turn it off for one run with --no-checklist. With --strict, the run exits 7 when anything is left out. A re-run after a partial failure creates only what is missing.
- Keep shipped bundles on a branch, or build the site from releases

  A new outputs.keep setting (none, branch or pr) saves each shipped bundle to a separate branch or a pull request. The roundup, voice learn, engagement and site commands can read bundles from there. site --from-releases downloads bundle zips from Releases. The site command with no bundles now fails unless you pass --allow-empty.
- New channels command for scheduler set-up

  The new channels command, run as justshipped channels with a target name, uses the key named in your target's *_env setting to list the channels or accounts it can see. It then prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully, and it only reads.
- Warnings when an edited file misses new changes

  After you edit a file by hand, later runs tell you which release items it does not mention. The check command reports a new finding, edited-file-missing-items, and the studio Refine screen lists the items. Set the review setting for edited files to append to have new items added without rewording your text. The default, keep, leaves the file as it is.

## Improved

- Fewer false alarms from the claim check

  The check for claims with no backing change now skips questions, greetings and calls to action, and gives the same count on repeat runs. You can keep accepted sentences in an accepted-claims file, and justshipped review approve followed by a piece name records an approval. A new claim strictness setting offers standard (the default), off and strict.
- Cleaner rules-only notes

  Rules-only drafts now drop the trailing pull request number from item text and fold away junk commit subjects such as "wip". A commit and its revert cancel each other out. The generate command prints a "Rules-only draft" note when no model was used.
- Clearer error when the version is unknown

  The "Cannot tell the version" error now names your last tag. It prints two commands to copy: justshipped generate --to with that tag, and justshipped generate --version with the next version. With no tags, it says so. The docs now state that a release tag is not required. The exit code is unchanged.

## Fixed

- A model that produces nothing now fails the run

  If a configured model gives nothing usable for a text stage, the run exits 5 and prints the cause with secrets removed. It no longer exits 0 and writes commit subjects as public text. To fall back to rules instead, pass --allow-rules-fallback or turn on the matching option in the model settings. After one timeout, the run makes no more model calls. The check command also reports a new finding, written-without-model.
- Doctor flags approvals that can't reach CI

  The doctor command fails, and check reports approvals-not-shared, when the review setting that requires approval is on, a CI workflow runs ship, and the review setting that shares approvals on the branch is off. Workflows written by init now include a manual run trigger, so you can re-run by hand. The doctor command also checks that the agent CLI model is installed and signed in.
- Doctor catches silent CI and target set-up failures

  The doctor command now warns when a release pull request opened with the default GitHub token leaves a Just Shipped workflow waiting. Previews no longer run twice, because the generated workflows cancel in-progress runs only for pull requests. The doctor command and publish --plan now check targets the same way, and a missing value gets a plain message.
