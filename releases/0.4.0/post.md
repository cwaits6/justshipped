# Just Shipped 0.4.0

This release puts more of the final text in your hands. Authors can write their own release notes, you can rename an item once, and a silent model failure no longer slips through.

## Author's release note in the pull request

Add a "Release note" or "Release notes" section to a pull or merge request body. Just Shipped now uses that text as the author's own words for the change, in every piece. It works for GitHub, GitLab and Gitea/Forgejo.

- A note that only says the change is internal keeps it out of the public notes.
- A new author note settings block lets you change the headings and the skip words.
- The setup command can offer a pull request template snippet.

## Rename an item once, in every piece

A new title or summary you set for an item now carries into the changelog, posts, store text, email, feed and every other piece. Set it with the new item commands to list and edit items, or use Rename in the studio.

A new review setting decides what happens to files you edited by hand: they are rewritten, or only marked.

## Public addresses for release images

A new images setting under outputs says where release images get a public address: nowhere, your Release, or your site.

- With the Release choice, the GitHub, GitLab and Gitea/Forgejo Release targets upload the images as assets.
- With the site choice, the site command copies them.
- The doctor and check commands now warn when a target needs an image address and has none.

## A silent model failure now fails the run

If a configured model produces nothing usable, the run now fails with exit code 5. It prints the cause with secrets removed. Nothing is written, so your bundle stays as it was.

- A new opt-in flag and setting let rules write the missing text instead.
- After the first timeout, the run stops calling the model.
- The model timeout setting now reaches the Claude Code and Codex plugins.

## Left out and unsure lists in the preview

The preview comment and the studio review screen now list two things: the changes left out of the public notes, with reasons, and the entries that are close calls. Checking a release now warns with the count of unsure entries. That warning never blocks, even in strict mode. Settings control each list and the row cap.

## Cleaner rules-only notes

- Rules-only drafts no longer end items with pull request numbers.
- Vague commits with no type and fewer than three words are folded away.
- A commit and its revert cancel out. A revert of a change outside the range shows as Removed.
- Generating now prints a "Rules-only draft" note when no model was used.

Bug fixes and performance improvements.