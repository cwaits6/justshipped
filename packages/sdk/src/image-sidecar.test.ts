// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  imageSidecarText,
  imageWords,
  pickImageDesign,
  readImageSidecar,
  setImageWords,
} from "./image-sidecar.js";

const SIDECAR = JSON.stringify({
  template: "feature-card",
  fields: { title: "Weekly summary", summary: "", variant: "panel", emphasis: "quiet" },
  width: 1200,
  height: 675,
  alt: "A card naming the weekly summary.",
  variation: 0,
  variations: [
    { template: "feature-card", fields: { title: "Weekly summary", variant: "panel" } },
    {
      template: "release-summary",
      fields: { title: "Pebble 1.1", item1: "Weekly summary", variant: "list" },
    },
  ],
  backdrop: "images/backdrops/card.png",
});

const read = () => {
  const sidecar = readImageSidecar(SIDECAR);
  if (sidecar === undefined) throw new Error("not read");
  return sidecar;
};

describe("image sidecars", () => {
  it("reads the design in use and the designs offered", () => {
    expect(read()).toMatchObject({ template: "feature-card", variation: 0 });
    expect(read().variations).toHaveLength(2);
    expect(readImageSidecar("not json")).toBeUndefined();
    expect(readImageSidecar(JSON.stringify({ template: "x" }))).toBeUndefined();
    expect(imageWords(read().fields)).toEqual({ title: "Weekly summary", summary: "" });
  });

  it("offers no designs when one entry is not as expected, so no index shifts", () => {
    const design = { template: "feature-card", fields: { title: "A" } };
    const other = { template: "release-summary", fields: { title: "B" } };
    const text = (variations: unknown[]) =>
      JSON.stringify({
        template: "feature-card",
        fields: { title: "A" },
        variation: 1,
        variations,
      });
    expect(readImageSidecar(text([null, design, other]))).toMatchObject({
      variations: [],
      variation: undefined,
    });
    expect(readImageSidecar(text([design, design, other]))).toMatchObject({ variation: 1 });
  });

  it("sets the alt text only when a save names one, else keeps what the file held", () => {
    const sidecar = read();
    const kept = JSON.parse(imageSidecarText(sidecar, setImageWords(sidecar, {})));
    expect(kept.alt).toBe("A card naming the weekly summary.");
    const choice = { ...setImageWords(sidecar, {}), alt: "Pebble 1.1: Weekly summary." };
    expect(JSON.parse(imageSidecarText(sidecar, choice)).alt).toBe("Pebble 1.1: Weekly summary.");
    const none = readImageSidecar(JSON.stringify({ template: "feature-card", fields: {} }));
    if (none === undefined) throw new Error("not read");
    expect("alt" in JSON.parse(imageSidecarText(none, setImageWords(none, {})))).toBe(false);
  });

  it("picks a design with its own fields, and keeps every other key and the picture", () => {
    const text = imageSidecarText(read(), pickImageDesign(read(), 1));
    const saved = JSON.parse(text);
    expect(saved).toMatchObject({
      template: "release-summary",
      fields: { title: "Pebble 1.1", item1: "Weekly summary", variant: "list" },
      variation: 1,
      width: 1200,
      alt: "A card naming the weekly summary.",
      backdrop: "images/backdrops/card.png",
    });
    expect(text.endsWith("}\n")).toBe(true);
    expect(pickImageDesign(read(), 0)).toEqual({
      template: "feature-card",
      fields: read().fields,
      variation: 0,
    });
    expect(() => pickImageDesign(read(), 5)).toThrow(RangeError);
  });

  it("sets words but never a choice", () => {
    const choice = setImageWords(read(), { title: "Streaks", variant: "poster" });
    expect(choice.fields).toEqual({
      title: "Streaks",
      summary: "",
      variant: "panel",
      emphasis: "quiet",
    });
  });

  it("takes the picture away on null and puts a new one on a path", () => {
    const base = { template: "feature-card", fields: {} };
    expect(
      JSON.parse(imageSidecarText(read(), { ...base, backdrop: null })).backdrop,
    ).toBeUndefined();
    expect(
      JSON.parse(imageSidecarText(read(), { ...base, backdrop: "images/b.png" })).backdrop,
    ).toBe("images/b.png");
  });
});
