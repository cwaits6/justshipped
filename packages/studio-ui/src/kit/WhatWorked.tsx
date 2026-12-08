// SPDX-License-Identifier: Apache-2.0
// What worked: per area of the app and per kind of change, whether earlier releases' posts did
// better when it led and whether use moved after it shipped. Numbers and ids from the learned
// file, kept on this machine; nothing about any person.
import { useEffect, useState } from "react";
import { getLearned, type Learned, type LearnedVerdict } from "../api.js";
import { shortDate } from "./Previews.js";

const KIND_LABELS = { new: "New features", improved: "Improvements", fixed: "Fixes" } as const;
const VERDICT_LABELS: Record<LearnedVerdict["verdict"], string> = {
  up: "Did well",
  down: "Did poorly",
  none: "No clear signal",
};

/** "+35% use over 3 releases", for a use ratio. */
export function usedText(use: NonNullable<LearnedVerdict["use"]>): string {
  const percent = Math.round((use.ratio - 1) * 100);
  const sign = percent > 0 ? "+" : "";
  return `${sign}${percent}% use over ${use.releases === 1 ? "1 release" : `${use.releases} releases`}`;
}

/** "posts 1.4× the average when it led (2)", for a posts ratio. */
export function postsText(posts: NonNullable<LearnedVerdict["posts"]>): string {
  return `posts ${posts.ratio}× the average when it led (${posts.releases})`;
}

/** Loads the learned file's verdicts; none when there is no file or it cannot be read. */
export function useLearned(refreshKey: unknown): Learned | undefined {
  const [learned, setLearned] = useState<Learned>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey asks for a fresh read.
  useEffect(() => {
    let current = true;
    Promise.resolve()
      .then(() => getLearned())
      .then((loaded: Learned | undefined) => {
        if (current && loaded !== undefined) setLearned(loaded);
      })
      .catch(() => {
        // What worked is extra: without it the kit shows no panel, not an older result.
        if (current) setLearned(undefined);
      });
    return () => {
      current = false;
    };
  }, [refreshKey]);
  return learned;
}

function Row({ label, verdict }: { label: string; verdict: LearnedVerdict }) {
  const details = [
    ...(verdict.use === undefined ? [] : [usedText(verdict.use)]),
    ...(verdict.posts === undefined ? [] : [postsText(verdict.posts)]),
  ];
  return (
    <li>
      <b>{label}</b>: {VERDICT_LABELS[verdict.verdict]}
      {details.length > 0 && <span className="numbers"> · {details.join(" · ")}</span>}
    </li>
  );
}

/** The panel, hidden when there is no learned file. */
export function WhatWorked({ learned }: { learned: Learned }) {
  const file = learned.learned;
  if (file === null) return null;
  const areas = Object.entries(file.areas);
  const kinds = (Object.keys(KIND_LABELS) as (keyof typeof KIND_LABELS)[]).flatMap((kind) => {
    const verdict = file.kinds[kind];
    return verdict === undefined ? [] : [[kind, verdict] as const];
  });
  return (
    <section className="whats what-worked" aria-label="What worked">
      <h2>What worked</h2>
      <p>
        From {file.releases === 1 ? "1 earlier release" : `${file.releases} earlier releases`},
        updated {shortDate(file.updatedAt)}.{" "}
        {learned.on
          ? "Ranking moves an item at most one step from this."
          : "Ranking does not use this: turn on outputs.learn_from_engagement to let it."}
      </p>
      {areas.length === 0 && kinds.length === 0 ? (
        <p>Nothing learned yet: posts need numbers, or areas need analytics events.</p>
      ) : (
        <ul>
          {areas.map(([id, verdict]) => (
            <Row
              key={`area:${id}`}
              label={(Object.hasOwn(learned.names, id) ? learned.names[id] : undefined) ?? id}
              verdict={verdict}
            />
          ))}
          {kinds.map(([kind, verdict]) => (
            <Row key={`kind:${kind}`} label={KIND_LABELS[kind]} verdict={verdict} />
          ))}
        </ul>
      )}
    </section>
  );
}
