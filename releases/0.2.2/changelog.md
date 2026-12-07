---
app: Just Shipped
version: 0.2.2
date: 2026-12-07
---

## Fixed

- Diffs now reach the model when you turn them on

  The option to send diffs to the model used to do nothing. Now, with it on, the model sees what each change did when it classifies and groups, so a vague title like "fix stuff" still lands in the right place. Security, embargoed and excluded changes, lockfiles, generated and binary files, and files matched by your model exclude paths, internal paths or security paths settings are never sent. New diff limit settings cap the size per file, per change and per run.
- Wordmark logos keep their shape and match the background

  When a logo has a light and a dark version side by side, detection now picks the one that shows on your background color. Wide wordmarks are drawn at their own width, and the app name is left out beside them instead of showing twice.
- Smoother zoom on video title cards

  The slow zoom on a clip's title card no longer shakes. The picture now moves in small steps that all go the same way, so the text stays steady.
