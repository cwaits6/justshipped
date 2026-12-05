# Just Shipped 0.1.1

This release makes Regenerate all do more, keeps Codex runs clean, and fixes a few rough edges in credits and publishing.

## Regenerate all now remakes images too

In the studio, Regenerate all (the Rewrite with these choices button on the release review screen) now redraws the kit's images as well as the text. This matches what the command-line generate run already does.

- It asks you to confirm first.
- It keeps your own edits.
- It warns you about cost when an image model is set up.

## Codex runs ignore your global instructions file

The Codex provider no longer loads your global Codex instructions file, history, sessions or memories into release-writing runs.

Each run now uses a private temporary Codex home that links only to your login file. If no login file is found, the error tells you to log in with Codex first.

## Credits thank each person once

A contributor is no longer thanked twice, once under their git name and again under their forge login. Each person now appears one time.

## Fixes grouped under Fixed in the changelog

"Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets under the Fixed heading, so the specific fixes read first.

## The justshipped command survives npm publish

The published package now keeps its command entry, so the justshipped command works when you run the tool through npm's package runner. npm 11 was dropping that entry during publish.

## Also in this release

Bug fixes and performance improvements.

Project page: https://github.com/cwaits6/justshipped