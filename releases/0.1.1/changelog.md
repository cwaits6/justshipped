---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Blog post drafts in WordPress

  The new wordpress target saves your blog post as a draft in WordPress through the REST API. It never publishes, schedules, or submits for review, and it leaves a post alone once it is no longer a draft. It is untested against a live WordPress site.
- Article drafts on dev.to

  The new devto target saves your blog post as an unpublished article on dev.to. On a re-run it updates its own draft, and it leaves the article alone if you already published or scheduled it. It never publishes anything itself.
- Blog post drafts in Ghost

  The new ghost target saves your blog post as a draft in Ghost through the Admin API. You still publish it, and decide whether to email it to members, in Ghost. On a re-run it updates the draft, and it skips a post that is no longer a draft.
- Versions for each audience

  You can now turn on a support memo and developer notes in the config. Both are off by default, and the memo is kept in an internal folder. Security, embargoed and excluded changes are never sent to either version, and files meant for your team never reach a public place.
- Flag sentences no change supports

  Claim checks now compare each sentence in your changelog, post, social posts, store text and email against the changes it came from. A sentence with no support, such as an unbacked number or a word like "faster", is flagged for you to review. Nothing is blocked or rewritten.
- Short clips from release images and screenshots

  You can now make short vertical or square MP4 clips from your release images and screenshots, using your own ffmpeg. Turn them on with the video settings under outputs; they are off by default. No AI video model and no network access are involved.
- Outputs per language

  Every language you list in the languages setting under outputs now gets its own outputs, not just the first. The first language keeps the plain paths, and each other language goes in a folder named for its language tag. Translations are checked against your voice rules and length limits, and the release record now lists them.
- Monthly and quarterly roundups

  The new justshipped roundup command builds a roundup from your reviewed releases. Pick a range with --month, --quarter, or --from and --to. It writes a post, social posts, an email and images into a roundups folder in your bundle folder, and your edits survive regeneration.
- Set release notes on a Google Play draft release

  The new play target puts your Google Play text into the release notes of a draft release on a track. It changes only the notes for the language you set, and never creates a release or sends one for review. You roll it out in Play Console.
- Learn the owner's voice from their edits

  A voice profile is a short Markdown file of notes on how you write. You can write it by hand or learn it from your past edits, and set its path with the profile setting under voice. When a model writes, it adds the profile to its prompts, and your voice settings win where they disagree. Nothing is learned or saved unless you ask.
- Justshipped mcp, a local MCP server for coding agents

  justshipped mcp starts a local MCP server so a coding agent can check setup, generate a bundle, read and edit files, redraw images, and preview publishing. It has no publish tool, so sending to targets stays your step. It talks over stdin/stdout only.
- Set What's New on the editable App Store version

  The new app-store target writes your App Store text as the What's New text of the version being prepared in App Store Connect. It only edits versions that have not been submitted, handles one locale (the one you set), and never submits for review.
- Show roundups in the studio

  Roundups now appear in the studio next to releases. You can edit them, regenerate them, redraw their images, plan and publish them, and download the zip. Release-only targets are marked unavailable for roundups.
- Agent skill for Claude Code and Codex

  A new agent skill teaches Claude Code and Codex how to run Just Shipped in a review-first way, and it stops after showing the publish plan. justshipped init --agent-skill writes it into your project for both agents.

## Improved

- Carry picture backdrops on the bundle branch

  The bundle branch now carries the backdrop pictures behind your image text. The preview and ship commands restore them from the branch, so images are redrawn with their backdrops. Pictures over the size caps are left off with a warning.
- Make "Regenerate all" remake images too

  "Regenerate all" in the studio now redraws images as well as text, the same way justshipped generate does. **Rewrite with these choices** asks you to confirm first, and warns that new pictures may cost money if an image model is set. Your own edits are kept.

## Fixed

- Keep your global Codex AGENTS.md out of codex runs

  The codex provider no longer loads your global Codex instructions, history, sessions or memories into release-writing runs. Each run uses a private temporary Codex home that links only to your login file. If no login file is found, the error tells you to run codex login.
- Keep the justshipped bin when publishing to npm

  The published npm package now keeps its justshipped command, so running it through npx works. npm 11 was dropping the command entry on publish.
- Thank each person once, fixed lines under Fixed

  A contributor is now thanked once, not twice under a git name and a forge login. The generic and security lines now appear as the last bullets under the Fixed heading in the changelog instead of as loose sentences after the list.
- Bug fixes and performance improvements.
