---
app: Just Shipped
version: 0.4.0
date: 2026-12-12
---

## New

- List scheduler channels from the CLI

  The new channels command (run as justshipped channels plus your target name) uses the key from the environment variable your target's settings point to. It lists the channels or accounts that key can see and prints the YAML to paste. Add the --write option to put the ids into your YAML config; comments and existing entries stay as they are. It works with Buffer, Mixpost, Postiz, Publer and Typefully, and it only reads.

## Improved

- Cleaner rules-only notes

  Rules-only drafts now drop trailing pull request numbers from item text, fold very short commit subjects that have no type, and cancel out a commit with its revert. The generate command also prints a "Rules-only draft" note when no model was used.
- doctor catches silent CI and target problems

  The doctor command now warns when a release tool opens its pull request or release with the default token GitHub gives to workflows, so your Just Shipped preview or ship workflow never starts. It also checks targets the same way publish --plan does, with plain messages, and exits 2 on a bad config. The example workflows cancel in-progress runs only for pull requests, which stops the double preview run.
- Clearer error when the version is unknown

  The "Cannot tell the version" error now names the last tag and prints two commands to copy: justshipped generate --to <last tag> for the last release and justshipped generate --version <next> for unreleased work. With no tags, it says so and gives a command that works without them. The docs now state that a release tag is not required.

## Fixed

- Runs fail when a configured model produces nothing

  If a configured model gives no usable text for classify, group, write or rewrite, the run now exits with code 5 and prints the redacted cause, and nothing is written. To fall back to rules, pass --allow-rules-fallback or turn on the rules fallback option in the model settings; pieces written that way are named in the output and recorded in release.json. After the first timeout or failed CLI start, no more model calls are made, and the model timeout setting now reaches the Claude Code and Codex plugins.
