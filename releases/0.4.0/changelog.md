---
app: Just Shipped
version: 0.4.0
date: 2026-12-15
---

## New

- Author's release note in the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's own text for that change in every piece. It works for GitHub, GitLab and Gitea/Forgejo. A note that only says the change is internal keeps it out of the public notes. A new author note settings block lets you change the headings and skip words, and the setup command can offer a pull request template snippet.
- Rename an item once, in every piece

  A new title or summary you set for an item now carries into the changelog, posts, store text, email, feed and every other piece. Set it with the new item commands to list and edit items, or use Rename in the studio. A new review setting picks whether files you edited by hand are rewritten or only marked.
- Public addresses for release images

  A new images setting under outputs says where release images get a public address: nowhere, your Release, or your site. With the Release choice, the GitHub, GitLab and Gitea/Forgejo Release targets upload the images as assets. With the site choice, the site command copies them. The doctor and check commands now warn when a target needs an image address and has none.
- Left out and unsure lists in the preview

  The preview comment and the studio review screen now list the changes left out of the public notes, with reasons, and the entries that are close calls. Checking a release now warns with the count of unsure entries. That warning never blocks, even in strict mode. Settings control each list and the row cap.

## Fixed

- A silent model failure now fails the run

  If a configured model produces nothing usable, the run now fails with exit code 5 and prints the cause with secrets removed. Nothing is written, so your bundle stays as it was. A new opt-in flag and setting let rules write the missing text instead. After the first timeout, the run stops calling the model, and the model timeout setting now reaches the Claude Code and Codex plugins.
- Cleaner rules-only notes

  Rules-only drafts no longer end items with pull request numbers. Vague commits with no type and fewer than three words are folded away. A commit and its revert cancel out, and a revert of a change outside the range shows as Removed. Generating now prints a "Rules-only draft" note when no model was used.
- Bug fixes and performance improvements.
