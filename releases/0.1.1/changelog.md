---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Roundups in the studio

  Roundups now show in the studio next to releases and open on the same launch kit, refine and share screens. You can edit, regenerate, render, plan and publish them. The justshipped roundup command builds monthly, quarterly or custom-range roundups (options --month, --quarter, --from and --to) from your reviewed release bundles.
- Short video clips from release images and screenshots

  The new outputs.video setting makes vertical or square MP4 clips from release frames and screenshots. It uses your own ffmpeg, runs locally, uses no AI video model, and is off by default.
- Outputs in every language

  Every language listed in outputs.languages now gets its own outputs, not only the first. The first language keeps the plain paths. Each other language gets a folder named for its language tag.
- Learn your voice from your edits

  A new voice profile is a short Markdown file of notes on how you write, set with voice.profile. You can write it by hand or learn it from your edits to past release notes. It is added to model prompts, and nothing is learned or saved unless you ask.
- A local MCP server for coding agents

  The justshipped mcp command starts a local MCP server so a coding agent can check setup, generate bundles, read and edit files, redraw images, preview publishing and start the studio. It has no publish tool, so publishing stays your step.
- Blog post drafts in Ghost

  A new ghost target saves the bundle's blog post as a draft in Ghost. You still publish it, and decide on emailing members, in Ghost. Re-runs update the same draft.
- Versions for each audience

  You can now turn on a support memo and developer notes under outputs.versions. Both are off by default. Files meant for your team never reach a public place.
- Flag sentences no change supports

  Claim checks now review each sentence written for the changelog, post, social posts, store text and email. A sentence that no change backs is flagged for you to review. Nothing is blocked or rewritten.
- Release notes on a Google Play draft release

  A new play target puts the bundle's Google Play text into the draft release on a track in Google Play Console. It never creates a release or rolls one out. It handles one language for now, set by the language setting.
- Agent skill for Claude Code and Codex

  A new skill teaches Claude Code and Codex to run Just Shipped, review-first. The command justshipped init --agent-skill writes it into your project, in a folder for each tool. Existing files block the write unless you pass --force.
- What's New on the editable App Store version

  A new app-store target sets the What's New text on the App Store version being prepared in App Store Connect. It never submits for review or creates a version. It handles one language for now, set by the locale setting.

## Improved

- Picture backdrops on the bundle branch

  The bundle branch now carries picture backdrops along with the text files. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Pictures over the size caps are left off with a warning.
- "Regenerate all" remakes images too

  "Regenerate all" in the studio now redraws the kit's images as well as the text, the way the generate command does. **Rewrite with these choices** asks you to confirm first, and notes that new pictures may cost money when an image model is set.

## Fixed

- Global Codex AGENTS.md no longer leaks into codex runs

  The codex provider no longer loads your global Codex instructions, history, sessions or memories when it writes release notes. Each run gets a private temporary Codex home. If no saved login is found, the error tells you to run codex login.
- The justshipped command survives npm publish

  The published npm package now keeps its justshipped command, so npx justshipped works. npm 11 had been dropping it.
- Thank each person once, fixed lines under Fixed

  Contributors are no longer thanked twice under a git name and a forge login. The generic and security lines now appear as the last bullets in the Fixed section of the changelog, not as loose sentences.
- Bug fixes and performance improvements.
