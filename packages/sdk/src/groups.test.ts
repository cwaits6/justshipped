// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { CHANGE_DESTINATIONS, changeGroupOf, changeLockReason, patchForGroup } from "./groups.js";
import type { Change } from "./schemas/release.js";

function change(patch: Partial<Change["classification"]> = {}, rest: Partial<Change> = {}): Change {
  return {
    id: "commit:aaa1",
    source: "git",
    title: "feat: add a weekly habit summary",
    type: "feat",
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    folded: false,
    classification: {
      audience: "public",
      kind: "new",
      importance: 2,
      decidedBy: "rule",
      reason: "A feature is public.",
      security: false,
      embargoed: false,
      excluded: false,
      ...patch,
    },
    ...rest,
  } as Change;
}

describe("change groups", () => {
  it("places a change by its classification", () => {
    expect(changeGroupOf(change())).toBe("more");
    expect(changeGroupOf(change({ importance: 4 }))).toBe("highlights");
    expect(changeGroupOf(change({}, { folded: true }))).toBe("small");
    expect(changeGroupOf(change({ security: true }))).toBe("security");
    expect(changeGroupOf(change({ audience: "internal" }))).toBe("unlisted");
    expect(changeGroupOf(change({ audience: "internal" }, { type: "fix" }))).toBe("small");
  });

  it("moves a change to every destination, and lands it there", () => {
    for (const to of CHANGE_DESTINATIONS) {
      const patch = patchForGroup(change(), to);
      expect(patch.add).toHaveLength(1);
      expect(patch.remove).toBeUndefined();
    }
    expect(patchForGroup(change(), "highlights").add).toEqual([
      {
        kind: "classification",
        changeId: "commit:aaa1",
        audience: "public",
        folded: false,
        importance: 4,
      },
    ]);
    expect(patchForGroup(change({ importance: 5 }), "more").add?.[0]).toMatchObject({
      importance: 3,
    });
    expect(patchForGroup(change(), "unlisted").add).toEqual([
      { kind: "classification", changeId: "commit:aaa1", audience: "internal" },
    ]);
    expect(patchForGroup(change({}, { type: "fix" }), "unlisted").add).toEqual([
      { kind: "exclude", changeId: "commit:aaa1" },
    ]);
    expect(patchForGroup(change({ excluded: true }), "small")).toEqual({
      add: [{ kind: "classification", changeId: "commit:aaa1", audience: "public", folded: true }],
      remove: [{ kind: "exclude", changeId: "commit:aaa1" }],
    });
  });

  it("locks security, embargoed and rule-excluded changes, not a person's own exclusion", () => {
    expect(changeLockReason(change({ security: true }))).toBe("Kept private on purpose");
    expect(changeLockReason(change({ embargoed: true }))).toBe("Kept private on purpose");
    expect(changeLockReason(change({ excluded: true }))).toBe(
      "Left out by a label or a rule in your settings",
    );
    expect(
      changeLockReason(change({ excluded: true }), [{ kind: "exclude", changeId: "commit:aaa1" }]),
    ).toBeUndefined();
    expect(changeLockReason(change())).toBeUndefined();
  });
});
