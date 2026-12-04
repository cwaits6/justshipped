// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type TestStudio, testStudio } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>';

describe("brand detection", () => {
  it("answers with what was found, where, and a preview of the logo", async () => {
    studio = await testStudio();
    await mkdir(join(studio.cwd, "brand"));
    await mkdir(join(studio.cwd, "public"));
    await writeFile(join(studio.cwd, "brand", "logo.svg"), SVG);
    await writeFile(
      join(studio.cwd, "public", "manifest.json"),
      JSON.stringify({ theme_color: "#f2b84b" }),
    );
    const configBefore = await readFile(join(studio.cwd, "justshipped.config.yaml"), "utf8").catch(
      () => undefined,
    );

    const response = await studio.app.request("/api/brand/detect");
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      logo: "brand/logo.svg",
      colors: { primary: "#f2b84b" },
      evidence: {
        logo: { file: "brand/logo.svg", note: "A logo file" },
        "colors.primary": { file: "public/manifest.json", note: "theme_color in the web manifest" },
      },
      logoPreview: `data:image/svg+xml;base64,${btoa(SVG)}`,
    });
    // Nothing is saved: the config is as it was.
    expect(
      await readFile(join(studio.cwd, "justshipped.config.yaml"), "utf8").catch(() => undefined),
    ).toBe(configBefore);
  });

  it("leaves out the preview of a logo that holds text shaped like a secret", async () => {
    studio = await testStudio();
    await mkdir(join(studio.cwd, "brand"));
    const token = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4"].join("");
    await writeFile(join(studio.cwd, "brand", "logo.svg"), `<svg><!-- ${token} --></svg>`);
    const response = await studio.app.request("/api/brand/detect");
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ logo: "brand/logo.svg" });
    expect(JSON.parse(text).logoPreview).toBeUndefined();
    expect(text).not.toContain(token);
    expect(text).not.toContain(btoa(token).slice(0, 12));
  });

  it("answers with nothing found in a repository with no brand", async () => {
    studio = await testStudio();
    const response = await studio.app.request("/api/brand/detect");
    expect(await response.json()).toEqual({ colors: {}, fonts: {}, evidence: {}, notes: [] });
  });
});
