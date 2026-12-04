// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { compileTemplate } from "./template";

const META = `export const meta = { id: "card", width: 10, height: 10, fields: [] };`;

describe("compileTemplate", () => {
  it("builds element objects, calling components and flattening fragments", () => {
    const template = compileTemplate(
      `${META}
       const Row = ({ children }) => <span>{children}</span>;
       export default ({ fields }) => <div id="root"><><Row>{fields.a}</Row>{null}{false}</></div>;`,
      "card.jsx",
    );
    const brand = {
      colors: { ink: "#000000", paper: "#ffffff", accent: "#00ff00", primary: "#00ff00" },
      fonts: { heading: "JetBrains Mono", body: "Inter" },
    };
    expect(template.render({ fields: { a: "hi" }, brand, width: 1080, height: 1080 })).toEqual({
      type: "div",
      props: { id: "root", children: { type: "span", props: { children: "hi" } } },
    });
  });

  it("erases type-only imports but refuses real ones", () => {
    const body = "export default () => <div />;";
    expect(() =>
      compileTemplate(`import type { X } from "somewhere";\n${META}\n${body}`, "card.tsx"),
    ).not.toThrow();
    expect(() =>
      compileTemplate(`import fs from "node:fs";\n${META}\n${body}\nfs.readFileSync;`, "card.tsx"),
    ).toThrow(/card\.tsx imports "node:fs": templates cannot import modules/);
    expect(() => compileTemplate(`${META}\nrequire("node:fs");\n${body}`, "card.tsx")).toThrow(
      /cannot import modules/,
    );
  });

  it("hides the process, the network and the global object from a template", () => {
    const template = compileTemplate(
      `${META}
       export default () => [typeof process, typeof fetch, typeof globalThis, typeof Buffer, typeof Bun];`,
      "card.tsx",
    );
    const brand = {
      colors: { ink: "#000000", paper: "#ffffff", accent: "#00ff00", primary: "#00ff00" },
      fonts: { heading: "JetBrains Mono", body: "Inter" },
    };
    expect(template.render({ fields: {}, brand, width: 1080, height: 1080 })).toEqual([
      "undefined",
      "undefined",
      "undefined",
      "undefined",
      "undefined",
    ]);
  });

  it("refuses a dynamic import", async () => {
    const template = compileTemplate(
      `${META}\nexport default () => import("node:fs");`,
      "card.tsx",
    );
    const brand = {
      colors: { ink: "#000000", paper: "#ffffff", accent: "#00ff00", primary: "#00ff00" },
      fonts: { heading: "JetBrains Mono", body: "Inter" },
    };
    await expect(template.render({ fields: {}, brand, width: 1080, height: 1080 })).rejects.toThrow(
      /cannot import modules/,
    );
  });

  it("explains a missing or malformed meta, default export, or syntax error", () => {
    expect(() => compileTemplate("export default () => <div />;", "card.tsx")).toThrow(
      /must export meta/,
    );
    expect(() =>
      compileTemplate(
        `export const meta = { id: "../x", width: 10, height: 10, fields: [] };
         export default () => <div />;`,
        "card.tsx",
      ),
    ).toThrow(/must export meta/);
    expect(() => compileTemplate(META, "card.tsx")).toThrow(/must export a default function/);
    expect(() => compileTemplate("export default () => <div", "card.tsx")).toThrow(
      /does not parse/,
    );
  });
});
