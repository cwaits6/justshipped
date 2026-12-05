# Just Shipped 0.1.1: a changelog site, more audiences, and more places to publish

This release adds a static changelog site, roundups, versions of each release for other readers, and six new publish targets. It also fixes a few things that got in your way.

## A static changelog site and a What's new widget

The new justshipped site command builds a static changelog site from your release bundles. Host the output on any static host, such as GitHub Pages.

- --out sets the output folder.
- --url and --base-path set where the site will live.
- --config points to a config file.
- --json prints a single JSON report.

It also ships a What's new widget you can embed in your app.

## Roundups

Roundups now show in the studio next to releases. They open on the same launch kit, refine and share screens. The new justshipped roundup command writes monthly, quarterly or custom-range roundups. Use --month, --quarter or --from.

## Versions for each audience

You can now write the same release for other readers:

- A support memo for support and sales.
- Developer notes for people who build on your app.

Both are off by default. Turn them on under outputs.versions. Files meant for your team never reach public places.

## Short video clips from release images

You can make short vertical or square MP4 clips from your release images and screenshots. Turn them on with outputs.video. Clips are made locally with your own ffmpeg. There is no AI video model and no network. The feature is off by default.

## Outputs per language

Every language in outputs.languages now gets its own release outputs, not only the first. The first language keeps the plain paths. Other languages go in a folder named for the language tag, such as fr.

## Learn your voice from your edits

A voice profile is a short Markdown file of notes on how you write. Write it by hand or learn it from your past edits. Set where it lives with voice.profile. Models use it when they write. Nothing is learned or saved unless you ask.

## A local MCP server for coding agents

The new justshipped mcp command starts a local MCP server. Coding agents can check setup, generate bundles, read and edit files, and preview publishing. It talks over stdin/stdout only. Agents cannot publish. That stays a step you take.

## New publish targets

All of these stop at a draft or a pending step. You do the final step in each tool.

- **hashnode** saves your blog post as a draft on a Hashnode publication. It never publishes or schedules.
- **wordpress** saves your blog post as a draft through the REST API. It has not been tested against a live WordPress site.
- **devto** saves your blog post as an unpublished article on dev.to. Re-runs update your own draft.
- **ghost** saves your blog post as a draft in Ghost. You publish it, and decide whether to email members, in Ghost. A post that was already published is left alone.
- **play** puts your Google Play text into the release notes of a draft release on a Google Play track. You roll it out in Play Console. It never creates a release or sends one for review.
- **app-store** writes your App Store text into App Store Connect as the What's New text of the version being prepared. You submit the version for review. It handles one language for now, set with the locale setting.

## Claim checks flag unsupported sentences

Claim checks now flag sentences in your changelog, post, social, store text and email that no change backs up. Numbers, words like "faster" and quoted names are checked. Flagged sentences are for you to review. Nothing is blocked or rewritten.

## Agent skill for Claude Code and Codex

A new agent skill teaches Claude Code and Codex how to run Just Shipped, review first. The new --agent-skill option on justshipped init writes it into your project. Existing files are not overwritten unless you pass --force.

## Improvements

- **Backdrops on the bundle branch.** The bundle branch now carries the picture backdrops too. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Pictures over the size caps are left off, with a warning.
- **Rewrite with these choices redraws images.** In the studio, Rewrite with these choices now redraws the images as well as the text, like the generate command does. It asks you to confirm first, and your own edits are kept. When an image model is set, it notes that new pictures may cost money.

## Fixes

- **Codex runs are isolated.** The codex provider no longer loads your global Codex instructions file into release-writing runs. Each run uses a private temporary Codex home that is removed afterwards. If Codex has no saved login, run codex login.
- **Contributors are thanked once.** They are no longer thanked twice, once under a git name and once under a forge login. The generic and security lines now appear as the last bullets in the Fixed section of the changelog.
- **npx justshipped works again.** The published npm package now keeps the justshipped command. npm 11 had been dropping the command entry when you publish.

Bug fixes and performance improvements.

Full details: https://github.com/cwaits6/justshipped