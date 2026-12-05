# Just Shipped 0.1.1

This release adds roundups, video clips, multi-language outputs, a local MCP server and new publish targets. It also fixes problems with the codex provider and the npm package.

## Roundups in the studio

Roundups now show in the studio next to releases. They open on the same launch kit, refine and share screens. You can edit, regenerate, render, plan and publish them.

The justshipped roundup command builds monthly, quarterly or custom-range roundups from your reviewed release bundles. Pick the range with the options --month, --quarter, --from and --to.

## Short video clips

The new outputs.video setting makes vertical or square MP4 clips from release frames and screenshots. It uses your own ffmpeg and runs locally. It uses no AI video model. It is off by default.

## Outputs in every language

Every language listed in outputs.languages now gets its own outputs, not only the first. The first language keeps the plain paths. Each other language gets a folder named for its language tag.

## Learn your voice from your edits

A voice profile is a short Markdown file of notes on how you write. Point to it with the voice.profile setting. You can write it by hand or learn it from your edits to past release notes. It is added to model prompts. Nothing is learned or saved unless you ask.

## A local MCP server for coding agents

The justshipped mcp command starts a local MCP server. A coding agent can use it to check setup, generate bundles, read and edit files, redraw images, preview publishing and start the studio. It has no publish tool, so publishing stays your step.

## New publish targets

- **ghost:** saves the bundle's blog post as a draft in Ghost. You still publish it, and decide on emailing members, in Ghost. Re-runs update the same draft.
- **play:** puts the bundle's Google Play text into the draft release on a track in Google Play Console. It never creates a release or rolls one out. It handles one language for now, set by the language setting.
- **app-store:** sets the What's New text on the App Store version being prepared in App Store Connect. It never submits for review or creates a version. It handles one language for now, set by the locale setting.

## Versions for each audience

You can now turn on a support memo and developer notes under outputs.versions. Both are off by default. Files meant for your team never reach a public place.

## Claim checks flag unsupported sentences

Claim checks now review each sentence written for the changelog, post, social posts, store text and email. A sentence that no change backs is flagged for you to review. Nothing is blocked or rewritten.

## Agent skill for Claude Code and Codex

A new skill teaches Claude Code and Codex to run Just Shipped, review-first. The command justshipped init --agent-skill writes it into your project, in a folder for each tool. Existing files block the write unless you add the --force option.

## Improvements

- **Picture backdrops on the bundle branch.** The bundle branch now carries picture backdrops along with the text files. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Pictures over the size caps are left off with a warning.
- **"Regenerate all" remakes images too.** In the studio, it now redraws the kit's images as well as the text, the way the generate command does. **Rewrite with these choices** asks you to confirm first. It notes that new pictures may cost money when an image model is set.

## Fixes

- **Global Codex instructions no longer leak into codex runs.** The codex provider no longer loads your global Codex instructions, history, sessions or memories when it writes release notes. Each run gets a private temporary Codex home. If no saved login is found, the error tells you to log in with codex login.
- **The justshipped command survives npm publish.** The published npm package now keeps its justshipped command, so npx justshipped works. npm 11 had been dropping it.
- **Contributors are thanked once.** They are no longer thanked twice under a git name and a forge login. The generic and security lines now appear as the last bullets in the Fixed section of the changelog, not as loose sentences.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped