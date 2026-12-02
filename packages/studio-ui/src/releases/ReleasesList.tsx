// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from "react";
import { type BundleSummary, listBundles } from "../api.js";
import { errorMessage } from "../util.js";

export function releaseHref(version: string, tab = "sorting"): string {
  return `#/releases/${encodeURIComponent(version)}/${tab}`;
}

export function ReleasesList() {
  const [bundles, setBundles] = useState<BundleSummary[]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let current = true;
    listBundles()
      .then((loaded) => {
        if (current) setBundles(loaded);
      })
      .catch((caught: unknown) => {
        if (current) setError(errorMessage(caught));
      });
    return () => {
      current = false;
    };
  }, []);

  return (
    <section aria-labelledby="releases-title">
      <h2 id="releases-title">Releases</h2>
      {error && <p className="error">Could not load the releases: {error}</p>}
      {!bundles && !error && <p>Loading…</p>}
      {bundles?.length === 0 && (
        <p className="empty">
          No bundles yet. Run <code>justshipped generate</code> first.
        </p>
      )}
      {bundles && bundles.length > 0 && (
        <table>
          <thead>
            <tr>
              <th scope="col">Version</th>
              <th scope="col">Date</th>
              <th scope="col">Changes</th>
              <th scope="col">Items</th>
              <th scope="col">Public</th>
              <th scope="col">Folded</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {bundles.map((bundle) => (
              <tr key={bundle.version}>
                <th scope="row">
                  <a href={releaseHref(bundle.version)}>{bundle.version}</a>
                </th>
                <td>{bundle.date}</td>
                <td>{bundle.counts.changes}</td>
                <td>{bundle.counts.items}</td>
                <td>{bundle.counts.public}</td>
                <td>{bundle.counts.folded}</td>
                <td>{bundle.published ? "Published" : "Not published"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
