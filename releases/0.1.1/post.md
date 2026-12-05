# Just Shipped 0.1.1

This release brings backdrop pictures into the bundle branch, lets "Regenerate all" remake images, and fixes a few rough edges in Codex runs, contributor credits, and npm publishing.

## Bundle branch now carries backdrop pictures

The bundle branch now keeps the pictures behind the words, along with the text files. The preview and ship commands restore them from the branch and redraw each image with its backdrop.

Size limits apply. A picture over 8 MiB is left off the branch with a warning. So is any picture that would push a bundle past 32 MiB.

## "Regenerate all" now remakes images too

"Regenerate all" in the studio (**Rewrite with these choices**) now redraws the kit's images as well as the text. This matches what the generate command does.

- It asks you to confirm first.
- It keeps your own edits.
- If an image model is set, it warns you that new pictures may cost money.

## Codex runs ignore your global AGENTS.md

The Codex provider no longer pulls your global AGENTS.md, history, sessions, or memories into release-writing runs. Each run now uses a private temporary Codex home. That home links only your saved login file, and it is removed afterward.

If there is no login file, the error tells you to run codex login.

## Contributors are thanked once

A contributor is now credited once, even when the git author name and the forge login differ.

Also, "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets in the Fixed section of the changelog.

## The justshipped command survives npm publish

The published package now keeps its justshipped command, so running it through npx works. npm 11 had been dropping the command entry from the package manifest on publish.

## Also in this release

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped