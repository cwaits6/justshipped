// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { assertNoRemoteImages } from "./render";

const DATA = "data:image/png;base64,AA";
const REMOTE = "https://pebble.example.com/shot.png";

const styled = (backgroundImage: string) => ({
  type: "div",
  props: { children: [{ type: "div", props: { style: { backgroundImage } } }] },
});

describe("assertNoRemoteImages", () => {
  it("accepts data URLs in a style url(), bare, quoted or padded", () => {
    for (const value of [
      `url(${DATA})`,
      `url("${DATA}")`,
      `url('${DATA}')`,
      `url( ${DATA} )`,
      `url( "${DATA}" )`,
      `URL("${DATA}")`,
      "linear-gradient(red, blue)",
    ]) {
      expect(() => assertNoRemoteImages(styled(value)), value).not.toThrow();
    }
  });

  it("refuses a style url() that would be fetched", () => {
    for (const value of [
      `url(${REMOTE})`,
      `url("${REMOTE}")`,
      `url('${REMOTE}')`,
      `url( ${REMOTE} )`,
      "url(/shot.png)",
      `url("${DATA}"), url("${REMOTE}")`,
    ]) {
      expect(() => assertNoRemoteImages(styled(value)), value).toThrow(/style url\(\) is not one/);
    }
  });

  it("refuses an <img> whose src is not a data URL", () => {
    expect(() => assertNoRemoteImages({ type: "img", props: { src: DATA } })).not.toThrow();
    expect(() => assertNoRemoteImages({ type: "img", props: { src: REMOTE } })).toThrow(
      /<img> src is not one/,
    );
    expect(() => assertNoRemoteImages({ type: "img", props: {} })).toThrow(/<img> src/);
  });
});
