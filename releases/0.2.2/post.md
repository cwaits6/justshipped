# Just Shipped 0.2.2: diffs finally reach the model

This release fixes three bugs. The biggest one is the option to send diffs to the model, which did nothing until now.

## Diffs now reach the model when you turn them on

The option to send diffs to the model used to have no effect. Now, with it on, the model sees what each change did when it classifies and groups. A vague title like "fix stuff" still lands in the right place.

Some things are never sent:

- Security changes
- Embargoed changes
- Excluded changes
- Lockfiles
- Generated files
- Binary files
- Files matched by your model exclude paths, internal paths or security paths settings

You also get new diff limit settings. They cap the size per file, per change and per run, so you control how much goes out.

## Wordmark logos keep their shape and match the background

Some logos come as a light and a dark version side by side. Detection now picks the one that shows on your background color.

Wide wordmarks are drawn at their own width. The app name is left out beside them, so it no longer shows twice.

## Smoother zoom on video title cards

The slow zoom on a clip's title card no longer shakes. The picture now moves in small steps that all go the same way, so the text stays steady.

Full project and source: https://github.com/cwaits6/justshipped