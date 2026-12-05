# Just Shipped 0.1.1

This release makes Just Shipped easier to drive from coding agents. It adds a way to teach it your writing style, and it can set your App Store "What's New" text. It also fixes a few things that got in the way.

## Agent skill for Claude Code and Codex

A new skill file teaches Claude Code and Codex how to run Just Shipped. The agent checks setup, previews, generates, reviews, and shows a publish plan. Then it stops.

To write the file into your project, run justshipped init --agent-skill. It won't overwrite existing files unless you add the force option. It never writes through a symbolic link.

## New mcp command for coding agents

The new mcp command starts a local MCP server over stdin/stdout. Agents such as Claude Code, Codex and Cursor can use it to:

- check setup
- generate a bundle
- read and edit its files
- redraw images
- preview publishing with a plan
- start the studio

There is no publish tool. Publishing stays with you.

## Learn your voice from your edits

Just Shipped can now keep a voice profile. It is a short Markdown file of notes on how you write. The voice.profile setting says where it lives. By default it sits beside your config file.

You can write it by hand, or learn it from edits you made to past release notes. Models see it only when they write. Nothing is learned or saved unless you ask.

## Set What's New on the editable App Store version

A new app-store target writes your bundle's App Store text into App Store Connect. It becomes the What's New text of the version you are preparing.

- It only edits versions that haven't been submitted.
- It handles one language, set by the locale setting.
- It never submits for review.

## Picture backdrops now travel on the bundle branch

The bundle branch now carries the pictures behind the words, next to the text files. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Pictures over the size limits are left off, with a warning.

## "Regenerate all" now remakes images too

In the studio, **Rewrite with these choices** now redraws the kit's images as well as the text. This matches what the generate command does. It asks you to confirm first. It also notes that new pictures may cost money when an image model is set. Your own edits are kept.

## Fixes

- **Codex runs no longer read your global AGENTS.md.** The Codex provider now runs in a private, temporary Codex home. Your global Codex instructions, history and memories stay out of release-writing runs. Your saved login is linked in, and the temporary folder is removed after each run. If no login file exists, the error now tells you to log in to Codex first.
- **Each person is thanked once.** A contributor is no longer credited twice under a git name and a forge login.
- **Generic lines now sit under Fixed.** In the changelog, "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets in the Fixed section. They no longer trail the list as loose sentences.
- **The justshipped command survives npm publish.** npm 11 dropped the command entry when publishing, which would have left the package without a command. The path is now written so npm keeps it, and running the package through npx works.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped