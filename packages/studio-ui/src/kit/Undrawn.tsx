// SPDX-License-Identifier: Apache-2.0
// An image that has its details file and no picture yet: a bundle pulled from a preview's
// branch holds the details, and `ship` draws the pictures later. The studio says so and offers
// to draw it, with no AI call.
import { createContext, useContext, useState } from "react";
import { errorMessage } from "../util.js";

export interface UndrawnState {
  /** Paths of images with details and no picture. */
  paths: ReadonlySet<string>;
  /** Draws one image from its details, then loads the bundle again. */
  draw: (path: string) => Promise<void>;
}

const NONE: UndrawnState = { paths: new Set(), draw: async () => {} };

export const UndrawnContext = createContext<UndrawnState>(NONE);

/** Whether `path` is an image that has not been drawn yet. */
export function useUndrawn(path: string | undefined): boolean {
  const { paths } = useContext(UndrawnContext);
  return path !== undefined && paths.has(path);
}

/** Stands where the picture would be: says it is not drawn yet, with a button that draws it. */
export function NotDrawn({ image }: { image: string }) {
  const { draw } = useContext(UndrawnContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function run() {
    setBusy(true);
    setError(undefined);
    try {
      await draw(image);
      setError("Nothing was drawn. Check that an image renderer is set up.");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="not-drawn" aria-label="Image not drawn yet">
      <b>Not drawn yet</b>
      <p className="muted small">
        This image is described but has no picture. Drawing it uses no AI model.
      </p>
      <button type="button" className="sm" disabled={busy} onClick={() => void run()}>
        {busy ? "Drawing…" : "Draw this image"}
      </button>
      {error !== undefined && <p className="error small">Could not draw it: {error}</p>}
    </section>
  );
}
