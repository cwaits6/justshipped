---
app: Just Shipped
version: 0.4.0
date: 2026-12-16
---

## New

- Alt text, threads, draft links and engagement

  Images now get alt text, written by rules when each image is made. It is on by default, you can turn it off, and you can edit it in the studio image editor. Social channels can send a post as a thread of 2 to 10 posts, and each scheduler records a link to its draft. Typefully has a new opt-in share link setting, off by default, and Loops now reads engagement.
- Start releases in the studio, manage changes from the CLI

  The studio now has a New release button on the releases list. It checks the version and range, shows an estimated cost first when a model is set up, and shows progress. In Settings you can add a source or target, and edit languages, team notes, the review gate and plain video values. The CLI can now list and move changes, and list, design and reword images. These commands record the same things the studio does.
- Preview works out the next version

  When a preview has no version and detects none, it works out the next one from the conventional commits since the last semver tag, and says so in the comment. A setting or a command flag turns this off. The preview table now nests the commits, tickets and issues a pull request covers under it. A review setting for a flat table keeps the old layout.
- New targets for a docs changelog and fastlane

  Two new targets write files into your working tree, with no network call. The changelog-file target keeps a rolling changelog in a docs site, and a re-run for the same version replaces its entry. The fastlane target writes store text into fastlane folders and checks each text against store limits before it writes anything.
- Search and filter on the changelog site

  The changelog site's index pages now have a search box and area, version and month filters. They run in the browser and are on by default. You can turn them off with the site's search setting or the flag that disables search. Index pages now allow the site's own script in their content security policy.
- Request changes from the CLI and approve a whole kit

  The new justshipped review request-changes command lets you request changes on pieces from the CLI. The studio kit can approve every piece with no open findings in one click, and MCP gets review tools. The review.feed_approval setting lets the Site feed be approved on its own, and review.mcp can make MCP read-only.
- Use the release note written in the pull request

  If a pull or merge request body has a "Release note" or "Release notes" section, that text is now the starting point for the change in every piece. A note that is only a skip word keeps the change out of the public notes. You set this up in the new author note block of the rules config. The init command can also offer a pull request template snippet.
- Rename an item once and see it in every piece

  Rename an item with the item edit command (options --title, --summary and --clear), or with Rename in the studio, and every piece uses the new name. The item list command shows the items. A new setting in the review block, with the values rewrite or mark, sets how files already using the old title are handled.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) says where release images get a public address. With release, the Release targets upload the images as assets and pass the addresses on to later targets; with site, the justshipped site command copies them. The doctor and check commands warn when a target needs an image address and nothing provides one.
- See what was left out and what is unsure

  The preview comment, studio review screen and bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- Warn when an edited file misses new changes

  The check command now warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append, which adds the new items without rewording your text.}

## Improved

- Studio reads config changes and previews rewrites

  The studio now reads your config from disk on every request, and an open page shows a notice when the file changed. Each card shows one state, and the kit offers a "Write it now" prompt for platforms with no piece. A rewrite appears as a proposal with old and new text side by side, and nothing is written until you choose Keep. A studio setting lets you switch between proposing and writing directly.
- Cleaner merged Release body and safer asset uploads

  The GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body: append (the default), collapse the release tool's notes into a collapsed block, or put the public notes first. So the release is no longer described twice. With the outputs.credits setting on skip (the default), the credits line is dropped when every author is an owner or maintainer. The GitHub target now keeps the old asset until its replacement uploads.

## Fixed

- A silent model failure now fails the run

  When a configured model produces nothing usable, the run now exits 5 and prints the redacted cause instead of exiting 0. Nothing is written, so an existing bundle stays as it was. Pass --allow-rules-fallback, or turn on the matching option under model, to fall back to rules.}
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings or calls to action, and it gives the same verdict across runs. Accept a sentence with the review approve command or the studio's "remember this for later releases". A new claim strictness setting offers standard, off and strict.
- Cleaner rules-only notes

  Rules-only notes no longer end items with the pull request number in brackets. Junk commits such as wip are folded away, and a commit and its revert now cancel out. The generate command prints a "Rules-only draft" note when no model was used.}
- Clearer error when the version is unknown

  The "Cannot tell the version" error now names the last tag and prints two commands you can copy: generate with --to set to that tag for the last release, and generate with --version for unreleased work. With no tags, it says so and gives a command that works without them. The exit code is unchanged.
- Bug fixes and performance improvements.
