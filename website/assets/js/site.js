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
  // Every check in order; the first that matches decides, and the rest are never reached.
  const steps = [
    {
      name: "Embargo label",
      hit: has("release:embargo"),
      chip: "Held back",
      tone: "out",
      by: "label",
      rule: "labels.embargo",
      reason:
        "It carries the embargo label, so it stays out of every output until the label is removed.",
    },
    {
      name: "Skip label",
      hit: has("release:skip"),
      chip: "Left out",
      tone: "out",
      by: "label",
      rule: "labels.skip",
      reason: "It carries the skip label, so it stays out of every output.",
    },
    {
      name: "Security label",
      hit: has("security"),
      chip: "Security line",
      tone: "security",
      by: "label",
      rule: "labels.security",
      reason: `It carries the security label, ${FOLD}.`,
    },
    {
      name: "Security type or scope",
      hit: type === "security" || scopes.includes("security"),
      chip: "Security line",
      tone: "security",
      by: "rule",
      rule: "security.type",
      reason: `Its type or scope is security, ${FOLD}.`,
    },
    {
      name: "CVE or GHSA reference",
      hit: CVE.test(title) || GHSA.test(title),
      chip: "Security line",
      tone: "security",
      by: "rule",
      rule: "security.reference",
      reason: `It references a CVE or GHSA advisory, ${FOLD}.`,
    },
    {
      name: "Public label",
      hit: has("release:public"),
      chip: `Public · ${kind}`,
      tone: "public",
      by: "label",
      rule: "labels.public",
      reason: "It carries the public label.",
    },
    {
      name: "Internal commit type",
      hit: Boolean(type && INTERNAL_TYPES.includes(type)),
      chip: "Left out",
      tone: "out",
      by: "rule",
      rule: "internal_commit_types",
      reason: "Its commit type is configured as internal.",
    },
    {
      name: "Internal author",
      hit: INTERNAL_AUTHORS.includes(author),
      chip: "Left out",
      tone: "out",
      by: "rule",
      rule: "internal_authors",
      reason: "Its author is configured as internal.",
    },
    {
      name: "The model",
      hit: true,
      chip: "Model decides",
      tone: "ai",
      by: "ai",
      rule: "",
      reason:
        "No rule decides this one, so it goes to the model, which judges whether people who use the app would notice it.",
    },
  ];
  const decided = steps.findIndex((step) => step.hit);
  return { ...steps[decided], kind, decided, steps };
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
  const trace = tryBox.querySelector("[data-out-trace]");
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
    trace.replaceChildren(
      ...out.steps.map((step, i) => {
        const item = document.createElement("li");
        const state = i < out.decided ? "no" : i === out.decided ? "hit" : "skip";
        item.className = `is-${state}`;
        item.textContent = step.name;
        const note = document.createElement("span");
        note.textContent =
          state === "no" ? "no match" : state === "hit" ? "decides" : "not checked";
        item.append(note);
        return item;
      }),
    );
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
