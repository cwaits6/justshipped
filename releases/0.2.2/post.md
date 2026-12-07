# Just Shipped 0.2.2

This release fixes three things. The biggest one: the setting that sends diffs to the model now works. The other two clean up logos and video title cards.

## Sending diffs to the model now works

The setting that sends diffs to the model used to do nothing. Now it does. When it's on, the model sees what each change actually did when it classifies and groups changes. A vague title like "fix stuff" still lands in the right place.

Some things are never sent:

- Security, embargoed and excluded changes
- Lockfiles
- Generated and binary files
- Files in your excluded, internal or security path lists

There are also new size limits that cap diffs per file, per change and per run. They are measured in bytes. Use them to keep how much code leaves your machine in check.

## Wordmark logos keep their shape and the right version

Two fixes for brand detection:

- If a logo has light and dark versions, Just Shipped now picks the one that shows on the detected background.
- Wide wordmark logos are drawn at their own width. "Wide" means about 1.6 times wider than tall, or more. The app name is no longer typed next to them.

## Smooth zoom on video title cards

The slow zoom on a clip's title card no longer shakes. The picture now moves in small, even steps, so the text stays steady.

Full project and source: https://github.com/cwaits6/justshipped