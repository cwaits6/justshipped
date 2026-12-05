# Just Shipped 0.1.1

This release adds multi-language output, new checks on what the tool writes, roundups, and a local MCP server for coding agents. It also adds two store targets and fixes a few rough edges.

## Outputs per language

Every language you list in the output languages setting now gets its own release files, not only the first. The first language keeps the usual paths. Each other language gets a folder named for its tag. Translations are checked against your voice rules, and the release record lists them.

## Flag sentences no change supports

The tool now checks each sentence it writes against the changes it came from. It flags numbers, claim words like "faster" or "every", and quoted names that no change backs. You review the flags. Nothing is blocked or rewritten. An optional model check is skipped when you turn AI off.

## Short clips from release images and screenshots

You can now add short vertical or square MP4 clips to the release bundle. They are made locally from your release frames and screenshots, using your own ffmpeg. The feature is off by default. Turn it on in the video settings under outputs.

## Monthly and quarterly roundups

The new roundup command (justshipped roundup) builds a post, social posts, an email and images from your past releases. Pick a month, a quarter, or a date range. It uses your reviewed bundles and keeps your edits when you regenerate. It leaves out security, embargoed and excluded changes.

## Learn your voice from your edits

A voice profile is a short Markdown file of notes on how you write. Set its location in the profile setting under voice. By default it sits beside your config file. When a model writes, the profile is added to its prompts. Nothing is learned or saved unless you ask.

## A local MCP server for coding agents

The new mcp command (justshipped mcp) starts a local MCP server. A coding agent can use it to:

- check your setup
- generate a bundle
- read and edit the bundle's files
- redraw images
- preview publishing
- start the studio

The agent cannot publish. That stays your step, in the studio or with the publish command.

## Agent skill for Claude Code and Codex

There is now an agent skill that teaches Claude Code and Codex a review-first way to run Just Shipped. A new option on the init command writes it into your project. The skill stops after showing the publish plan and never publishes on its own.

## Google Play and App Store targets

- **Google Play:** The new target puts your Google Play text into the release notes of a draft release on a track. It changes nothing else and never rolls the release out.
- **App Store:** The new target writes your App Store text into App Store Connect as the What's New text of the version being prepared. It only edits versions that have not been submitted. You still submit for review.

Both handle one language for now, the one you set.

## Improvements

- **Picture backdrops on the bundle branch.** The branch now carries the pictures behind the words as well as the text files. The preview and ship commands restore them and redraw each image with its backdrop. Pictures over the size caps are left off with a warning.
- **"Regenerate all" remakes images too.** In the studio, "Regenerate all" (**Rewrite with these choices**) now redraws the images as well as the text, the same way the generate command does. It asks you to confirm first. It also notes that new pictures may cost money when an image model is set. Your own edits are kept.

## Fixes

- **Codex runs stay clean.** The codex provider no longer loads your global Codex AGENTS.md file, history or memories into release-writing runs. Each run uses a private temporary Codex home that only links to your login file. If no login file is found, the error now tells you to log in with Codex first.
- **Contributors are thanked once.** People are no longer thanked twice, under their git name and their forge login. The generic and security lines now appear as the last bullets in the Fixed section of the changelog, not as loose sentences.
- **npm keeps the command.** The published package now keeps its command entry, so running it with npx works. npm 11 had been dropping the entry when you published.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped