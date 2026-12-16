// SPDX-License-Identifier: Apache-2.0
// `justshipped image`: list a bundle's images, pick the design one is drawn in, or change its
// words. The sidecar is saved and the image drawn again through the studio's own functions, so
// a change made here is recorded exactly as the studio's **Update image** records it: the
// sidecar's new text is a person's edit, and the piece holding the image goes back to not
// reviewed.
import { join } from "node:path";
import { parseArgs } from "node:util";
import { cardAltText, ExitCode, readInsideBundle } from "@justshipped/core";
import {
  IMAGE_CHOICE_FIELDS,
  type ImageChoice,
  type ImageSidecar,
  imageSidecarText,
  imageWords,
  pickImageDesign,
  type ReleaseBundle,
  readImageSidecar,
  setImageWords,
} from "@justshipped/sdk";
import { HttpError, holdsSecret, renderImagesWith, saveEdits } from "@justshipped/studio-server";
import { openReleaseBundle, validList } from "./change";
import {
  type CommandResult,
  exitCodeOf,
  type GenerateEnv,
  messageOf,
  printable,
  rendererOf,
  shownPath,
} from "./generate";

const OPTIONS = {
  config: { type: "string" },
  bundle: { type: "string" },
  set: { type: "string", multiple: true },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped image list [options]
       justshipped image design <image> <design> [options]
       justshipped image words <image> --set <field>=<text>... [options]

List the images of a bundle, pick the design an image is drawn in, or change
its words, as the studio's image editor does. The choice is saved in the small
file beside the image (its sidecar), kept when the kit is made again, and the
image is drawn anew with no AI. Like any edit, it sets the piece that holds
the image back to not reviewed.

Arguments:
  image              The image's number in "image list" or its path in the
                     bundle, such as social/feature.png
  design             The design's number in "image list" (from 1)

Options:
  --set <field>=<text>
                     A word field and its new text, such as title=Dark mode.
                     Repeat it for more fields. "image list" shows each
                     image's fields
  --bundle <bundle>  A bundle folder or a version (default: the newest bundle)
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help
`;

/** One image a person can change: a listed PNG with a readable sidecar the bundle generated. */
interface EditableImage {
  number: number;
  path: string;
  sidecarPath: string;
  sidecar: ImageSidecar;
}

const sidecarOf = (image: string) => `${image.slice(0, -".png".length)}.json`;

async function editableImages(dir: string, bundle: ReleaseBundle): Promise<EditableImage[]> {
  const found: EditableImage[] = [];
  // The first language's images keep their numbers; each other language's follow, as the
  // studio shows a translated image beside its own language's pieces.
  const listedImages = [
    ...bundle.outputs.images,
    ...Object.values(bundle.translations ?? {}).flatMap(
      (translation) => translation.outputs.images,
    ),
  ];
  const seen = new Set<string>();
  for (const image of listedImages) {
    if (!/\.png$/i.test(image.path)) continue;
    if (seen.has(image.path.toLowerCase())) continue;
    seen.add(image.path.toLowerCase());
    const sidecarPath = sidecarOf(image.path);
    // Only a sidecar the run wrote can be saved as an edit, as in the studio.
    if (!Object.hasOwn(bundle.fileHashes, sidecarPath)) continue;
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(
        await readInsideBundle(dir, sidecarPath),
      );
    } catch {
      continue;
    }
    // Text shaped like a credential is never printed, as the studio never sends it: checked as
    // written and as decoded, since a JSON escape can spell one.
    if (holdsSecret(text) || holdsSecret(image.path)) continue;
    const sidecar = readImageSidecar(text);
    if (sidecar === undefined || holdsSecret(JSON.stringify(sidecar))) continue;
    found.push({ number: found.length + 1, path: image.path, sidecarPath, sidecar });
  }
  return found;
}

function findImage(images: readonly EditableImage[], named: string): EditableImage | undefined {
  if (/^[1-9][0-9]{0,5}$/.test(named)) {
    const byNumber = images[Number(named) - 1];
    if (byNumber !== undefined) return byNumber;
  }
  const folded = named.replace(/^\.\//, "").toLowerCase();
  return images.find((image) => image.path.toLowerCase() === folded);
}

/** The fields a person can type into, in the order the sidecar holds them. */
const wordFields = (sidecar: ImageSidecar) => Object.keys(imageWords(sidecar.fields));

/** Parses `--set field=text` values, or says what is wrong with one. */
function parseSets(sets: readonly string[]): Record<string, string> | string {
  const words: Record<string, string> = {};
  for (const set of sets) {
    const at = set.indexOf("=");
    if (at <= 0) return `--set takes <field>=<text>, such as title=Dark mode.`;
    const field = set.slice(0, at);
    const text = set.slice(at + 1);
    if (/\p{Cc}/u.test(text.replace(/\n/g, ""))) {
      return `The text for ${JSON.stringify(printable(field))} may not hold control characters.`;
    }
    words[field] = text;
  }
  return words;
}

export async function imageCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped image: ${message}\n`,
  });
  const usage = (message: string) =>
    fail(ExitCode.Unexpected, `${message}\nRun "justshipped image --help".`);
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    return usage(messageOf(error));
  }
  const { values, positionals } = parsed;
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };
  const [command, ...rest] = positionals;
  if (command !== "list" && command !== "design" && command !== "words") {
    return usage(
      command === undefined
        ? 'Say what to do: "image list", "image design <image> <design>" or "image words <image> --set <field>=<text>".'
        : `Unknown command ${JSON.stringify(printable(command))}: use "image list", "image design" or "image words".`,
    );
  }
  const sets = values.set ?? [];
  if (command !== "words" && sets.length > 0) return usage('--set goes with "image words".');
  if (command === "list" && rest.length > 0) return usage('"image list" takes no image.');
  if (command === "design" && rest.length !== 2) {
    return usage('Name the image and the design: "image design <image> <design>".');
  }
  if (command === "words") {
    if (rest.length !== 1)
      return usage('Name one image: "image words <image> --set <field>=<text>".');
    if (sets.length === 0) return usage("Give the words to change with --set <field>=<text>.");
  }
  const words = parseSets(sets);
  if (typeof words === "string") return usage(words);

  try {
    const opened = await openReleaseBundle(
      env,
      values,
      "A roundup's images are changed in the studio.",
    );
    if ("error" in opened) return fail(ExitCode.Unexpected, opened.error);
    const { dir } = opened;
    const where = shownPath(env.cwd, dir);
    const images = await editableImages(dir, opened.bundle);
    if (command === "list") return listed(images, where, values.json === true);

    const named = rest[0] ?? "";
    const image = findImage(images, named);
    if (image === undefined) {
      return fail(
        ExitCode.Unexpected,
        images.length === 0
          ? `This bundle has no image with a sidecar to change.`
          : `${JSON.stringify(printable(named))} is not an image of this bundle. Give its number in "image list" or one of: ${validList(images.map((i) => i.path))}.`,
      );
    }
    const { sidecar } = image;
    let choice: ImageChoice;
    if (command === "design") {
      const given = rest[1] ?? "";
      const count = sidecar.variations.length;
      const index = /^[1-9][0-9]{0,3}$/.test(given) ? Number(given) - 1 : -1;
      if (count === 0) {
        return fail(ExitCode.Unexpected, `${printable(image.path)} is offered in one design only.`);
      }
      if (index < 0 || index >= count) {
        return fail(
          ExitCode.Unexpected,
          `${JSON.stringify(printable(given))} is not a design of ${printable(image.path)}. Give a number from 1 to ${count}.`,
        );
      }
      choice = pickImageDesign(sidecar, index);
    } else {
      const fields = wordFields(sidecar);
      for (const field of Object.keys(words)) {
        if (IMAGE_CHOICE_FIELDS.has(field)) {
          return fail(
            ExitCode.Unexpected,
            `${JSON.stringify(field)} is a choice, not words: pick a design with "image design" instead.`,
          );
        }
        if (!fields.includes(field)) {
          return fail(
            ExitCode.Unexpected,
            `${JSON.stringify(printable(field))} is not a word field of ${printable(image.path)}. Its fields are: ${validList(fields)}.`,
          );
        }
      }
      choice = setImageWords(sidecar, words);
    }

    // Alt text written by rules from the words follows the new words, as the studio's editor
    // does; alt text a person wrote, or none (`alt_text: false`), is kept as it is.
    const saved = sidecar.raw.alt;
    if (typeof saved === "string" && saved !== "" && saved === cardAltText(sidecar.fields)) {
      choice = { ...choice, alt: cardAltText(choice.fields) };
    }
    const text = imageSidecarText(sidecar, choice);
    const before = new TextDecoder().decode(await readInsideBundle(dir, image.sidecarPath));
    const changed = text !== before;
    let drawn = false;
    let bundle = opened.bundle;
    if (changed) {
      // The same save the studio's PUT makes: the new text becomes a person's edit.
      bundle = await saveEdits(
        dir,
        bundle,
        { [image.sidecarPath]: text },
        { claims: opened.claims },
      );
    }
    // Drawn even when the sidecar already says this: a run whose drawing failed after the save
    // is retried by running it again.
    const renderer = rendererOf(env);
    if (renderer !== undefined) {
      const signal = new AbortController().signal;
      const written = await renderImagesWith(
        {
          renderer: renderer.plugin,
          config: opened.config,
          ctx: () => ({
            cwd: env.cwd,
            fetch: env.fetch,
            env: env.getEnv,
            signal,
            logger: { debug() {}, info() {}, warn() {}, error() {} },
          }),
        },
        { dir, bundle },
        [image.path],
      );
      drawn = written.length > 0;
    }
    const shownImage = shownPath(env.cwd, join(dir, image.path));
    const design = choice.variation === undefined ? null : choice.variation + 1;
    if (values.json) {
      const json = {
        bundle: where,
        image: image.path,
        design,
        fields: Object.fromEntries(
          Object.entries(imageWords(choice.fields)).map(([key, value]) => [key, printable(value)]),
        ),
        changed,
        drawn,
      };
      return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr: "" };
    }
    if (!changed) {
      return {
        code: ExitCode.Ok,
        stdout: drawn
          ? `${shownImage} already looks like that. Drew the image again from its sidecar.\n`
          : `${shownImage} already looks like that. Nothing changed.\n`,
        stderr: "",
      };
    }
    const what =
      command === "design"
        ? `Picked design ${design} for ${shownImage}`
        : `Changed the words of ${shownImage}`;
    const lines = [
      `${what}.`,
      drawn
        ? "Drew the image again. The piece that holds it is back to not reviewed."
        : 'The image is drawn again by the next "justshipped render". The piece that holds it is back to not reviewed.',
    ];
    return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr: "" };
  } catch (error) {
    if (error instanceof HttpError) return fail(ExitCode.Unexpected, error.message);
    return fail(exitCodeOf(error), messageOf(error));
  }
}

function parse(args: readonly string[]) {
  return parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true });
}

function listed(images: readonly EditableImage[], where: string, json: boolean): CommandResult {
  const rows = images.map(({ number, path, sidecar }) => ({
    number,
    path,
    designs: Math.max(sidecar.variations.length, 1),
    design: sidecar.variation === undefined ? 1 : sidecar.variation + 1,
    fields: Object.fromEntries(
      Object.entries(imageWords(sidecar.fields)).map(([key, value]) => [key, printable(value)]),
    ),
  }));
  if (json) {
    return {
      code: ExitCode.Ok,
      stdout: `${JSON.stringify({ bundle: where, images: rows })}\n`,
      stderr: "",
    };
  }
  const lines = [`${where}: ${rows.length} ${rows.length === 1 ? "image" : "images"}`];
  if (rows.length === 0) lines.push("No image with a sidecar to change in this bundle.");
  const width = String(rows.length).length;
  const pad = " ".repeat(width + 4);
  for (const row of rows) {
    lines.push(
      `  ${String(row.number).padStart(width)}. ${printable(row.path)}  (design ${row.design} of ${row.designs})`,
    );
    for (const [field, value] of Object.entries(row.fields)) {
      lines.push(`${pad}${field}: ${value.replace(/\s+/g, " ").trim()}`);
    }
  }
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr: "" };
}
