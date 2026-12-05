---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Resolve tickets from Jira, Shortcut and GitHub Issues

  Adds Jira, Shortcut and GitHub Issues as ticket sources next to Linear. After collection, each source looks up only the tickets named in your changes and adds them as linked changes. If two sources claim the same ticket key, the pipeline warns and looks that key up in neither.
- Static changelog site and in-app What's new widget

  The new justshipped site command builds a static changelog site from your release bundles. It takes the options --out, --url, --base-path, --config and --json. You can serve the output from any static host, such as GitHub Pages. It also ships a "What's new" widget you can embed in your app.
- Show roundups in the studio

  Roundups now show in the studio next to releases, with the same launch kit, refine and share screens. You can also make monthly and quarterly roundups with the justshipped roundup command, using --month, --quarter or --from and --to.
- Versions for each audience

  You can now write the same release for your own team and for developers. Under outputs.versions, turn on support for a support memo, or developer for developer notes with breaking changes first. Both are off by default, and the internal support memo stays out of public targets.
- Short clips from release images and screenshots

  With outputs.video enabled, a release can include short vertical or square MP4 clips made locally from its images and screenshots. This needs ffmpeg installed on your machine. It is off by default.
- Outputs per language

  Every output is now written in each language listed in outputs.languages, not only the first. The first language keeps the plain paths, and each other language goes in a folder named for its language tag, such as fr.
- Justshipped mcp, a local MCP server for coding agents

  The new justshipped mcp command starts a local MCP server over stdin/stdout, so a coding agent can check setup, generate a bundle, edit its files and preview publishing. There is no publish tool, so publishing stays a step you take.
- Post drafts on Hashnode

  The new hashnode target saves your blog post as a draft on a Hashnode publication. It never publishes, so you publish it on Hashnode. The access token comes from an environment variable you can name in the target's settings, and it has a default name.
- Blog post drafts in WordPress

  The new wordpress target saves your blog post as a draft in WordPress through the REST API, using an Application Password. It never publishes. It has not been tested against a live WordPress site.
- Article drafts on dev.to

  The new devto target saves your blog post as an unpublished article on dev.to, and updates that draft on re-runs. You publish it on dev.to. The API key comes from an environment variable you can name in the target's settings, and it has a default name.
- Blog post drafts in Ghost

  The new ghost target saves your blog post as a draft in Ghost through the Admin API. It never publishes or emails members. Re-runs update the same draft, and leave it alone once someone has published it.
- Flag sentences no change supports

  Claim checks now compare each written sentence with the changes it came from. Unbacked numbers, claim words and quoted names are flagged for review. Nothing is blocked or rewritten.
- Set release notes on a Google Play draft release

  The new play target puts your Google Play store text into Google Play Console as the release notes of a draft release on a track. It never rolls out a release or creates one. It handles one language for now, set with the language setting.
- Agent skill for Claude Code and Codex

  There is now an agent skill that teaches Claude Code and Codex to run Just Shipped review-first. The command justshipped init --agent-skill writes it into your project. Existing files are kept unless you pass --force.
- Learn the owner's voice from their edits

  A voice profile is a short Markdown file of notes on how you write. You can write it by hand or learn it from your past edits. It is added to model prompts. Set its path with voice.profile; by default it sits beside your config file.
- Set What's New on the editable App Store version

  The new app-store target writes your App Store text into App Store Connect as the What's New text of the version being prepared. It never submits for review. It handles one locale for now, set with the locale setting.

## Improved

- Carry picture backdrops on the bundle branch

  The bundle branch now carries picture backdrops, so preview and ship redraw images with their pictures. Pictures over the size caps are left off with a warning.
- Make "Regenerate all" remake images too

  In the studio, "Regenerate all" now redraws the kit's images as well as the text. **Rewrite with these choices** asks you to confirm first, and your own edits are kept.

## Fixed

- Keep the user's global Codex AGENTS.md out of codex runs

  The codex provider no longer loads your global Codex instructions file when writing release notes. Each run uses a private temporary Codex home that is removed afterward. If Codex has no saved login file, the error tells you to run codex login.
- Thank each person once and keep the fixed lines under Fixed

  Contributors are no longer thanked twice under a git name and a forge login. The generic and security lines now appear as the last bullets in the Fixed section of the changelog.
- Keep the justshipped command when publishing to npm

  The published npm package now keeps its justshipped command, so npx justshipped works. npm 11 had been dropping it when publishing.
- Bug fixes and performance improvements.
