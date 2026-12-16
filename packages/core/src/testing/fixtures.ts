// SPDX-License-Identifier: Apache-2.0

export interface Person {
  name: string;
  email: string;
}

/**
 * One step of a fixture's history. Each commit and merge is one hour after the previous one
 * unless the commit sets `date`. A commit appends its subject to each of `paths` (default
 * `src/habits.ts`) and writes `files` verbatim. A revert undoes the latest commit with that
 * subject and is worded as git words one: `Revert "<subject>"`, then `This reverts commit <sha>.`
 */
export type Step =
  | {
      commit: string;
      body?: string;
      paths?: readonly string[];
      files?: Readonly<Record<string, string>>;
      author?: Person;
      date?: string;
    }
  | { revert: string }
  | { tag: string }
  | { branch: string }
  | { checkout: string }
  | { merge: string; message: string; body?: string };

const renovate: Person = { name: "renovate[bot]", email: "bot@renovateapp.com" };

function releaseHistory(prefix: "v" | ""): Step[] {
  return [
    { commit: "chore: set up the Pebble project", paths: ["README.md"] },
    { commit: "feat: add daily habit check-ins" },
    { commit: "fix: keep check-ins after the app restarts" },
    { commit: "docs: describe check-ins in the README", paths: ["README.md"] },
    { tag: `${prefix}1.0.0` },
    { commit: "feat: add a weekly habit summary", paths: ["src/summary.ts"] },
    { commit: "perf: load habit history faster", paths: ["src/history.ts"] },
    { commit: "test: cover weekly summary totals", paths: ["test/summary.test.ts"] },
    { commit: "ci: run tests on every pull request", paths: [".github/workflows/ci.yml"] },
    { commit: "chore: release 1.1.0", paths: ["CHANGELOG.md"] },
    { tag: `${prefix}1.1.0` },
    { commit: "fix: count streaks correctly at midnight", paths: ["src/streaks.ts"] },
  ];
}

