# Just Shipped 0.1.1: video clips, every language, roundups, and store targets

This release adds a lot of new ways to ship. You can make short video clips, write outputs in every language you list, and build roundups from past releases. Two new targets set your store release text, and coding agents get a way to work with Just Shipped. Nothing publishes or submits for you.

## Short video clips from release images

You can now make short MP4 clips, vertical or square, from the release's images and screenshots.

- They are made on your machine with your own ffmpeg.
- No AI video model is used.
- They are off by default. Turn them on in the video part of the outputs settings.

## Outputs in every language

Every language you list in your outputs settings now gets its own release files, not just the first.

- The first language keeps the usual paths.
- Each other language writes into a folder named for its language tag.

## Monthly and quarterly roundups

The new roundup command builds a post, social text and email from your past reviewed releases. Pick a month, a quarter, or a custom date range.

- Hidden changes stay hidden.
- Your edits survive a rerun.

## Google Play draft release notes

A new Google Play target puts the bundle's Google Play text into the release notes of a draft release on a track.

- It never rolls the release out. You still do that in Play Console.
- It handles one language for now.

## App Store What's New

A new App Store target writes the bundle's App Store text into the What's New field of the version being prepared in App Store Connect.

- It never submits for review.
- It handles one locale for now.

## Learn your voice from your edits

Just Shipped can now keep a voice profile. It is a short Markdown file of notes on how you write.

- Write it by hand, or learn it from your past edits.
- Set where it lives in the voice settings.
- Nothing is learned or saved unless you ask.

## A local MCP server for coding agents

Just Shipped can now run as a local MCP server. A coding agent can check setup, generate a bundle, read and edit its files, redraw images, and preview publishing. The agent cannot publish. That stays your step.

## Agent skill for Claude Code and Codex

There is now an agent skill that teaches Claude Code and Codex a review-first way to run Just Shipped. The init command, which sets up Just Shipped in your project, can write the skill into your project when you ask for the agent skill.

## Improvements

- **Picture backdrops travel on the bundle branch.** The branch now carries the pictures behind the words. Preview and ship restore them from the branch, so images are redrawn with their backdrops. Oversized pictures are left off with a warning.
- **Regenerate all remakes images too.** In the studio, "Regenerate all" (the **Rewrite with these choices** button) now redraws images as well as text, the same way a normal generation run does. It asks you to confirm first, and your own edits are kept.

## Fixes

- **Global Codex instructions no longer leak into runs.** The Codex provider no longer loads your global Codex instructions file into release-writing runs. Each run uses a private, temporary Codex home that is removed afterward. Your login is linked, not copied.
- **Each person is thanked once.** Contributors are no longer thanked twice under their git name and forge login.
- **Tidier Fixed section.** The generic and security lines now appear as the last bullets under the Fixed heading in the changelog instead of loose sentences.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped