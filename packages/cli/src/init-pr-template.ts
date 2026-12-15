// SPDX-License-Identifier: Apache-2.0
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { hasNoteSection } from "@justshipped/core";
import type { Config } from "@justshipped/sdk";

type Settings = Config["rules"]["author_note"];
/** The forge whose template location is used. `.gitea` and `.forgejo` folders name their own. */
type Forge = "github" | "gitlab" | "gitea" | "forgejo";

export type PrTemplatePlan =
  /** A new template: created exclusively, so one that appears meanwhile is kept. */
  | { kind: "write"; file: { path: string; text: string }; after: string[] }
  /** The section, added at the end of the existing template: `text` is only what is added. */
  | { kind: "append"; file: { path: string; text: string; was: string }; after: string[] }
  /** Nothing to write: what to tell the person instead. */
  | { kind: "say"; stdout: string }
  | { kind: "refuse"; message: string };

export interface PrTemplateInput {
  cwd: string;
  host: "github" | "gitlab" | undefined;
  settings: Settings;
  /** Add the section to a template that is already there. */
  force: boolean;
}

const TEMPLATE_NAME = "pull_request_template.md";
const GITLAB_DIR = ".gitlab/merge_request_templates";
/** One template as plain text: Markdown, `.txt`, or no extension at all. */
const TEXT_TEMPLATE = /^pull_request_template(?:\.md|\.txt)?$/;
/** A form in YAML, which Gitea and Forgejo read and which has no text to add a section to. */
const FORM_TEMPLATE = /^pull_request_template\.ya?ml$/;

/** Where a new template goes for each forge. */
const NEW_FILE: Readonly<Record<Forge, string>> = {
  github: `.github/${TEMPLATE_NAME}`,
  gitlab: `${GITLAB_DIR}/Default.md`,
  gitea: `.gitea/${TEMPLATE_NAME}`,
  forgejo: `.forgejo/${TEMPLATE_NAME}`,
};

/** The folders each forge reads a single template from, its own first. `""` is the root. */
const TEMPLATE_DIRS: Readonly<Record<Exclude<Forge, "gitlab">, readonly string[]>> = {
  github: [".github", "", "docs"],
  gitea: [".gitea", ".forgejo", ".github", "", "docs"],
  forgejo: [".forgejo", ".gitea", ".github", "", "docs"],
};

async function entries(cwd: string, dir: string): Promise<string[]> {
  try {
    return (await readdir(dir === "" ? cwd : join(cwd, dir))).sort();
  } catch {
    return [];
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The template that is already there, by the name it has on disk (forges match it without
 * regard to case), `many` for a folder of several templates, which has no one file to add to,
 * or `form` for a YAML form.
 */
async function existingTemplate(
  cwd: string,
  forge: Forge,
): Promise<{ path: string } | { many: string } | { form: string } | undefined> {
  const at = (dir: string, name: string) => (dir === "" ? name : `${dir}/${name}`);
  if (forge === "gitlab") {
    const found = (await entries(cwd, GITLAB_DIR)).filter((name) => /\.md$/i.test(name));
    const main = found.find((name) => name.toLowerCase() === "default.md");
    if (main !== undefined) return { path: at(GITLAB_DIR, main) };
    return found.length > 0 ? { many: GITLAB_DIR } : undefined;
  }
  for (const dir of TEMPLATE_DIRS[forge]) {
    for (const name of await entries(cwd, dir)) {
      const lower = name.toLowerCase();
      if (forge !== "github" && FORM_TEMPLATE.test(lower)) return { form: at(dir, name) };
      if (!TEXT_TEMPLATE.test(lower)) continue;
      if (lower === "pull_request_template" && (await isDirectory(join(cwd, dir, name)))) {
        return { many: at(dir, name) };
      }
      return { path: at(dir, name) };
    }
  }
  return undefined;
}

/** The name the section gets: the first configured heading. */
function sectionHeading(settings: Settings): string {
  return (settings.headings[0] ?? "Release note").replace(/\s+/g, " ").trim();
}

/** A skip word that can sit in an HTML comment as written. */
const PLAIN_WORD = /^[\p{L}\p{N}][\p{L}\p{N} /._-]*$/u;

/**
 * The section: the first configured heading, and a hint in an HTML comment, which the reader of
 * a pull request never sees and Just Shipped never reads as part of the note.
 */
export function prTemplateSection(settings: Settings): string {
  const heading = sectionHeading(settings);
  const word = settings.skip_words.find((candidate) => PLAIN_WORD.test(candidate));
  const hint = [
    "<!-- What changed for the people who use the app? One or two plain sentences.",
    "Just Shipped starts the release notes from them.",
    ...(word === undefined
      ? []
      : [
          `Write "${word}" when nothing changed for them: the change stays out of the public notes.`,
        ]),
  ];
  return `## ${heading}\n\n${hint.join("\n")} -->\n`;
}

async function forgeOf(cwd: string, host: PrTemplateInput["host"]): Promise<Forge | undefined> {
  if (host === "gitlab") return "gitlab";
  // A Gitea or Forgejo repository is told by its own folder: its origin can be any host.
  if (await isDirectory(join(cwd, ".forgejo"))) return "forgejo";
  if (await isDirectory(join(cwd, ".gitea"))) return "gitea";
  return host;
}

/** What `init --pr-template` does here. It reads; the caller writes, by init's own rules. */
export async function planPrTemplate(input: PrTemplateInput): Promise<PrTemplatePlan> {
  const { cwd, settings } = input;
  if (!settings.enabled) {
    return {
      kind: "say",
      stdout:
        "Nothing written: rules.author_note.enabled is false, so no release note section is read. Set it to true first.\n",
    };
  }
  const section = prTemplateSection(settings);
  const indented = section.trimEnd().split("\n");
  const forge = await forgeOf(cwd, input.host);
  if (forge === undefined) {
    return {
      kind: "say",
      stdout: [
        "No template written: the host is not known. Add this section to your pull request template",
        `(GitHub: ${NEW_FILE.github}, GitLab: ${NEW_FILE.gitlab}, Gitea: ${NEW_FILE.gitea}, Forgejo: ${NEW_FILE.forgejo}):`,
        "",
        ...indented,
        "",
      ].join("\n"),
    };
  }
  const after = [
    "Authors write what changed for users under that heading; Just Shipped starts each item from it.",
    "The heading names and the skip words are settings: rules.author_note in docs/config.md.",
  ];
  const existing = await existingTemplate(cwd, forge);
  if (existing === undefined) {
    return { kind: "write", file: { path: NEW_FILE[forge], text: section }, after };
  }
  if ("many" in existing) {
    return {
      kind: "say",
      stdout: [
        `No template written: ${existing.many} holds several templates. Add this section to each one that should have it:`,
        "",
        ...indented,
        "",
      ].join("\n"),
    };
  }
  if ("form" in existing) {
    return {
      kind: "say",
      stdout: `No template written: ${existing.form} is a form in YAML, which init does not edit. Add a text field labelled ${JSON.stringify(sectionHeading(settings))} to it.\n`,
    };
  }
  const { path } = existing;
  let text: string;
  try {
    // Never through a link: the file read is the file that would be written.
    if ((await lstat(join(cwd, path))).isSymbolicLink()) {
      return {
        kind: "refuse",
        message: `nothing written, because this path is a symbolic link, which init never writes through:\n  ${path}`,
      };
    }
    text = await readFile(join(cwd, path), "utf8");
  } catch {
    return {
      kind: "refuse",
      message: `nothing written, because this file could not be read:\n  ${path}`,
    };
  }
  if (hasNoteSection(text, settings.headings)) {
    return {
      kind: "say",
      stdout: `Nothing written: ${path} already has the release note section.\n`,
    };
  }
  if (!input.force) {
    return {
      kind: "say",
      stdout: [
        `${path} is already there and was left as it is. Add this section to it, or pass --force to add it at the end of the file:`,
        "",
        ...indented,
        "",
      ].join("\n"),
    };
  }
  // One empty line before the section, whatever the file ends in.
  const gap = text === "" || text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  return {
    kind: "append",
    file: { path, text: `${gap}${section}`, was: text },
    after: [
      `The section was added at the end of ${path}; nothing else in it was changed.`,
      ...after,
    ],
  };
}
