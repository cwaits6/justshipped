# @justshipped/plugin-target-fastlane

Target plugin `fastlane`: writes the bundle's App Store and Google Play "What's New" text into fastlane's metadata folders (`<locale>/release_notes.txt` for deliver, `android/<locale>/changelogs/<versionCode>.txt` for supply), one file per language under each store's locale code. Nothing is uploaded or submitted.

Settings and behaviour: [docs/targets.md](../../docs/targets.md#fastlane).

- Every text is checked against its store's limit (App Store 4000, Google Play 500) before anything is written.
- Without a version code (`version_code` or `version_code_env`) no Play file is written, and the outcome says why.
- Paths are confined to the repository, as for `changelog-file`.
