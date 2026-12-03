# @justshipped/plugin-target-zip

Target plugin `zip`: writes the whole release bundle as `<app>-<version>-bundle.zip`.

| Setting | Default | What |
| --- | --- | --- |
| `path` | (required) | Folder the zip is written to. Relative paths start at the working directory; absolute paths are allowed. |

- The zip is byte-identical for identical bundle contents, and a re-run replaces the file.
- The app and version are reduced to plain file-name characters, so `api/v2.0.0` becomes `api-v2.0.0`.
- A `path` inside the bundle is refused, and so is a symlink at the zip's name that leads into the bundle.
