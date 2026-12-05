---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Static changelog site and What's new widget

  The new justshipped site command builds a static changelog site from your release bundles. Options are --out for the output folder, --url, --base-path, --config and --json for a single JSON report. It also ships a What's new widget you can embed in your app, and you can serve the output from any static host, such as GitHub Pages.
- Roundups in the studio

  Roundups now show in the studio next to releases and open on the same launch kit, refine and share screens. The new justshipped roundup command writes monthly, quarterly or custom-range roundups, using --month, --quarter or --from.
- Versions for each audience

  You can now write the same release for other readers: a support memo for support and sales, and developer notes for people who build on your app. Both are off by default. Turn them on under outputs.versions. Files meant for your team never reach public places.
- Short video clips from release images

  You can now make short vertical or square MP4 clips from your release images and screenshots. Turn them on with outputs.video. They are made locally with your own ffmpeg, with no AI video model and no network. The feature is off by default.
- Outputs per language

  Every language in outputs.languages now gets its own release outputs, not only the first. The first language keeps the plain paths. Other languages go in a folder named for the language tag, such as fr.
- Learn your voice from your edits

  A new voice profile is a short Markdown file of notes on how you write. You can write it by hand or learn it from your past edits, and set where it lives with voice.profile. Models use it when they write, and nothing is learned or saved unless you ask.
- A local MCP server for coding agents

  The new justshipped mcp command starts a local MCP server so coding agents can check setup, generate bundles, read and edit files, and preview publishing. It talks over stdin/stdout only. Agents cannot publish; that stays a step you take.
- Post drafts on Hashnode

  The new hashnode target saves your blog post as a draft on a Hashnode publication. You publish it on Hashnode. The target never publishes or schedules.
- Blog post drafts in WordPress

  The new wordpress target saves your blog post as a draft in WordPress through the REST API. You publish it in WordPress. It has not been tested against a live WordPress site.
- Article drafts on dev.to

  The new devto target saves your blog post as an unpublished article on dev.to. Re-runs update your own draft. You publish it on dev.to.
- Blog post drafts in Ghost

  The new ghost target saves your blog post as a draft in Ghost. You publish it, and decide whether to email members, in Ghost. A post that was already published is left alone.
- Flag sentences no change supports

  Claim checks now flag sentences in your changelog, post, social, store text and email that no change backs up. Numbers, words like "faster" and quoted names are checked. Flagged sentences are for you to review. Nothing is blocked or rewritten.
- Release notes on a Google Play draft release

  The new play target puts your Google Play text into the release notes of a draft release on a Google Play track. You roll out the release in Play Console. It never creates a release or sends one for review.
- Agent skill for Claude Code and Codex

  A new agent skill teaches Claude Code and Codex how to run Just Shipped, review first. The new --agent-skill option on justshipped init writes it into your project. Existing files are not overwritten unless you pass --force.
- Set What's New on the App Store version

  The new app-store target writes your App Store text into App Store Connect as the What's New text of the version being prepared. You submit the version for review. It handles one language for now, set with the locale setting.

## Improved

- Backdrops carried on the bundle branch

  The bundle branch now carries the picture backdrops too. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Pictures over the size caps are left off, with a warning.
- "Regenerate all" remakes images too

  In the studio, Rewrite with these choices now redraws the images as well as the text, like the generate command does. It asks you to confirm first, and your own edits are kept. When an image model is set, it notes that new pictures may cost money.

## Fixed

- Global Codex instructions kept out of runs

  The codex provider no longer loads your global Codex instructions file into release-writing runs. Each run now uses a private temporary Codex home that is removed afterwards. If Codex has no saved login, run codex login.
- Thank each person once, fixed lines under Fixed

  Contributors are no longer thanked twice, once under a git name and once under a forge login. The generic and security lines now appear as the last bullets in the Fixed section of the changelog.
- The justshipped command survives npm publish

  The published npm package now keeps the justshipped command, so npx justshipped works. npm 11 had been dropping the command entry when you publish.
- Bug fixes and performance improvements.
