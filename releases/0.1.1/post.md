# Just Shipped 0.1.1: more outputs, more sources, more checks

This release adds many new outputs and ticket sources, and it checks the text it writes. Most new outputs are off by default. Nothing here publishes for you.

## Roundups get render and picture backdrops

The render command now accepts a roundup folder. It redraws the images from their saved settings with no AI call. Roundup images can also have a picture behind the words (a backdrop), from the CLI and in the studio.

Roundups now show in the studio next to releases. You can make them by month, by quarter, or between two dates.

## Flag sentences no change supports

Every sentence written for a release is checked against the changes behind it. Sentences with no support are flagged for you to review. That covers made-up numbers and claims like "faster". Nothing is blocked or rewritten.

## Resolve tickets from Jira, Shortcut and GitHub Issues

Three new ticket sources look up only the tickets your changes name. Each ticket is added as a change linked to the changes that named it.

If a Linear team and a Jira project share a key, you get a warning and neither one resolves it.

## Static changelog site and in-app What's new widget

The new site command builds a static changelog site from your release bundles. It includes a feed and a list of recent releases. It also writes a small What's new widget you can embed in your app. Options set the output folder, address, base path, config and JSON output.

## Slack and Discord announcement copy

Turn on the chat output to get ready-to-paste announcement text for Slack and Discord. Nothing is posted. Mass mentions like @everyone are defused, and your edits are kept.

## Versions for each audience

Turn on the versions output to get a support memo for your team and developer notes for people who build on your app. Both are off by default. The support memo never goes to public targets.

## Outputs per language

Each language in your list of output languages now gets its own set of outputs. The first language keeps the plain paths. The others go in a folder named for the language tag. Translations are checked like the main text, and your edits are kept.

## Short clips from release images and screenshots

Turn on the video output to make short vertical or square MP4 clips from your release images and screenshots. It uses your own ffmpeg and needs no network. It is off by default.

## Agent skill and MCP server for coding agents

The agent-skill option of the setup command writes a skill that teaches Claude Code and Codex how to run Just Shipped.

The new mcp command starts a local MCP server. An agent can generate, read, edit and render a bundle, and preview publishing. There is no publish tool, so publishing stays your step.

## Learn your voice from your edits

A voice profile is a short Markdown file of notes on how you write. It is now added to the prompts when a model writes. Set its location with the profile setting in the voice section of your config. You can write it by hand or learn it from your past edits. Nothing is learned or saved unless you ask.

## New draft targets

- **Newsletters:** the new Resend, Mailchimp and Loops targets save your newsletter snippet as a draft. They never send, schedule or test-send. They are untested against the live services.
- **Blog posts:** the new Hashnode, WordPress, dev.to and Ghost targets save your blog post as a draft. You publish it on the site yourself. On a re-run they update the draft, and leave it alone if it has since been published.
- **App stores:** the new Google Play target sets release notes on a draft release in Play Console. The new App Store target sets What's New on the editable App Store version. Neither submits or rolls out anything. Both handle one language for now.

## Improvements

- **Regenerate all now remakes images too.** In the studio, Regenerate all (the Rewrite with these choices button) redraws the images as well as the text, the same way generate does. It asks you to confirm first. It mentions possible cost when an image model is set. Images whose words you edited keep your edits.
- **Picture backdrops survive the bundle branch.** The bundle branch now carries the pictures behind your image words. The preview and ship commands restore them and redraw each image with its backdrop. A picture over the size cap is left off with a warning.

## Fixes

- **Codex runs ignore your global instructions file.** The Codex provider no longer loads your personal global Codex instructions into release writing. Each run uses a private temporary Codex home that only links to your login file.
- **The npm package keeps its command.** Before, npm 11 dropped the command on publish, so running the package with npx would have failed.
- **Each person is thanked once.** A contributor is no longer thanked twice under a git name and a forge login. The generic and security lines now appear as the last bullets under Fixed in the changelog.

Bug fixes and performance improvements.

Full details: https://github.com/cwaits6/justshipped