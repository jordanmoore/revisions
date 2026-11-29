import "./style.css";
import { type Doc, type Group, type Rev, addDoc, addGroup, ago, getDoc, getGroup, groups, loadStore, newDoc, newRev, removeDoc, removeGroup, saveStore } from "./store";
import { type Command, closePalette, isPaletteOpen, openPalette } from "./palette";
import { decodeDoc, encodeDoc, shareUrl } from "./share";
import { drag as takeDrag, isLit, light as lightCigarette, stubOut } from "./cigarette";
import {
  type IconNode,
  createElement,
  ArrowDown,
  ArrowUp,
  CaseSensitive,
  CaseUpper,
  Cigarette,
  CigaretteOff,
  Circle,
  CircleCheck,
  CircleDashed,
  Eye,
  EyeOff,
  CircleDot,
  CirclePile,
  CornerDownRight,
  Copy,
  Gauge,
  Link,
  Pause,
  Play,
  LineStyle,
  SquareDashed,
  SquareDashedPlus,
  LayoutGrid,
  SquareDashedX,
  Moon,
  Plus,
  Sparkles,
  SquareText,
  StickyNote,
  Sun,
  TextCursorInput,
  Trash,
  Undo2,
} from "lucide";

type Mode = "edit" | "browse" | "banked";
type View = "drafts" | "editor" | "log";

/** Coarse pointer = phone or tablet: show tappable actions instead of key hints. */
const touch = window.matchMedia("(pointer: coarse)").matches;
const pad = (n: number) => String(n).padStart(2, "0");
const app = document.getElementById("app")!;
const MARK = `${import.meta.env.BASE_URL}squiggle.svg`;

let view: View = "drafts";

// ======================================================================
// Editor state
// ======================================================================

let doc: Doc = newDoc();
let mode: Mode = "edit";
let focusId = "";
let savedAt: Date | null = null;
let dirty = false;
let saveTimer: number | undefined;

// a replay: a draft unpacked from the URL, read-only, walked forward a line at a time
let shared = false;
let playing = false;
let playTimer: number | undefined;
let flash: string | null = null;
let flashTimer: number | undefined;
// Normal (4×) is the pace a trail reads naturally at; Slow is 2×, Fast 6× for speeding through a hundred lines
const SPEEDS = [2, 4, 6];
const SPEED_DEFAULT = 4;
const SPEED_KEY = "revisions:replay-speed";
let speed = (() => {
  const s = Number(localStorage.getItem(SPEED_KEY));
  return SPEEDS.includes(s) ? s : SPEED_DEFAULT;
})();
// the line being typed in, and what it shows at this moment
let typingId: string | null = null;
let typingText = "";
let typeTimer: number | undefined;
let pendingFirst = false;

const live = () => doc.revs[doc.revs.length - 1];
const revById = (id: string) => doc.revs.find((r) => r.id === id)!;
const revIndex = (id: string) => doc.revs.findIndex((r) => r.id === id);
const visibleRevs = () => (mode === "banked" ? doc.revs.filter((r) => r.banked) : doc.revs);

function markDirty() {
  if (shared) return;
  dirty = true;
  doc.updatedAt = Date.now();
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, 300);
  renderChrome();
}

function save() {
  if (shared) return;
  saveStore();
  savedAt = new Date();
  dirty = false;
  renderChrome();
}

// ---------- editor dom ----------

let stageEl: HTMLElement;
let streamEl: HTMLElement;
let railDotsEl: HTMLElement;
let hintsEl: HTMLElement;
let titleEl: HTMLElement;
let revLabelEl: HTMLElement;
let bankedCountEl: HTMLElement;
let statusEl: HTMLElement;
let tapeCountEl: HTMLElement;
let tapeEl: HTMLElement;

type RowEls = {
  row: HTMLElement;
  sentence: HTMLElement;
  note: HTMLElement;
  hint: HTMLElement;
  marks: SVGSVGElement;
  revno: HTMLElement;
  struck: boolean;
  underlined: boolean;
  sig: string;
};

let rows = new Map<string, RowEls>();

function mountEditor(d: Doc, opts: { shared?: boolean } = {}) {
  view = "editor";
  shared = !!opts.shared;
  app.classList.toggle("is-shared", shared);
  doc = d;
  mode = "edit";
  focusId = live().id;
  savedAt = null;
  dirty = false;
  rows = new Map();

  app.innerHTML = `
    <header class="topbar">
      <div class="crumbs">
        <a class="home" href="#/"><img class="mark" src="${MARK}" alt="" />Revisions</a>
        <span>/</span>
        ${opts.shared ? `<span class="group-crumb">Replay</span><span>/</span>` : getGroup(d.groupId) ? `<span class="group-crumb">${escapeHtml(getGroup(d.groupId)!.name)}</span><span>/</span>` : ""}
        <span class="title" contenteditable="${opts.shared ? "false" : "plaintext-only"}" spellcheck="false" data-placeholder="Untitled"></span>
      </div>
      <div class="counter">
        <span class="rev-label"></span>
        <span class="banked-count" title="Show banked only (⌘⇧B)"></span>
        <span class="tape-count" title="Show or hide the tape (⌘⇧L)"></span>
        <span class="status"></span>
        ${opts.shared ? `<button type="button" class="speed-toggle" title="Playback speed (S)"></button><button type="button" class="play-toggle" title="Play or pause (Space)"></button>` : ""}
        <button type="button" class="theme-toggle" title="Dark or light, for this draft only (⌘⇧D)"></button>
      </div>
    </header>
    <main class="stage">
      <div class="rail"><div class="rail-line"></div><div class="rail-dots"></div></div>
      <div class="stream"></div>
      <div class="tape" aria-label="Taped words"></div>
    </main>
    <footer class="footer"><div class="hints"></div></footer>
  `;
  const $ = <T extends HTMLElement>(sel: string) => app.querySelector(sel) as T;
  stageEl = $(".stage");
  streamEl = $(".stream");
  railDotsEl = $(".rail-dots");
  hintsEl = $(".hints");
  titleEl = $(".title");
  revLabelEl = $(".rev-label");
  bankedCountEl = $(".banked-count");
  statusEl = $(".status");
  tapeCountEl = $(".tape-count");
  tapeEl = $(".tape");

  // an unnamed draft shows its opening words as a placeholder, not text, so a click lands the caret at the start and typing names it
  titleEl.textContent = unnamed(doc) ? "" : doc.title;
  setPageTitle(displayTitle(doc));
  titleEl.addEventListener("input", () => {
    doc.title = titleEl.textContent?.trim() || "Untitled";
    setPageTitle(displayTitle(doc));
    markDirty();
  });
  bankedCountEl.addEventListener("click", () => toggleBankedOnly());
  tapeCountEl.addEventListener("pointerdown", (e) => e.preventDefault()); // keep the caret where it is
  tapeCountEl.addEventListener("click", () => toggleTape());
  const themeEl = $(".theme-toggle");
  themeEl.addEventListener("pointerdown", (e) => e.preventDefault()); // keep the caret where it is
  themeEl.addEventListener("click", () => toggleTheme());
  app.querySelector(".play-toggle")?.addEventListener("click", () => togglePlay());
  app.querySelector(".speed-toggle")?.addEventListener("click", () => cycleSpeed());
  applyTheme();
  applyCase();

  // clicking empty stage puts you back on the live line
  stageEl.addEventListener("mousedown", (e) => {
    if (e.target === stageEl || e.target === streamEl) {
      e.preventDefault();
      goLatest();
    }
  });

  // keep the editable's focus (and the soft keyboard) when tapping an action
  hintsEl.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement).closest("button")) e.preventDefault();
  });
  hintsEl.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-act]");
    if (b) runAction(b.dataset.act as Action);
  });

  if (shared) {
    // a replay opens on the first line and, after a beat, starts walking forward
    mode = "browse";
    focusId = doc.revs[0].id;
    typingId = focusId;
    typingText = "";
    pendingFirst = true;
    render({ instant: true });
    renderTape();
    window.clearTimeout(playTimer);
    playTimer = window.setTimeout(play, 900);
    return;
  }
  render({ instant: true });
  renderTape();
  focusLive(live().text ? "start" : "end");
}

function makeRow(rev: Rev): RowEls {
  const row = document.createElement("div");
  row.className = "row";
  row.dataset.id = rev.id;
  row.innerHTML = `
    <div class="revno"><span class="n"></span></div>
    <div class="sentence" spellcheck="false" data-placeholder="Write."></div>
    <div class="note-slot">
      <div class="note" contenteditable="plaintext-only" spellcheck="false"></div>
      <div class="restore-hint"><kbd>↵</kbd><span></span></div>
    </div>
    <svg class="marks" aria-hidden="true"></svg>
  `;
  const els: RowEls = {
    row,
    sentence: row.querySelector(".sentence")!,
    note: row.querySelector(".note")!,
    hint: row.querySelector(".restore-hint")!,
    marks: row.querySelector(".marks")!,
    revno: row.querySelector(".revno")!,
    struck: false,
    underlined: false,
    sig: "",
  };
  els.sentence.textContent = rev.text;
  els.note.textContent = rev.note;

  els.sentence.addEventListener("input", () => {
    if (rev.id !== live().id) return;
    rev.text = els.sentence.textContent ?? "";
    markDirty();
    scheduleLayout();
  });
  els.note.addEventListener("input", () => {
    rev.note = els.note.textContent ?? "";
    markDirty();
    scheduleLayout();
  });
  els.note.addEventListener("focus", () => {
    if (focusId !== rev.id) setFocus(rev.id, false);
    renderChrome();
  });
  els.note.addEventListener("blur", () => renderChrome());
  els.sentence.addEventListener("focus", () => renderChrome());
  els.sentence.addEventListener("blur", () => renderChrome());

  row.addEventListener("mousedown", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest(".note")) return; // let the note take focus on its own
    if (rev.id === live().id && mode !== "banked") {
      if (mode !== "edit") goLatest();
      return; // native caret placement
    }
    e.preventDefault();
    browseTo(rev.id);
  });

  return els;
}

// ---------- rendering ----------

let layoutScheduled = false;
function scheduleLayout() {
  if (layoutScheduled) return;
  layoutScheduled = true;
  requestAnimationFrame(() => {
    layoutScheduled = false;
    if (view === "editor") layout();
  });
}

function render(opts: { instant?: boolean } = {}) {
  const visible = visibleRevs();
  const visibleIds = new Set(visible.map((r) => r.id));
  const liveRev = live();
  const focusPos = visible.findIndex((r) => r.id === focusId);

  for (const rev of doc.revs) {
    if (!rows.has(rev.id)) rows.set(rev.id, makeRow(rev));
  }
  for (const [id, els] of rows) {
    if (!doc.revs.some((r) => r.id === id)) {
      els.row.remove();
      rows.delete(id);
    }
  }
  doc.revs.forEach((rev, i) => {
    const els = rows.get(rev.id)!;
    if (streamEl.children[i] !== els.row) streamEl.insertBefore(els.row, streamEl.children[i] ?? null);
  });

  doc.revs.forEach((rev, i) => {
    const els = rows.get(rev.id)!;
    els.revno.querySelector(".n")!.textContent = String(i + 1);
    const isLive = rev.id === liveRev.id;
    const isFocus = rev.id === focusId;
    const pos = visible.findIndex((r) => r.id === rev.id);
    const hidden = !visibleIds.has(rev.id);

    els.row.classList.toggle("is-hidden", hidden);
    els.row.classList.toggle("is-live", isLive);
    els.row.classList.toggle("is-focus", isFocus);
    els.row.classList.toggle("is-banked", rev.banked);
    els.sentence.contentEditable = isLive && mode !== "banked" && !shared ? "plaintext-only" : "false";
    els.note.contentEditable = shared ? "false" : "plaintext-only";
    const text = shownText(rev);
    if (els.sentence.textContent !== text && document.activeElement !== els.sentence) {
      els.sentence.textContent = text;
    }
    els.row.classList.toggle("is-typing", rev.id === typingId);
    if (els.note.textContent !== rev.note && document.activeElement !== els.note) {
      els.note.textContent = rev.note;
    }

    const d = hidden ? 0 : Math.abs(pos - focusPos);
    // in a replay the lines past the one you are on have not been written yet
    const future = shared && i > revIndex(focusId);
    els.row.classList.toggle("is-future", future);
    // only the line you are on is at full strength; everything else sits well back
    const opacity = future ? 0 : d === 0 ? 1 : 0.1;
    const blur = d <= 1 ? 0 : d === 2 ? 0.5 : d === 3 ? 1 : 1.5;
    els.row.style.opacity = String(opacity);
    els.row.style.filter = blur ? `blur(${blur}px)` : "none";

    const showRestore = !shared && mode !== "edit" && isFocus && !rev.note && document.activeElement !== els.note;
    els.row.classList.toggle("show-restore", showRestore);
    if (showRestore) {
      els.hint.querySelector("span")!.textContent =
        mode === "banked" ? `Continue from here as rev ${pad(doc.revs.length + 1)}` : `Restore as rev ${pad(doc.revs.length + 1)}`;
    }
  });

  stageEl.classList.toggle("has-below", mode !== "edit" && focusPos < visible.length - 1);

  renderRail();
  renderChrome();
  if (opts.instant) {
    streamEl.classList.add("no-anim");
    railDotsEl.classList.add("no-anim");
  }
  layout();
  if (opts.instant) {
    void streamEl.offsetHeight;
    streamEl.classList.remove("no-anim");
    railDotsEl.classList.remove("no-anim");
  }
}

/** How far the rail's wave reaches either side of the focused revision, in ticks. */
const RAIL_REACH = 8;

function renderRail() {
  const visible = visibleRevs();
  const liveRev = live();
  const focusPos = visible.findIndex((r) => r.id === focusId);
  // ticks persist across renders, keyed by revision, so a change of focus animates each dash
  // from its old length to its new one rather than snapping
  const existing = new Map(Array.from(railDotsEl.children).map((t) => [(t as HTMLElement).dataset.id!, t as HTMLElement]));
  const keep = new Set<string>();
  visible.forEach((rev, pos) => {
    const n = revIndex(rev.id) + 1;
    let tick = existing.get(rev.id);
    if (!tick) {
      tick = document.createElement("div");
      tick.className = "tick";
      tick.dataset.id = rev.id;
      tick.innerHTML = `<div class="dot"></div><span class="num"></span>`;
      const id = rev.id;
      tick.addEventListener("mousedown", (e) => {
        e.preventDefault();
        if (id === live().id && mode !== "banked") goLatest();
        else browseTo(id);
      });
    }
    keep.add(rev.id);
    tick.classList.toggle("is-banked", rev.banked);
    tick.classList.toggle("is-focus", rev.id === focusId);
    tick.classList.toggle("is-latest", rev.id === liveRev.id && rev.id !== focusId);
    tick.classList.toggle("is-future", shared && revIndex(rev.id) > revIndex(focusId));
    // the dashes swell towards the line you are on and settle back to plain ticks beyond the reach,
    // a cosine bell so the wave has no corners: 1 at the focus, 0 at the edge
    const d = Math.abs(pos - focusPos);
    const near = d < RAIL_REACH ? (1 + Math.cos((Math.PI * d) / RAIL_REACH)) / 2 : 0;
    tick.style.setProperty("--near", near.toFixed(3));
    // a banked tick carries its sentence instead of its number, so the rail reads as a list of keepers
    const label = rev.banked && rev.text.trim() ? rev.text.trim() : pad(n);
    const num = tick.querySelector(".num") as HTMLElement;
    if (num.textContent !== label) num.textContent = label;
    tick.title = rev.text || `Rev ${pad(n)}`;
    railDotsEl.appendChild(tick); // appending an existing tick just moves it into place
  });
  for (const [id, tick] of existing) if (!keep.has(id)) tick.remove();
}

function activeKind(): "sentence" | "note" | "tape" | "chrome" | "none" {
  const a = document.activeElement as HTMLElement | null;
  if (!a) return "none";
  if (a.classList.contains("sentence")) return "sentence";
  if (a.classList.contains("note")) return "note";
  if (a.classList.contains("tape-note")) return "tape";
  if (a.closest(".crumbs")) return "chrome";
  return "none";
}

function renderChrome() {
  if (view !== "editor") return;
  if (unnamed(doc)) {
    // the provisional name follows the first sentence as it is typed
    titleEl.dataset.placeholder = autoTitle(doc) || "Untitled";
    setPageTitle(displayTitle(doc));
  }
  const total = doc.revs.length;
  const n = revIndex(focusId) + 1;
  const banked = doc.revs.filter((r) => r.banked).length;
  const focusRev = revById(focusId);

  revLabelEl.textContent = mode === "edit" ? `Rev ${pad(total)}` : `Rev ${pad(n)} of ${pad(total)}`;
  bankedCountEl.textContent = mode === "banked" ? "Viewing banked" : `${banked} banked`;
  bankedCountEl.classList.toggle("is-on", mode === "banked");
  const taped = tape().filter(Boolean).length;
  tapeCountEl.textContent = taped ? `${taped} on tape` : "";
  tapeCountEl.classList.toggle("is-off", !!doc.tapeHidden);
  const saved = dirty ? "Unsaved" : savedAt ? `Saved ${savedAt.getHours()}:${pad(savedAt.getMinutes())}` : "";
  statusEl.textContent = flash ?? (shared ? "" : mode === "browse" ? "Browsing" : saved);
  if (shared) {
    const playEl = app.querySelector<HTMLButtonElement>(".play-toggle");
    if (playEl) {
      playEl.innerHTML = createElement(playing ? Pause : Play, { width: 14, height: 14, "stroke-width": 1.75, fill: "currentColor" }).outerHTML;
      playEl.setAttribute("aria-label", playing ? "Pause" : "Play");
    }
    const speedEl = app.querySelector<HTMLButtonElement>(".speed-toggle");
    if (speedEl) speedEl.textContent = speedLabel();
  }

  const kind = activeKind();
  if (touch) {
    renderActions(kind);
    return;
  }
  let hints: [string, string][];
  if (shared) {
    hints = [
      ["Space", playing ? "Pause" : "Play"],
      ["S", `${speedLabel()} speed`],
      ["↑ ↓", "Scrub"],
      ["⌘ ↑ ↓", "First / last"],
      ["↵", mine() ? "Open the draft" : "Save a copy"],
      ["Esc", mine() ? "Back to the draft" : "Dashboard"],
    ];
  } else if (kind === "tape") {
    const empty = !(document.activeElement as HTMLElement).textContent;
    hints = [
      ["↵", "Done"],
      ...(tape().length < TAPE_MAX || empty ? [["⇧Tab", "Another strip"] as [string, string]] : []),
      ...(empty ? [["⌫", "Peel it off"] as [string, string]] : []),
      ["Esc", "Back to sentence"],
    ];
  } else if (mode === "edit" && kind === "note") {
    hints = [
      ["↵", "Next revision"],
      ["Tab", "Back to sentence"],
      ["⌘B", focusRev.banked ? "Unbank" : "Bank"],
      ["Esc", "Back to sentence"],
    ];
  } else if (mode === "edit") {
    hints = [
      ["↵", "New revision"],
      ["⌘↵", "Blank revision"],
      ["⌥ ← →", "Hop words"],
      ["⌃⌥ ← →", "First / last word"],
      ["Tab", "Note"],
      ["⇧Tab", "Tape"],
      ["⌘B", focusRev.banked ? "Unbank" : "Bank"],
      ["↑ ↓", "Browse"],
      ["⌘⇧B", "View banked"],
      ["Esc", "Dashboard"],
    ];
  } else if (mode === "browse") {
    hints = [
      ["↵", "Restore as latest"],
      ["↑ ↓", "Browse"],
      ["⌘ ↑ ↓", "First / latest"],
      ["Esc", "Back to latest"],
      ["B", focusRev.banked ? "Unbank" : "Bank"],
      ["Tab", focusRev.note ? "Edit note" : "Note"],
    ];
  } else {
    hints = [
      ["↵", "Continue from here"],
      ["Tab", focusRev.note ? "Edit note" : "Note"],
      ["B", "Unbank"],
      ["↑ ↓", "Browse"],
      ["⌘ ↑ ↓", "First / last"],
      ["Esc", "All revisions"],
    ];
  }
  hints.push(["⌘K", "Commands"]);
  hintsEl.innerHTML = hints.map(([k, l]) => `<div class="hint"><kbd>${k}</kbd><span>${l}</span></div>`).join("");
}

type Action = "bank" | "note" | "done" | "bankedOnly" | "restore" | "latest" | "all" | "theme" | "commands" | "play" | "keep" | "leave" | "speed";

function renderActions(kind: ReturnType<typeof activeKind>) {
  const focusRev = revById(focusId);
  const bankLabel = focusRev.banked ? "Unbank" : "Bank";
  const anyBanked = doc.revs.some((r) => r.banked);
  let actions: [Action, string, boolean?][];
  if (shared) {
    actions = [
      ["play", playing ? "Pause" : "Play", true],
      ["speed", speedLabel()],
      ["keep", mine() ? "Open the draft" : "Save a copy"],
      ["leave", mine() ? "Back" : "Dashboard"],
    ];
  } else if (mode === "edit" && kind === "note") {
    actions = [
      ["done", "Done"],
      ["bank", bankLabel],
    ];
  } else if (mode === "edit") {
    actions = [
      ["bank", bankLabel],
      ["note", focusRev.note ? "Edit note" : "Note"],
      ["bankedOnly", "View banked", anyBanked],
    ];
  } else if (mode === "browse") {
    actions = [
      ["restore", "Restore", true],
      ["latest", "Latest"],
      ["bank", bankLabel],
      ["note", focusRev.note ? "Edit note" : "Note"],
    ];
  } else {
    actions = [
      ["restore", "Continue from here", true],
      ["all", "All revisions"],
      ["bank", "Unbank"],
      ["note", focusRev.note ? "Edit note" : "Note"],
    ];
  }
  actions.push(["commands", "More…"]);
  hintsEl.innerHTML = actions
    .filter(([a, , show]) => a !== "bankedOnly" || show)
    .map(([a, l, primary]) => `<button type="button" class="act${primary && a !== "bankedOnly" ? " is-primary" : ""}" data-act="${a}">${l}</button>`)
    .join("");
}

function runAction(a: Action) {
  switch (a) {
    case "bank":
      toggleBank();
      break;
    case "note":
      if (activeKind() === "note") break;
      focusNote();
      break;
    case "done":
      if (mode === "edit") focusLive("end");
      else (document.activeElement as HTMLElement | null)?.blur();
      renderChrome();
      break;
    case "bankedOnly":
    case "all":
      toggleBankedOnly();
      break;
    case "restore":
      restore();
      break;
    case "latest":
      goLatest();
      break;
    case "theme":
      toggleTheme();
      break;
    case "commands":
      openCommands();
      break;
    case "play":
      togglePlay();
      break;
    case "speed":
      cycleSpeed();
      break;
    case "keep":
      keepCopy();
      break;
    case "leave":
      leaveReplay();
      break;
  }
}

// ---------- layout: centering, marks ----------

function layout() {
  const els = rows.get(focusId);
  if (!els) return;
  const centre = els.row.offsetTop + els.row.offsetHeight / 2;
  streamEl.style.transform = `translateY(${Math.round(-centre)}px)`;

  const ticks = Array.from(railDotsEl.children) as HTMLElement[];
  const focusTick = ticks.find((t) => t.classList.contains("is-focus"));
  if (focusTick) {
    const c = focusTick.offsetTop + focusTick.offsetHeight / 2;
    railDotsEl.style.transform = `translateY(${Math.round(-c)}px)`;
  }

  for (const rev of doc.revs) drawMarks(rev);
}

/** Visual line boxes of a text element, in the row's coordinate space. */
function lineRects(el: HTMLElement, origin: DOMRect): DOMRect[] {
  const range = document.createRange();
  range.selectNodeContents(el);
  const lines: DOMRect[] = [];
  for (const r of Array.from(range.getClientRects())) {
    if (r.width < 1 || r.height < 1) continue;
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.top - r.top) < 6) {
      const left = Math.min(last.left, r.left);
      const right = Math.max(last.right, r.right);
      lines[lines.length - 1] = new DOMRect(left, last.top, right - left, Math.max(last.height, r.height));
    } else {
      lines.push(new DOMRect(r.left, r.top, r.width, r.height));
    }
  }
  return lines.map((l) => new DOMRect(l.left - origin.left, l.top - origin.top, l.width, l.height));
}

/** Deterministic wobble so a mark keeps its shape across re-renders. */
function wobble(seed: string, i: number): number {
  let h = 2166136261;
  for (const ch of seed + i) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h >>> 0) % 1000) / 1000 - 0.5;
}

function strokePath(x0: number, x1: number, y: number, seed: string): string {
  const w = x1 - x0;
  const n = Math.max(2, Math.round(w / 180));
  let d = `M ${x0.toFixed(1)} ${(y + wobble(seed, 0) * 6).toFixed(1)}`;
  for (let i = 1; i <= n; i++) {
    const x = x0 + (w * i) / n;
    const cx = x0 + (w * (i - 0.5)) / n;
    const cy = y + wobble(seed, i * 2) * 10;
    const ey = y + wobble(seed, i * 2 + 1) * 6;
    d += ` Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x.toFixed(1)} ${ey.toFixed(1)}`;
  }
  return d;
}

/**
 * Where the middle of a capital and the baseline sit within a line's inline box, as
 * fractions of its height. Futura Now carries tall ascender metrics, so its caps sit
 * lower in the box than Archivo's; measured once per font so the strike goes through
 * the letters and the underline hangs just under them.
 */
type FontLines = { mid: number; base: number };
const fontLinesCache = new Map<string, FontLines>();
function fontLines(el: HTMLElement): FontLines {
  const font = getComputedStyle(el).font;
  let f = fontLinesCache.get(font);
  if (!f) {
    f = { mid: 0.53, base: 0.8 };
    const ctx = document.createElement("canvas").getContext("2d");
    if (ctx) {
      ctx.font = font;
      const m = ctx.measureText("H");
      const box = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
      if (box > 0) f = { mid: (m.fontBoundingBoxAscent - m.actualBoundingBoxAscent / 2) / box, base: m.fontBoundingBoxAscent / box };
    }
    fontLinesCache.set(font, f);
  }
  return f;
}

function drawMarks(rev: Rev) {
  const els = rows.get(rev.id)!;
  if (els.row.classList.contains("is-hidden")) return;
  const isLive = rev.id === live().id;
  const isFocusBrowsing = mode !== "edit" && rev.id === focusId;
  const future = shared && revIndex(rev.id) > revIndex(focusId);
  const wantStrike = !isLive && !rev.banked && !isFocusBrowsing && !future && rev.text.trim() !== "";
  const wantUnderline = rev.banked && !future && rev.text.trim() !== "";

  const origin = els.row.getBoundingClientRect();
  const lines = lineRects(els.sentence, origin);
  const sig = lines.map((l) => `${l.left | 0},${l.top | 0},${l.width | 0}`).join("|");
  const geometryChanged = sig !== els.sig;
  els.sig = sig;

  let strikeGroup = els.marks.querySelector<SVGGElement>("g.strikes");
  if (!strikeGroup) {
    strikeGroup = document.createElementNS("http://www.w3.org/2000/svg", "g");
    strikeGroup.setAttribute("class", "strikes");
    els.marks.appendChild(strikeGroup);
  }
  if (wantStrike && (!els.struck || geometryChanged)) {
    const animate = !els.struck;
    const { mid } = fontLines(els.sentence);
    strikeGroup.innerHTML = "";
    lines.forEach((l, i) => {
      const y = l.top + l.height * mid;
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("class", "strike");
      p.setAttribute("d", strokePath(l.left + 2, l.left + l.width + 14, y, rev.id + "s" + i));
      strikeGroup!.appendChild(p);
      const len = p.getTotalLength();
      p.style.strokeDasharray = `${len}`;
      p.style.strokeDashoffset = animate ? `${len}` : "0";
      if (animate) {
        p.style.transitionDelay = `${120 + i * 160}ms`;
        void p.getBoundingClientRect();
        p.style.strokeDashoffset = "0";
      }
    });
    els.struck = true;
  } else if (!wantStrike && els.struck) {
    const paths = Array.from(strikeGroup.querySelectorAll<SVGPathElement>("path"));
    paths.forEach((p, i) => {
      const len = p.getTotalLength();
      p.style.transitionDelay = `${(paths.length - 1 - i) * 120}ms`;
      p.style.strokeDashoffset = `${len}`;
    });
    const group = strikeGroup;
    window.setTimeout(() => {
      if (!els.struck) group.innerHTML = "";
    }, 700 + paths.length * 120);
    els.struck = false;
  }

  let ul = els.marks.querySelector<SVGPathElement>("path.underline");
  const last = lines[lines.length - 1];
  if (wantUnderline && last && (!els.underlined || geometryChanged)) {
    const animate = !els.underlined;
    if (!ul) {
      ul = document.createElementNS("http://www.w3.org/2000/svg", "path");
      ul.setAttribute("class", "underline");
      els.marks.appendChild(ul);
    }
    ul.setAttribute("d", strokePath(last.left + 2, last.left + last.width + 12, last.top + last.height * fontLines(els.sentence).base + 10, rev.id + "u"));
    const len = ul.getTotalLength();
    ul.style.strokeDasharray = `${len}`;
    ul.style.transitionDelay = "0ms";
    ul.style.strokeDashoffset = animate ? `${len}` : "0";
    if (animate) {
      void ul.getBoundingClientRect();
      ul.style.strokeDashoffset = "0";
    }
    els.underlined = true;
  } else if (!wantUnderline && els.underlined && ul) {
    const len = ul.getTotalLength();
    ul.style.transitionDelay = "0ms";
    ul.style.strokeDashoffset = `${len}`;
    const node = ul;
    window.setTimeout(() => {
      if (!els.underlined) node.remove();
    }, 600);
    els.underlined = false;
  }
}

// ---------- actions ----------

function placeCaret(el: HTMLElement, where: "start" | "end") {
  el.focus();
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(where === "start");
  sel.removeAllRanges();
  sel.addRange(range);
}

const placeCaretAtEnd = (el: HTMLElement) => placeCaret(el, "end");

function setFocus(id: string, rerender = true) {
  focusId = id;
  if (rerender) render();
}

function focusLive(where: "start" | "end" = "end") {
  const els = rows.get(live().id)!;
  placeCaret(els.sentence, where);
}

// ---------- word hopping (⌥ ← →) ----------

function selectionOffsets(el: HTMLElement): { text: string; start: number; end: number } {
  const text = el.textContent ?? "";
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) return { text, start: 0, end: 0 };
  const r = sel.getRangeAt(0);
  const pre = document.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(r.startContainer, r.startOffset);
  const start = pre.toString().length;
  return { text, start, end: start + r.toString().length };
}

function pointAt(el: HTMLElement, offset: number): [Node, number] {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let seen = 0;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const len = node.textContent?.length ?? 0;
    if (seen + len >= offset) return [node, offset - seen];
    seen += len;
  }
  return [el, el.childNodes.length];
}

function selectRange(el: HTMLElement, start: number, end: number) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  const [sn, so] = pointAt(el, start);
  const [en, eo] = pointAt(el, end);
  range.setStart(sn, so);
  range.setEnd(en, eo);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Highlight the next or previous whole word so that typing replaces it; `edge` jumps straight to the first or last. */
function hopWord(el: HTMLElement, dir: 1 | -1, edge = false) {
  const { text, start, end } = selectionOffsets(el);
  // words only, so replacing "once," keeps its comma
  const words = Array.from(text.matchAll(/[\p{L}\p{N}'’-]+/gu)).map((m) => ({ s: m.index!, e: m.index! + m[0].length }));
  if (!words.length) return;
  if (edge) {
    const w = dir === 1 ? words[words.length - 1] : words[0];
    selectRange(el, w.s, w.e);
    return;
  }
  const collapsed = start === end;
  const inside = collapsed ? words.find((w) => w.s < start && start < w.e) : undefined;
  let target = inside;
  if (!target) {
    target = dir === 1 ? words.find((w) => w.s >= end) : [...words].reverse().find((w) => w.e <= start);
  }
  if (!target) target = dir === 1 ? words[words.length - 1] : words[0];
  selectRange(el, target.s, target.e);
}

// ---------- replay ----------
// A draft packed into the URL (#/s/…) opens read-only on its first line and walks forward a
// line at a time: each one lands while the one before scrolls up and is struck through, so the
// trail plays like the writing happening. The rail is the scrubber; Space pauses and resumes.

/** The replayed draft is one of yours if the store has it under the same id. */
const mine = () => !!getDoc(doc.id);

/** How long a line stays centred: time enough to read it, a little longer for a keeper. */
function beat(rev: Rev): number {
  const read = 700 + rev.text.trim().length * 32;
  return Math.min(2600, Math.max(1100, read)) + (rev.banked ? 500 : 0);
}

const SPEED_NAMES: Record<number, string> = { 2: "Slow", 4: "Normal", 6: "Fast" };
const speedLabel = () => SPEED_NAMES[speed] ?? `${speed}×`;

function cycleSpeed() {
  speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
  localStorage.setItem(SPEED_KEY, String(speed));
  renderChrome();
}

/** What a row shows: a line being typed in, whatever it has got to. */
const shownText = (rev: Rev) => (rev.id === typingId ? typingText : rev.text);

type EditOp = { at: number; del: string; ins: string };

/** Words and the gaps between them, both kept, so a diff can put the spaces back exactly. */
const pieces = (text: string) => text.split(/(\s+)/).filter(Boolean);

/**
 * The edits that turn `prev` into `cur`, hunk by hunk, from a longest common sequence of
 * words: at each point, what to delete and what to type in its place. `kept` is the share of
 * words that survived, so a rewrite can be told from an edit.
 */
function editOps(prev: string, cur: string): { ops: EditOp[]; kept: number } {
  const a = pieces(prev);
  const b = pieces(cur);
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops: EditOp[] = [];
  let hunk: EditOp | null = null;
  let i = 0;
  let j = 0;
  let at = 0;
  let keptWords = 0;
  const flush = () => {
    if (hunk && (hunk.del || hunk.ins)) ops.push(hunk);
    hunk = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      flush();
      if (/\S/.test(a[i])) keptWords++;
      at += a[i].length;
      i++;
      j++;
    } else if (i < n && (j >= m || dp[i + 1][j] >= dp[i][j + 1])) {
      hunk ??= { at, del: "", ins: "" };
      hunk.del += a[i];
      at += a[i].length; // `at` is where the hunk starts in `prev`, so deleted words count too
      i++;
    } else {
      hunk ??= { at, del: "", ins: "" };
      hunk.ins += b[j];
      j++;
    }
  }
  flush();
  // over the shorter line, so adding a clause to a line, or cutting one from it, still counts as an edit
  const words = Math.min(a.filter((w) => /\S/.test(w)).length, b.filter((w) => /\S/.test(w)).length);
  return { ops, kept: words ? keptWords / words : 0 };
}

/** The pause after a typed character: a shade longer after a space, longer still after a stop. */
const typeGap = (ch: string) => (/[.,;:!?]/.test(ch) ? 150 : ch === " " ? 60 : 34);

/**
 * Type a line in. Return preloads the previous sentence, so most revisions are edits, and the
 * replay shows them that way: the line arrives as the one before, the caret goes to each change
 * in turn, the old words are deleted and the new ones typed in their place. A line that keeps
 * fewer than half the words of the shorter of the two is a rewrite and types in from blank. A little jitter
 * on every pause so it reads as hands rather than a metronome. Simulated, not recorded: nothing
 * about how the line was really typed leaves the writer's machine.
 */
function typeIn(rev: Rev, from: string, done: () => void) {
  window.clearTimeout(typeTimer);
  const diff = from ? editOps(from, rev.text) : { ops: [], kept: 0 };
  const editing = !!from && diff.kept >= 0.5;
  const plan: EditOp[] = editing ? diff.ops : [{ at: 0, del: "", ins: rev.text }];
  let text = editing ? from : "";
  let caret = 0;
  const els = rows.get(rev.id)!;
  typingId = rev.id;
  els.row.classList.add("is-typing");
  const show = () => {
    typingText = text;
    els.sentence.innerHTML = `${escapeHtml(text.slice(0, caret))}<span class="type-caret"></span>${escapeHtml(text.slice(caret))}`;
    scheduleLayout();
  };
  // every frame of the edit, with the pause that comes before it
  const frames: { gap: number; run: () => void }[] = [];
  let shift = 0;
  for (const op of plan) {
    const pos = op.at + shift;
    frames.push({ gap: 180, run: () => { caret = pos; show(); } });
    for (let k = 0; k < Array.from(op.del).length; k++) {
      frames.push({ gap: 24, run: () => { const w = (text.codePointAt(caret) ?? 0) > 0xffff ? 2 : 1; text = text.slice(0, caret) + text.slice(caret + w); show(); } });
    }
    for (const ch of Array.from(op.ins)) {
      frames.push({ gap: typeGap(ch), run: () => { text = text.slice(0, caret) + ch + text.slice(caret); caret += ch.length; show(); } });
    }
    shift += op.ins.length - op.del.length;
  }
  if (editing) frames.push({ gap: 140, run: () => { caret = text.length; show(); } });
  caret = editing ? text.length : 0;
  show();
  let f = 0;
  const tick = () => {
    if (typingId !== rev.id) return;
    if (f >= frames.length) {
      typingId = null;
      els.sentence.textContent = rev.text;
      els.row.classList.remove("is-typing");
      scheduleLayout();
      done();
      return;
    }
    frames[f++].run();
    const gap = f < frames.length ? frames[f].gap : 220;
    typeTimer = window.setTimeout(tick, (gap * (0.75 + Math.random() * 0.5)) / speed);
  };
  typeTimer = window.setTimeout(tick, (frames[0]?.gap ?? 220) / speed);
}

/** Stop typing and show the whole line at once. */
function settleTyping() {
  window.clearTimeout(typeTimer);
  if (!typingId) return;
  const els = rows.get(typingId);
  const rev = doc.revs.find((r) => r.id === typingId);
  typingId = null;
  if (els && rev) {
    els.sentence.textContent = rev.text;
    els.row.classList.remove("is-typing");
    scheduleLayout();
  }
}

/** Land on a line and type it in, as an edit of the one before, then dwell on it before the next. */
function landLine(rev: Rev) {
  const visible = visibleRevs();
  const pos = visible.findIndex((r) => r.id === rev.id);
  const from = pos > 0 ? visible[pos - 1].text : "";
  typingId = rev.id;
  typingText = "";
  scrub(rev.id, false);
  typeIn(rev, from, queueStep);
}

/** Move the replay to a line. Done by hand (keys, rail, a click) it also pauses the playback. */
function scrub(id: string, byHand = true) {
  if (byHand) pause();
  if (mode !== "banked") mode = "browse";
  focusId = id;
  (document.activeElement as HTMLElement | null)?.blur();
  render();
}

function play() {
  if (!shared) return;
  const visible = visibleRevs();
  playing = true;
  renderChrome();
  if (pendingFirst) {
    // the opening line is still blank: type it in
    pendingFirst = false;
    landLine(revById(focusId));
  } else if (focusId === visible[visible.length - 1].id) {
    landLine(visible[0]); // at the end: again from the top
  } else {
    queueStep();
  }
}

function queueStep() {
  window.clearTimeout(playTimer);
  playTimer = window.setTimeout(() => {
    const visible = visibleRevs();
    const next = visible[visible.findIndex((r) => r.id === focusId) + 1];
    if (!next) {
      pause();
      return;
    }
    landLine(next);
  }, beat(revById(focusId)) / speed);
}

function pause() {
  window.clearTimeout(playTimer);
  pendingFirst = false;
  settleTyping();
  if (!playing) return;
  playing = false;
  if (view === "editor") renderChrome();
}

const togglePlay = () => (playing ? pause() : play());

/** Esc from a replay: back to the draft if it is yours, else to the dashboard. */
function leaveReplay() {
  location.hash = mine() ? `#/d/${doc.id}` : "#/";
}

/** Return in a replay: open the draft if it is yours, else keep a copy of your own. */
function keepCopy() {
  if (mine()) {
    leaveReplay();
    return;
  }
  const d = newDoc(doc.title);
  if (doc.asTyped) d.asTyped = true;
  d.revs = doc.revs.map((r) => ({ ...newRev(r.text), banked: r.banked, note: r.note }));
  addDoc(d);
  location.hash = `#/d/${d.id}`;
}

/** A word in the top bar's status slot for a moment. */
function flashStatus(msg: string) {
  flash = msg;
  window.clearTimeout(flashTimer);
  renderChrome();
  flashTimer = window.setTimeout(() => {
    flash = null;
    if (view === "editor") renderChrome();
  }, 1800);
}

const shareable = () => doc.revs.some((r) => r.text.trim());

/** Watch this draft's own trail. */
async function playBack() {
  if (!shareable()) {
    flashStatus("Nothing to play yet");
    return;
  }
  save();
  location.hash = `#/s/${await encodeDoc(doc)}`;
}

/** Put a link to the replay on the clipboard. */
async function copyLink() {
  if (!shareable()) {
    flashStatus("Nothing to share yet");
    return;
  }
  const url = shareUrl(await encodeDoc(doc));
  const copied = await navigator.clipboard.writeText(url).then(() => true, () => copyByHand(url));
  flashStatus(copied ? "Link copied" : "Couldn't copy the link");
}

/** The old way to the clipboard, for a browser that refuses the async one: select it in a scratch field and copy. */
function copyByHand(text: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:-100px;left:0;opacity:0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

function sharedKeydown(e: KeyboardEvent) {
  const meta = e.metaKey || e.ctrlKey;
  if (meta && !e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    e.preventDefault();
    const visible = visibleRevs();
    scrub(e.key === "ArrowUp" ? visible[0].id : visible[visible.length - 1].id);
    return;
  }
  if (meta && e.shiftKey && (e.key === "b" || e.key === "B")) {
    e.preventDefault();
    pause();
    toggleBankedOnly();
    return;
  }
  if (meta && e.shiftKey && (e.key === "d" || e.key === "D")) {
    e.preventDefault();
    toggleTheme();
    return;
  }
  if (meta || e.altKey) return;
  switch (e.key) {
    case " ":
      e.preventDefault();
      togglePlay();
      return;
    case "s":
    case "S":
      e.preventDefault();
      cycleSpeed();
      return;
    case "ArrowUp":
    case "ArrowDown":
      e.preventDefault();
      pause();
      step(e.key === "ArrowUp" ? -1 : 1);
      return;
    case "Enter":
      e.preventDefault();
      keepCopy();
      return;
    case "Escape":
      e.preventDefault();
      if (mode === "banked") toggleBankedOnly();
      else leaveReplay();
      return;
  }
}

function replayCommands(): Command[] {
  const dark = effectiveDark(doc);
  return [
    { id: "play", icon: playing ? Pause : Play, label: playing ? "Pause" : "Play", key: "Space", keywords: "replay resume stop", run: () => togglePlay() },
    { id: "speed", icon: Gauge, label: `${speedLabel()} speed`, key: "S", keywords: "speed faster slower rate pace", run: () => cycleSpeed() },
    { id: "keep", icon: Copy, label: mine() ? "Open the draft" : "Save a copy", key: "↵", keywords: "keep import mine", run: () => keepCopy() },
    { id: "share", icon: Link, label: "Copy a link to this replay", keywords: "share url send", run: () => void copyLink() },
    { id: "first", icon: ArrowUp, label: "Go to first revision", key: "⌘↑", run: () => scrub(visibleRevs()[0].id) },
    { id: "last", icon: ArrowDown, label: "Go to last revision", key: "⌘↓", run: () => scrub(visibleRevs()[visibleRevs().length - 1].id) },
    ...(doc.revs.some((r) => r.banked)
      ? [{ id: "banked", icon: CirclePile, label: mode === "banked" ? "Show all revisions" : "View banked only", key: "⌘⇧B", keywords: "filter hide show", run: () => { pause(); toggleBankedOnly(); } }]
      : []),
    { id: "theme", icon: dark ? Sun : Moon, label: dark ? "Light theme" : "Dark theme", key: "⌘⇧D", keywords: "theme invert", run: () => toggleTheme() },
    { id: "home", icon: LayoutGrid, label: "Go to dashboard", keywords: "drafts home back", run: () => { location.hash = "#/"; } },
  ];
}

async function mountShared(payload: string) {
  const d = await decodeDoc(payload);
  if (!location.hash.includes(payload)) return; // moved on while decoding
  if (!d) {
    location.replace("#/");
    return;
  }
  mountEditor(d, { shared: true });
}

// ---------- dark mode ----------
// Two layers: a global setting (defaults to the system preference) and a per-draft
// override on top. A draft with no override follows the global; toggling inside a
// draft sets its own, and setting it back to match the global clears the override.

const THEME_KEY = "revisions:theme";
let globalDark = (() => {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "dark") return true;
  if (saved === "light") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
})();

const effectiveDark = (d: Doc) => d.dark ?? globalDark;

function applyTheme() {
  const dark = view === "editor" ? effectiveDark(doc) : globalDark;
  app.dataset.theme = dark ? "dark" : "light";
  const b = app.querySelector<HTMLButtonElement>(".theme-toggle");
  if (b) {
    // a moon to go dark, a sun to come back
    b.innerHTML = createElement(dark ? Sun : Moon, { width: 16, height: 16, "stroke-width": 1.75 }).outerHTML;
    b.setAttribute("aria-label", dark ? "Switch to light" : "Switch to dark");
    b.title = view === "editor" ? (dark ? "Light theme for this draft (⌘⇧D)" : "Dark theme for this draft (⌘⇧D)") : dark ? "Light theme" : "Dark theme";
  }
}

/** Editor: flip this draft; if that lands on the global setting, drop the override. */
function toggleTheme() {
  const next = !effectiveDark(doc);
  if (next === globalDark) delete doc.dark;
  else doc.dark = next;
  markDirty();
  applyTheme();
  renderChrome();
}

/** Dashboard: flip the whole app. Drafts with their own setting keep it. */
function toggleGlobalTheme() {
  globalDark = !globalDark;
  localStorage.setItem(THEME_KEY, globalDark ? "dark" : "light");
  if (view === "log") mountLog();
  else mountDrafts();
}

// ---------- case ----------
// Ad copy is capitals by default: the display face is set in uppercase, and the words
// underneath keep whatever case they were typed in. ⌘⇧U shows a draft as typed.

function applyCase() {
  app.dataset.case = doc.asTyped ? "typed" : "caps";
}

function toggleCase() {
  if (doc.asTyped) delete doc.asTyped;
  else doc.asTyped = true;
  markDirty();
  applyCase();
  // the lines rewrap, so the strikes and underlines are redrawn to the new geometry
  for (const els of rows.values()) els.sig = "";
  layout();
}

function goLatest() {
  if (shared) {
    scrub(live().id);
    return;
  }
  mode = "edit";
  focusId = live().id;
  render();
  focusLive();
}

function browseTo(id: string) {
  if (shared) {
    scrub(id);
    return;
  }
  const liveRev = live();
  if (id === liveRev.id && mode !== "banked") {
    goLatest();
    return;
  }
  if (mode === "edit") mode = "browse";
  focusId = id;
  (document.activeElement as HTMLElement | null)?.blur();
  render();
}

/**
 * Return commits the live line and starts the next one preloaded with the same
 * words, caret at the start, so the next pass is an edit rather than a retype.
 * ⌘↵ starts the next one blank instead.
 */
function commit(blank = false) {
  const liveRev = live();
  const els = rows.get(liveRev.id)!;
  liveRev.text = (els.sentence.textContent ?? "").trim();
  liveRev.note = (els.note.textContent ?? "").trim();
  if (!liveRev.text) {
    placeCaretAtEnd(els.sentence);
    return;
  }
  const prev = doc.revs[doc.revs.length - 2];
  if (prev && prev.text === liveRev.text && !liveRev.banked && !liveRev.note) {
    if (blank) {
      liveRev.text = "";
      els.sentence.textContent = "";
      markDirty();
      render();
    }
    focusLive(blank ? "end" : "start");
    return;
  }
  els.sentence.textContent = liveRev.text;
  doc.revs.push(newRev(blank ? "" : liveRev.text));
  focusId = live().id;
  mode = "edit";
  markDirty();
  render();
  focusLive(blank ? "end" : "start");
}

function restore() {
  const src = revById(focusId);
  const liveRev = live();
  if (liveRev.text.trim() === "" && liveRev.id !== src.id) {
    liveRev.text = src.text;
    const els = rows.get(liveRev.id)!;
    els.sentence.textContent = src.text;
  } else if (liveRev.id !== src.id) {
    doc.revs.push(newRev(src.text));
  }
  mode = "edit";
  focusId = live().id;
  markDirty();
  render();
  focusLive("start");
}

function toggleBank(id = focusId) {
  const rev = revById(id);
  if (!rev.text.trim()) return;
  rev.banked = !rev.banked;
  markDirty();
  if (mode === "banked" && !rev.banked) {
    const remaining = doc.revs.filter((r) => r.banked);
    if (!remaining.length) {
      mode = "edit";
      focusId = live().id;
    } else {
      const idx = revIndex(id);
      const next = remaining.find((r) => revIndex(r.id) > idx) ?? remaining[remaining.length - 1];
      focusId = next.id;
    }
  }
  render();
}

function toggleBankedOnly() {
  if (mode === "banked") {
    mode = focusId === live().id && !shared ? "edit" : "browse";
    render();
    if (mode === "edit") focusLive();
    return;
  }
  const banked = doc.revs.filter((r) => r.banked);
  if (!banked.length) return;
  mode = "banked";
  if (!revById(focusId).banked) focusId = banked[banked.length - 1].id;
  (document.activeElement as HTMLElement | null)?.blur();
  render();
}

function step(delta: 1 | -1) {
  const visible = visibleRevs();
  const pos = visible.findIndex((r) => r.id === focusId);
  const next = visible[pos + delta];
  if (!next) return;
  if (next.id === live().id && mode === "browse") {
    goLatest();
    return;
  }
  if (mode === "edit") mode = "browse";
  focusId = next.id;
  (document.activeElement as HTMLElement | null)?.blur();
  render();
}

function focusNote(id = focusId) {
  const els = rows.get(id)!;
  placeCaretAtEnd(els.note);
}

/** Where the caret sits inside a wrapped editable: first/last visual line or both. */
function caretEdge(el: HTMLElement): { first: boolean; last: boolean } {
  const sel = window.getSelection();
  if (!el.textContent) return { first: true, last: true };
  if (!sel || !sel.rangeCount) return { first: true, last: true };
  const r = sel.getRangeAt(0).cloneRange();
  r.collapse(true);
  let rect = r.getClientRects()[0];
  if (!rect || rect.height === 0) {
    const probe = document.createRange();
    probe.selectNodeContents(el);
    probe.collapse(false);
    rect = probe.getClientRects()[0] ?? el.getBoundingClientRect();
  }
  const box = el.getBoundingClientRect();
  const lh = parseFloat(getComputedStyle(el).lineHeight) || rect.height;
  return { first: rect.top < box.top + lh * 0.9, last: rect.bottom > box.bottom - lh * 0.9 };
}

// ---------- tape: up to five strips stuck to the left margin ----------
// Words you want to keep in sight while you revise. ⇧Tab from the sentence sticks
// a fresh bit of tape on (or tapes the highlighted words straight off the line);
// ⇧Tab again from the tape adds another. A few words each, capped so the strip
// stays a strip, and they follow the live line down the page.

const TAPE_MAX = 5;
const TAPE_CHARS = 24;
const TILTS = [-2.4, 1.6, -1.2, 2.2, -1.8];
const SHIFTS = [0, -12, -4, -16, -8];
let tapeReturn: { start: number; end: number } | null = null;

const tape = () => doc.tape ?? [];
/** Strips on the page and not folded away or squeezed out by the width. */
const tapeShowing = () => tape().some(Boolean) && !doc.tapeHidden && getComputedStyle(tapeEl).display !== "none";
/** One line of marker: whitespace collapsed, nothing before the first letter, capped so it fits on the tape. */
const cleanWord = (s: string) => Array.from(s.replace(/\s+/g, " ").replace(/^\s+/, "")).slice(0, TAPE_CHARS).join("");
const overLimit = (s: string) => Array.from(s.replace(/\s+/g, " ").replace(/^\s+/, "")).length > TAPE_CHARS;

/** The strip refuses: a quick shake instead of a character count. */
function shakeTape(el: HTMLElement) {
  el.classList.remove("is-shaking");
  void el.offsetWidth;
  el.classList.add("is-shaking");
  el.addEventListener("animationend", () => el.classList.remove("is-shaking"), { once: true });
}

function makeTape(): HTMLElement {
  const el = document.createElement("div");
  el.className = "tape-note";
  el.contentEditable = "plaintext-only";
  el.spellcheck = false;
  el.addEventListener("input", () => {
    if (!el.isConnected) return;
    const raw = el.textContent ?? "";
    const clean = cleanWord(raw);
    if (clean !== raw) {
      el.textContent = clean;
      placeCaretAtEnd(el);
    }
    if (overLimit(raw)) shakeTape(el);
    tape()[Number(el.dataset.i)] = clean.trim();
    markDirty();
  });
  el.addEventListener("focus", () => renderChrome());
  el.addEventListener("blur", () => {
    // a bit of tape with nothing written on it comes straight off
    if (!el.textContent) window.setTimeout(settleTape, 0);
    renderChrome();
  });
  return el;
}

function renderTape() {
  const words = tape();
  tapeEl.classList.toggle("is-hidden", !!doc.tapeHidden || !words.length);
  while (tapeEl.children.length > words.length) tapeEl.lastElementChild!.remove();
  words.forEach((w, i) => {
    let el = tapeEl.children[i] as HTMLElement | undefined;
    if (!el) {
      el = makeTape();
      tapeEl.appendChild(el);
    }
    el.dataset.i = String(i);
    el.style.setProperty("--tilt", `${TILTS[i % TILTS.length]}deg`);
    el.style.setProperty("--shift", `${SHIFTS[i % SHIFTS.length]}px`);
    if (el.textContent !== w && document.activeElement !== el) el.textContent = w;
  });
}

/** Drop the empties and redraw. */
function settleTape() {
  if (view !== "editor") return;
  const kept = tape().filter(Boolean);
  if (kept.length !== tape().length) {
    doc.tape = kept;
    markDirty();
  }
  if (!kept.length) delete doc.tape;
  renderTape();
}

/**
 * ⇧Tab: with words highlighted in the sentence, tape those and stay put; otherwise
 * write on a fresh bit of tape, or the first blank one. At five, the last one.
 */
function addTape() {
  if (getComputedStyle(tapeEl).display === "none") return; // no margin for it at this width
  const kind = activeKind();
  if (doc.tapeHidden) delete doc.tapeHidden;
  const words = (doc.tape ??= []);

  if (kind === "sentence") {
    const sel = selectionOffsets(document.activeElement as HTMLElement);
    tapeReturn = sel;
    const phrase = cleanWord(sel.text.slice(sel.start, sel.end)).trim();
    if (phrase) {
      let i = words.findIndex((w) => !w);
      if (i < 0 && words.length < TAPE_MAX) i = words.push("") - 1;
      if (i < 0) {
        shakeTape(tapeEl.lastElementChild as HTMLElement); // full
        return;
      }
      words[i] = phrase;
      markDirty();
      renderTape();
      const strip = tapeEl.children[i] as HTMLElement;
      strip.classList.remove("is-new");
      void strip.offsetWidth;
      strip.classList.add("is-new");
      if (overLimit(sel.text.slice(sel.start, sel.end))) shakeTape(strip);
      return; // the highlight stays where it is
    }
  }

  let i = words.findIndex((w) => !w);
  if (i < 0) {
    if (words.length < TAPE_MAX) words.push("");
    i = words.length - 1;
  }
  markDirty();
  renderTape();
  placeCaretAtEnd(tapeEl.children[i] as HTMLElement);
}

/** Back to the sentence, caret where it was. */
function finishTape() {
  (document.activeElement as HTMLElement | null)?.blur();
  settleTape();
  if (mode === "edit") {
    const sentence = rows.get(live().id)!.sentence;
    if (tapeReturn) {
      sentence.focus();
      selectRange(sentence, tapeReturn.start, tapeReturn.end);
    } else focusLive();
  }
  tapeReturn = null;
  renderChrome();
}

function removeTape(i: number) {
  tape().splice(i, 1);
  markDirty();
  renderTape();
  const prev = tapeEl.children[i - 1] as HTMLElement | undefined;
  if (prev) placeCaretAtEnd(prev);
  else finishTape();
}

function toggleTape() {
  if (!tape().some(Boolean)) return;
  if (doc.tapeHidden) delete doc.tapeHidden;
  else {
    if (activeKind() === "tape") finishTape();
    doc.tapeHidden = true;
  }
  markDirty();
  renderTape();
}

function tapeKeydown(e: KeyboardEvent) {
  const el = document.activeElement as HTMLElement;
  const i = Number(el.dataset.i);
  switch (e.key) {
    case "Tab":
      e.preventDefault();
      if (e.shiftKey) addTape();
      else finishTape();
      return;
    case "Enter":
    case "Escape":
      e.preventDefault();
      finishTape();
      return;
    case "Backspace":
      if (!el.textContent) {
        e.preventDefault();
        removeTape(i);
      }
      return;
    case "ArrowUp":
    case "ArrowDown": {
      e.preventDefault();
      const next = tapeEl.children[i + (e.key === "ArrowUp" ? -1 : 1)] as HTMLElement | undefined;
      if (next) placeCaretAtEnd(next);
      return;
    }
    case "ArrowRight": {
      // → off the end of a strip goes back across to the sentence
      const { text, start, end } = selectionOffsets(el);
      if (start === end && end === text.length) {
        e.preventDefault();
        finishTape();
      }
      return;
    }
  }
}

// ---------- editor keys ----------

function editorKeydown(e: KeyboardEvent) {
  if (shared) {
    sharedKeydown(e);
    return;
  }
  const kind = activeKind();
  if (kind === "chrome") {
    if (e.key === "Enter" || e.key === "Escape") {
      e.preventDefault();
      (document.activeElement as HTMLElement).blur();
      focusLive();
    }
    return;
  }
  const meta = e.metaKey || e.ctrlKey;

  // ⌃⌥ ← → : jump the highlight to the first / last word
  if (e.ctrlKey && e.altKey && !e.metaKey && (e.key === "ArrowRight" || e.key === "ArrowLeft") && kind === "sentence") {
    e.preventDefault();
    hopWord(document.activeElement as HTMLElement, e.key === "ArrowRight" ? 1 : -1, true);
    return;
  }

  if (meta && (e.key === "b" || e.key === "B")) {
    e.preventDefault();
    if (e.shiftKey) toggleBankedOnly();
    else toggleBank();
    return;
  }
  if (meta && e.key === "Enter") {
    e.preventDefault();
    if (mode === "edit") commit(true);
    else restore();
    return;
  }
  if (meta && e.shiftKey && (e.key === "d" || e.key === "D")) {
    e.preventDefault();
    toggleTheme();
    return;
  }
  if (meta && e.shiftKey && (e.key === "l" || e.key === "L")) {
    e.preventDefault();
    toggleTape();
    return;
  }
  if (meta && e.shiftKey && (e.key === "u" || e.key === "U")) {
    e.preventDefault();
    toggleCase();
    return;
  }
  if (meta && e.shiftKey && (e.key === "p" || e.key === "P")) {
    e.preventDefault();
    void playBack();
    return;
  }
  if (meta && e.shiftKey && (e.key === "s" || e.key === "S") && isLit()) {
    e.preventDefault();
    takeDrag();
    return;
  }
  if (kind === "tape" && !meta && !e.altKey) {
    tapeKeydown(e);
    return;
  }
  // ⌘↑ / ⌘↓ : jump to the very first or the very latest revision
  if (meta && !e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    e.preventDefault();
    const visible = visibleRevs();
    if (e.key === "ArrowUp") browseTo(visible[0].id);
    else if (mode === "banked") browseTo(visible[visible.length - 1].id);
    else goLatest();
    return;
  }
  if (e.altKey && !meta && !e.shiftKey && (e.key === "ArrowRight" || e.key === "ArrowLeft") && kind === "sentence") {
    e.preventDefault();
    hopWord(document.activeElement as HTMLElement, e.key === "ArrowRight" ? 1 : -1);
    return;
  }
  if (meta || e.altKey) return;

  // ← from the very start of the sentence pops the caret out onto the tape
  if (e.key === "ArrowLeft" && !e.shiftKey && kind === "sentence" && tapeShowing()) {
    const { start, end } = selectionOffsets(document.activeElement as HTMLElement);
    if (start === 0 && end === 0) {
      e.preventDefault();
      tapeReturn = { start: 0, end: 0 };
      placeCaretAtEnd(tapeEl.firstElementChild as HTMLElement);
      return;
    }
  }

  switch (e.key) {
    case "Enter": {
      if (e.shiftKey) return;
      e.preventDefault();
      if (mode === "edit") commit();
      else restore();
      return;
    }
    case "Tab": {
      e.preventDefault();
      if (kind === "note") {
        // either direction leaves the note; the sentence is the only place to go
        if (mode === "edit" && focusId === live().id) focusLive();
        else (document.activeElement as HTMLElement | null)?.blur();
        renderChrome();
      } else if (e.shiftKey) {
        addTape();
      } else {
        focusNote();
      }
      return;
    }
    case "Escape": {
      e.preventDefault();
      if (kind === "note") {
        const rev = revById(focusId);
        rev.note = (rows.get(rev.id)!.note.textContent ?? "").trim();
        if (mode === "edit") focusLive();
        else (document.activeElement as HTMLElement | null)?.blur();
        render();
      } else if (mode === "banked") {
        toggleBankedOnly();
      } else if (mode === "browse") {
        goLatest();
      } else if (isLit()) {
        stubOut();
      } else {
        // nothing left to escape from: back to the drafts
        save();
        location.hash = "#/";
      }
      return;
    }
    case "ArrowUp":
    case "ArrowDown": {
      const dir: 1 | -1 = e.key === "ArrowUp" ? -1 : 1;
      if (kind === "sentence" || kind === "note") {
        // inside a note or sentence, only leave once the caret is on its first / last visual line
        const edge = caretEdge(document.activeElement as HTMLElement);
        if ((dir === -1 && !edge.first) || (dir === 1 && !edge.last)) return;
      }
      e.preventDefault();
      step(dir);
      return;
    }
  }

  if (kind === "none" && mode !== "edit") {
    if (e.key === "b" || e.key === "B") {
      e.preventDefault();
      toggleBank();
      return;
    }
    if (e.key.length === 1 && mode === "browse") {
      goLatest();
    }
  }
}

document.addEventListener("keydown", (e) => {
  if (isPaletteOpen()) return; // the bar's own input handles its keys
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === "k" || e.key === "K")) {
    e.preventDefault();
    openCommands();
    return;
  }
  if (view === "editor") editorKeydown(e);
  else if (view === "log") logKeydown(e);
  else draftsKeydown(e);
});

// ---------- command bar ----------
// Everything the keys can do, by name, so nothing in the app needs a mouse or a memory.

function openCommands() {
  const prev = document.activeElement as HTMLElement | null;
  const restore = () => {
    if (view === "editor" && prev && prev !== document.body && app.contains(prev)) prev.focus();
  };
  const commands = view === "editor" ? (shared ? replayCommands() : editorCommands()) : view === "log" ? logCommands() : draftsCommands();
  openPalette(commands, { placeholder: view === "editor" ? "Type a command…" : "Type a command or a draft name…", restore });
}

/** A draft that has not been given a name yet. */
const unnamed = (d: Doc) => !d.title || d.title === "Untitled";

/**
 * A name for a draft nobody has named: the opening words of the first sentence
 * written, up to five and about a line of the crumb, so the dashboard is not a
 * wall of Untitleds. It is never stored; naming the draft replaces it.
 */
function autoTitle(d: Doc): string {
  const first = d.revs.find((r) => r.text.trim());
  if (!first) return "";
  let out = "";
  for (const w of first.text.trim().split(/\s+/)) {
    if (out && `${out} ${w}`.length > 28) break;
    out = out ? `${out} ${w}` : w;
    if (out.split(" ").length >= 5) break;
  }
  return out.replace(/[\s\p{P}]+$/u, "");
}

/** What a draft is called: its own name, or its opening words until it has one. */
const displayTitle = (d: Doc) => (unnamed(d) ? autoTitle(d) || "Untitled" : d.title);

/** The opening words of a draft, so two "Untitled"s can be told apart. */
function draftNote(d: Doc): string {
  const { latest } = lastThree(d);
  const t = latest?.text.trim() ?? "";
  return t.length > 48 ? `${t.slice(0, 48)}…` : t;
}

function otherDrafts(exceptId?: string): Command[] {
  return [...loadStore().docs]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((d) => d.id !== exceptId)
    .map((d) => ({
      id: `open:${d.id}`,
      icon: CornerDownRight,
      label: `Open ${displayTitle(d)}`,
      note: draftNote(d),
      run: () => {
        location.hash = `#/d/${d.id}`;
      },
      crumb: displayTitle(d),
      children: () => draftActions(d),
    }));
}

/**
 * Everything the bar can do to one draft without opening it, reached with Tab on
 * its row: open, rename in place, move between groups, delete.
 */
function draftActions(d: Doc): Command[] {
  const name = displayTitle(d);
  return [
    { id: "open", icon: CornerDownRight, label: "Open", note: draftNote(d), key: "↵", run: () => { location.hash = `#/d/${d.id}`; } },
    { id: "rename", icon: TextCursorInput, label: "Rename", keywords: "title name", prompt: { placeholder: autoTitle(d) || "Untitled", value: unnamed(d) ? "" : d.title, submit: (t) => renameDraft(d, t) } },
    finalCommand(d),
    ...groupCommands(d),
    { id: "delete", icon: Trash, label: `Delete ${name}`, danger: true, keywords: "remove", run: () => deleteDraft(d.id, view === "editor" && doc.id === d.id) },
  ];
}

/** Mark a draft final, or back to a draft. */
function finalCommand(d: Doc, name = ""): Command {
  const what = name ? ` ${name}` : "";
  return d.final
    ? { id: "unfinal", icon: CircleDashed, label: `Mark${what} as a draft`, keywords: "final done keeper unmark", run: () => toggleFinal(d) }
    : { id: "final", icon: CircleCheck, label: `Mark${what} as final`, keywords: "done keeper finished", run: () => toggleFinal(d) };
}

function renameDraft(d: Doc, title: string) {
  d.title = title;
  saveStore();
  if (view === "drafts") mountDrafts();
  else if (doc.id === d.id) mountEditor(d);
}

/**
 * The cigarette. On the menu it wears the sparkle every other app puts on its AI button and
 * calls itself "Activate writing prompts"; what you get is a hand and a lighter. It also
 * answers to "smoke", "cig", "stuck" and the like. Once lit, the drag and the stub-out sit in the list.
 */
function cigaretteCommands(): Command[] {
  if (touch) return [];
  if (!isLit()) {
    return [{ id: "light", icon: Sparkles, label: "Activate writing prompts", keywords: "ai ideas inspire stuck block smoke cig cigarette light one", run: () => lightCigarette(stageEl) }];
  }
  return [
    { id: "drag", icon: Cigarette, label: "Take a drag", key: "⌘⇧S", keywords: "smoke puff cigarette inhale", run: () => takeDrag() },
    { id: "stub", icon: CigaretteOff, label: "Stub it out", key: "Esc", keywords: "smoke cigarette put out extinguish", run: () => stubOut() },
  ];
}

function editorCommands(): Command[] {
  const focusRev = revById(focusId);
  const editing = mode === "edit";
  const dark = effectiveDark(doc);
  const list: Command[] = [];
  if (editing) {
    list.push(
      { id: "new", icon: Circle, label: "New revision", key: "↵", keywords: "next commit", run: () => commit() },
      { id: "blank", icon: CircleDashed, label: "Blank revision", key: "⌘↵", keywords: "empty clear new", run: () => commit(true) },
    );
  } else {
    list.push(
      { id: "restore", icon: Undo2, label: mode === "banked" ? "Continue from here" : "Restore as latest", key: "↵", keywords: "copy", run: () => restore() },
      { id: "latest", icon: ArrowDown, label: "Back to latest", key: "Esc", run: () => goLatest() },
    );
  }
  list.push(
    { id: "bank", icon: CircleDot, label: focusRev.banked ? "Unbank this revision" : "Bank this revision", key: editing ? "⌘B" : "B", keywords: "keep save star", run: () => toggleBank() },
    { id: "note", icon: SquareText, label: focusRev.note ? "Edit note" : "Add a note", key: "Tab", keywords: "margin comment", run: () => focusNote() },
    ...(getComputedStyle(tapeEl).display === "none"
      ? []
      : [{ id: "tape", icon: StickyNote, label: "Tape to the margin", key: "⇧Tab", keywords: "sticky keep word words highlight left", run: () => addTape() }]),
    ...(tape().some(Boolean) && getComputedStyle(tapeEl).display !== "none"
      ? [{ id: "tapetoggle", icon: doc.tapeHidden ? Eye : EyeOff, label: doc.tapeHidden ? "Show the tape" : "Hide the tape", key: "⌘⇧L", keywords: "sticky words toggle", run: () => toggleTape() }]
      : []),
    { id: "banked", icon: CirclePile, label: mode === "banked" ? "Show all revisions" : "View banked only", key: "⌘⇧B", keywords: "filter hide show", run: () => toggleBankedOnly() },
    { id: "first", icon: ArrowUp, label: "Go to first revision", key: "⌘↑", run: () => browseTo(visibleRevs()[0].id) },
    { id: "last", icon: ArrowDown, label: "Go to latest revision", key: "⌘↓", run: () => goLatest() },
    { id: "theme", icon: dark ? Sun : Moon, label: dark ? "Light theme" : "Dark theme", key: "⌘⇧D", keywords: "theme invert", run: () => toggleTheme() },
    { id: "case", icon: doc.asTyped ? CaseUpper : CaseSensitive, label: doc.asTyped ? "Uppercase" : "Original case", key: "⌘⇧U", keywords: "case capitals caps lowercase typed", run: () => toggleCase() },
    finalCommand(doc),
    { id: "play", icon: Play, label: "Play back this draft", key: "⌘⇧P", keywords: "replay watch trail", run: () => void playBack() },
    { id: "share", icon: Link, label: "Copy a link to the replay", keywords: "share url send", run: () => void copyLink() },
    ...cigaretteCommands(),
    { id: "rename", icon: TextCursorInput, label: "Rename this draft", keywords: "title", run: () => placeCaret(titleEl, "end") },
    { id: "newdraft", icon: Plus, label: "New draft", keywords: "create file", run: () => createDraft() },
    { id: "home", icon: LayoutGrid, label: "Go to dashboard", key: "Esc", keywords: "drafts home back", run: () => { save(); location.hash = "#/"; } },
    { id: "log", icon: LineStyle, label: "Every revision", keywords: "log history all sentences", run: () => { save(); location.hash = "#/log"; } },
    ...groupCommands(doc),
    ...otherDrafts(doc.id),
    { id: "delete", icon: Trash, label: "Delete this draft", danger: true, keywords: "remove", run: () => deleteDraft(doc.id, true) },
  );
  return list;
}

