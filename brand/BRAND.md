# Just Shipped brand

This file is the source of truth for the Just Shipped look. If code, docs or generated images disagree with it, change them to match this file.

## The mark

The logo is the name written as a terminal prompt: `> justshipped_`. The `>` and the trailing `_` (a cursor) are in the accent color, and the name is in the text color. It says the tool lives in the terminal and in CI.

- The name in the logo is always lowercase and one word: `justshipped`.
- In sentences, write the name as **Just Shipped**. Write `justshipped` only for the command, package or repo name, in code formatting.
- The logo letters are outlined paths, so the SVGs look the same without the font installed.

## Files

| File | Use |
|---|---|
| `logo.svg` | Main logo, on its own dark rounded tile. Use it when you are unsure which one fits. |
| `logo-animated.gif` | `logo.svg` with the cursor blinking, 1236 × 294 (2x). For the README header. |
| `logo-on-dark.svg` | No tile, for dark backgrounds. |
| `logo-on-light.svg` | No tile, for light backgrounds. Uses the darker accent. |
| `logo-mono.svg` | One color (`#101214`) for print, stamps or one-color places. |
| `logo-mono-white.svg` | All white, for photos or strong color backgrounds. |
| `logo-icon.svg` | Square `>_` icon for favicons, app icons, GitHub and social avatars. 512 × 512. |

Keep clear space around the logo at least the height of one letter. Do not stretch, rotate, outline, add shadows, or change the colors beyond the files above.

## Colors

The palette is called **Terminal**: near-black, off-white and mint. This is the chosen palette, not a placeholder.

| Name | Hex | Use |
|---|---|---|
| Ink | `#101214` | Dark backgrounds, text on light backgrounds |
| Paper | `#f5f6f7` | Light backgrounds, text on dark backgrounds |
| Mint | `#3ee08f` | Accent on dark backgrounds: the prompt, the cursor, links, highlights |
| Deep mint | `#0a7f4a` | Accent on light backgrounds. Mint is too light to read on white. |

Contrast: Paper on Ink 17.3:1, Mint on Ink 11.0:1, Deep mint on white 5.1:1. Never put Mint text on a white or Paper background (1.7:1).

Dark is the default look: Ink background, Paper text, Mint accent. Use the light version where a light page is expected, such as docs. The studio is the exception: it opens light (a warm off-white canvas with an Ink rail carrying the mark) so a person's own branded content leads, and keeps a dark theme on the same tokens.

Use the accent sparingly: one or two things per screen or image. Success states can use Mint. Errors and warnings use the usual red and amber, not a brand color.

## Type

- **JetBrains Mono**, Bold (700), for the logo and for headings, commands and code. Regular (400) for code blocks.
- **Inter** for body text and the web app's interface.
- **Onest** for the studio's interface (the local web app), replacing Inter there. Inter stays for the docs and the default image templates.
- All three are free under the SIL Open Font License, and all are on Google Fonts. Fallbacks: `ui-monospace, SFMono-Regular, Menlo, monospace` and `system-ui, sans-serif`.

## Voice

Short and plain. Say what the tool does, with no hype. Example lines:

- Release notes nobody has to write.
- Dev notes in. Changelog and social posts out.
- From git tag to announcement in one command.
- Open source. Bring your own AI key. Any git host.

## Where the brand shows up

- README header: `logo-animated.gif`, centered at a width of 460. It is the dark-tile logo with a blinking Mint cursor (1236 × 294, drawn at 2x), and its own tile makes it work on GitHub's light and dark themes.
- Terminal output: color the leading `>` and success checks Mint, and leave everything else in the terminal's default colors. Respect `NO_COLOR`.
- The web app: Ink and Paper surfaces, Mint for the main action and focus rings, Deep mint in light mode.
- A small `made with justshipped` credit in generated images is optional and off by default. These are the user's posts, so their brand comes first. The Just Shipped brand is for the tool itself, not for what it makes.
