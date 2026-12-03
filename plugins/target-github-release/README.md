# @justshipped/plugin-target-github-release

Target plugin `github-release`: writes the GitHub Release body from a release bundle and attaches the full bundle as a zip asset.

- It never creates or publishes a release. The release for the tag must already exist; a missing one is an error that says to publish it first.
- Re-runs are idempotent: the body lives between `<!-- justshipped:start -->` and `<!-- justshipped:end -->` markers and is replaced in place, and the zip asset is replaced, never duplicated.
- `mode: merge` (the default) keeps whatever a release tool already wrote and puts the notes after it. `mode: replace` writes only the notes.

| Setting | Default | What |
| --- | --- | --- |
| `repo` | (required) | `owner/name`, for example `example/pebble` |
| `token_env` | `GITHUB_TOKEN` | Name of the env var holding the token |
| `api_url` | `https://api.github.com` | API root; GitHub Enterprise uses `https://<host>/api/v3` |
| `tag` | `v<version>` | The release's tag |
| `attach_zip` | `true` | Attach `<app>-<version>-bundle.zip` |
| `mode` | `merge` | `merge` or `replace` |
| `credits` | `true` | Add the "Thanks to" line |
| `internal_authors` | `[]` | Names never credited |
