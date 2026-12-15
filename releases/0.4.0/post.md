# Just Shipped 0.4.0

This release is about what happens after the drafts exist. You get a checklist of what still needs a person, a way to keep shipped bundles around, and a run that fails loudly when a model gives you nothing. The doctor command also catches more set-up problems before they bite in CI.

## A launch checklist after drafts are created

The publish and ship commands now say "Shared as drafts" or "Drafts created" instead of "Published". You get one line per target, with a link.

They also write a launch checklist into the bundle, as a JSON file and a Markdown file. It lists what still needs a person:

- review links
- copy-only pieces
- the store step
- held-back pieces
- open warnings

Use --no-checklist to skip it for one run. With --strict, the run exits 7 when anything is left out. If a run partly fails, a re-run creates only what is missing.

## Keep shipped bundles, or build the site from releases

A new outputs.keep setting takes none, branch or pr. It saves each shipped bundle to a separate branch or a pull request. The roundup, voice learn, engagement and site commands can read bundles from there.

site --from-releases downloads bundle zips from Releases.

**Heads up:** the site command now fails when it finds no bundles. Pass --allow-empty to let it run anyway.

## New channels command for scheduler set-up

Run justshipped channels with a target name. It uses the key named in that target's *_env setting to list the channels or accounts it can see, then prints the YAML to paste. Add --write to put the ids into your config.

It works for Buffer, Mixpost, Postiz, Publer and Typefully. It only reads.

## A model that produces nothing now fails the run

Before, a configured model could return nothing usable and the run still exited 0, with commit subjects written as public text. Now the run exits 5 and prints the cause, with secrets removed.

To fall back to rules instead, pass --allow-rules-fallback or turn on the matching option in the model settings. After one timeout, the run makes no more model calls. The check command also reports a new finding, written-without-model.

## Warnings when an edited file misses new changes

After you edit a file by hand, later runs tell you which release items it does not mention. The check command reports a new finding, edited-file-missing-items, and the studio Refine screen lists the items.

Set the review setting for edited files to append to add new items without rewording your text. The default, keep, leaves the file as it is.

## Fewer false alarms from the claim check

The check for claims with no backing change now skips questions, greetings and calls to action. It gives the same count on repeat runs.

You can keep accepted sentences in an accepted-claims file. justshipped review approve followed by a piece name records an approval. A new claim strictness setting offers standard (the default), off and strict.

## Cleaner rules-only notes

Rules-only drafts now drop the trailing pull request number from item text and fold away junk commit subjects such as "wip". A commit and its revert cancel each other out. The generate command prints a "Rules-only draft" note when no model was used.

## Clearer error when the version is unknown

The "Cannot tell the version" error now names your last tag. It prints two commands to copy: justshipped generate --to with that tag, and justshipped generate --version with the next version. With no tags, it says so. The docs now state that a release tag is not required. The exit code is unchanged.

## The doctor command catches more CI and set-up problems

- **Approvals that can't reach CI.** doctor fails, and check reports approvals-not-shared, when three things are true. The review setting that requires approval is on. A CI workflow runs ship. The review setting that shares approvals on the branch is off.
- **Manual re-runs.** Workflows written by init now include a manual run trigger.
- **Agent CLI model.** doctor checks that it is installed and signed in.
- **Silent CI waits.** doctor warns when a release pull request opened with the default GitHub token leaves a Just Shipped workflow waiting.
- **No double previews.** Generated workflows cancel in-progress runs only for pull requests, so previews no longer run twice.
- **Target checks.** doctor and publish --plan now check targets the same way. A missing value gets a plain message.