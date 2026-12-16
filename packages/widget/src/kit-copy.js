// SPDX-License-Identifier: Apache-2.0
// The launch kit page's copy buttons, from `justshipped kit` (`assets/kit.js`). Each piece's text
// is already on the page; this only adds a button that puts it on the clipboard. Nothing is
// fetched, kept or sent, and text is only ever set as text, never parsed as HTML. Without it the
// page reads the same: select the text and copy it by hand.
(() => {
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (!clipboard || typeof clipboard.writeText !== "function") return;

  for (const slot of document.querySelectorAll("[data-copy]")) {
    const source = document.getElementById(slot.getAttribute("data-copy") || "");
    if (!source) continue;
    const label = slot.getAttribute("data-copy-label") || "Copy";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "copy-button";
    button.textContent = label;
    const status = document.createElement("span");
    status.className = "copy-status";
    status.setAttribute("role", "status");
    button.addEventListener("click", () => {
      clipboard.writeText(source.textContent || "").then(
        () => {
          status.textContent = "Copied";
        },
        () => {
          status.textContent = "Could not copy: select the text and copy it by hand";
        },
      );
    });
    slot.append(button, status);
  }
})();
