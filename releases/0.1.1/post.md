# Just Shipped 0.1.1: more sources, more targets, more outputs

This release adds ticket sources, a static changelog site, roundups in the studio, and a batch of new draft targets. It also fixes a packaging bug that broke npx justshipped.

## Ticket sources: Jira, Shortcut and GitHub Issues

These now sit next to Linear. After collection, each source looks up only the tickets named in your changes and adds them as linked changes. If two sources claim the same ticket key, the pipeline warns and looks that key up in neither.

## A static changelog site and a "What's new" widget

The new justshipped site command builds a static changelog site from your release bundles. It takes the options --out, --url, --base-path, --config and --json. You can serve the output from any static host, such as GitHub Pages. It also ships a "What's new" widget you can embed in your app.

## Roundups in the studio

Roundups now show in the studio next to releases, with the same launch kit, refine and share screens. You can make monthly and quarterly roundups with the justshipped roundup command, using --month, --quarter or --from and --to.

## Versions for each audience

You can now write the same release for your own team and for developers. Under outputs.versions, turn on support for a support memo, or developer for developer notes with breaking changes first. Both are off by default. The internal support memo stays out of public targets.

## Short video clips

With outputs.video enabled, a release can include short vertical or square MP4 clips made locally from its images and screenshots. You need ffmpeg installed on your machine. It is off by default.

## Outputs per language

Every output is now written in each language listed in outputs.languages, not only the first. The first language keeps the plain paths. Each other language goes in a folder named for its language tag, such as fr.

## A local MCP server for coding agents

The new justshipped mcp command starts a local MCP server over stdin/stdout. A coding agent can check setup, generate a bundle, edit its files and preview publishing. There is no publish tool, so publishing stays a step you take.

## New draft targets

None of these publish for you. You publish or roll out in the destination.

- **hashnode**: saves your blog post as a draft on a Hashnode publication. The access token comes from an environment variable. You can name it in the target's settings, and it has a default name.
- **wordpress**: saves your blog post as a draft in WordPress through the REST API, using an Application Password. It has not been tested against a live WordPress site.
- **devto**: saves your blog post as an unpublished article on dev.to, and updates that draft on re-runs. The API key comes from an environment variable. You can name it in the target's settings, and it has a default name.
- **ghost**: saves your blog post as a draft in Ghost through the Admin API. It never emails members. Re-runs update the same draft, and leave it alone once someone has published it.
- **play**: puts your Google Play store text into Google Play Console as the release notes of a draft release on a track. It never creates or rolls out a release. It handles one language for now, set with the language setting.
- **app-store**: writes your App Store text into App Store Connect as the What's New text of the version being prepared. It never submits for review. It handles one locale for now, set with the locale setting.

## Claim checks flag unsupported sentences

Claim checks now compare each written sentence with the changes it came from. Unbacked numbers, claim words and quoted names are flagged for review. Nothing is blocked or rewritten.

## Agent skill for Claude Code and Codex

There is now an agent skill that teaches Claude Code and Codex to run Just Shipped review-first. The command justshipped init --agent-skill writes it into your project. Existing files are kept unless you pass --force.

## Voice profile from your edits

A voice profile is a short Markdown file of notes on how you write. You can write it by hand or learn it from your past edits. It is added to model prompts. Set its path with voice.profile. By default it sits beside your config file.

## Fixes and smaller changes

- **Codex runs are isolated.** The codex provider no longer loads your global Codex instructions file. Each run uses a private temporary Codex home that is removed afterward. If Codex has no saved login file, the error tells you to run codex login.
- **npx justshipped works again.** The published npm package keeps its justshipped command. npm 11 had been dropping it when publishing.
- **Contributors are thanked once.** No more double thanks under a git name and a forge login.
- **Fixed lines in the changelog.** The generic and security lines now appear as the last bullets in the Fixed section.
- **Picture backdrops on the bundle branch.** Preview and ship redraw images with their pictures. Pictures over the size caps are left off with a warning.
- **"Regenerate all" remakes images.** In the studio, it now redraws the kit's images as well as the text. **Rewrite with these choices** asks you to confirm first, and your own edits are kept.

Bug fixes and performance improvements.