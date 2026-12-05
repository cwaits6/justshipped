---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Roundups get render and picture backdrops

  The justshipped render command now accepts a roundup folder and redraws its images from their saved settings with no AI call. Roundup images can also have a picture behind the words (a backdrop), from the CLI and in the studio. Roundups now show in the studio next to releases, and you can make them by month, by quarter, or between two dates.
- Slack and Discord announcement copy

  Turn on outputs.chat to get ready-to-paste announcement text for Slack and Discord. Nothing is posted. Mass mentions like @everyone are defused, and your edits are kept.
- Resolve tickets from Jira, Shortcut and GitHub Issues

  Three new ticket sources, Jira, Shortcut and GitHub Issues, look up only the tickets your changes name. Each ticket is added as a change linked to the changes that named it. If a Linear team and a Jira project share a key, you get a warning and neither one resolves it.
- Static changelog site and in-app What's new widget

  The new justshipped site command builds a static changelog site from your release bundles, with a feed and a list of recent releases. It also writes a small What's new widget you can embed in your app. You can set the output folder, address, base path, config and JSON output with options.
- Versions for each audience

  Turn on outputs.versions to get a support memo for your team and developer notes for people who build on your app. Both are off by default. The support memo never goes to public targets.
- Flag sentences no change supports

  Every sentence written for a release is checked against the changes behind it. Sentences with no support, such as made-up numbers or claims like "faster", are flagged for you to review. Nothing is blocked or rewritten.
- Short clips from release images and screenshots

  Turn on outputs.video to make short vertical or square MP4 clips from your release images and screenshots. It uses your own ffmpeg and needs no network. It is off by default.
- Outputs per language

  Each language in outputs.languages now gets its own set of outputs. The first language keeps the plain paths and the others go in a folder named for the language tag. Translations are checked like the main text, and your edits are kept.
- Agent skill and MCP server for coding agents

  The init command's --agent-skill option writes a skill that teaches Claude Code and Codex how to run Just Shipped. The new justshipped mcp command starts a local MCP server so an agent can generate, read, edit and render a bundle, and preview publishing. There is no publish tool, so publishing stays your step.
- Learn your voice from your edits

  A voice profile, a short Markdown file of notes on how you write, is now added to the prompts when a model writes. Set its location with voice.profile. You can write it by hand or learn it from your past edits, and nothing is learned or saved unless you ask.
- Newsletter drafts in Resend, Loops and Mailchimp

  New Resend, Mailchimp and Loops targets save your newsletter snippet as a draft. They never send, schedule or test-send. They are untested against the live services.
- Blog post drafts on Hashnode, WordPress, dev.to and Ghost

  New Hashnode, WordPress, dev.to and Ghost targets save your blog post as a draft. You publish it on the site yourself. On a re-run they update the draft, and leave it alone if it has since been published.
- Store text for Google Play and the App Store

  The new Google Play target sets release notes on a draft release in Play Console. The new App Store target sets What's New on the editable App Store version. Neither submits or rolls out anything, and both handle one language for now.

## Improved

- Regenerate all remakes images too

  In the studio, Regenerate all (the Rewrite with these choices button) now redraws the images as well as the text, the same way generate does. It asks you to confirm first, and mentions possible cost when an image model is set. Images whose words you edited keep your edits.
- Picture backdrops survive the bundle branch

  The bundle branch now carries the pictures behind your image words. The preview and ship commands restore them and redraw each image with its backdrop. A picture over the size cap is left off with a warning.

## Fixed

- Codex runs ignore your global instructions file

  The Codex provider no longer loads your personal global Codex instructions into release writing. Each run uses a private temporary Codex home that only links to your login file.
- npm package keeps the justshipped command

  The published npm package now keeps its justshipped command. Before, npm 11 dropped it on publish, so running npx justshipped would have failed.
- Thank each person once and keep fixed lines under Fixed

  A contributor is no longer thanked twice under a git name and a forge login. The generic and security lines now appear as the last bullets under Fixed in the changelog.
- Bug fixes and performance improvements.
