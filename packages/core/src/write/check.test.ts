// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  type CheckRules,
  checkText,
  FIXED_NAME_MESSAGE,
  formatViolations,
  isCheckableRename,
  replacedNamesIn,
  type Violation,
} from "./check";

function rules(fields: Partial<CheckRules> = {}): CheckRules {
  return { bannedWords: [], glossary: {}, ...fields };
}

function matches(violations: Violation[], kind: Violation["kind"]): Array<string | undefined> {
  return violations.filter((v) => v.kind === kind).map((v) => v.match);
}

describe("banned words", () => {
  it.each([
    ["trailing punctuation", "Seamless, as always.", ["seamless"], ["Seamless"]],
    ["upper case in text", "A SEAMLESS start.", ["seamless"], ["SEAMLESS"]],
    ["upper case in the rule", "A seamless start.", ["Seamless"], ["seamless"]],
    ["hyphenated compound", "A seamless-looking start.", ["seamless"], ["seamless"]],
    ["longer word is not a match", "It syncs seamlessly.", ["seamless"], []],
    ["prefixed word is not a match", "An unseamless start.", ["seamless"], []],
    ["underscore joins a word", "A seamless_start here.", ["seamless"], []],
    ["longer word listed too", "It syncs seamlessly.", ["seamless", "seamlessly"], ["seamlessly"]],
    ["multi-word phrase", "A game\nchanger for habits.", ["game changer"], ["game\nchanger"]],
    ["reported once per distinct word", "Seamless and seamless.", ["seamless"], ["Seamless"]],
    ["accented upper case", "Un dÉJÀ vu.", ["déjà"], ["dÉJÀ"]],
    ["dotless i is another letter", "A brıef start.", ["brief"], []],
    ["regex characters in the rule", "It costs $5 (a+b) today.", ["(a+b)"], ["(a+b)"]],
    ["after an emoji", "🎉seamless start.", ["seamless"], ["seamless"]],
    [
      "text order, not rule order",
      "Robust and seamless.",
      ["seamless", "robust"],
      ["Robust", "seamless"],
    ],
    ["accented neighbours are word characters", "Un seamlessé test.", ["seamless"], []],
    ["blank rule is ignored", "Track a habit.", ["", "  "], []],
    [
      "regex characters in a rule are literal",
      "Costs $5 (really).",
      ["$5", "(really)"],
      ["$5", "(really)"],
    ],
    [
      "inside a link target is not reported",
      "See [the guide](https://pebble.example.com/seamless).",
      ["seamless"],
      [],
    ],
    [
      "link text is reported",
      "See [the seamless guide](https://pebble.example.com/guide).",
      ["seamless"],
      ["seamless"],
    ],
    ["decomposed accents in text", "Un de\u0301ja\u0300 vu.", ["déjà"], ["déjà"]],
    ["decomposed accents in the rule", "Un déjà vu.", ["de\u0301ja\u0300"], ["déjà"]],
    ["punctuation edge needs no word break", "Costs US$5 now.", ["$5"], ["$5"]],
    [
      "phrase never spans a URL",
      "A game https://pebble.example.com changer.",
      ["game changer"],
      [],
    ],
    [
      "phrase never spans a link target",
      "A [game](https://pebble.example.com/x) changer.",
      ["game changer"],
      [],
    ],
  ])("%s", (_name, text, bannedWords, expected) => {
    const violations = checkText(text, rules({ bannedWords }));
    expect(matches(violations, "banned")).toEqual(expected);
  });

  it("writes a sentence the model can act on", () => {
    expect(checkText("Seamless, as always.", rules({ bannedWords: ["seamless"] }))).toEqual([
      { kind: "banned", message: 'Remove the word "Seamless".', match: "Seamless" },
    ]);
    expect(
      checkText("A game\nchanger.", rules({ bannedWords: ["game changer"] }))[0]?.message,
    ).toBe('Remove the phrase "game changer".');
  });
});

describe("glossary", () => {
  const glossary = { habit: ["routine", "daily routine"], "habit streak": ["streak", "chain"] };

  it.each([
    ["alternative with punctuation", "Build a Routine.", glossary, ["Routine"]],
    ["upper case in text", "Build a ROUTINE today.", glossary, ["ROUTINE"]],
    ["upper case in the rule", "Build a routine.", { habit: ["Routine"] }, ["routine"]],
    ["plural is not a match", "Build routines.", glossary, []],
    ["prefixed word is not a match", "A subroutine.", glossary, []],
    ["preferred term is never a violation", "Build a habit.", glossary, []],
    ["preferred term in another case", "Build a HABIT.", glossary, []],
    ["alternative equal to the preferred term", "Build a habit.", { habit: ["Habit"] }, []],
    [
      "multi-word across a line break",
      "Your Daily \n Routine awaits.",
      { habit: ["daily routine"] },
      ["Daily \n Routine"],
    ],
    ["alternative inside the preferred term", "Keep your habit streak.", glossary, []],
    ["alternative outside the preferred term", "Keep your streak.", glossary, ["streak"]],
    ["both inside and outside", "A habit streak is a streak.", glossary, ["streak"]],
    ["text order across keys", "A chain of routine days.", glossary, ["chain", "routine"]],
    [
      "inside a link target is not reported",
      "See [tips](https://pebble.example.com/routine).",
      glossary,
      [],
    ],
  ])("%s", (_name, text, entries, expected) => {
    expect(matches(checkText(text, rules({ glossary: entries })), "glossary")).toEqual(expected);
  });

  it("suggests the preferred term", () => {
    expect(checkText("Build a Routine.", rules({ glossary: { habit: ["routine"] } }))).toEqual([
      { kind: "glossary", message: 'Replace "Routine" with "habit".', match: "Routine" },
    ]);
  });
});

describe("length", () => {
  const family = "\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}";
  const flag = "\u{1F1E8}\u{1F1E6}";
  const thumbsUp = "\u{1F44D}\u{1F3FD}";
  const combining = "é";

  it.each([
    ["ASCII at the limit", "abcde", 5, undefined],
    ["ASCII one over", "abcdef", 5, 6],
    ["empty text", "", 0, undefined],
    ["family emoji is one character", family, 1, undefined],
    ["flag is one character", flag, 1, undefined],
    ["skin-tone emoji is one character", thumbsUp, 1, undefined],
    ["combining mark is one character", combining, 1, undefined],
    [
      "emoji text under the limit despite UTF-16 length",
      `${family}${flag}${thumbsUp}${combining}`,
      4,
      undefined,
    ],
    ["emoji text one over", `${family}${flag}${thumbsUp}${combining}!`, 4, 5],
    ["combining marks one over", `caf${combining}s`, 4, 5],
  ])("%s", (_name, text, maxLength, count) => {
    const violations = checkText(text, rules({ maxLength }));
    if (count === undefined) {
      expect(violations).toEqual([]);
    } else {
      expect(violations).toEqual([
        {
          kind: "length",
          message: `Shorten the text to ${maxLength} characters or fewer; it is ${count} characters long.`,
        },
      ]);
    }
  });

  it("has no limit unless one is given", () => {
    expect(checkText("a".repeat(5000), rules())).toEqual([]);
  });
});

describe("technical tokens", () => {
  it.each([
    ["file path with extension", "We fixed src/foo.ts today.", "src/foo.ts", "file path"],
    ["file path at the end of a sentence", "We fixed src/foo.ts.", "src/foo.ts", "file path"],
    ["relative path", "Look in ./a/b for it.", "./a/b", "file path"],
    ["parent path", "Look in ../shared/util for it.", "../shared/util", "file path"],
    ["home path", "Stored in ~/pebble/data now.", "~/pebble/data", "file path"],
    ["absolute path", "Stored in /var/lib/pebble now.", "/var/lib/pebble", "file path"],
    ["snake_case", "The habit_streak value is right.", "habit_streak", "identifier"],
    ["upper snake case", "Set MAX_HABITS higher.", "MAX_HABITS", "identifier"],
    ["camelCase", "The onboardingFlow is faster.", "onboardingFlow", "identifier"],
    ["camelCase with digits", "The habitV2Sync is faster.", "habitV2Sync", "identifier"],
    ["issue number", "Streaks reset correctly (#123).", "#123", "pull request or issue number"],
    ["short commit hash", "Shipped in 9f01742 last week.", "9f01742", "commit hash"],
    [
      "full commit hash",
      "Shipped in 5273060a1b2c3d4e5f60718293a4b5c6d7e8f901.",
      "5273060a1b2c3d4e5f60718293a4b5c6d7e8f901",
      "commit hash",
    ],
    ["bare prefix", "feat: reminders you can snooze", "feat:", "commit prefix"],
    ["bare prefix in a list", "- fix: streaks reset", "fix:", "commit prefix"],
    ["bare prefix in a numbered list", "1. fix: streaks reset", "fix:", "commit prefix"],
    ["bare prefix in a quote", "> feat: reminders", "feat:", "commit prefix"],
    [
      "cross-repository issue number",
      "Fixed in example/pebble#123.",
      "example/pebble#123",
      "pull request or issue number",
    ],
    ["breaking prefix", "feat!: new sync", "feat!:", "commit prefix"],
    ["scoped prefix", "fix(scope): streaks reset", "fix(scope):", "commit prefix"],
    [
      "scoped prefix mid-sentence",
      "Includes fix(sync)!: streaks reset",
      "fix(sync)!:",
      "commit prefix",
    ],
  ])("%s", (_name, text, match, noun) => {
    expect(checkText(text, rules())).toEqual([
      {
        kind: "technical",
        message: `Remove the ${noun} "${match}" or say it in plain words.`,
        match,
      },
    ]);
  });

  it("reports backticked code with its backticks", () => {
    expect(checkText("Call `resetStreak()` to start over.", rules())).toEqual([
      {
        kind: "technical",
        message: "Remove the code `resetStreak()` or say it in plain words.",
        match: "`resetStreak()`",
      },
    ]);
  });

  it("reports a fenced block once, not the tokens inside it", () => {
    const block = "```\nconst habit_id = 1;\n```";
    expect(checkText(`Try this:\n${block}\nDone.`, rules())).toEqual([
      {
        kind: "technical",
        message: "Remove the code block or say what it does in plain words.",
        match: block,
      },
    ]);
  });

  it("reports a tilde fenced block once", () => {
    const block = "~~~\nconst habit_id = 1;\n~~~";
    expect(matches(checkText(`Try this:\n${block}`, rules()), "technical")).toEqual([block]);
  });

  it("reports a path once, not the identifiers inside it", () => {
    expect(
      matches(checkText("See src/habit_store/readFile.ts now.", rules()), "technical"),
    ).toEqual(["src/habit_store/readFile.ts"]);
  });

  it("reports each distinct token once, in text order", () => {
    const text = "fix(sync): habit_id and habit_id from #12 in src/a.ts";
    expect(matches(checkText(text, rules()), "technical")).toEqual([
      "fix(sync):",
      "habit_id",
      "#12",
      "src/a.ts",
    ]);
  });

  it.each([
    ["bare URL", "Read more at https://pebble.example.com/whats_new/v2#section-3."],
    [
      "URL with a path and file",
      "Get it from https://pebble.example.com/downloads/pebble_setup.zip today.",
    ],
    ["URL with a hash-like segment", "See https://pebble.example.com/c/9f01742abc for details."],
    ["www URL", "Visit www.pebble.example.com/help_center/getStarted today."],
    ["autolink", "Visit <https://pebble.example.com/help_center> today."],
    [
      "Markdown link with underscores and a path in the target",
      "Read [the streak guide](https://pebble.example.com/docs/habit_streaks/index.html#how_it_works).",
    ],
    ["Markdown link with a relative target", "Read [the guide](./docs/habit_streaks.md) first."],
    ["Markdown image", "![Streak screen](https://pebble.example.com/img/streak_screen.png)"],
    ["link reference definition", "[guide]: ./docs/habit_streaks.md"],
    ["app deep link", "Open pebble://habits/daily_view to start."],
    ["URL without a scheme", "See pebble.example.com/help/whats_new.html for more."],
    ["email address", "Write to habit_team@pebble.example.com for help."],
    ["version number", "Pebble 1.4.0 is out."],
    ["prefixed version number", "Update to v2.10.3 today."],
    ["calendar version", "Release 2026.11.30 is live."],
    ["slash between words", "Turn reminders on and/or off, 24/7."],
    ["date with slashes", "Available from 11/30/2026."],
    ["platform names", "Now on iOS, macOS, and watchOS."],
    ["product name in PascalCase", "PebbleSync keeps your habits together."],
    ["six hex characters", "The colour is ffcc00 now."],
    ["all-letter hex word", "No more defaced badges."],
    ["long number", "Over 12345678 habits tracked."],
    ["type word mid-sentence", "We ran a test: it passed."],
    ["capitalised label", "Fix: streaks no longer reset at midnight."],
    ["Markdown emphasis", "A _much_ faster start and a **better** finish."],
    ["heading and list", "# What's new\n\n- Faster sync\n- 3 new themes"],
    ["plain prose", "Pebble now reminds you at the time you choose. It's quicker, too!"],
  ])("allows %s", (_name, text) => {
    expect(checkText(text, rules())).toEqual([]);
  });

  it.each([
    ["an identifier", "The habit_streak badge is new.", ["habit_streak"]],
    ["case-insensitively", "The onboardingFlow is faster.", ["OnboardingFlow"]],
    ["backticked code, listed without backticks", "Type `pebble` to start.", ["pebble"]],
    ["a ranking", "Pebble is #1 for habits.", ["#1"]],
  ])("allowTokens exempts %s", (_name, text, allowTokens) => {
    expect(checkText(text, rules())).toHaveLength(1);
    expect(checkText(text, rules({ allowTokens }))).toEqual([]);
  });

  it("allowTokens exempts only the listed token", () => {
    const violations = checkText(
      "The habit_streak badge uses streak_count.",
      rules({ allowTokens: ["habit_streak"] }),
    );
    expect(matches(violations, "technical")).toEqual(["streak_count"]);
  });

  it("allowTokens does not exempt banned or glossary words", () => {
    const violations = checkText(
      "A seamless routine.",
      rules({
        bannedWords: ["seamless"],
        glossary: { habit: ["routine"] },
        allowTokens: ["seamless", "routine"],
      }),
    );
    expect(violations.map((v) => v.kind)).toEqual(["banned", "glossary"]);
  });
});

describe("untrusted input", () => {
  // Each regular expression must stay linear on hostile text: linear runs take tens of
  // milliseconds here (a second or two on a saturated machine), a quadratic one several seconds.
  it.each([
    ["open brackets", "[".repeat(100_000)],
    ["inline code spans", "`a".repeat(100_000)],
    ["unclosed fences", "```a ".repeat(40_000)],
    ["dotted runs", "a.".repeat(100_000)],
    ["underscore runs", `${"a_".repeat(100_000)}é`],
    ["slash runs", "a/".repeat(100_000)],
    ["reference-like runs", "a/b#".repeat(60_000)],
  ])("stays fast on %s", (_name, text) => {
    const start = performance.now();
    checkText(text, rules({ bannedWords: ["game changer"], glossary: { habit: ["routine"] } }));
    expect(performance.now() - start).toBeLessThan(3_000);
  });
});

describe("checkText", () => {
  const all = rules({
    bannedWords: ["seamless"],
    glossary: { habit: ["routine"] },
    maxLength: 20,
  });
  const text = "See habit_id: your routine is seamless.";

  it("orders violations by kind", () => {
    expect(checkText(text, all).map((v) => v.kind)).toEqual([
      "banned",
      "glossary",
      "length",
      "technical",
    ]);
  });

  it("returns nothing for clean text", () => {
    expect(checkText("Build a habit.", all)).toEqual([]);
  });

  it("is pure: same output each time and inputs untouched", () => {
    const frozen: CheckRules = Object.freeze({
      bannedWords: Object.freeze(["seamless"]) as string[],
      glossary: Object.freeze({ habit: Object.freeze(["routine"]) as string[] }),
      maxLength: 20,
      allowTokens: Object.freeze(["pebble_id"]) as string[],
    });
    const before = JSON.stringify(frozen);
    const first = checkText(text, frozen);
    const second = checkText(text, frozen);
    expect(second).toEqual(first);
    expect(first).toHaveLength(4);
    expect(JSON.stringify(frozen)).toBe(before);
  });
});

describe("formatViolations", () => {
  it("is empty when there is nothing to fix", () => {
    expect(formatViolations([])).toBe("");
  });

  it("lists one message per line under a header", () => {
    const violations = checkText(
      "A seamless routine in src/foo.ts",
      rules({ bannedWords: ["seamless"], glossary: { habit: ["routine"] }, maxLength: 10 }),
    );
    expect(formatViolations(violations)).toBe(
      [
        "Fix these problems and return the full text again:",
        '- Remove the word "seamless".',
        '- Replace "routine" with "habit".',
        "- Shorten the text to 10 characters or fewer; it is 32 characters long.",
        '- Remove the file path "src/foo.ts" or say it in plain words.',
      ].join("\n"),
    );
  });
});

describe("long runs", () => {
  it.each([
    [
      "a long dot run inside a URL",
      `See https://pebble.example.com/${".".repeat(100_000)}x for more.`,
    ],
    ["a long dot run inside a path", `Edit src/${".".repeat(100_000)}x today.`],
    ["a run of blanks", `See${" ".repeat(100_000)}for more.`],
  ])("checks text with %s in linear time", (_, text) => {
    const start = performance.now();
    checkText(text, rules());
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("renamed items", () => {
  const fixedNames = [{ name: "Pause a habit", replaced: "Archive habits you've paused" }];

  it("sends back a text that still uses the name a person replaced, once, quoting neither name", () => {
    const violations = checkText(
      "New: archive  habits you've PAUSED. Archive habits you've paused today.",
      rules({ fixedNames }),
    );
    expect(violations).toEqual([{ kind: "fixed-name", message: FIXED_NAME_MESSAGE }]);
    expect(FIXED_NAME_MESSAGE).not.toMatch(/Pause|Archive/);
  });

  it("passes a text that uses the new name, shortened around it or not at all", () => {
    expect(checkText("Pause a habit, and more.", rules({ fixedNames }))).toEqual([]);
    expect(checkText("Small fixes this week.", rules({ fixedNames }))).toEqual([]);
  });

  it("does not check a one-word old name, or one the new name still holds", () => {
    expect(isCheckableRename({ name: "Night theme", replaced: "Themes" })).toBe(false);
    expect(isCheckableRename({ name: "Dark mode toggle", replaced: "Dark mode" })).toBe(false);
    expect(
      replacedNamesIn("Themes are here.", [{ name: "Night theme", replaced: "Themes" }]),
    ).toEqual([]);
  });
});

describe("a person's own words for an item", () => {
  const strict = rules({
    bannedWords: ["everywhere"],
    glossary: { habit: ["routine"] },
    exemptPhrases: ["Smoother scrolling everywhere", "Your routine, at #1"],
  });

  it("are not held against a text that repeats them", () => {
    expect(checkText("New: smoother scrolling EVERYWHERE. Your routine, at #1.", strict)).toEqual(
      [],
    );
  });

  it("do not excuse the same words anywhere else in the text", () => {
    const violations = checkText(
      "Smoother scrolling everywhere, and everywhere else. A routine for #2.",
      strict,
    );
    expect(violations.map((violation) => violation.kind)).toEqual([
      "banned",
      "glossary",
      "technical",
    ]);
  });
});

describe("a person's own words beside a URL or a glossary term", () => {
  it("leaves a URL whole when it holds one of their words", () => {
    expect(
      checkText(
        "Read https://pebble.example.com/Sync/list_items for more.",
        rules({ exemptPhrases: ["Sync"] }),
      ),
    ).toEqual([]);
  });

  it("still reads a preferred term that holds one of their words", () => {
    const glossary = { "routine tracking": ["routine"] };
    expect(
      checkText("Routine tracking is here.", rules({ glossary, exemptPhrases: ["Tracking"] })),
    ).toEqual([]);
    expect(
      checkText("A routine, and tracking.", rules({ glossary, exemptPhrases: ["Tracking"] })).map(
        (violation) => violation.kind,
      ),
    ).toEqual(["glossary"]);
  });
});
