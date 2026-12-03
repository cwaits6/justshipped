# @justshipped/plugin-target-gitea-release

Target plugin `gitea-release`: writes the Release body on a Gitea or Forgejo instance (Codeberg included) from a release bundle and attaches the full bundle as a zip attachment.

- It never creates or publishes a release. The release for the tag must already exist; a missing one is an error that says to publish it first.
- Re-runs are idempotent: the body lives between `<!-- justshipped:start -->` and `<!-- justshipped:end -->` markers and is replaced in place, and the zip attachment is replaced by name, never duplicated.
- `mode: merge` (the default) keeps whatever a release tool already wrote and puts the notes after it. `mode: replace` writes only the notes.
- The token is sent as `Authorization: token <value>` and only to the configured `host`.

| Setting | Default | What |
| --- | --- | --- |
| `repo` | (required) | `owner/name`, for example `example/pebble` |
| `host` | (required) | The instance's https address, for example `https://git.pebble.example.com`; a subpath is kept |
| `token_env` | `GITEA_TOKEN` | Name of the env var holding a token that can write releases |
| `tag` | `v<version>` | The release's tag |
| `attach_zip` | `true` | Attach `<app>-<version>-bundle.zip` |
| `mode` | `merge` | `merge` or `replace` |
| `credits` | `true` | Add the "Thanks to" line |
| `internal_authors` | `[]` | Names never credited |
