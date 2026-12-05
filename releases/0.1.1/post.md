# Just Shipped 0.1.1

This release adds an App Store target, brings picture backdrops into the bundle branch, and fixes a few things that could trip up your runs.

## Set What's New on App Store Connect

The new App Store target writes your bundle's App Store text as the What's New text of the version you are preparing.

- It only edits a version that has not been submitted.
- It handles one language for now.
- It never submits for review. You stay in control of that step.

## Bundle branch now carries picture backdrops

The bundle branch now holds the pictures behind the words as well. When you run preview or ship from the branch, Just Shipped restores them and redraws each image with its backdrop. Pictures over the size limits are left off, and you get a warning.

## "Regenerate all" now remakes images

Rewrite with these choices in the studio now redraws the images as well as the text. This is the same way the generate command works. It asks you to confirm first, and your own edits are kept.

## Codex runs ignore your global AGENTS.md

The codex provider no longer reads your global Codex AGENTS.md file, history, sessions or memories. Each run uses a private temporary Codex home that links only your login file. Your personal Codex setup can't leak into your release text.

If Codex has no saved login, the error now tells you to log in with Codex first, then try again.

## npm package keeps the justshipped command

npm 11 dropped the justshipped command when publishing, so running the package through npx would have failed. The published package now keeps the command.

## Fixed credits and changelog layout

- Each contributor is now thanked once, not twice under a git name and a forge login.
- "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets in the Fixed section of the changelog.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped