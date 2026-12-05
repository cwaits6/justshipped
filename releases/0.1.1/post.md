# Just Shipped 0.1.1: more outputs, more targets, and agent support

This release adds multi-language outputs, new publishing targets, roundups and a local MCP server. Several of these are off by default. Turn them on in the config when you want them.

## Outputs per language

Every language you list for outputs now gets its own files, not only the first. The first language keeps the usual paths. Each other language gets its own folder named for its language tag. Translations are checked against your voice rules and length limits.

## Monthly and quarterly roundups

The new justshipped roundup command writes a roundup from your past reviewed releases. Pick a month, a quarter or your own date range. It writes a post, social posts, an email and images into a roundups folder in the bundle folder.

## A local MCP server for coding agents

The justshipped mcp command starts a local MCP server over stdin and stdout. An agent can check setup, generate a bundle, read and edit its files, redraw images and preview publishing. It has no publish tool, so publishing stays your step.

## Agent skill for Claude Code and Codex

The new --agent-skill option for justshipped init writes a skill file that teaches Claude Code and Codex how to run Just Shipped. It writes one copy for each agent into your project. Existing files block the write unless you pass --force.

## New publishing targets

All three targets stop short of the final step. You do that yourself.

- **Ghost:** saves the bundle's blog post as a draft. It never publishes the post or emails it to members. Re-runs update the same draft.
- **App Store:** writes the bundle's App Store text into the What's New field of the version you are preparing. It never submits for review. For now it handles one locale, which you choose in the target settings.
- **Google Play:** puts the bundle's Google Play text into the release notes of a draft release on a track. It never rolls out the release. For now it handles one language, which you choose in the target settings.

## Versions for each audience

You can now write the same release as a support memo and as developer notes. Both are off by default. Turn them on in the config. Files meant for your team never reach a public place.

## Flag sentences no change supports

Every sentence written for a release is now checked against the changes it came from. A sentence that nothing backs is flagged for you to review. Nothing is blocked or rewritten. The optional model check is skipped when AI is off.

## Learn your voice from your edits

A voice profile is a short Markdown file of notes on how you write. You can write it by hand or learn it from your past edits. The model reads it when it writes. Nothing is learned or saved unless you ask.

## Short clips from release images and screenshots

The bundle can now include short MP4 clips, vertical or square. They are made on your machine from release frames and screenshots, using your own ffmpeg. This is off by default. Turn it on in the video output settings.

## Smaller improvements

- **Picture backdrops travel on the bundle branch.** Preview and ship restore the pictures behind the words and redraw each image with its backdrop. A picture over 8 MiB, or past 32 MiB for the whole bundle, is left off with a warning.
- **Regenerate all remakes images too.** In the studio, **Rewrite with these choices** now redraws the images as well as the text, like the generate command does. It asks you to confirm first. Your own edits are kept.

## Fixes

- **Codex runs ignore your global instructions.** The Codex provider no longer loads your global Codex instructions into release-writing runs. Each run uses a private temporary home and links only your login file. If Codex has no saved login file, sign in to Codex again with its login command.
- **Each person is thanked once.** A contributor is no longer thanked twice, once under their git name and once under their forge login. The generic and security lines now appear as the last bullets under Fixed in the changelog.
- **The command survives npm publish.** The published npm package now keeps its command. npm 11 dropped the old path form, so running the package straight from npm would have failed.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped