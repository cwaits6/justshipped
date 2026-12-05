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

// Integrations strip: duplicate the list once so the loop is seamless; static under reduced motion.
const marquee = document.querySelector("[data-marquee]");
if (marquee && !reduceMotion) {
  const list = marquee.querySelector("ul");
  if (list) {
    for (const item of [...list.children]) {
      const copy = item.cloneNode(true);
      copy.setAttribute("aria-hidden", "true");
      list.append(copy);
    }
    marquee.classList.add("is-running");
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
