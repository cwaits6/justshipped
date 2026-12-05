# Just Shipped 0.1.1

This release adds new outputs, new publish targets, and ways to hook Just Shipped into your coding agent. It also fixes a few things that got in the way of running the tool.

## New

### Roundups: monthly and quarterly
The new justshipped roundup command builds a post, social posts, email and images from your reviewed releases. Pick the range with --month, --quarter, or --from and --to. Your edits to a roundup survive regeneration.

### A local MCP server for coding agents
The new justshipped mcp command starts a local MCP server. A coding agent can check setup, generate a bundle, read and edit its files, redraw images and preview publishing. There is no publish tool, so sending to targets stays your step. It talks over stdin and stdout only.

### Agent skill for Claude Code and Codex
A new skill teaches Claude Code and Codex how to run Just Shipped. It follows a review-first flow and stops after showing the publish plan. To write it into your project, run justshipped init with the --agent-skill option. Existing files block the write unless you add --force.

### App Store target: set What's New
The new app-store target writes the bundle's App Store text into App Store Connect as the What's New text of the version being prepared. It only edits versions not yet submitted and never submits for review. For now it handles one language, set by its locale setting.

### Google Play target: set notes on a draft release
The new play target puts the bundle's Google Play text into the release notes of a draft release on a track. It never rolls out a release or creates one, so you still do that in Play Console. For now it handles one language, set by its language setting.

### Outputs per language
Every language in the languages list of the outputs settings now gets its own full set of outputs, not only the first. The first language keeps the plain paths. Each other language goes in a folder named for its language tag, with the same file names inside.

### Versions for each audience
You can now write the same release for other readers: a support memo for support and sales, and developer notes for people who build on your app. Both are off by default. Turn them on in the versions part of the outputs settings. Security, embargoed and excluded changes never reach either one.

### Flag sentences no change supports
Claim checks now compare each sentence in your release text against the changes it came from. A sentence with an unbacked number, a claim word like "faster" or "every", or a quoted name is flagged for you to review. Nothing is blocked or rewritten.

### Short clips from release images and screenshots
You can now add optional vertical or square MP4 clips to the release bundle. They are made locally from still frames and screenshots with your own ffmpeg. They are off by default. Turn them on in the video part of the outputs settings. There is no AI video model and no network access.

### Learn your voice from your edits
You can now keep a voice profile, a short Markdown file of notes on how you write. Set where it lives with the profile option in the voice settings. By default it sits beside your config file. When a model writes, the profile is added to its prompts. Nothing is learned or saved unless you ask.

## Improved

- **Picture backdrops travel with the bundle branch.** The bundle branch for each version now carries the pictures behind the words, along with the text files. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Pictures over the size caps are left off with a warning.
- **"Regenerate all" remakes images too.** In the studio, "Regenerate all" (**Rewrite with these choices**) now redraws the kit's images as well as the text, the same way the generate command does. It asks you to confirm first, and notes that new pictures may cost money when an image model is set. Your own edits are kept.

## Fixed

- **Codex runs stay clean.** The codex provider no longer loads your global Codex instructions file, history, sessions or memories into release-writing runs. Each run uses a private temporary Codex home that links only your saved login file. If you have no saved login, the error tells you to log in with the Codex login command.
- **Contributors are thanked once.** People are no longer thanked twice under a git name and a forge login.
- **Fixed lines sit in the list.** The generic and security lines now appear as the last bullets in the Fixed section of the changelog, not as loose sentences after the list.
- **Running the tool through npx works again.** The published npm package keeps its command entry. npm 11 had dropped it from the package during publish.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped