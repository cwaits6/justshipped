// SPDX-License-Identifier: Apache-2.0
// Settings → Voice: the voice profile, notes on how the owner writes that every writing prompt
// follows. "Learn from my edits" asks the AI model for a profile learned from the words the
// person changed, shown as changes to the current one. Nothing is saved until they choose
// Save: the profile is saved on its own, not with the rest of the settings.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  getVoice,
  learnVoice,
  type VoiceProfile as Profile,
  saveVoice,
  type VoiceProposal,
} from "../api.js";
import { type Announce, errorMessage } from "../util.js";
import { lineDiff } from "./lineDiff.js";

interface Props {
  announce: Announce;
}

type Learning =
  | { step: "idle" }
  | { step: "learning" }
  | { step: "failed"; message: string }
  | { step: "done"; result: VoiceProposal };

const MARKS = { added: "+", removed: "−", same: " " } as const;
const SPOKEN = { added: "Added: ", removed: "Removed: ", same: "" } as const;

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function VoiceProfile({ announce }: Props) {
  const [profile, setProfile] = useState<Profile>();
  const [loadError, setLoadError] = useState<string>();
  const [draft, setDraft] = useState("");
  const [learning, setLearning] = useState<Learning>({ step: "idle" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const textarea = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async () => {
    try {
      const loaded = await getVoice();
      setProfile(loaded);
      setDraft(loaded.text ?? "");
      setLoadError(undefined);
    } catch (caught) {
      setLoadError(errorMessage(caught));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function learn() {
    setLearning({ step: "learning" });
    try {
      const result = await learnVoice();
      setLearning({ step: "done", result });
      announce(
        result.proposal === null
          ? "No new profile to suggest."
          : "A suggested profile is ready. Nothing is saved until you save it.",
      );
    } catch (caught) {
      setLearning({ step: "failed", message: errorMessage(caught) });
    }
  }

  async function save(text: string) {
    if (saving) return;
    setSaving(true);
    setSaveError(undefined);
    try {
      const saved = await saveVoice(text);
      setProfile(saved);
      setDraft(saved.text ?? "");
      setLearning({ step: "idle" });
      announce("Voice profile saved.");
    } catch (caught) {
      setSaveError(errorMessage(caught));
      announce("The voice profile was not saved.");
    } finally {
      setSaving(false);
    }
  }

  function editFirst(text: string) {
    setDraft(text);
    setLearning({ step: "idle" });
    announce("The suggested profile is in the box. Change anything, then save it.");
    textarea.current?.focus();
  }

  if (profile === undefined) {
    return (
      <div className="voice-profile">
        {loadError ? (
          <p className="error">
            Could not load your voice profile: {loadError}{" "}
            <button type="button" onClick={() => void load()}>
              Try again
            </button>
          </p>
        ) : (
          <p>Loading your voice profile…</p>
        )}
      </div>
    );
  }

  const saved = profile.text ?? "";
  const result = learning.step === "done" ? learning.result : undefined;
  const proposal = result?.proposal ?? null;
  const diff = proposal === null ? [] : lineDiff(saved, proposal);

  return (
    <div className="voice-profile">
      <h3 id="voice-profile-title">Your voice profile</h3>
      <p className="hint">
        Notes on how you write. Just Shipped follows them each time it writes. Kept in{" "}
        <code>{profile.path}</code> and saved on its own, with <b>Save profile</b>.
      </p>
      {profile.warnings.map((warning) => (
        <p key={warning} className="warning">
          {warning}
        </p>
      ))}
      <label htmlFor="voice-profile-text" className="visually-hidden">
        Voice profile
      </label>
      <textarea
        id="voice-profile-text"
        ref={textarea}
        rows={8}
        value={draft}
        placeholder="Nothing yet. Write a few notes, or learn them from your edits."
        aria-describedby="voice-profile-hint"
        onChange={(event) => setDraft(event.target.value)}
      />
      <p id="voice-profile-hint" className="hint">
        Learning sends the words you changed, and what they replaced, to your AI model and nowhere
        else.
      </p>
      <div className="voice-profile-actions">
        <button type="button" onClick={() => void learn()} disabled={learning.step === "learning"}>
          {learning.step === "learning" ? "Learning…" : "Learn from my edits"}
        </button>
        <button
          type="button"
          onClick={() => void save(draft)}
          disabled={saving || draft.trim() === saved.trim()}
        >
          {saving ? "Saving…" : "Save profile"}
        </button>
      </div>
      {saveError && (
        <p className="error" role="alert">
          Not saved: {saveError}
        </p>
      )}
      {learning.step === "failed" && (
        <p className="error" role="alert">
          Could not learn from your edits: {learning.message}
        </p>
      )}
      {result && proposal === null && (
        <p className="empty" role="status">
          {result.edits === 0
            ? "No edits to learn from yet. Change the words of a release, then try again."
            : `Nothing new to note from ${plural(result.edits, "edit", "edits")}.`}
        </p>
      )}
      {result && proposal !== null && (
        <section className="voice-proposal" aria-labelledby="voice-proposal-title">
          <h4 id="voice-proposal-title">Suggested profile</h4>
          <p className="hint">
            Learned from {plural(result.edits, "edit", "edits")}. Lines marked + are new; lines
            marked − would go.
          </p>
          <ol className="voice-diff" aria-label="Changes from your current profile">
            {diff.map((line, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the lines are fixed once shown
              <li key={index} className={`voice-diff-${line.kind}`}>
                <span className="voice-diff-mark" aria-hidden="true">
                  {MARKS[line.kind]}
                </span>
                {SPOKEN[line.kind] && <span className="visually-hidden">{SPOKEN[line.kind]}</span>}
                <span>{line.text === "" ? " " : line.text}</span>
              </li>
            ))}
          </ol>
          <div className="voice-profile-actions">
            <button type="button" onClick={() => void save(proposal)} disabled={saving}>
              Save this profile
            </button>
            <button type="button" onClick={() => editFirst(proposal)}>
              Edit before saving
            </button>
            <button type="button" onClick={() => setLearning({ step: "idle" })}>
              Not now
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
