# @justshipped/plugin-target-changelog-file

Target plugin `changelog-file`: keeps a rolling changelog file (Markdown or MDX) in a docs site. Each release's entry sits between markers named after its version, and a re-run replaces it. With `pull_request` the file goes out as a draft pull request through the `pull-request` target's code.

Settings and behaviour: [docs/targets.md](../../docs/targets.md#changelog-file).

- A path outside the repository, through a symlink out of it, at a symlink, or inside the bundle is refused before anything is written.
- In MDX, `{`, `}`, `<` and `import`/`export` at a line start are written as character references, so a release note never runs in a docs build.
