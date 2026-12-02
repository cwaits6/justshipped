// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from "react";
import {
  getConfig,
  getPlan,
  type PublishResult,
  publish,
  push,
  type TargetPlan,
  zipUrl,
} from "../api.js";
import { type Announce, errorMessage, httpUrl } from "../util.js";

interface Props {
  version: string;
  announce: Announce;
}

export function ExportPublish({ version, announce }: Props) {
  const [targets, setTargets] = useState<string[]>();
  const [targetsError, setTargetsError] = useState<string>();
  const [commit, setCommit] = useState<string>();
  const [pushing, setPushing] = useState(false);

  useEffect(() => {
    let current = true;
    getConfig()
      .then((config) => {
        if (current) setTargets(config.targets.map((target) => target.id ?? target.plugin));
      })
      .catch((error: unknown) => {
        if (current) setTargetsError(errorMessage(error));
      });
    return () => {
      current = false;
    };
  }, []);

  async function pushToRelease() {
    setPushing(true);
    try {
      const result = await push(version);
      setCommit(result.commit);
      announce("Pushed to the release.");
    } catch (error) {
      announce(`Could not push: ${errorMessage(error)}`);
    } finally {
      setPushing(false);
    }
  }

  return (
    <section aria-labelledby="export-title">
      <h2 id="export-title">Export and publish</h2>
      <div className="card">
        <h3>Bundle</h3>
        <div className="actions">
          <a className="button" href={zipUrl(version)} download>
            Download zip
          </a>
          <button
            type="button"
            className="primary"
            disabled={pushing}
            onClick={() => void pushToRelease()}
          >
            Push to release
          </button>
        </div>
        {commit && (
          <p>
            Pushed commit <code>{commit}</code>.
          </p>
        )}
      </div>
      <h3>Targets</h3>
      <p className="hint">
        Scheduler targets only create drafts or posts that need approval. Nothing is posted live.
      </p>
      {targetsError && <p className="error">Could not load the targets: {targetsError}</p>}
      {targets === undefined && !targetsError && <p>Loading targets…</p>}
      {targets?.length === 0 && <p className="empty">No targets are configured.</p>}
      {targets?.map((id) => (
        <TargetCard key={id} version={version} id={id} announce={announce} />
      ))}
    </section>
  );
}

function TargetCard({ version, id, announce }: Props & { id: string }) {
  const [plan, setPlan] = useState<TargetPlan>();
  const [planError, setPlanError] = useState<string>();
  const [result, setResult] = useState<PublishResult>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    getPlan(version, id)
      .then((loaded) => {
        if (current) setPlan(loaded);
      })
      .catch((error: unknown) => {
        if (current) setPlanError(errorMessage(error));
      });
    return () => {
      current = false;
    };
  }, [version, id]);

  async function run() {
    setBusy(true);
    try {
      setResult(await publish(version, id));
      announce(`Published to ${id}.`);
    } catch (error) {
      announce(`Could not publish to ${id}: ${errorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="card" aria-label={`Target ${id}`}>
      <h4 className="mono">{id}</h4>
      {planError && <p className="error">Could not load the plan: {planError}</p>}
      {!plan && !planError && <p>Loading plan…</p>}
      {plan && (
        <>
          <p>{plan.summary}</p>
          <ul>
            {plan.actions.map((action) => (
              <li key={action}>{action}</li>
            ))}
          </ul>
        </>
      )}
      <div className="actions">
        <button type="button" disabled={busy || !plan} onClick={() => void run()}>
          Publish to {id}
        </button>
      </div>
      {result && (
        <ul aria-label={`Links from ${id}`}>
          {result.links.map((link) => {
            const url = httpUrl(link.url);
            return (
              <li key={`${link.label} ${link.url}`}>
                {url ? (
                  <a href={url} target="_blank" rel="noreferrer noopener">
                    {link.label}
                  </a>
                ) : (
                  `${link.label}: ${link.url}`
                )}
              </li>
            );
          })}
          {result.links.length === 0 && <li>Done. The target returned no links.</li>}
        </ul>
      )}
    </article>
  );
}
