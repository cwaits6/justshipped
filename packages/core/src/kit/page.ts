// SPDX-License-Identifier: Apache-2.0
// The launch kit's page: one release's pieces as they will go out, with their images, the
// readiness findings and the launch checklist, in the changelog site's page shell. Every text
// from the bundle is escaped here or rendered by the site's Markdown renderer with only plain
// https links; nothing loads from another host. There is no form and no button that sends
// anything: the copy buttons are added by the page's own script, and without it the page reads
// the same.
import type { ChecklistSection } from "@justshipped/sdk";
import type { ChecklistItem } from "../generate/checklist";
import { checklistSectionTitle } from "../generate/checklist";
import type { Finding } from "../readiness/readiness";
import { escapeHtml } from "../site/html";
import { longDate, type PageContext, pageShell } from "../site/pages";

/** Where the page's stylesheet and copy script land in the kit. */
export const KIT_CSS_PATH = "assets/kit.css";
export const KIT_SCRIPT_PATH = "assets/kit.js";

/** One file of a piece, ready to show. */
export interface KitFile {
  /** Its bundle-relative path, shown as text. */
  path: string;
  /** The file as written: what the copy button copies. */
  text: string;
  /** The text rendered from Markdown, or `undefined` to show it as written. */
  html: string | undefined;
}

/** One image or clip of a piece, copied into the kit. */
export interface KitImage {
  /** Its bundle-relative path, shown as text. */
  path: string;
  /** Kit-relative path of the copy, or `undefined` when it is not in the bundle. */
  href: string | undefined;
  /** Alt text from its sidecar, else none. */
  alt: string | undefined;
  /** A picture is shown; a clip is only offered to download. */
  picture: boolean;
}

export interface KitPiece {
  id: string;
  label: string;
  /** Under `internal/`: for the team only. */
  internal: boolean;
  files: KitFile[];
  images: KitImage[];
}

export interface KitPageInput {
  ctx: PageContext;
  version: string;
  /** `YYYY-MM-DD`. */
  date: string;
  prerelease: boolean;
  pieces: readonly KitPiece[];
  /** Images of the release no piece shows (screenshots). */
  otherImages: readonly KitImage[];
  findings: readonly Pick<Finding, "id" | "severity" | "message" | "where">[];
  checklist: readonly ChecklistItem[];
  /** Checklist items past its cap. */
  checklistMore: number;
  sections: readonly ChecklistSection[];
  /** Load the page's copy script. */
  script: boolean;
  /** Pieces left off the page because they hold text shaped like a secret, by label. */
  dropped: readonly string[];
}

/** `../` repeated to climb from a page `depth` folders below the kit's root. */
function up(depth: number): string {
  return "../".repeat(depth);
}

/** A kit-relative path as an `href` from a page `root` away, each segment encoded. */
function hrefOf(root: string, path: string): string {
  return `${root}${path.split("/").map(encodeURIComponent).join("/")}`;
}

function fileBlock(file: KitFile, anchor: string, showPath: boolean): string {
  const path = showPath ? `<h3 class="file"><code>${escapeHtml(file.path)}</code></h3>\n` : "";
  const copy = `<div class="copy" data-copy="${anchor}" data-copy-label="Copy text"></div>`;
  const raw = `<pre class="raw" id="${anchor}">${escapeHtml(file.text)}</pre>`;
  if (file.html === undefined) return `${path}${copy}\n${raw}`;
  return `${path}<div class="notes">\n${file.html}</div>
${copy}
<details class="source"><summary>Text as written (Markdown)</summary>
${raw}
</details>`;
}

function imageBlock(image: KitImage, root: string): string {
  if (image.href === undefined) {
    return `<li class="image missing"><code>${escapeHtml(image.path)}</code>: not in the bundle. Run <code>justshipped render</code> to draw it.</li>`;
  }
  const href = escapeHtml(hrefOf(root, image.href));
  const alt = image.alt === undefined ? "" : escapeHtml(image.alt);
  const shown = image.picture
    ? `<img src="${href}" alt="${alt}" loading="lazy">\n`
    : `<span class="clip">Video</span>\n`;
  const altLine =
    image.alt === undefined || image.alt === ""
      ? ""
      : `\n<p class="alt"><span>Alt text:</span> ${escapeHtml(image.alt)}</p>`;
  return `<li class="image"><figure>
${shown}<figcaption><code>${escapeHtml(image.path)}</code> <a href="${href}" download>Download</a></figcaption>${altLine}
</figure></li>`;
}

function imageList(images: readonly KitImage[], root: string): string {
  if (images.length === 0) return "";
  return `<ul class="images">\n${images.map((image) => imageBlock(image, root)).join("\n")}\n</ul>`;
}

function pieceSection(piece: KitPiece, index: number, root: string): string {
  const internal = piece.internal
    ? `\n<p class="internal">Internal: for the team only. It never goes to a public place.</p>`
    : "";
  const files = piece.files
    .map((file, at) => fileBlock(file, `text-${index}-${at + 1}`, piece.files.length > 1))
    .join("\n");
  return `<section class="piece" id="piece-${index}">
<h2>${escapeHtml(piece.label)}</h2>${internal}
${files}
${imageList(piece.images, root)}
</section>`;
}

function findingsSection(findings: KitPageInput["findings"]): string {
  const list =
    findings.length === 0
      ? `<p>Nothing missing.</p>`
      : `<ul class="findings">\n${findings
          .map(
            (finding) =>
              `<li class="${finding.severity === "error" ? "error" : "warning"}"><strong>${finding.severity === "error" ? "Error" : "Warning"}</strong> <code>${escapeHtml(finding.id)}</code>: ${escapeHtml(finding.message)}<span class="where">Fix: ${escapeHtml(finding.where)}</span></li>`,
          )
          .join("\n")}\n</ul>`;
  return `<section id="ready">
<h2>Is it ready?</h2>
${list}
</section>`;
}

function checklistItem(item: ChecklistItem): string {
  const label =
    item.url === undefined
      ? escapeHtml(item.label)
      : `<a href="${escapeHtml(item.url)}" rel="noopener noreferrer">${escapeHtml(item.label)}</a>`;
  const file = item.file === undefined ? "" : ` <code>${escapeHtml(item.file)}</code>`;
  const note = item.note === undefined ? "" : `<span class="where">${escapeHtml(item.note)}</span>`;
  return `<li>${label}${file}${note}</li>`;
}

function checklistSection(input: KitPageInput): string {
  const groups = input.sections
    .map((section) => {
      const items = input.checklist.filter((item) => item.section === section);
      if (items.length === 0) return "";
      return `<h3>${escapeHtml(checklistSectionTitle(section))}</h3>\n<ul class="checklist">\n${items.map(checklistItem).join("\n")}\n</ul>`;
    })
    .filter((group) => group !== "");
  const more =
    input.checklistMore > 0
      ? `\n<p>And ${input.checklistMore} more not listed: see <code>justshipped publish --plan</code>.</p>`
      : "";
  const body = groups.length === 0 ? `<p>Nothing on the list.</p>` : groups.join("\n");
  return `<section id="checklist">
<h2>Launch checklist</h2>
<p>What still needs a person. It only lists: nothing here posts.</p>
${body}${more}
</section>`;
}

