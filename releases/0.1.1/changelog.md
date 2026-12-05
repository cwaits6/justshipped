---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Outputs per language

  Every language listed in the outputs.languages setting now gets its own full set of outputs, not just the first. The first language keeps the plain paths. Each other language goes in a folder named for its language tag, such as a fr folder for French. Translated text goes through the same checks as the first language.
- Slack and Discord announcement copy

  Turn on slack or discord under the outputs.chat setting to get a ready-to-paste announcement in the chat folder of the bundle. Nothing is posted for you. Mass mentions are defused, and your own edits are kept when you regenerate.
- Newsletter drafts in Resend, Loops and Mailchimp

  New resend, mailchimp and loops targets save the newsletter snippet as a draft. You send it from the service. These targets never send, schedule or test-send. They were built from the public API docs and have not been tried against the live services.
- Resolve tickets from Jira, Shortcut and GitHub Issues

  New Jira, Shortcut and GitHub Issues sources look up the tickets named in your changes and add them as linked changes. If two trackers claim the same ticket key, the run warns and skips that key for both.
- Static changelog site and in-app What's new widget

  The new justshipped site command builds a static changelog site from your release bundles. You can host it anywhere, such as GitHub Pages. It also includes a "What's new" widget you can embed in your app. It takes the options --out, --url, --base-path, --config and --json.
- Versions for each audience

  Turn on support or developer under the outputs.versions setting to get a support memo and developer notes for the same release. Both are off by default. Files meant for your team stay out of public targets.
- Flag sentences no change supports

  Claim checks now compare each written sentence with the changes behind it. Sentences with unbacked numbers, claim words or quoted names are flagged for review. Nothing is blocked or rewritten. An optional model check runs unless you pass --no-ai.
- Short clips from release images and screenshots

  With outputs.video enabled, the tool makes short vertical and square MP4 clips from release frames and screenshots. It uses ffmpeg, which you install yourself. It is off by default, and a missing ffmpeg only gives a warning.
- Monthly and quarterly roundups

  The new justshipped roundup command combines several releases into one post, social posts, an email and images. Pick a range with --month, --quarter, or --from and --to. It reads your reviewed bundles, edits included, and keeps hidden changes out.
- Learn the owner's voice from their edits

  A new voice profile file, set with the voice.profile setting, holds notes on how you write and is added to the model's prompts. You can write it by hand or learn it from your past edits. Nothing is learned or saved unless you ask.
- Justshipped mcp, a local MCP server for coding agents

  The new justshipped mcp command starts a local MCP server over stdin and stdout. Coding agents can check setup, generate, read and edit bundle files, render images and preview publishing. There is no publish tool, so publishing stays your step.
- Post drafts on Hashnode

  The new hashnode target saves your blog post as a draft on your Hashnode publication. You publish it on Hashnode. It never publishes or schedules, and on a re-run it updates its own draft.
- Blog post drafts in WordPress

  The new wordpress target saves your blog post as a draft through the WordPress REST API. You publish it in WordPress. It leaves posts alone once they are no longer drafts. It was not tested against a live site.
- Article drafts on dev.to

  The new devto target saves your blog post as an unpublished dev.to article and updates it on re-runs. You publish it on dev.to. If the article was already published, the target leaves it alone and warns.
- Blog post drafts in Ghost

  The new ghost target saves your blog post as a draft through the Ghost Admin API. You publish it, and choose whether to email members, in Ghost. A post that is no longer a draft is left alone with a warning.
- Set release notes on a Google Play draft release

  The new play target puts your Google Play store text into the release notes of a draft release on a track in Google Play Console. You roll it out yourself. It never creates a release and handles one language for now.
- Agent skill for Claude Code and Codex

  A new agent skill teaches Claude Code and Codex to run Just Shipped review-first. The new --agent-skill option on init writes it into your project. It does not overwrite existing files unless you pass --force.
- Set What's New on the editable App Store version

  The new app-store target writes your App Store text as the What's New text of an editable App Store version. You submit for review yourself. It handles one locale for now, chosen with the locale setting.

## Improved

- Show roundups in the studio

  Roundups now appear in the studio next to releases. You can open, edit, regenerate, render and plan publishing on the same screens. Targets that only work for releases show as unavailable for a roundup.
- Carry picture backdrops on the bundle branch

  The bundle branch now carries the pictures behind the words, so preview and ship redraw images with them. Pictures over the size caps are left off with a warning, and those images are drawn without the picture.
- Make "Regenerate all" remake images too

  In the studio, Rewrite with these choices now redraws images as well as text, the way generate does. It asks you to confirm first and warns about cost if an image model is set. Your edits are kept.

## Fixed

- Keep the user's global Codex AGENTS.md out of codex runs

  The codex provider no longer picks up your personal global AGENTS.md from your Codex home when writing release notes. Each run uses a private temporary Codex home. If you have no saved login file, the error now tells you to run codex login.
- Thank each person once and keep the fixed lines under Fixed

  Contributors are now thanked once, not twice under a git name and a forge login. The generic and security lines now appear as the last bullets in the Fixed section of the changelog.
- Keep the justshipped bin when publishing to npm

  The published npm package now keeps its justshipped command, so npx justshipped works. Before, npm 11 dropped it on publish.
- Bug fixes and performance improvements.
