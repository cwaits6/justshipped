# Just Shipped 0.4.0

This release changes what happens when a model fails, what the publish step tells you, and how images, bundles and edited files are handled. Some of it changes exit codes, so check your CI.

## Runs fail when a configured model produces nothing

If a configured model produces nothing usable, the run now exits with code 5 and prints the redacted cause. It no longer writes commit subjects as public text. It no longer replaces text you already reviewed.

- To let rules write only the pieces that have no text yet, pass --allow-rules-fallback or turn on the matching model setting.
- After a first timeout, later model calls in the run are skipped.

## A launch checklist after drafts are created

The publish and ship commands no longer say "Published". They print "Shared as drafts" or "Drafts created", one line per target. Then they print a launch checklist of what still needs a person.

- The checklist is saved in the bundle.
- The --no-checklist option turns it off for one publish.
- The --strict option makes the command exit 7 when anything is left out.
- A re-run after a partial failure creates only what is missing.

## Public addresses for release images

The new outputs.images.public setting says where a release's images get a public address. It takes none (the default), release or site.

- With release, images are uploaded as assets of the GitHub, GitLab or Gitea/Forgejo Release.
- With site, the justshipped site command copies them.
- The doctor and check commands warn when a target needs an image address and nothing provides one.

## Left out and unsure lists in the preview

The preview comment, the studio review screen and the bundle now show two lists:

- "Left out" gives a reason for each change.
- "Unsure" lists close calls.

The check command adds an unsure-entries warning that never blocks a run. Settings control whether each list shows and how many rows appear.

## Warnings when an edited file misses new changes

Once you edit a file by hand, later runs report which release items it does not mention. The check command flags this as edited-file-missing-items. The preview comment and the studio Refine screen list the same items.

A new review setting for edited files takes keep (the default) or append. Append adds new items without rewording your text.

## Keep shipped bundles, or build the site from releases

The new outputs.keep setting takes none (the default), branch or pr. It saves each shipped bundle on a separate branch or in a pull request. The roundup, voice learn, engagement and site commands can read the saved bundles from there.

- The site command with --from-releases builds the site from bundle zips on Releases.
- The site command now fails when it finds no bundles, unless you pass --allow-empty.

## List scheduler channels from the command line

The new justshipped channels command takes a target name. It uses that target's configured key to list the channels or accounts it can see, then prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully, and it only reads.

## Cleaner init and clearer target config errors

- The init command no longer writes the feature card template file unless you pass --template.
- The publish command with --plan shows a plan for each valid target and reports invalid ones inline. A real publish still stops on an invalid target unless you pass --skip-invalid.
- A settings: key nested in a target now gets a message saying to move it into the target entry.
- The new app.description key holds the app description, separate from app.audience.

## Warnings for approvals that can't reach CI and a model CLI that isn't ready

- The doctor command fails, and check reports approvals-not-shared, when approval is required, CI ships, and approvals are not shared on the branch.
- Workflows written by init now include a manual-run trigger, so you can re-run by hand.
- The doctor command checks that the agent CLI model is installed and signed in, or says "could not check".

## doctor catches silent CI and target set-up failures

The doctor command now warns when a release tool opens its pull request or release with the default GitHub token. That token stops Just Shipped workflows from running.

- Preview runs in the generated workflows no longer run twice per update.
- A release run is never cancelled.
- The doctor command and publish --plan now check targets the same way. A bad target config gets a plain message, and doctor exits with code 2.

## Fewer false alarms from the claim check

The claim check no longer flags questions, greetings or calls to action. It gives the same count across runs over the same commits.

- You can remember accepted sentences in an accepted-claims file. Use the review approve command for a piece, or the studio.
- A new claim strictness setting takes standard (the default), off or strict.

## Cleaner rules-only notes

Rules-only notes now:

- drop trailing pull request numbers
- fold junk commit subjects such as "wip"
- cancel out a commit and its revert

The generate command prints a "Rules-only draft" note when no model was used.

## Clearer error when the version is unknown

When the version can't be found, the error names the last tag. It prints two commands to copy: one for the last release (generate with --to) and one for unreleased work (generate with --version). With no tags, it says so. The exit code is still 4.