export const fixtures = {
  "v-tags": releaseHistory("v"),

  "bare-tags": releaseHistory(""),

  "squash-merge": [
    { commit: "chore: set up the Pebble project", paths: ["README.md"] },
    { tag: "v1.0.0" },
    {
      commit: "feat: add streak reminders (#12)",
      body: "Remind people in the evening before a streak would break.\n\nCloses PEB-88",
      paths: ["src/reminders.ts"],
    },
    {
      commit: "fix: stop duplicate reminder notifications (#13)",
      body: "Closes PEB-91",
      paths: ["src/reminders.ts"],
    },
    { commit: "docs: explain reminder settings (#15)", paths: ["README.md"] },
    { tag: "v1.1.0" },
  ],

  "merge-commits": [
    { commit: "chore: set up the Pebble project", paths: ["README.md"] },
    { tag: "v1.0.0" },
    { branch: "streaks" },
    { commit: "feat: show the current streak on the home screen", paths: ["src/streaks.ts"] },
    { commit: "fix: reset the streak after a missed day", paths: ["src/streaks.ts"] },
    { checkout: "main" },
    { commit: "fix: keep the habit list in creation order" },
    {
      merge: "streaks",
      message: "Merge pull request #14 from example/streaks",
      body: "Show streaks on the home screen",
    },
    { branch: "reminder-copy" },
    { commit: "docs: reword the reminder settings help", paths: ["README.md"] },
    { checkout: "main" },
    {
      merge: "reminder-copy",
      message: "Merge pull request #16 from example/reminder-copy",
      body: "Reword the reminder settings help",
    },
    { tag: "v1.1.0" },
  ],

  monorepo: [
    {
      commit: "chore: set up the Pebble monorepo",
      paths: ["README.md", "apps/web/src/app.ts", "apps/api/src/server.ts"],
    },
    { tag: "web@1.0.0" },
    { tag: "api/v2.0.0" },
    { commit: "feat(web): add a habit calendar view", paths: ["apps/web/src/calendar.ts"] },
    { commit: "fix(api): return habits in creation order", paths: ["apps/api/src/habits.ts"] },
    {
      commit: "feat: sync habit edits between web and api",
      paths: ["apps/web/src/sync.ts", "apps/api/src/sync.ts"],
    },
    { tag: "web@1.1.0" },
    { commit: "perf(api): cache habit lookups", paths: ["apps/api/src/habits.ts"] },
    { tag: "api/v2.1.0" },
  ],

  "monorepo-apps": [
    {
      commit: "chore: set up the Pebble web and mobile apps",
      paths: ["README.md", "apps/web/src/app.ts", "apps/mobile/src/app.ts"],
    },
    { tag: "pebble-web@1.0.0" },
    { commit: "feat(mobile): add a home screen widget", paths: ["apps/mobile/src/widget.ts"] },
    { tag: "pebble-mobile@2.0.0" },
    { commit: "feat(web): add a habit calendar view", paths: ["apps/web/src/calendar.ts"] },
    {
      commit: "fix(mobile): keep reminders after a restart",
      paths: ["apps/mobile/src/reminders.ts"],
    },
    {
      commit: "feat: sync habit edits between web and mobile",
      paths: ["apps/web/src/sync.ts", "apps/mobile/src/sync.ts"],
    },
    { commit: "perf(mobile): cache habit lookups", paths: ["apps/mobile/src/habits.ts"] },
    // One release of both apps: both tags on the same commit.
    { tag: "pebble-web@1.1.0" },
    { tag: "pebble-mobile@2.1.0" },
  ],

  prerelease: [
    { commit: "chore: set up the Pebble project", paths: ["README.md"] },
    { commit: "feat: add habit tags", paths: ["src/tags.ts"] },
    { tag: "v1.7.0" },
    { commit: "feat: archive habits you no longer track", paths: ["src/archive.ts"] },
    { tag: "v1.8.0-rc.1" },
    { commit: "fix: leave archived habits out of reminders", paths: ["src/reminders.ts"] },
    { tag: "v1.8.0-rc.2" },
    { commit: "fix: restore archived habits with their history", paths: ["src/archive.ts"] },
    { tag: "v1.8.0" },
  ],

  untagged: [
    {
      commit: "chore: set up the Pebble project",
      paths: ["README.md"],
      date: "2026-04-01T09:00:00Z",
    },
    { commit: "feat: add habit colors", date: "2026-04-03T14:30:00Z" },
    { commit: "fix: save habit colors on edit", date: "2026-04-03T16:00:00Z" },
    { commit: "feat: add a dark theme", paths: ["src/theme.ts"], date: "2026-04-08T10:15:00Z" },
    {
      commit: "fix: raise contrast of the dark theme",
      paths: ["src/theme.ts"],
      date: "2026-04-15T11:45:00Z",
    },
  ],

  "build-numbers": [
    {
      commit: "chore: set up the Pebble mobile app",
      files: { "package.json": '{\n  "name": "pebble",\n  "version": "2.3.0"\n}\n' },
    },
    { commit: "feat: add a home screen widget", paths: ["src/widget.ts"] },
    { tag: "build-101" },
    { commit: "fix: refresh the widget after a check-in", paths: ["src/widget.ts"] },
    { tag: "build-102" },
  ],

  noise: [
    {
      commit: "chore: set up the Pebble project",
      files: {
        "README.md": "# Pebble\n",
        "package.json": '{\n  "name": "pebble",\n  "devDependencies": { "vitest": "5.1.2" }\n}\n',
      },
    },
    { tag: "v1.0.0" },
    { commit: "test: cover check-ins on leap days", paths: ["test/checkins.test.ts"] },
    { commit: "ci: cache dependencies in workflows", paths: [".github/workflows/ci.yml"] },
    {
      commit: "chore(deps): update dependency vitest to v5.1.3",
      author: renovate,
      files: {
        "package.json": '{\n  "name": "pebble",\n  "devDependencies": { "vitest": "5.1.3" }\n}\n',
      },
    },
    {
      commit: "chore(deps): update actions/checkout action to v5",
      author: renovate,
      paths: [".github/workflows/ci.yml"],
    },
    {
      commit: "fix(deps): update dependency date-fns to v4.1.1",
      author: renovate,
      files: {
        "package.json":
          '{\n  "name": "pebble",\n  "dependencies": { "date-fns": "4.1.1" },\n  "devDependencies": { "vitest": "5.1.3" }\n}\n',
      },
    },
    {
      commit: "fix(auth): patch invite link bypass",
      body: "Invite links kept working after they expired.\n\nFixes CVE-2026-1234",
      paths: ["src/invites.ts"],
    },
    {
      commit: "feat!: replace habit points with streak levels",
      body: "Streak levels reward keeping a habit going.\n\nBREAKING CHANGE: habit points are removed; existing points convert to streak levels.",
      paths: ["src/levels.ts"],
    },
    { commit: "feat: add notes to check-ins", paths: ["src/checkins.ts"] },
    { tag: "v2.0.0" },
  ],

  // Changes that name tickets people asked for (`outputs.requesters`): one public feature with a
  // customer request, one whose ticket is embargoed, one security fix, and one with a support
  // ticket whose reporter gave an email.
  requesters: [
    { commit: "chore: set up the Pebble project", paths: ["README.md"] },
    { tag: "v1.0.0" },
    {
      commit: "feat: share a streak with a friend",
      body: "Send a streak to a training partner.\n\nCloses PEB-12",
      paths: ["src/share.ts"],
    },
    {
      commit: "feat: freeze a streak while on holiday",
      body: "Closes PEB-13",
      paths: ["src/freeze.ts"],
    },
    {
      commit: "fix: stop sign-in tokens from being replayed",
      body: "Fixes CVE-2026-5555\n\nCloses PEB-14",
      paths: ["src/auth.ts"],
    },
    {
      commit: "feat: export habits as CSV",
      body: "Closes SUP-7",
      paths: ["src/export.ts"],
    },
    { tag: "v1.1.0" },
  ],

  "unusual-text": [
    { commit: "chore: set up the Pebble project", paths: ["README.md"] },
    { tag: "v1.0.0" },
    {
      commit: `feat(check-ins): say "well done" after a check-in 🎉 $(touch pwned)`,
      body: "Shows `whoami` and $HOME as plain text.\nKeeps 'single' quotes,\ttabs, and a backslash \\.\n\nRefs PEB-120 🙌",
      paths: ["src/what's new 🎉.ts", 'docs/"quoted" name.md'],
    },
    { tag: "v1.1.0" },
  ],

  // What rules-only notes must clean up: a squash subject with its pull request number,
  // subjects that say nothing, a feature reverted in the same release, a revert of a feature
  // from an earlier release, and a revert of an earlier release's revert.
  reverts: [
    { commit: "chore: set up the Pebble project", paths: ["README.md"] },
    { commit: "feat: add habit points", paths: ["src/points.ts"] },
    { commit: "feat: add a monthly report", paths: ["src/report.ts"] },
    { revert: "feat: add a monthly report" },
    { tag: "v1.1.0" },
    { commit: "Add streak levels (#12)", paths: ["src/levels.ts"] },
    { commit: "update stuff", paths: ["src/settings.ts"] },
    { commit: "wip", paths: ["src/settings.ts"] },
    { commit: "feat: confetti when you reach a 7 day streak", paths: ["src/confetti.ts"] },
    { revert: "feat: confetti when you reach a 7 day streak" },
    { revert: "feat: add habit points" },
    { revert: 'Revert "feat: add a monthly report"' },
    { commit: "fix: reminders fire at the right time", paths: ["src/reminders.ts"] },
    { tag: "v1.2.0" },
  ],
} satisfies Record<string, readonly Step[]>;

export type FixtureName = keyof typeof fixtures;

export const fixtureNames = Object.keys(fixtures) as FixtureName[];