function draftsCommands(): Command[] {
  const all = tiles();
  const selectedId = all[draftsFocus]?.dataset.id;
  const selected = selectedId ? getDoc(selectedId) : undefined;
  const list: Command[] = [{ id: "newdraft", icon: Plus, label: "New draft", key: "N", keywords: "create file", run: () => createDraft() }];
  if (selected) {
    list.push({ id: "open", icon: CornerDownRight, label: `Open ${displayTitle(selected)}`, note: draftNote(selected), key: "↵", run: () => { location.hash = `#/d/${selected.id}`; }, crumb: displayTitle(selected), children: () => draftActions(selected) });
  }
  if (selected) list.push({ ...finalCommand(selected, displayTitle(selected)), key: "F" });
  if (loadStore().docs.some((d) => d.final)) {
    list.push(
      finalOnly
        ? { id: "allDrafts", icon: LayoutGrid, label: "Show every draft", keywords: "final filter all", run: () => toggleFinalOnly() }
        : { id: "finalOnly", icon: CircleCheck, label: "Show only final drafts", keywords: "final filter done keepers", run: () => toggleFinalOnly() },
    );
  }
  list.push({ id: "newgroup-top", icon: SquareDashedPlus, label: "New group", key: "G", keywords: "create folder", run: () => createGroup() });
  list.push({ id: "log", icon: LineStyle, label: "Every revision", keywords: "log history all sentences", run: () => { location.hash = "#/log"; } });
  if (selected) list.push(...groupCommands(selected).map((c) => ({ ...c, label: c.label.replace(/^Move to/, `Move ${displayTitle(selected)} to`).replace(/^Remove from/, `Remove ${displayTitle(selected)} from`) })));
  list.push(
    ...otherDrafts(selected?.id),
    { id: "theme", icon: globalDark ? Sun : Moon, label: globalDark ? "Light theme" : "Dark theme", keywords: "theme invert", run: () => toggleGlobalTheme() },
  );
  if (selected) {
    list.push({ id: "delete", icon: Trash, label: `Delete ${displayTitle(selected)}`, note: draftNote(selected), key: "⌫", danger: true, keywords: "remove", run: () => deleteDraft(selected.id) });
  }
  for (const g of groups()) {
    list.push({ id: `delgroup:${g.id}`, icon: Trash, label: `Delete group ${g.name}`, note: "drafts go back to Recents", danger: true, keywords: "remove folder", run: () => { if (window.confirm(`Delete the group “${g.name}”? Its drafts move back to Recents.`)) { removeGroup(g.id); mountDrafts(); } } });
  }
  return list;
}

document.addEventListener("paste", (e) => {
  if (view !== "editor") return;
  const kind = activeKind();
  if (kind !== "sentence" && kind !== "note" && kind !== "tape" && kind !== "chrome") return;
  e.preventDefault();
  let text = (e.clipboardData?.getData("text/plain") ?? "").replace(/\s+/g, " ");
  if (kind === "tape") text = cleanWord(text);
  document.execCommand("insertText", false, text);
});

window.addEventListener("resize", () => {
  for (const els of rows.values()) els.sig = "";
  scheduleLayout();
});
document.fonts?.ready.then(() => {
  if (view !== "editor") return;
  for (const els of rows.values()) els.sig = "";
  render({ instant: true });
});

const vv = window.visualViewport;
if (vv && touch) {
  const fit = () => {
    app.style.height = `${Math.round(vv.height)}px`;
    app.style.transform = `translateY(${Math.round(vv.offsetTop)}px)`;
    scheduleLayout();
  };
  vv.addEventListener("resize", fit);
  vv.addEventListener("scroll", fit);
  fit();
}

// ======================================================================
// Drafts dashboard
// ======================================================================

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Latest written sentence and the two before it, skipping an empty live line. */
function lastThree(d: Doc): { latest?: Rev; prev?: Rev; older?: Rev } {
  const written = d.revs.filter((r) => r.text.trim());
  const n = written.length;
  return { latest: written[n - 1], prev: written[n - 2], older: written[n - 3] };
}

function tileHtml(d: Doc): string {
  const { latest, prev, older } = lastThree(d);
  const banked = d.revs.filter((r) => r.banked).length;
  const count = d.revs.filter((r) => r.text.trim()).length;
  const prevLine = (r: Rev | undefined, cls: string) =>
    r ? `<div class="mini-prev ${cls}${r.banked ? " is-banked" : ""}">${escapeHtml(r.text)}</div>` : "";
  const latestHtml = latest
    ? `<div class="mini-live${latest.banked ? " is-banked" : ""}">${escapeHtml(latest.text)}</div>`
    : `<div class="mini-live is-empty">Write.</div>`;
  const parts = [`${count} ${count === 1 ? "revision" : "revisions"}`];
  if (banked) parts.push(`${banked} banked`);
  parts.push(ago(d.updatedAt));
  return `
    <a class="tile ${effectiveDark(d) ? "is-dark" : "is-light"}${d.asTyped ? " as-typed" : ""}" href="#/d/${d.id}" data-id="${d.id}">
      <div class="mini">
        <div class="mini-stream">${prevLine(older, "is-older")}${prevLine(prev, "")}${latestHtml}</div>
      </div>
      <div class="tile-meta">
        <div class="tile-meta-text">
          <div class="tile-row">
            <span class="tile-title${unnamed(d) ? " is-auto" : ""}">${escapeHtml(displayTitle(d))}</span>
          </div>
          <span class="tile-sub">${parts.join(" · ")}</span>
        </div>
        ${finalButtonHtml(d)}
      </div>
    </a>`;
}

// ---------- final ----------
// A draft you landed on, as against a scrap. A dashed circle on the tile says draft;
// a filled green check says final. Click, F, or the command bar flips it, and the
// "final" count in the top bar filters the dashboard down to the keepers.

let finalOnly = false;

/** A small grey icon for the counts in the top bar, the same marks the command bar uses. */
const countIcon = (icon: IconNode) => createElement(icon, { width: 14, height: 14, "stroke-width": 1.75 }).outerHTML;

/** The toggle on a tile: a dashed circle for a draft, a filled green check for a final one. */
function finalButtonHtml(d: Doc): string {
  const icon = createElement(d.final ? CircleCheck : CircleDashed, { width: 22, height: 22, "stroke-width": 1.75 }).outerHTML;
  const title = d.final ? "Final. Click to mark as a draft (F)" : "Draft. Click to mark as final (F)";
  return `<button type="button" class="tile-final${d.final ? " is-final" : ""}" data-final="${d.id}" title="${title}" aria-pressed="${d.final ? "true" : "false"}" aria-label="${d.final ? "Final" : "Draft"}">${icon}</button>`;
}

function toggleFinal(d: Doc) {
  if (d.final) delete d.final;
  else d.final = true;
  saveStore();
  if (view === "drafts") {
    // redraw for the count in the top bar, keeping the selection and the scroll where they were
    const scroller = app.querySelector<HTMLElement>(".drafts");
    const top = scroller?.scrollTop ?? 0;
    mountDrafts();
    const next = app.querySelector<HTMLElement>(".drafts");
    if (next) next.scrollTop = top;
  }
}

function toggleFinalOnly() {
  finalOnly = !finalOnly;
  mountDrafts();
}

/** One section of the dashboard: a heading and its tiles (or a quiet line when a group is empty). */
function sectionHtml(group: Group | null, docs: Doc[]): string {
  const heading = group
    ? `<h2 class="section-title" contenteditable="plaintext-only" spellcheck="false" data-group="${group.id}" data-placeholder="Untitled group">${escapeHtml(group.name === "Untitled group" ? "" : group.name)}</h2>`
    : `<h2 class="section-title -fixed">Recents</h2>`;
  const body = docs.length
    ? `<div class="tiles">${docs.map(tileHtml).join("")}</div>`
    : `<p class="section-empty">${group ? "No drafts here yet. Move one in from the command bar (⌘K)." : "Nothing recent. New drafts land here."}</p>`;
  return `<section class="section" ${group ? `data-group="${group.id}"` : ""}>${heading}${body}</section>`;
}

/** The browser tab reads the draft's name inside a draft, and the app's name elsewhere. */
function setPageTitle(section?: string) {
  document.title = section ? `${section} · Revisions` : "Revisions";
}

function mountDrafts(focusGroupId?: string) {
  view = "drafts";
  setPageTitle();
  app.dataset.theme = globalDark ? "dark" : "light";
  delete app.dataset.case; // each tile carries its own draft's case
  const all = [...loadStore().docs].sort((a, b) => b.updatedAt - a.updatedAt);
  const finals = all.filter((d) => d.final).length;
  if (!finals) finalOnly = false;
  const docs = finalOnly ? all.filter((d) => d.final) : all;
  const gs = groups();
  const recents = docs.filter((d) => !getGroup(d.groupId));
  // filtering to final: only the sections that have one
  const sections = [
    ...(finalOnly && !recents.length ? [] : [sectionHtml(null, recents)]),
    ...gs.filter((g) => !finalOnly || docs.some((d) => d.groupId === g.id)).map((g) => sectionHtml(g, docs.filter((d) => d.groupId === g.id))),
  ];
  app.innerHTML = `
    <header class="topbar">
      <div class="crumbs"><span class="project"><img class="mark" src="${MARK}" alt="" />Revisions</span></div>
      <div class="counter">
        <span class="with-icon">${countIcon(CircleDashed)}${all.length} ${all.length === 1 ? "draft" : "drafts"}</span>
        ${finals ? `<button type="button" class="counter-toggle with-icon final-filter${finalOnly ? " is-on" : ""}" title="${finalOnly ? "Show every draft" : "Show only final drafts"}">${countIcon(CircleCheck)}${finalOnly ? `Viewing ${finals === 1 ? "final" : "finals"}` : `${finals} ${finals === 1 ? "final" : "finals"}`}</button>` : ""}
        <a class="counter-link with-icon" href="#/log" title="Every revision, across every draft">${countIcon(LineStyle)}${revisionCount()} ${revisionCount() === 1 ? "revision" : "revisions"}</a>
        <button type="button" class="theme-toggle"></button>
        <button type="button" class="act new-group">New group${touch ? "" : "<kbd>G</kbd>"}</button>
        <button type="button" class="act -primary new-draft">New draft${touch ? "" : "<kbd>N</kbd>"}</button>
      </div>
    </header>
    <main class="drafts">
      ${
        docs.length || (gs.length && !finalOnly)
          ? sections.join("")
          : `<div class="drafts-empty"><div class="mini-live is-empty">Write.</div><p>Nothing here yet. Start a draft and rewrite one sentence until it sings.</p></div>`
      }
    </main>
    <footer class="footer"><div class="hints">${
      touch ? `<button type="button" class="act drafts-commands">Commands</button>` : `<div class="hint"><kbd>← ↑ ↓ →</kbd><span>Choose</span></div><div class="hint"><kbd>↵</kbd><span>Open</span></div><div class="hint"><kbd>F</kbd><span>Final</span></div><div class="hint"><kbd>⌫</kbd><span>Delete</span></div><div class="hint"><kbd>N</kbd><span>New draft</span></div><div class="hint"><kbd>G</kbd><span>New group</span></div><div class="hint"><kbd>⌘K</kbd><span>Commands</span></div>`
    }</div></footer>
  `;
  app.querySelector(".new-draft")!.addEventListener("click", createDraft);
  app.querySelector(".new-group")!.addEventListener("click", () => createGroup());
  app.querySelector(".final-filter")?.addEventListener("click", toggleFinalOnly);
  app.querySelectorAll<HTMLButtonElement>(".tile-final").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const d = getDoc(b.dataset.final!);
      if (d) toggleFinal(d);
    });
  });
  app.querySelector(".theme-toggle")!.addEventListener("click", toggleGlobalTheme);
  applyTheme();
  // group headings rename in place: Return or blur saves, Esc puts the old name back
  app.querySelectorAll<HTMLElement>(".section-title[data-group]").forEach((h) => {
    const g = getGroup(h.dataset.group)!;
    h.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        h.blur();
      } else if (e.key === "Escape") {
        e.preventDefault();
        const unnamed = g.name === "Untitled group" && !h.textContent?.trim();
        const empty = !loadStore().docs.some((d) => d.groupId === g.id);
        if (unnamed && empty) {
          // nothing named, nothing in it: Esc takes the group straight back off the page
          removeGroup(g.id);
          mountDrafts();
          return;
        }
        h.textContent = g.name === "Untitled group" ? "" : g.name;
        h.blur();
      }
      e.stopPropagation();
    });
    h.addEventListener("blur", () => {
      g.name = h.textContent?.trim() || "Untitled group";
      saveStore();
    });
  });
  if (focusGroupId) {
    const h = app.querySelector<HTMLElement>(`.section-title[data-group="${focusGroupId}"]`);
    if (h) placeCaret(h, "end");
  }
  app.querySelector(".drafts-commands")?.addEventListener("click", openCommands);
  // hovering moves the keyboard selection too, so the two never disagree
  app.querySelectorAll<HTMLElement>(".tile").forEach((t, i) => {
    t.addEventListener("mouseenter", () => selectTile(i));
  });
  selectTile(Math.min(draftsFocus, docs.length - 1));
}

