# Just Shipped 0.4.0

This release changes what happens when a model fails, adds two new targets, and lets you start releases from the studio. One change can break a CI job, so read the first item.

## A silent model failure now fails the run

If a configured model produces nothing usable, the run now exits 5 and prints the redacted cause. Before, it exited 0. Nothing is written, so an existing bundle stays as it was. If you want the old fallback to rules, pass the flag that allows the rules fallback, or turn on the matching option in the model settings.

## Start releases in the studio, manage changes from the CLI

The releases list in the studio has a **New release** button. It checks the version and range. When a model is set up, it shows an estimated cost first, then shows progress. In **Settings** you can add a source or target, and edit languages, team notes, the review gate and plain video values.

The CLI can now list and move changes, and list, design and reword images. These commands record the same things the studio does.

## Preview works out the next version

If a preview has no version and detects none, it works out the next one from the conventional commits since the last semver tag. The comment says so. A setting or a command flag turns this off.

The preview table now nests the commits, tickets and issues a pull request covers under it. A review setting for a flat table keeps the old layout.

## New targets for a docs changelog and fastlane

Both targets write files into your working tree. Neither makes a network call.

- **changelog-file** keeps a rolling changelog in a docs site. Re-running for the same version replaces its entry.
- **fastlane** writes store text into fastlane folders. It checks each text against store limits before it writes anything.

## Search and filter on the changelog site

Index pages now have a search box and area, version and month filters. They run in the browser and are on by default. Turn them off with the site's search setting or the flag that disables search. Index pages now allow the site's own script in their content security policy.

## Alt text, threads, draft links and engagement

- Images get alt text, written by rules when each image is made. It is on by default, you can turn it off, and you can edit it in the studio image editor.
- Social channels can send a post as a thread of 2 to 10 posts.
- Each scheduler records a link to its draft.
- Typefully has a new opt-in share link setting, off by default.
- Loops now reads engagement.

## Review and editing

- **Request changes from the CLI.** The new review request-changes command (run under the justshipped CLI) lets you request changes on pieces. The studio kit can approve every piece with no open findings in one click. MCP gets review tools. The feed approval setting in the review block lets the Site feed be approved on its own, and the MCP setting in the same block can make MCP read-only.
- **Release note in the pull request.** If a pull or merge request body has a "Release note" or "Release notes" section, that text is the starting point for the change in every piece. A note that is only a skip word keeps the change out of the public notes. Set it up in the new author note block of the rules config. The init command (project setup) can also offer a pull request template snippet.
- **Rename once, see it everywhere.** Use the item edit command, with its title, summary and clear options, or **Rename** in the studio. The item list command shows the items. A new setting in the review block sets how files that already use the old title are handled. Its two values are rewrite, which changes the old title in those files, and mark, which flags them.
- **Edited files that miss new changes.** The check command now warns when a file you edited doesn't mention items added later. The warning is named edited-file-missing-items. A new review setting for edited files can be keep (the default), which leaves the file alone, or append, which adds the new items without rewording your text.
- **Left-out and unsure changes.** The preview comment, studio review screen and bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.

## Studio

The studio reads your config from disk on every request. An open page shows a notice when the file changed. Each card shows one state. The kit offers a "Write it now" prompt for platforms with no piece.

A rewrite appears as a proposal with old and new text side by side. Nothing is written until you choose **Keep**. A studio setting lets you switch between proposing and writing directly.

## Release targets and images

- **Merged Release body.** The GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body. The default adds to the body. The other two put the release tool's notes in a collapsed block, or put the public notes first. The release is no longer described twice.
- **Credits.** The credits setting in outputs now defaults to skipping the line. The credits line is dropped when every author is an owner or maintainer.
- **Asset uploads.** The GitHub target keeps the old asset until its replacement uploads.
- **Public image addresses.** The new public setting for images in outputs says where release images get a public address. It has three values: none, release or site. With the release value, the Release targets upload the images as assets and pass the addresses on to later targets. With the site value, the site command copies them. The doctor command (setup diagnostics) and the check command warn when a target needs an image address and nothing provides one.

## Smaller fixes

- **Claim check.** It no longer flags questions, greetings or calls to action, and it gives the same verdict across runs. Accept a sentence with the approve step of the review command, or with the studio's "remember this for later releases". A new claim strictness setting offers three levels: standard, off and strict.
- **Rules-only notes.** Items no longer end with the pull request number in brackets. Junk commits, such as ones titled wip, are folded away. A commit and its revert cancel out. The generate command prints a "Rules-only draft" note when no model was used.
- **Unknown version error.** The "Cannot tell the version" error now names the last tag and prints two commands you can copy. One is generate with its to option set to that tag, for the last release. The other is generate with its version option, for unreleased work. With no tags, it says so and gives a command that works without them. The exit code is unchanged.