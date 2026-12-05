# Just Shipped 0.1.1

This release makes "Regenerate all" more complete, keeps Codex runs clean, fixes credit in release notes, and restores the command in the npm package.

## "Regenerate all" now remakes images too

In the studio, "Regenerate all" (**Rewrite with these choices** on the release review screen) now redraws the kit's images as well as the text. This matches what the generate command does.

Before it starts, it asks you to confirm with **Rewrite** or **Not now**. It also warns that new pictures may cost money when an image model is set up. Your own edits are kept.

## Global Codex instructions no longer leak into Codex runs

The Codex provider used to pull your global Codex instructions file, history, sessions and memories into release-writing runs. It no longer does.

Each run now uses a private temporary Codex home. That home links only your saved login file, and it is deleted afterward. If no login file is found, the error now tells you to log in with Codex first.

## Each person is thanked once

Contributors are no longer credited twice, once under their git author name and again under their forge login. Each person now appears once.

## Generic lines sit under Fixed

In the changelog, "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets under the Fixed heading. If there was no Fixed heading, one is added.

## The package's command is kept when publishing to npm

npm 11 dropped the package's command entry on publish, so the package shipped without the command. The published package now keeps it, and running the package straight from npm works.

Bug fixes and performance improvements.

Get it at https://github.com/cwaits6/justshipped.