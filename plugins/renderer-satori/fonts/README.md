# Vendored fonts

Static TTF files from the official releases, unmodified. Both families are under the SIL Open Font License 1.1.

| Files | Release | License |
| --- | --- | --- |
| `Inter-Regular.ttf`, `Inter-Bold.ttf` | Inter 4.1, `extras/ttf/` in <https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip> | `OFL-Inter.txt` |
| `JetBrainsMono-Regular.ttf`, `JetBrainsMono-Bold.ttf` | JetBrains Mono 2.304, `fonts/ttf/` in <https://github.com/JetBrains/JetBrainsMono/releases/download/v2.304/JetBrainsMono-2.304.zip> | `OFL-JetBrainsMono.txt` |

After changing a font, run `bun run gen:assets` in this package to rebuild `src/assets.generated.ts`.
