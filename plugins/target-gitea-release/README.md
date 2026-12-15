# @justshipped/plugin-target-gitea-release

Target plugin `gitea-release`: writes the Release body on a Gitea or Forgejo instance (Codeberg included) from a release bundle and attaches the full bundle as a zip attachment.

- It never publishes a release and never creates a tag. The release for the tag must already exist, published or as a draft; a missing one is an error that names the command that creates it: ``No release for tag "v1.2.0" in example/pebble. Create it with: tea release create --tag v1.2.0 --draft (or set create_draft_release: true on this target).`` A tag that would need quoting is shown as `<tag>`.
- With `create_draft_release: true` (off by default) a missing release is created as a **draft**, and the body and the zip are written to it. A draft only: the one create request sends the tag's name, a title and `draft: true`, and nothing ever sets `draft` to false, publishes, or writes a tag or a ref. Gitea and Forgejo make a missing tag when a release is published, not while it is a draft; their API reference does not say so in words, so check on your own instance if a stray tag would matter.
- A draft is not answered for by its tag, so when the tag has no release the target looks for the release id an earlier run recorded in `published.json` (`existing.release`), then for a draft with that tag in the release list (the first 3 pages of releases marked draft). A re-run therefore updates the same draft and never makes a second one. The link is labelled `Draft Release` while the release is a draft.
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
| `image_assets` | `false` | Upload the release's social, blog and newsletter images as assets, so targets that take an image only by address can link them. Turned on by `outputs.images.public: release` |
| `mode` | `merge` | `merge` or `replace` |
| `credits` | `true` | Add the "Thanks to" line |
| `internal_authors` | `[]` | Names never credited |
| `create_draft_release` | `false` | Create a draft release when the tag has none. Never a published release, never a tag |
| `existing` | `{}` | `release`: the id of the release an earlier run wrote to. Filled in from `published.json` |
