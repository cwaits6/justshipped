---
app: Just Shipped
version: 0.2.2
date: 2026-12-07
---

## Fixed

- Sending diffs to the model now works

  The setting that sends diffs to the model used to do nothing. Now the model sees what each change did when it classifies and groups, so a vague title like "fix stuff" still lands in the right place. Security, embargoed and excluded changes, lockfiles, generated and binary files, and files in your excluded, internal or security path lists are never sent. New size limits cap diffs per file, per change and per run, in bytes.
- Wordmark logos keep their shape and the right version

  When a logo has light and dark versions, brand detection now picks the one that shows on the detected background. Wide wordmark logos (about 1.6 times wider than tall or more) are drawn at their own width, and the app name is no longer typed beside them.
- Smooth zoom on video title cards

  The slow zoom on a clip's title card no longer shakes. The picture now moves in small, even steps, so the text stays steady.
