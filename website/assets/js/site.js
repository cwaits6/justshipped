// SPDX-License-Identifier: Apache-2.0
// Small, dependency-free behavior for the landing page. Every effect degrades to a readable static page.

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Header rule appears once the page scrolls.
const header = document.querySelector(".site-header");
if (header) {
  const onScroll = () => header.classList.toggle("is-scrolled", window.scrollY > 8);
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });
}

// Copy buttons.
for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy ?? "");
      button.classList.add("is-done");
      setTimeout(() => button.classList.remove("is-done"), 1800);
    } catch {
      const code = button.parentElement?.querySelector("code");
      if (code) window.getSelection()?.selectAllChildren(code);
    }
  });
}

// Launch-kit stage: deal the pieces once, then tilt the table a few degrees toward the pointer.
const stage = document.querySelector("[data-stage]");
if (stage) {
  requestAnimationFrame(() => setTimeout(() => stage.classList.add("is-dealt"), 150));
  const scene = stage.querySelector(".scene");
  const finePointer = window.matchMedia("(pointer: fine)").matches;
  const wide = window.matchMedia("(min-width: 761px)");
  if (scene && finePointer && !reduceMotion) {
    let frame = 0;
    window.addEventListener(
      "pointermove",
      (event) => {
        if (!wide.matches) return;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const rect = stage.getBoundingClientRect();
          if (rect.bottom < 0) return;
          const x = (event.clientX - (rect.left + rect.width / 2)) / window.innerWidth;
          const y = (event.clientY - (rect.top + rect.height / 2)) / window.innerHeight;
          scene.style.setProperty("--tx", `${(x * 8).toFixed(2)}deg`);
          scene.style.setProperty("--ty", `${(-y * 5).toFixed(2)}deg`);
        });
      },
      { passive: true },
    );
  }
}

// The ledger: each public commit line re-sets, character by character, into the line people read.
const GLYPHS = "abcdefghijklmnopqrstuvwxyz:!-_./";
function resetLine(line) {
  const from = line.textContent ?? "";
  const to = line.dataset.set ?? "";
  const finish = () => {
    line.textContent = to;
    line.classList.add("is-set");
    const old = document.createElement("span");
    old.className = "old";
    old.textContent = from;
    line.append(old);
  };
  if (reduceMotion) return finish();
  const length = Math.max(from.length, to.length);
  const frames = 26;
  let frame = 0;
  const tick = () => {
    frame += 1;
    const settled = Math.floor((frame / frames) * length);
    let text = "";
    for (let i = 0; i < length; i += 1) {
      if (i < settled) text += to[i] ?? "";
      else if (i < settled + 4) text += GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
      else text += from[i] ?? "";
    }
    line.textContent = text.trimEnd();
    if (frame < frames) requestAnimationFrame(tick);
    else finish();
  };
  requestAnimationFrame(tick);
}
const ledger = document.querySelector("[data-ledger]");
if (ledger) {
  const lines = [...ledger.querySelectorAll("[data-set]")];
  const run = () => {
    for (const [i, line] of lines.entries()) setTimeout(() => resetLine(line), i * 420);
  };
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        setTimeout(run, 300);
      },
      { rootMargin: "0px 0px -25% 0px" },
    );
    observer.observe(ledger);
  } else {
    run();
  }
}

// Try the rules: the default classification rules from packages/core/src/classify/rules.ts,
// in the same order, on one commit title. It runs locally and sends nothing anywhere.
const INTERNAL_TYPES = ["chore", "ci", "test", "docs", "build", "refactor", "style"];
const INTERNAL_AUTHORS = ["renovate[bot]", "dependabot[bot]"];
const CVE = /\bCVE-\d{4}-\d{4,}\b/i;
const GHSA = /\bGHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}\b/i;
const KINDS = { feat: "New", fix: "Fixed", perf: "Improved" };
const FOLD = "so it is folded into the security line";

function classify(title, labels, author) {
  const header = /^([A-Za-z][\w-]*)(?:\(([^()\r\n]+)\))?!?: \S/.exec(title.trim());
  const type = header?.[1]?.toLowerCase();
  const scopes = header?.[2]?.split(/[,/]/).map((part) => part.trim().toLowerCase()) ?? [];
  const kind = KINDS[type] ?? "Other";
  const has = (label) => labels.includes(label);
  const result = (chip, tone, by, rule, reason) => ({ chip, tone, by, rule, reason, kind });

  if (has("release:embargo"))
    return result(
      "Held back",
      "out",
      "label",
      "labels.embargo",
      "It carries the embargo label, so it stays out of every output until the label is removed.",
    );
  if (has("release:skip"))
    return result(
      "Left out",
      "out",
      "label",
      "labels.skip",
      "It carries the skip label, so it stays out of every output.",
    );
  if (has("security"))
    return result(
      "Security line",
      "security",
      "label",
      "labels.security",
      `It carries the security label, ${FOLD}.`,
    );
  if (type === "security" || scopes.includes("security"))
    return result(
      "Security line",
      "security",
      "rule",
      "security.type",
      `Its type or scope is security, ${FOLD}.`,
    );
  if (CVE.test(title) || GHSA.test(title))
    return result(
      "Security line",
      "security",
      "rule",
      "security.reference",
      `It references a CVE or GHSA advisory, ${FOLD}.`,
    );
  if (has("release:public"))
    return result(
      `Public · ${kind}`,
      "public",
      "label",
      "labels.public",
      "It carries the public label.",
    );
  if (type && INTERNAL_TYPES.includes(type))
    return result(
      "Left out",
      "out",
      "rule",
      "internal_commit_types",
      "Its commit type is configured as internal.",
    );
  if (INTERNAL_AUTHORS.includes(author))
    return result(
      "Left out",
      "out",
      "rule",
      "internal_authors",
      "Its author is configured as internal.",
    );
  return result(
    "Model decides",
    "ai",
    "ai",
    "",
    "No rule decides this one, so it goes to the model, which judges whether people who use the app would notice it.",
  );
}

const NEXT = {
  public:
    "In the notes, a model rewrites it in plain words. With --no-ai, the title is kept as written.",
  security:
    "It becomes the single line “Security improvements.” Its details are never sent to the model.",
  out: "It appears in no output: not the changelog, a post, or the store text.",
};

const tryBox = document.querySelector("[data-try]");
if (tryBox) {
  tryBox.hidden = false;
  const title = tryBox.querySelector("#try-title");
  const author = tryBox.querySelector("#try-author");
  const boxes = [...tryBox.querySelectorAll('.try-labels input[type="checkbox"]')];
  const chip = tryBox.querySelector("[data-out-chip]");
  const reason = tryBox.querySelector("[data-out-reason]");
  const by = tryBox.querySelector("[data-out-by]");
  const next = tryBox.querySelector("[data-out-next]");
  const render = () => {
    const labels = boxes.filter((box) => box.checked).map((box) => box.value);
    const out = classify(title.value, labels, author.value);
    chip.textContent = out.chip;
    chip.className = `chip is-${out.tone}`;
    reason.textContent = out.reason;
    by.textContent =
      out.by === "ai"
        ? "Decided by: the model, if you use one"
        : `Decided by: ${out.by} · ${out.rule}`;
    next.textContent =
      out.tone === "ai"
        ? `If the model says yes, it goes in as a ${out.kind.toLowerCase()} item, rewritten in plain words; if no, it is left out. With --no-ai, every change no rule decides goes in as written.`
        : NEXT[out.tone];
    tryBox
      .querySelector(".try-out")
      ?.animate?.(reduceMotion ? [] : [{ opacity: 0.4 }, { opacity: 1 }], { duration: 220 });
  };
  title.addEventListener("input", render);
  author.addEventListener("change", render);
  for (const box of boxes) box.addEventListener("change", render);
  for (const button of tryBox.querySelectorAll("[data-example]")) {
    button.addEventListener("click", () => {
      title.value = button.dataset.example ?? "";
      render();
    });
  }
  render();
}

// Tabs, with arrow-key movement (vertical or horizontal) as the ARIA pattern expects.
function setupTabs(list, onSelect) {
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  const select = (tab) => {
    for (const other of tabs) {
      const selected = other === tab;
      other.setAttribute("aria-selected", String(selected));
      other.tabIndex = selected ? 0 : -1;
      const panel = document.getElementById(other.getAttribute("aria-controls") ?? "");
      if (panel) panel.hidden = !selected;
    }
    onSelect?.(tab);
  };
  for (const tab of tabs) {
    tab.addEventListener("click", () => select(tab));
    tab.addEventListener("keydown", (event) => {
      const i = tabs.indexOf(tab);
      let next = -1;
      if (event.key === "ArrowDown" || event.key === "ArrowRight") next = (i + 1) % tabs.length;
      if (event.key === "ArrowUp" || event.key === "ArrowLeft")
        next = (i - 1 + tabs.length) % tabs.length;
      if (event.key === "Home") next = 0;
      if (event.key === "End") next = tabs.length - 1;
      if (next < 0) return;
      event.preventDefault();
      tabs[next].focus();
      select(tabs[next]);
    });
  }
}

const bundle = document.querySelector("[data-bundle]");
if (bundle) {
  const name = bundle.querySelector("[data-viewer-name]");
  setupTabs(bundle.querySelector('[role="tablist"]'), (tab) => {
    if (!name) return;
    let dir = "";
    if (tab.classList.contains("sub")) {
      let prev = tab.previousElementSibling;
      while (prev && !prev.classList.contains("dir")) prev = prev.previousElementSibling;
      dir = prev?.textContent ?? "";
    }
    name.textContent = `releases/2.0.0/${dir}${tab.textContent}`;
  });
}

const where = document.querySelector("[data-tabs]");
if (where) setupTabs(where);