/** One language's page of the kit. */
export function kitPage(input: KitPageInput): string {
  const { ctx } = input;
  const depth = ctx.lang.prefix === "" ? 0 : 1;
  const root = up(depth);
  const title = `${ctx.app} ${input.version}: launch kit`;
  const badge = input.prerelease ? ` <span class="badge">Pre-release</span>` : "";
  const contents = [
    ...input.pieces.map(
      (piece, index) => `<li><a href="#piece-${index + 1}">${escapeHtml(piece.label)}</a></li>`,
    ),
    ...(input.otherImages.length > 0 ? [`<li><a href="#images">Other images</a></li>`] : []),
    `<li><a href="#ready">Is it ready?</a></li>`,
    `<li><a href="#checklist">Launch checklist</a></li>`,
  ].join("\n");
  const dropped =
    input.dropped.length === 0
      ? ""
      : `\n<p class="dropped">Left off this page because they hold text shaped like a secret: ${input.dropped.map(escapeHtml).join(", ")}. Look at them in the bundle and take the secret out.</p>`;
  const pieces =
    input.pieces.length === 0
      ? `<p>No piece to show.</p>`
      : input.pieces.map((piece, index) => pieceSection(piece, index + 1, root)).join("\n");
  const others =
    input.otherImages.length === 0
      ? ""
      : `\n<section id="images">\n<h2>Other images</h2>\n${imageList(input.otherImages, root)}\n</section>`;
  const main = `<p class="kit-note"><strong>Drafts for review.</strong> Not public until the release ships: do not share this page outside the team. Read-only: approve and edit in the studio, the CLI or the release pull request.</p>
<h1>${escapeHtml(title)}</h1>
<p class="meta"><time datetime="${escapeHtml(input.date)}">${escapeHtml(longDate(input.date, ctx.lang.tag))}</time>${badge}</p>${dropped}
<nav class="contents" aria-label="Contents"><ul>
${contents}
</ul></nav>
${pieces}${others}
${findingsSection(input.findings)}
${checklistSection(input)}`;
  return pageShell(ctx, {
    title,
    root,
    home: "",
    languageLinks: ctx.languages.map((lang) => ({
      tag: lang.tag,
      href: `${root}${lang.prefix}index.html`,
      current: lang.tag === ctx.lang.tag,
    })),
    main,
    own: {
      stylesheet: KIT_CSS_PATH,
      script: input.script ? KIT_SCRIPT_PATH : undefined,
      footer: `<span>Built by <code>justshipped kit</code> from the release bundle of ${escapeHtml(input.version)}. Read-only.</span>`,
    },
  });
}

/** The kit's rules, after the site's stylesheet. */
export const KIT_CSS = `.kit-note { margin: 1rem 0 0; padding: 0.6rem 0.8rem; border-left: 4px solid var(--accent); background: color-mix(in srgb, var(--text) 6%, transparent); font-size: 0.95rem; }
.contents ul { columns: 2; padding-left: 1.2rem; font-size: 0.95rem; }
.piece { margin: 2.5rem 0 0; padding-top: 0.5rem; border-top: 1px solid color-mix(in srgb, var(--text) 15%, transparent); }
.piece .file { font-size: 1rem; margin: 1.25rem 0 0.25rem; }
.internal { display: inline-block; margin: 0 0 0.5rem; padding: 0 0.5rem; border: 1px solid var(--accent); border-radius: 0.4rem; font-size: 0.9rem; }
.raw { white-space: pre-wrap; overflow-wrap: anywhere; padding: 0.75rem; border-radius: 0.5rem; background: color-mix(in srgb, var(--text) 8%, transparent); font-size: 0.92rem; }
.source summary { cursor: pointer; font-size: 0.95rem; }
.copy { display: flex; align-items: center; gap: 0.6rem; margin: 0.5rem 0 0; }
.copy-button { font: inherit; font-size: 0.9rem; color: inherit; background: var(--background); padding: 0.25rem 0.6rem; border: 1px solid color-mix(in srgb, var(--text) 35%, transparent); border-radius: 0.4rem; cursor: pointer; }
.copy-button:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.copy-status { font-size: 0.9rem; opacity: 0.8; }
.images { list-style: none; padding: 0; display: grid; gap: 1rem; }
.images figure { margin: 0; }
.images img { display: block; max-width: 100%; height: auto; border-radius: 0.5rem; border: 1px solid color-mix(in srgb, var(--text) 15%, transparent); }
.images figcaption { margin-top: 0.3rem; font-size: 0.9rem; display: flex; gap: 0.75rem; flex-wrap: wrap; }
.alt { margin: 0.2rem 0 0; font-size: 0.9rem; }
.alt span { opacity: 0.75; }
.findings, .checklist { padding-left: 1.2rem; }
.findings li, .checklist li { margin: 0.5rem 0; }
.findings .error strong { color: var(--accent); }
.where { display: block; font-size: 0.92rem; opacity: 0.8; }
.dropped { padding: 0.5rem 0.75rem; border: 1px solid var(--accent); border-radius: 0.4rem; }
`;
