---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Static changelog site and What's new widget

  The new justshipped site command builds a static changelog site from your release bundles. Use --out to pick the output folder and --json for a machine-readable report. It also ships a "What's new" widget you can embed in your app, and the output works on any static host, like GitHub Pages.
- Blog post drafts in WordPress

  The new wordpress target saves your blog post as a draft in WordPress through the REST API. You publish it in WordPress. A re-run updates the draft, but leaves a post alone once it is no longer a draft.
- Article drafts on dev.to

  The new devto target saves your blog post as an unpublished article on dev.to. You publish it there. A re-run updates the same draft, and skips articles you already published or scheduled.
- Roundups in the studio

  Roundups now show in the studio next to releases. You can open, edit, regenerate, render, plan and publish them from the same launch kit, refine and share screens. The justshipped roundup command writes a monthly, quarterly or custom-range roundup with --month, --quarter, or --from and --to.
- Blog post drafts in Ghost

  The new ghost target saves your blog post as a draft in Ghost through the Admin API. You publish it, and choose whether to email it to members, in Ghost. A re-run updates the draft unless someone already published it.
- Versions for each audience

  You can now write the same release for other readers: a support memo for support and sales, and developer notes for people who build on your app. Turn them on under `outputs.versions` in the config with `support` and `developer`; both are off by default. Files meant for your team never reach public places.
- Flag sentences no change supports

  Every sentence written for a release is now checked against the changes behind it. A sentence that no change backs, such as an unbacked number or a claim like "faster", is flagged for you to review. Nothing is blocked or rewritten.
- Short clips from release images and screenshots

  You can now make short vertical or square MP4 clips from your release images and screenshots. It uses your own ffmpeg, runs locally, and is off by default. Turn it on with outputs.video.
- Outputs per language

  Every release output is now written in each language in outputs.languages, not only the first. The first language keeps the plain paths, and each other language gets its own folder named for the language tag. Translations follow your voice rules and keep the security line fixed.
- Learn your voice from your edits

  A new voice profile is a short Markdown file of notes on how you write. Write it by hand or learn it from your edits to past release notes. Set the path with voice.profile; it defaults to justshipped.voice.md. Nothing is learned or saved unless you ask.
- A local MCP server for coding agents

  The new justshipped mcp command starts a local MCP server so a coding agent can check setup, generate a bundle, edit files, redraw images and preview publishing. It works over stdin/stdout only. The agent cannot publish; that stays your step.
- Release notes on a Google Play draft

  The new play target puts your Google Play text into the release notes of a draft release on a track. You roll the release out in Play Console. It never creates a release or sends one for review. For now it handles one language, set by the language setting.
- Agent skill for Claude Code and Codex

  There is now an agent skill that teaches Claude Code and Codex how to run Just Shipped, with a review-first flow that stops at the publish plan. Run justshipped init --agent-skill to write it into your project. Existing files are kept unless you pass --force.
- What's New on the App Store version

  The new app-store target writes your App Store text as the What's New text of the version being prepared in App Store Connect. You submit it for review yourself. It only edits versions that were not submitted, and handles one locale for now.

## Improved

- Backdrops now travel on the bundle branch

  The bundle branch now carries the pictures behind the words, not only the text files. The preview and ship commands restore them and redraw each image with its backdrop. Pictures over the size limits are left off, with a warning.
- "Regenerate all" remakes images too

  In the studio, **Rewrite with these choices** now redraws the kit's images as well as the text, the same way the generate command does. It asks you to confirm first, and your own edits are kept. If an image model is set, the prompt warns that new pictures may cost money.

## Fixed

- Global Codex AGENTS.md no longer leaks into runs

  The codex provider no longer loads your global Codex AGENTS.md file into release-writing runs. Each run uses a private temporary Codex home that only links to your login file, and it is removed afterward.
- The justshipped command survives npm publish

  The published npm package now keeps its justshipped command, so npx justshipped works. npm 11 had been dropping it on publish.
- Thank each person once, fixed lines under Fixed

  Contributors are now thanked once, not twice under a git name and a forge login. The generic and security lines now appear as the last bullets under the Fixed heading in the changelog, instead of loose sentences.
- Bug fixes and performance improvements.