function deleteDraft(id: string, fromEditor = false) {
  const d = getDoc(id);
  if (!d) return;
  const { latest } = lastThree(d);
  const label = latest ? `“${latest.text.slice(0, 60)}${latest.text.length > 60 ? "…" : ""}”` : d.title;
  if (window.confirm(`Delete ${label}? This can't be undone.`)) {
    removeDoc(d.id);
    if (fromEditor) {
      dirty = false; // nothing left to save
      location.hash = "#/";
    } else if (view === "drafts") mountDrafts();
  }
}

// ---------- keyboard selection of tiles ----------

let draftsFocus = 0;

function tiles(): HTMLElement[] {
  return Array.from(app.querySelectorAll<HTMLElement>(".tile"));
}

function selectTile(i: number) {
  const all = tiles();
  if (!all.length) return;
  draftsFocus = Math.max(0, Math.min(i, all.length - 1));
  all.forEach((t, k) => t.classList.toggle("is-selected", k === draftsFocus));
  const tile = all[draftsFocus];
  // on a section's first row, bring its heading along, so arrowing back up to the top shows "Recents" and not just the tile
  const section = tile.closest(".section");
  const first = section?.querySelector<HTMLElement>(".tile");
  if (section && first && Math.abs(tile.offsetTop - first.offsetTop) < 1) {
    section.querySelector(".section-title")?.scrollIntoView({ block: "nearest" });
  }
  tile.scrollIntoView({ block: "nearest" });
}

/**
 * Up/down by geometry rather than by column count: the nearest row of tiles in that
 * direction, then the tile closest horizontally, so the selection crosses between
 * Recents and the groups below however many tiles each one holds.
 */
function moveVertical(dir: 1 | -1) {
  const all = tiles();
  const cur = all[draftsFocus];
  if (!cur) return;
  const here = cur.getBoundingClientRect();
  const others = all.map((t, i) => ({ i, r: t.getBoundingClientRect() })).filter((c) => (dir > 0 ? c.r.top > here.top + 1 : c.r.top < here.top - 1));
  if (!others.length) return;
  const rowTop = dir > 0 ? Math.min(...others.map((c) => c.r.top)) : Math.max(...others.map((c) => c.r.top));
  const row = others.filter((c) => Math.abs(c.r.top - rowTop) < 1);
  const cx = here.left + here.width / 2;
  const best = row.reduce((a, b) => (Math.abs(b.r.left + b.r.width / 2 - cx) < Math.abs(a.r.left + a.r.width / 2 - cx) ? b : a));
  selectTile(best.i);
}

function createDraft() {
  const d = newDoc();
  addDoc(d);
  location.hash = `#/d/${d.id}`;
}

/** A new group floats to the top of the dashboard with its heading ready to be named. */
function createGroup(withDoc?: Doc) {
  const g = addGroup();
  if (withDoc) {
    withDoc.groupId = g.id;
    saveStore();
  }
  if (view === "editor") {
    save();
    location.hash = "#/";
    // the route change mounts the dashboard; then land in the new heading
    window.setTimeout(() => {
      const h = app.querySelector<HTMLElement>(`.section-title[data-group="${g.id}"]`);
      if (h) placeCaret(h, "end");
    }, 0);
  } else mountDrafts(g.id);
}

function moveToGroup(d: Doc, groupId: string | undefined) {
  if (groupId) d.groupId = groupId;
  else delete d.groupId;
  d.updatedAt = Date.now();
  saveStore();
  if (view === "drafts") mountDrafts();
  else if (doc.id === d.id) mountEditor(d);
}

/** Group commands for one draft: move it into any group, a new one, or out of its group. */
function groupCommands(d: Doc): Command[] {
  const list: Command[] = groups()
    .filter((g) => g.id !== d.groupId)
    .map((g) => ({ id: `move:${g.id}`, icon: SquareDashed, label: `Move to ${g.name}`, keywords: "group", run: () => moveToGroup(d, g.id) }));
  list.push({ id: "newgroup", icon: SquareDashedPlus, label: "Move to a new group", keywords: "group create", run: () => createGroup(d) });
  if (getGroup(d.groupId)) {
    list.push({ id: "ungroup", icon: SquareDashedX, label: `Remove from ${getGroup(d.groupId)!.name}`, keywords: "group recents", run: () => moveToGroup(d, undefined) });
  }
  return list;
}

function draftsKeydown(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if ((document.activeElement as HTMLElement | null)?.isContentEditable) return; // naming a group
  const all = tiles();
  switch (e.key) {
    case "n":
    case "N":
      e.preventDefault();
      createDraft();
      return;
    case "g":
    case "G":
      e.preventDefault();
      createGroup();
      return;
    case "f":
    case "F": {
      const t = all[draftsFocus];
      const d = t && getDoc(t.dataset.id!);
      if (d) {
        e.preventDefault();
        toggleFinal(d);
      }
      return;
    }
    case "ArrowRight":
      e.preventDefault();
      selectTile(draftsFocus + 1);
      return;
    case "ArrowLeft":
      e.preventDefault();
      selectTile(draftsFocus - 1);
      return;
    case "ArrowDown":
      e.preventDefault();
      moveVertical(1);
      return;
    case "ArrowUp":
      e.preventDefault();
      moveVertical(-1);
      return;
    case "Enter": {
      const t = all[draftsFocus];
      if (t) {
        e.preventDefault();
        location.hash = `#/d/${t.dataset.id}`;
      }
      return;
    }
    case "Backspace":
    case "Delete": {
      const t = all[draftsFocus];
      if (t) {
        e.preventDefault();
        deleteDraft(t.dataset.id!);
      }
      return;
    }
  }
}

// ======================================================================
// The log: every revision of every draft, as one flowing record
// ======================================================================

const revisionCount = () => loadStore().docs.reduce((n, d) => n + d.revs.filter((r) => r.text.trim()).length, 0);

function mountLog() {
  view = "log";
  setPageTitle("Every revision");
  app.dataset.theme = globalDark ? "dark" : "light";
  delete app.dataset.case;
  const docs = [...loadStore().docs].filter((d) => d.revs.some((r) => r.text.trim())).sort((a, b) => b.updatedAt - a.updatedAt);
  const rows = docs
    .map((d) => {
      const revs = d.revs
        .filter((r) => r.text.trim())
        .map((r) => `<a class="log-rev${r.banked ? " is-banked" : ""}" href="#/d/${d.id}/${r.id}" title="${r.note ? escapeHtml(r.note) : "Open at this revision"}">${escapeHtml(r.text.trim())}</a>`)
        .join("");
      const banked = d.revs.filter((r) => r.banked).length;
      const count = d.revs.filter((r) => r.text.trim()).length;
      const parts = [`${count} ${count === 1 ? "revision" : "revisions"}`];
      if (banked) parts.push(`${banked} banked`);
      parts.push(ago(d.updatedAt));
      return `<section class="log-entry${d.asTyped ? " as-typed" : ""}">
        <a class="log-meta" href="#/d/${d.id}"><span class="log-title${unnamed(d) ? " is-auto" : ""}">${escapeHtml(displayTitle(d))}</span><span class="log-sub">${parts.join(" · ")}</span></a>
        <p class="log-row">${revs}</p>
      </section>`;
    })
    .join("");
  const n = loadStore().docs.length;
  app.innerHTML = `
    <header class="topbar">
      <div class="crumbs"><a class="home" href="#/"><img class="mark" src="${MARK}" alt="" />Revisions</a><span>/</span><span class="group-crumb">Every revision</span></div>
      <div class="counter">
        <a class="counter-link with-icon" href="#/">${countIcon(CircleDashed)}${n} ${n === 1 ? "draft" : "drafts"}</a>
        <span class="with-icon">${countIcon(LineStyle)}${revisionCount()} ${revisionCount() === 1 ? "revision" : "revisions"}</span>
        <button type="button" class="theme-toggle"></button>
        <button type="button" class="act -primary new-draft">New draft${touch ? "" : "<kbd>N</kbd>"}</button>
      </div>
    </header>
    <main class="log">
      ${rows || `<div class="drafts-empty"><div class="mini-live is-empty">Write.</div><p>Nothing written yet. Every sentence you commit will show up here.</p></div>`}
    </main>
    <footer class="footer"><div class="hints">${
      touch
        ? `<button type="button" class="act drafts-commands">Commands</button>`
        : `<div class="hint"><kbd>Esc</kbd><span>Dashboard</span></div><div class="hint"><kbd>N</kbd><span>New draft</span></div><div class="hint"><kbd>⌘K</kbd><span>Commands</span></div>`
    }</div></footer>
  `;
  app.querySelector(".new-draft")!.addEventListener("click", createDraft);
  app.querySelector(".theme-toggle")!.addEventListener("click", toggleGlobalTheme);
  app.querySelector(".drafts-commands")?.addEventListener("click", openCommands);
  applyTheme();
}

function logKeydown(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "Escape") {
    e.preventDefault();
    location.hash = "#/";
  } else if (e.key === "n" || e.key === "N") {
    e.preventDefault();
    createDraft();
  }
}

function logCommands(): Command[] {
  return [
    { id: "home", icon: LayoutGrid, label: "Go to dashboard", key: "Esc", keywords: "drafts home back", run: () => { location.hash = "#/"; } },
    { id: "newdraft", icon: Plus, label: "New draft", key: "N", keywords: "create file", run: () => createDraft() },
    ...otherDrafts(),
    { id: "theme", icon: globalDark ? Sun : Moon, label: globalDark ? "Light theme" : "Dark theme", keywords: "theme invert", run: () => toggleGlobalTheme() },
  ];
}

// ======================================================================
// Router
// ======================================================================

function route() {
  closePalette(false);
  stubOut(true);
  pause();
  if (view === "editor") save();
  shared = false;
  app.classList.remove("is-shared");
  const s = location.hash.match(/^#\/s\/([A-Za-z0-9_-]+)/);
  if (s) {
    void mountShared(s[1]);
    return;
  }
  if (/^#\/log\b/.test(location.hash)) {
    mountLog();
    return;
  }
  const m = location.hash.match(/^#\/d\/([a-z0-9]+)(?:\/([a-z0-9]+))?/i);
  if (m) {
    const d = getDoc(m[1]);
    if (d) {
      mountEditor(d);
      // a revision in the link opens the draft browsing at that line
      if (m[2] && d.revs.some((r) => r.id === m[2]) && m[2] !== live().id) browseTo(m[2]);
      return;
    }
  }
  mountDrafts();
}

window.addEventListener("hashchange", route);
window.addEventListener("beforeunload", () => {
  if (view === "editor" && dirty) save();
});

// first run: no drafts at all → straight into a fresh one
const boot = loadStore();
if (!location.hash && boot.docs.length === 0) {
  const d = newDoc();
  addDoc(d);
  location.replace(`#/d/${d.id}`);
}
route();
