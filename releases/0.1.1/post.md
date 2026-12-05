# Just Shipped 0.1.1

This release adds more places to send your release text, versions for different audiences, and checks on what your text claims. Every new target saves a draft or edits notes. None of them publishes for you.

## New publishing targets

- **wordpress target:** Saves your blog post as a draft in WordPress through the REST API. It never publishes, schedules, or submits for review. It leaves a post alone once it is no longer a draft. It is untested against a live WordPress site.
- **devto target:** Saves your blog post as an unpublished article on dev.to. On a re-run it updates its own draft. If you already published or scheduled the article, it leaves it alone.
- **ghost target:** Saves your blog post as a draft in Ghost through the Admin API. You publish it in Ghost, and you decide there whether to email it to members. On a re-run it updates the draft and skips a post that is no longer a draft.
- **play target:** Puts your Google Play text into the release notes of a draft release on a track. It changes only the notes for the language you set. It never creates a release or sends one for review. You roll it out in Play Console.
- **app-store target:** Writes your App Store text as the What's New text of the version being prepared in App Store Connect. It edits only versions that have not been submitted. It handles one locale, the one you set, and never submits for review.

## Versions for each audience

You can now turn on a support memo and developer notes in the config. Both are off by default. The memo goes in an internal folder. Security, embargoed and excluded changes are never sent to either version. Files meant for your team never reach a public place.

## Flag sentences no change supports

Claim checks now compare each sentence in your changelog, post, social posts, store text and email against the changes it came from. A sentence with no support is flagged for you to review. That includes an unbacked number or a word like "faster". Nothing is blocked or rewritten.

## Outputs per language

Every language you list in the languages setting under outputs now gets its own outputs, not just the first. The first language keeps the plain paths. Each other language goes in a folder named for its language tag. Translations are checked against your voice rules and length limits. The release record now lists them.

## Roundups

The new justshipped roundup command builds a roundup from your reviewed releases. Pick a range with --month, --quarter, or --from and --to. It writes a post, social posts, an email and images into a roundups folder in your bundle folder. Your edits survive regeneration.

Roundups also show up in the studio next to releases. You can edit them, regenerate them, redraw their images, plan and publish them, and download the zip. Release-only targets are marked unavailable for roundups.

## Short video clips

You can now make short vertical or square MP4 clips from your release images and screenshots, using your own ffmpeg. Turn them on with the video settings under outputs. They are off by default. No AI video model and no network access are involved.

## Learn your voice from your edits

A voice profile is a short Markdown file of notes on how you write. You can write it by hand or learn it from your past edits. Set its path with the profile setting under voice. When a model writes, it adds the profile to its prompts. Your voice settings win where they disagree. Nothing is learned or saved unless you ask.

## Work with coding agents

- **justshipped mcp:** Starts a local MCP server. A coding agent can check setup, generate a bundle, read and edit files, redraw images, and preview publishing. It has no publish tool, so sending to targets stays your step. It talks over stdin/stdout only.
- **Agent skill:** A new skill teaches Claude Code and Codex to run Just Shipped in a review-first way. It stops after showing the publish plan. Running justshipped init with the --agent-skill option writes it into your project for both agents.

## Improvements

- **Picture backdrops:** The bundle branch now carries the backdrop pictures behind your image text. The preview and ship commands restore them from the branch, so images are redrawn with their backdrops. Pictures over the size caps are left off with a warning.
- **"Regenerate all" in the studio:** It now redraws images as well as text, the same way the justshipped generate command does. **Rewrite with these choices** asks you to confirm first. It warns that new pictures may cost money if an image model is set. Your own edits are kept.

## Fixes

- **codex provider:** It no longer loads your global Codex instructions, history, sessions or memories into release-writing runs. Each run uses a private temporary Codex home that links only to your login file. If no login file is found, the error tells you to log in with the codex login command.
- **npm publish:** The published package now keeps its justshipped command, so running it through npx works. npm 11 was dropping the command entry on publish.
- **Changelog:** A contributor is now thanked once, not twice under a git name and a forge login. The generic and security lines now appear as the last bullets under the Fixed heading instead of as loose sentences after the list.

Bug fixes and performance improvements.

Get it at https://github.com/cwaits6/justshipped.