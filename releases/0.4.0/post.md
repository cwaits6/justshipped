# Just Shipped 0.4.0

This release adds a command to find your scheduler channels. It makes model failures loud instead of silent. It also improves the checks and messages you see when something is off.

## List scheduler channels from the CLI

The new channels command takes your target name. Run it as justshipped channels, then the target. It reads the key from the environment variable your target's settings point to. Then it lists the channels or accounts that key can see and prints the YAML to paste into your config.

Add the --write option and it puts the ids into your YAML config for you. Comments and existing entries stay as they are.

It works with Buffer, Mixpost, Postiz, Publer and Typefully. It only reads, so it never changes anything on the scheduler side.

## Runs now fail when a configured model produces nothing

Before, an empty model result could slip through. Now, if a configured model gives no usable text for classify, group, write or rewrite, the run exits with code 5 and prints the redacted cause. Nothing is written.

What this means for you:

- To fall back to rules instead, pass the --allow-rules-fallback option or turn on the rules fallback option in the model settings.
- Pieces written by the fallback are named in the output and recorded in the release data file the run saves.
- After the first timeout or failed CLI start, Just Shipped makes no more model calls in that run.
- The model timeout setting now reaches the Claude Code and Codex plugins.

## Cleaner rules-only notes

Drafts written without a model are tidier:

- Trailing pull request numbers are dropped from item text.
- Very short commit subjects with no type are folded in.
- A commit and its revert cancel each other out.

The generate command also prints a "Rules-only draft" note when no model was used, so you know what you are looking at.

## doctor catches silent CI and target problems

The doctor command now warns when a release tool opens its pull request or release with the default token GitHub gives to workflows. Events made with that token don't start other workflows, so your Just Shipped preview or ship workflow never runs. Now you hear about it up front.

It also checks targets the same way publish --plan does, with plain messages, and exits 2 on a bad config.

The example workflows now cancel in-progress runs only for pull requests. This stops the double preview run.

## Clearer error when the version is unknown

The "Cannot tell the version" error now names the last tag and gives you two commands to copy:

- For the last release, run justshipped generate with the --to option and your last tag.
- For unreleased work, run justshipped generate with the --version option and the version you plan to ship next.

If the repo has no tags, the error says so and gives a command that works without them. The docs now also state that a release tag is not required.