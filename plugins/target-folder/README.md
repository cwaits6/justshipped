# @justshipped/plugin-target-folder

Target plugin `folder`: copies the release bundle into a folder.

| Setting | Default | What |
| --- | --- | --- |
| `path` | (required) | Destination folder. Relative paths start at the working directory; absolute paths are allowed. |

- A path that resolves to the bundle or inside it is refused, symlinks included.
- So is any copy that would land on a file in the bundle, through a folder above the bundle or a symlink already in the destination. Nothing is copied.
- Files already in the destination are overwritten by the bundle's; files the bundle does not have are left alone.
- A bundle holding a symlink is refused and nothing is copied.
