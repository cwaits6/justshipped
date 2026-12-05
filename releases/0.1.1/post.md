# Just Shipped 0.1.1: a changelog site, more publishing targets, and agent support

Just Shipped 0.1.1 adds a static changelog site, new places to send drafts, and ways to write for more readers. It also lets coding agents drive the tool. Nothing publishes for you: each new target saves a draft, and you press the final button.

## Build a changelog site

The new justshipped site command builds a static changelog site from your release bundles. Use --out to pick the output folder and --json for a machine-readable report. It also ships a "What's new" widget you can embed in your app. The output works on any static host, like GitHub Pages.

## Save drafts where you blog

Three new targets save your blog post as a draft. You publish it on the platform.

- The wordpress target saves a draft through the REST API. A re-run updates the draft, but leaves a post alone once it is no longer a draft.
- The devto target saves an unpublished article on dev.to. A re-run updates the same draft and skips articles you already published or scheduled.
- The ghost target saves a draft through the Admin API. You publish it, and choose whether to email it to members, in Ghost. A re-run updates the draft unless someone already published it.

## Roundups in the studio

Roundups now show in the studio next to releases. You can open, edit, regenerate, render, plan and publish them from the same launch kit, refine and share screens. The justshipped roundup command writes a monthly, quarterly or custom-range roundup. Pass --month, --quarter, or --from and --to.

## Write for each audience

You can now write the same release for other readers: a support memo for support and sales, and developer notes for people who build on your app. Turn them on under outputs.versions in the config, with the support and developer entries. Both are off by default. Files meant for your team never reach public places.

Every release output is also written in each language in outputs.languages, not only the first. The first language keeps the plain paths. Each other language gets its own folder named for the language tag. Translations follow your voice rules and keep the security line fixed.

## Catch claims nothing supports

Every sentence written for a release is now checked against the changes behind it. A sentence that no change backs, such as an unbacked number or a claim like "faster", is flagged for you to review. Nothing is blocked or rewritten.

## Short clips

You can make short vertical or square MP4 clips from your release images and screenshots. It uses your own ffmpeg and runs locally. It is off by default. Turn it on with outputs.video.

## Learn your voice from your edits

A voice profile is a short Markdown file of notes on how you write. Write it by hand or learn it from your edits to past release notes. Set the path with voice.profile. It defaults to justshipped.voice.md. Nothing is learned or saved unless you ask.

## Work with coding agents

- The justshipped mcp command starts a local MCP server. A coding agent can check setup, generate a bundle, edit files, redraw images and preview publishing. It works over stdin/stdout only. The agent cannot publish; that stays your step.
- A new agent skill teaches Claude Code and Codex how to run Just Shipped, with a review-first flow that stops at the publish plan. Run justshipped init --agent-skill to write it into your project. Existing files are kept unless you pass --force.

## Store release notes

- The play target puts your Google Play text into the release notes of a draft release on a track. You roll the release out in Play Console. It never creates a release or sends one for review. For now it handles one language, set by the language setting.
- The app-store target writes your App Store text as the What's New text of the version being prepared in App Store Connect. You submit it for review yourself. It only edits versions that were not submitted, and handles one locale for now.

## Improvements

- The bundle branch now carries the pictures behind the words, not only the text files. The preview and ship commands restore them and redraw each image with its backdrop. Pictures over the size limits are left off, with a warning.
- In the studio, Rewrite with these choices now redraws the kit's images as well as the text, the same way the generate command does. It asks you to confirm first, and your own edits are kept. If an image model is set, the prompt warns that new pictures may cost money.

## Fixes

- The codex provider no longer loads your global Codex instructions file into release-writing runs. Each run uses a private temporary Codex home that only links to your login file, and it is removed afterward.
- The published npm package keeps its command, so running it through npx works again. npm 11 had been dropping it on publish.
- Contributors are thanked once, not twice under a git name and a forge login.
- The generic and security lines now appear as the last bullets under the Fixed heading in the changelog, instead of loose sentences.

Bug fixes and performance improvements.

Source and details: https://github.com/cwaits6/justshipped