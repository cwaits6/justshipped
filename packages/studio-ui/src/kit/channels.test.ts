// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "vitest";
import { channelLimit, channelName, countCharacters } from "./channels.js";

test("characters are counted as a reader sees them", () => {
  expect(countCharacters("")).toBe(0);
  expect(countCharacters("Pebble")).toBe(6);
  // A family emoji joined from four people, a flag, and e with a combining acute accent.
  expect(countCharacters("\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}")).toBe(1);
  expect(countCharacters("\u{1F1F3}\u{1F1F4}")).toBe(1);
  expect(countCharacters("e\u0301")).toBe(1);
  expect(countCharacters("\u{1F44D}\u{1F3FD} done")).toBe(6);
});

test("limits are looked up by channel name in any case", () => {
  expect(channelLimit("X")).toBe(280);
  expect(channelLimit("bluesky")).toBe(300);
  expect(channelLimit("pebble-forum")).toBeUndefined();
});

test("channels are shown by their own names", () => {
  expect(channelName("x")).toBe("X");
  expect(channelName("LinkedIn")).toBe("LinkedIn");
  expect(channelName("pebble-forum")).toBe("Pebble forum");
});

test("Product Hunt is a channel with its own name and limit", () => {
  expect(channelName("producthunt")).toBe("Product Hunt");
  expect(channelLimit("producthunt")).toBe(260);
});
