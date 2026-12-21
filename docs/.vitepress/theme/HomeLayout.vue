<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vitepress";
import DefaultTheme from "vitepress/theme";
import PainCarousel from "./PainCarousel.vue";
import { DEMO, SOURCE_LINK } from "../links";

/**
 * The hero's headline and sub-line. Change the wording here: nothing else on the page depends on it.
 * - `headline`: one entry per line; *stars* mark the words underlined in amber.
 * - `lead`: the first sentence under it, set stronger; `sub` follows it in the same paragraph.
 *   `Backticks` in `sub` mark code.
 */
const HERO = {
  headline: ["*Flexible*", "OData Apps"],
  lead: "Metadata-driven, highly customizable UI.",
  sub: "Works with SAP® OData services, v2 and v4.",
};

/**
 * The three ways, as tier cards. `art` names the illustration in `public/img/paths/`: one transparent
 * `<art>.webp`, or `<art>-light.webp` and `<art>-dark.webp` when `PATH_ART_PER_THEME` is true.
 */
const PATH_ART_PER_THEME = true;
const PATHS = [
  {
    art: "browser",
    label: "Start here",
    name: "Browser app",
    pros: [
      "No server code of your own",
      "Each user's own login",
      "Runs in your SAP ABAP system as a BSP app",
      "Reads, writes and actions, draft-enabled sets included",
    ],
    cons: [
      "Needs one origin: BSP or proxy",
      "No rules of your own on top of the service's",
      "No bulk actions on all matching rows",
    ],
    links: [
      {
        text: "In detail",
        href: "/guide/choose-your-path#path-1",
        label: "Browser app: in detail",
      },
      { text: "Live demo", href: DEMO.browser.app, label: "Live demo: browser app" },
    ],
  },
  {
    art: "moost",
    label: "More control",
    name: "Moost server",
    pros: [
      "Your own users and rules",
      "The service stays hidden",
      "Bulk actions, scripts and jobs",
      "Your own tables next to OData",
    ],
    cons: [
      "A Node.js server to run",
      "SAP's checks and change logs see one technical user",
      "SAP licensing still applies",
    ],
    links: [
      {
        text: "In detail",
        href: "/guide/choose-your-path#path-2",
        label: "Moost server: in detail",
      },
      { text: "Live demo", href: DEMO.moost.app, label: "Live demo: Moost server" },
    ],
  },
  {
    art: "open",
    label: "For services you own",
    name: "Open stack",
    pros: [
      "Data in PostgreSQL, MySQL, SQLite or MongoDB",
      "Runs anywhere, outside SAP CAP's license terms",
      "One group of sets at a time",
      "Your screens come along",
    ],
    cons: [
      "Only for services your team owns",
      "You copy the data, rewrite actions",
      "Needs the Moost server of path 2",
    ],
    links: [
      { text: "In detail", href: "/guide/choose-your-path#path-3", label: "Open stack: in detail" },
      { text: "Migrating from SAP CAP", href: "/from-cap/" },
    ],
  },
];

/** The two demo apps of the "Try the live demo" section: live app and source repo, from links.ts. */
const DEMO_APPS = [
  { name: "Browser app", url: DEMO.browser.app, source: DEMO.browser.source },
  { name: "Moost server", url: DEMO.moost.app, source: DEMO.moost.source },
];
const hostOf = (url) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** Splits `text` at `marker`: [part, marked] pairs, where every second part is the marked one. */
const parts = (text, marker) => text.split(marker).map((part, i) => [part, i % 2 === 1]);

const { Layout } = DefaultTheme;
const route = useRoute();

/** The hero animation loops; WCAG 2.2.2 asks for a way to pause it. */
const paused = ref(false);

/** The agent skill's install command, as in guide/agent-skill.md, and its copy button's state. */
const SKILL_COMMAND = "npx skills add moostjs/atscript-odata";
const copied = ref(false);
let copiedTimer;
async function copySkillCommand() {
  try {
    await navigator.clipboard.writeText(SKILL_COMMAND);
  } catch {
    return;
  }
  copied.value = true;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => (copied.value = false), 1500);
}

function setupReveal() {
  nextTick(() => {
    const items = document.querySelectorAll(".od-reveal");
    if (!("IntersectionObserver" in window)) {
      items.forEach((el) => el.classList.add("is-visible"));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.12 },
    );
    items.forEach((el) => observer.observe(el));
  });
}

onMounted(setupReveal);
watch(() => route.path, setupReveal);

/**
 * "How your $metadata becomes a screen": a fibre bundle behind it (a bitmap) that gathers left of the
 * steps and fans into three streams, one to each pane. Placed from the panes' badges, in the
 * section's own pixels. Amber sparks ride invisible guides along the streams on the panes' 12 s
 * timeline, while the section is on screen and not paused; with reduced motion there are none.
 */
const HOW_LOOP = 12;
/**
 * The bitmap's geometry, as fractions of it: where its streams meet, and the slopes of its upper and
 * lower streams (px down per px right, the same at any scale).
 */
const FIBRES = { ratio: 2400 / 1100, knot: [0.39, 0.49], rise: -0.4, fall: 0.41 };
/** When each stream carries its sparks, as fractions of the loop: just before its pane lights up. */
const HOW_WIRE_WINDOWS = [
  [0.02, 0.09],
  [0.25, 0.32],
  [0.46, 0.54],
];
const HOW_SPARKS = HOW_WIRE_WINDOWS.flatMap(([from, to], wire) =>
  [0, 0.012, 0.024].map((lag, n) => ({
    key: `w${wire}-${n}`,
    path: `how-wire-${wire}`,
    from: from + lag,
    to: to + lag,
  })),
);
const sparkTimes = ({ from, to }) => `0;${from};${to};1`;
const sparkFade = ({ from, to }) =>
  `0;${from};${(from + 0.006).toFixed(3)};${(to - 0.006).toFixed(3)};${to};1`;

const howSection = ref(null);
const howSvg = ref(null);
const wiring = ref({ w: 0, h: 0, wires: [], fibres: null });
const howVisible = ref(false);
const motionOk = ref(false);
const howRunning = computed(() => !paused.value && howVisible.value);
/** The sparks whose guide is drawn at this width. */
const howSparks = computed(() =>
  HOW_SPARKS.filter((spark) => Number(spark.path.at(-1)) < wiring.value.wires.length),
);

function drawWiring() {
  const section = howSection.value;
  if (!section) return;
  const box = section.getBoundingClientRect();
  const at = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left - box.left, y: r.top - box.top, r: r.right - box.left, h: r.height };
  };
  const inner = at(section.querySelector(".section-inner"));
  const steps = at(section.querySelector(".how-steps"));
  // The layer spans the content column and 144px either side.
  const width = inner.r - inner.x + 288;
  const height = width / FIBRES.ratio;
  const left = inner.x - 144;
  const kx = left + FIBRES.knot[0] * width;
  let top;
  let wires = [];
  if (window.matchMedia("(min-width: 1100px)").matches) {
    // The streams meet where pane 2's badge is level with the knot, in the gap before the panes.
    const panes = [...section.querySelectorAll(".pane")].map(at);
    const badge = at(section.querySelectorAll(".pane-step")[1]);
    const ky = badge.y + badge.h / 2;
    top = ky - FIBRES.knot[1] * height;
    // Each spark guide runs from the knot to where its stream reaches a pane's left edge.
    const lower = ky + FIBRES.fall * (panes[1].x - kx);
    const ends = [
      [panes[0].x, ky + FIBRES.rise * (panes[0].x - kx)],
      [panes[1].x, ky],
      lower < panes[1].y + panes[1].h
        ? [panes[1].x, lower]
        : [panes[2].x, ky + FIBRES.fall * (panes[2].x - kx)],
    ];
    wires = ends.map(([x2, y2]) => `M${kx - 12} ${ky} Q${kx + 12} ${ky} ${x2} ${y2}`);
  } else {
    // Stacked: the same layer, fainter, its knot level with the middle of the steps.
    top = steps.y + steps.h / 2 - FIBRES.knot[1] * height;
  }
  wiring.value = {
    w: Math.round(box.width),
    h: Math.round(box.height),
    wires,
    fibres: { left, top, width, height },
  };
  nextTick(syncWiring);
}

/** Keeps the sparks on the panes' timeline, and pauses them with it. */
function syncWiring() {
  const svg = howSvg.value;
  if (!svg?.pauseAnimations) return;
  const anim = howSection.value?.querySelector(".hl-xml")?.getAnimations?.()[0];
  if (typeof anim?.currentTime === "number") {
    svg.setCurrentTime((anim.currentTime / 1000) % HOW_LOOP);
  }
  if (howRunning.value) svg.unpauseAnimations();
  else svg.pauseAnimations();
}
watch(howRunning, syncWiring);

let howResize;
let howSeen;
onMounted(() => {
  motionOk.value = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const section = howSection.value;
  if (!section) return;
  howResize = new ResizeObserver(drawWiring);
  howResize.observe(section);
  howResize.observe(section.querySelector(".how"));
  document.fonts?.ready.then(drawWiring);
  if ("IntersectionObserver" in window) {
    howSeen = new IntersectionObserver(([entry]) => (howVisible.value = entry.isIntersecting));
    howSeen.observe(section);
  } else {
    howVisible.value = true;
  }
});
onBeforeUnmount(() => {
  howResize?.disconnect();
  howSeen?.disconnect();
});

/**
 * Lines of the hero's panes as [class, text] parts: spacing lives in the strings, not the template.
 * A ["wrap", indent] part is a space in the wide stage and a line break plus that indent where the
 * panes stack. The $metadata lines are real CSDL, abridged at the `…`.
 */
const pv = (indent, property, attr, value, hl) => ({
  hl,
  parts: [
    ["t", `${indent}<PropertyValue `],
    ["a", "Property"],
    ["", "="],
    ["s", `"${property}"`],
    ["wrap", `${indent}  `],
    ["a", attr],
    ["", "="],
    ["s", `"${value}"`],
    ["t", "/>"],
  ],
});
const xmlLines = [
  {
    parts: [
      ["t", "<Annotations"],
      ["wrap", "  "],
      ["a", "Target"],
      ["", "="],
      ["s", '"Sales.SalesOrder/SoldToParty"'],
      ["t", ">"],
    ],
  },
  {
    hl: true,
    parts: [
      ["t", "  <Annotation "],
      ["a", "Term"],
      ["", "="],
      ["s", '"Common.ValueList"'],
      ["t", "><Record>"],
    ],
  },
  pv("    ", "CollectionPath", "String", "CustomerVH"),
  { parts: [["k", "    …"]] },
  {
    parts: [
      ["t", "    <Record "],
      ["a", "Type"],
      ["", "="],
      ["s", '"Common.ValueListParameterInOut"'],
      ["t", ">"],
    ],
  },
  pv("      ", "LocalDataProperty", "PropertyPath", "SoldToParty", true),
  pv("      ", "ValueListProperty", "String", "Customer", true),
  { parts: [["t", "    </Record>"]] },
  {
    parts: [
      ["t", "    <Record "],
      ["a", "Type"],
      ["", "="],
      ["s", '"Common.ValueListParameterOut"'],
      ["t", ">"],
    ],
  },
  pv("      ", "LocalDataProperty", "PropertyPath", "SoldToPartyName", true),
  pv("      ", "ValueListProperty", "String", "CustomerName", true),
  {
    parts: [
      ["t", "    </Record>"],
      ["k", " …"],
    ],
  },
];
const asLines = [
  {
    parts: [
      ["k", "export interface "],
      ["ty", "SalesOrder"],
      ["", " {"],
    ],
  },
  {
    parts: [
      ["n", "  @meta.label "],
      ["s", "'Sold-To Party'"],
    ],
  },
  {
    hl: true,
    parts: [
      ["n", "  @ui.valueHelp "],
      ["ty", "CustomerVH"],
      ["", ", "],
      ["s", "'Customer'"],
    ],
  },
  {
    hl: true,
    parts: [
      ["n", "  @ui.valueHelp.fill "],
      ["s", "'SoldToPartyName'"],
      ["", ", "],
      ["s", "'CustomerName'"],
    ],
  },
  {
    parts: [
      ["p", "  SoldToParty"],
      ["", ": "],
      ["ty", "string"],
    ],
  },
  {
    parts: [
      ["p", "  SoldToPartyName"],
      ["", "?: "],
      ["ty", "string"],
    ],
  },
  { parts: [["", "}"]] },
];
</script>

<template>
  <Layout>
    <template #home-hero-before>
      <div class="od-home">
        <!-- ═══════════ Hero ═══════════ -->
        <section class="hero" aria-labelledby="hero-title">
          <div class="hero-inner">
            <div class="hero-copy">
              <p class="hero-kicker">
                OData adapter for <a href="https://atscript.dev">Atscript</a>
              </p>
              <h1 id="hero-title" class="hero-title">
                <span class="hero-headline">
                  <span v-for="(line, i) in HERO.headline" :key="i" class="hero-line"
                    ><template v-for="([text, marked], j) in parts(line, '*')" :key="j"
                      ><span v-if="marked" class="hero-mark">{{ text }}</span
                      ><template v-else>{{ text }}</template></template
                    ></span
                  >
                </span>
              </h1>
              <p class="hero-lead">
                <strong class="hero-lead-first">{{ HERO.lead }}</strong>
                <template v-for="([text, code], j) in parts(HERO.sub, '`')" :key="j"
                  ><code v-if="code">{{ text }}</code
                  ><template v-else>{{ text }}</template></template
                >
              </p>
              <div class="hero-actions">
                <a class="od-btn od-btn-brand" href="/guide/why">Why Atscript OData</a>
                <a class="od-btn od-btn-alt" href="/guide/quick-start">Quick start</a>
                <a class="od-btn od-btn-ghost" :href="DEMO.browser.app">
                  Live demo
                  <svg viewBox="0 0 16 16" aria-hidden="true" class="od-btn-icon od-btn-icon-out">
                    <path d="M6 3.5h6.5V10M12.2 3.8 3.5 12.5" />
                  </svg>
                </a>
              </div>
              <div class="hero-skill">
                <p id="hero-skill-label" class="hero-skill-label">Give your AI agent the skill</p>
                <div class="hero-skill-row">
                  <div class="skill-box" role="group" aria-labelledby="hero-skill-label">
                    <span class="skill-prompt" aria-hidden="true">$</span>
                    <code class="skill-command">{{ SKILL_COMMAND }}</code>
                    <button
                      class="skill-copy"
                      :class="{ 'is-copied': copied }"
                      type="button"
                      aria-label="Copy the install command"
                      @click="copySkillCommand"
                    >
                      <svg v-if="copied" viewBox="0 0 16 16" aria-hidden="true">
                        <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                      </svg>
                      <svg v-else viewBox="0 0 16 16" aria-hidden="true">
                        <rect x="5.5" y="5.5" width="8" height="8" rx="1.6" />
                        <path
                          d="M10.5 3.2V3a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.2"
                        />
                      </svg>
                      <span v-if="copied" aria-hidden="true">Copied</span>
                    </button>
                    <span class="sr-only" role="status" aria-live="polite">{{
                      copied ? "Copied" : ""
                    }}</span>
                  </div>
                  <a class="text-link hero-skill-link" href="/guide/agent-skill">What it does</a>
                </div>
              </div>
            </div>
            <div class="hero-visual" aria-hidden="true">
              <div class="hero-emblem">
                <div class="stream">
                  <img class="stream-img only-light" src="/img/hero-stream-light.webp" alt="" />
                  <img class="stream-img only-dark" src="/img/hero-stream-dark.webp" alt="" />
                </div>
                <img class="hero-logo only-light" src="/logo.svg" width="128" height="128" alt="" />
                <img
                  class="hero-logo only-dark"
                  src="/logo-dark.svg"
                  width="128"
                  height="128"
                  alt=""
                />
              </div>
            </div>
          </div>
        </section>

        <!-- ═══════════ Four pain points ═══════════ -->
        <section class="section section-pains" aria-labelledby="pains-title">
          <div class="section-inner od-reveal">
            <h2 id="pains-title" class="section-title">Four pain points in building OData apps</h2>
            <PainCarousel />
            <a class="text-link pains-foot" href="/guide/why#four-pain-points">Why these four</a>
          </div>
        </section>

        <!-- ═══════════ How $metadata becomes a screen ═══════════ -->
        <section ref="howSection" class="section section-how" aria-labelledby="how-title">
          <div
            v-if="wiring.fibres"
            class="how-fibres"
            :class="{ 'is-paused': !howRunning }"
            :style="{
              left: `${wiring.fibres.left}px`,
              top: `${wiring.fibres.top}px`,
              width: `${wiring.fibres.width}px`,
              height: `${wiring.fibres.height}px`,
            }"
            aria-hidden="true"
          >
            <img class="only-light" src="/img/how-fibres-light.webp" alt="" loading="lazy" />
            <img class="only-dark" src="/img/how-fibres-dark.webp" alt="" loading="lazy" />
          </div>
          <svg
            v-if="wiring.w && motionOk && wiring.wires.length"
            ref="howSvg"
            class="how-wiring"
            :viewBox="`0 0 ${wiring.w} ${wiring.h}`"
            :width="wiring.w"
            :height="wiring.h"
            aria-hidden="true"
          >
            <path
              v-for="(d, i) in wiring.wires"
              :id="`how-wire-${i}`"
              :key="i"
              class="how-guide"
              :d="d"
            />
            <circle
              v-for="spark in howSparks"
              :key="spark.key"
              class="how-spark"
              r="2.5"
              opacity="0"
            >
              <animateMotion
                :dur="`${HOW_LOOP}s`"
                repeatCount="indefinite"
                calcMode="linear"
                keyPoints="0;0;1;1"
                :keyTimes="sparkTimes(spark)"
              >
                <mpath :href="`#${spark.path}`" />
              </animateMotion>
              <animate
                attributeName="opacity"
                :dur="`${HOW_LOOP}s`"
                repeatCount="indefinite"
                values="0;0;1;1;0;0"
                :keyTimes="sparkFade(spark)"
              />
            </circle>
          </svg>
          <div class="section-inner od-reveal">
            <h2 id="how-title" class="section-title">
              How your <code>$metadata</code> becomes a screen
            </h2>
            <div class="how">
              <ol class="how-steps" :class="{ 'is-paused': !howRunning }">
                <li class="how-step how-step-1">
                  <span class="how-num" aria-hidden="true">1</span>
                  <p>
                    <strong>Your service.</strong> The value list is an annotation in its
                    <code>$metadata</code>.
                  </p>
                </li>
                <li class="how-step how-step-2">
                  <span class="how-num" aria-hidden="true">2</span>
                  <p>
                    <strong>Generated.</strong> The same facts become Atscript annotations in
                    <code>sales.as</code>: label, value help, fill.
                  </p>
                </li>
                <li class="how-step how-step-3">
                  <span class="how-num" aria-hidden="true">3</span>
                  <p>
                    <strong>Live form.</strong> Atscript UI renders a working picker from them. No
                    glue code.
                  </p>
                </li>
              </ol>
              <div class="how-stage">
                <div class="stage-wrap">
                  <div class="stage" :class="{ 'is-paused': !howRunning }">
                    <div
                      class="stage-scene"
                      role="img"
                      aria-label="Animation: the Common.ValueList annotation in the $metadata of the service becomes @ui.valueHelp in the generated sales.as model, and then a value-help picker in a live form. Picking customer C-1004 fills Sold-To Party and Sold-To Name."
                    >
                      <svg
                        class="wires"
                        viewBox="0 0 600 700"
                        preserveAspectRatio="xMidYMid meet"
                        aria-hidden="true"
                      >
                        <path class="wire" d="M44 266 C44 306 70 310 102 310" />
                        <path class="wire" d="M150 434 C150 459 184 457 222 457" />
                        <path
                          class="pulse pulse-1"
                          pathLength="100"
                          d="M44 266 C44 306 70 310 102 310"
                        />
                        <path
                          class="pulse pulse-2"
                          pathLength="100"
                          d="M150 434 C150 459 184 457 222 457"
                        />
                        <circle class="socket" cx="44" cy="266" r="4" />
                        <circle class="socket" cx="102" cy="310" r="4" />
                        <circle class="socket" cx="150" cy="434" r="4" />
                        <circle class="socket" cx="222" cy="457" r="4" />
                      </svg>

                      <!-- 1 · $metadata -->
                      <div class="pane pane-xml" aria-hidden="true">
                        <div class="pane-head">
                          <span class="pane-step">1</span>
                          <span class="pane-file">$metadata</span>
                          <span class="pane-kind">your service</span>
                        </div>
                        <div class="pane-code">
                          <div
                            v-for="(line, i) in xmlLines"
                            :key="i"
                            class="ln"
                            :class="line.hl && 'hl hl-xml'"
                          >
                            <template v-for="(part, j) in line.parts" :key="j"
                              ><span v-if="part[0] === 'wrap'" class="wrap"
                                ><span class="wrap-wide">{{ " " }}</span
                                ><span class="wrap-narrow">{{ "\n" + part[1] }}</span></span
                              ><span v-else :class="part[0]">{{ part[1] }}</span></template
                            >
                          </div>
                        </div>
                      </div>

                      <!-- 2 · generated model -->
                      <div class="pane pane-as" aria-hidden="true">
                        <div class="pane-head">
                          <span class="pane-step">2</span>
                          <span class="pane-file">sales.as</span>
                          <span class="pane-kind">generated</span>
                        </div>
                        <div class="pane-code">
                          <div
                            v-for="(line, i) in asLines"
                            :key="i"
                            class="ln"
                            :class="line.hl && 'hl hl-as'"
                          >
                            <span v-for="(part, j) in line.parts" :key="j" :class="part[0]">{{
                              part[1]
                            }}</span>
                          </div>
                        </div>
                      </div>

                      <!-- 3 · live UI -->
                      <div class="pane pane-ui" aria-hidden="true">
                        <div class="pane-head">
                          <span class="pane-step">3</span>
                          <span class="pane-file">Sales order</span>
                          <span class="pane-kind">live form</span>
                        </div>
                        <div class="form">
                          <div class="field">
                            <span class="field-label">Sold-To Party</span>
                            <span class="input">
                              <span class="input-text">
                                <span class="ph">Pick a customer</span>
                                <span class="val val-code">C-1004</span>
                              </span>
                              <span class="vh-btn">
                                <svg viewBox="0 0 16 16" aria-hidden="true">
                                  <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
                                  <path d="M5 6h6M5 8.5h6M5 11h3.5" />
                                </svg>
                              </span>
                            </span>
                          </div>
                          <div class="field">
                            <span class="field-label">Sold-To Name</span>
                            <span class="input input-readonly">
                              <span class="input-text">
                                <span class="ph">&nbsp;</span>
                                <span class="val val-text">Kestrel Medical</span>
                              </span>
                            </span>
                          </div>
                          <div class="field">
                            <span class="field-label">Order Type</span>
                            <span class="input">
                              <span class="input-text">Standard Order</span>
                              <span class="select-caret">
                                <svg viewBox="0 0 16 16" aria-hidden="true">
                                  <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
                                </svg>
                              </span>
                            </span>
                          </div>
                          <div class="field">
                            <span class="field-label">Net Amount</span>
                            <span class="input input-readonly">
                              <span class="input-text">12,480.00 <em>EUR</em></span>
                            </span>
                          </div>
                          <div class="form-foot">
                            <span class="form-btn">Save</span>
                          </div>

                          <div class="picker">
                            <div class="picker-head">
                              <span>Customer</span>
                              <span>Customer Name</span>
                            </div>
                            <div class="picker-row">
                              <span>C-1002</span><span>Brightwater Tools</span>
                            </div>
                            <div class="picker-row picker-row-pick">
                              <span>C-1004</span><span>Kestrel Medical</span>
                            </div>
                            <div class="picker-row">
                              <span>C-1009</span><span>Halvorsen Logistik</span>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
                <div class="stage-foot">
                  <p class="stage-caption">
                    One value list in <code>$metadata</code>, a working picker on screen. No glue
                    code.
                  </p>
                  <button
                    type="button"
                    class="stage-toggle"
                    :aria-pressed="paused"
                    @click="paused = !paused"
                  >
                    <svg v-if="!paused" viewBox="0 0 16 16" aria-hidden="true">
                      <rect x="4" y="3" width="3" height="10" rx="1" />
                      <rect x="9" y="3" width="3" height="10" rx="1" />
                    </svg>
                    <svg v-else viewBox="0 0 16 16" aria-hidden="true">
                      <path
                        d="M5 3.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L5.9 2.7a.6.6 0 0 0-.9.5Z"
                      />
                    </svg>
                    {{ paused ? "Play animation" : "Pause animation" }}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- ═══════════ Three ways ═══════════ -->
        <section class="section section-paths" aria-labelledby="paths-title">
          <div class="section-inner od-reveal">
            <h2 id="paths-title" class="section-title">Three ways to use Atscript OData</h2>
            <ol class="tiers">
              <li v-for="(path, i) in PATHS" :key="path.art" class="tier">
                <div class="tier-art" aria-hidden="true">
                  <template v-if="PATH_ART_PER_THEME">
                    <img
                      class="only-light"
                      :src="`/img/paths/${path.art}-light.webp`"
                      alt=""
                      loading="lazy"
                    />
                    <img
                      class="only-dark"
                      :src="`/img/paths/${path.art}-dark.webp`"
                      alt=""
                      loading="lazy"
                    />
                  </template>
                  <img v-else :src="`/img/paths/${path.art}.webp`" alt="" loading="lazy" />
                </div>
                <p class="tier-label">
                  <span class="tier-num" aria-hidden="true">{{ i + 1 }}</span> {{ path.label }}
                </p>
                <h3 class="tier-name">{{ path.name }}</h3>
                <ul class="tier-list" aria-label="Pros">
                  <li v-for="pro in path.pros" :key="pro" class="tier-pro">
                    <svg class="tier-mark" viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M4 8.4l2.7 2.6L12 5.4" />
                    </svg>
                    {{ pro }}
                  </li>
                </ul>
                <ul class="tier-list tier-cons" aria-label="Cons">
                  <li v-for="con in path.cons" :key="con" class="tier-con">
                    <svg class="tier-mark" viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M5.2 5.2l5.6 5.6M10.8 5.2l-5.6 5.6" />
                    </svg>
                    {{ con }}
                  </li>
                </ul>
                <p class="tier-links">
                  <a
                    v-for="link in path.links"
                    :key="link.href"
                    class="text-link"
                    :href="link.href"
                    :aria-label="link.label"
                    >{{ link.text }}</a
                  >
                </p>
              </li>
            </ol>
            <a class="text-link tiers-foot" href="/guide/choose-your-path#switching-later"
              >What changes when you switch</a
            >
          </div>
        </section>

        <!-- ═══════════ Live demo ═══════════ -->
        <section class="section section-demo" aria-labelledby="demo-title">
          <div class="section-inner od-reveal">
            <div class="demo">
              <div class="demo-copy">
                <h2 id="demo-title" class="section-title">Try the live demo</h2>
                <p class="demo-lead">
                  A coffee roaster's back office on a public OData v4 service, built two ways.
                </p>
                <ul class="demo-apps">
                  <li v-for="app in DEMO_APPS" :key="app.name" class="demo-app">
                    <a class="demo-app-open" :href="app.url">
                      <span class="demo-app-text">
                        <span class="demo-app-name">{{ app.name }}</span>
                        <span class="demo-app-host">{{ hostOf(app.url) }}</span>
                      </span>
                      <svg viewBox="0 0 16 16" aria-hidden="true" class="od-btn-icon-out">
                        <path d="M6 3.5h6.5V10M12.2 3.8 3.5 12.5" />
                      </svg>
                    </a>
                    <a
                      class="demo-app-source"
                      :href="app.source"
                      :aria-label="`${app.name}: source on GitHub`"
                      >Source</a
                    >
                  </li>
                </ul>
                <a class="text-link" href="/demo/">How it's built</a>
                <p class="demo-note">Everyone shares the data, and it resets every 30 minutes.</p>
              </div>
              <figure class="demo-art" aria-hidden="true">
                <img
                  class="only-light"
                  src="/img/demo-light.webp"
                  width="800"
                  height="533"
                  alt=""
                  loading="lazy"
                />
                <img
                  class="only-dark"
                  src="/img/demo-dark.webp"
                  width="800"
                  height="533"
                  alt=""
                  loading="lazy"
                />
              </figure>
            </div>
          </div>
        </section>

        <!-- ═══════════ CTA ═══════════ -->
        <section class="section section-cta" aria-labelledby="cta-title">
          <div class="cta-art" aria-hidden="true">
            <img class="only-light" src="/img/art-panes-light.webp" alt="" loading="lazy" />
            <img class="only-dark" src="/img/art-panes-dark.webp" alt="" loading="lazy" />
          </div>
          <div class="section-inner cta-inner od-reveal">
            <h2 id="cta-title" class="cta-title">Start with your OData service</h2>
            <p class="cta-lead">
              Save its <code>$metadata</code>, generate the models, build the first screen.
            </p>
            <div class="hero-actions cta-actions">
              <a class="od-btn od-btn-brand" href="/guide/quick-start">Quick start</a>
              <a class="od-btn od-btn-alt" href="/guide/choose-your-path">Choose your path</a>
              <a class="od-btn od-btn-ghost" :href="SOURCE_LINK.url">
                <svg viewBox="0 0 24 24" aria-hidden="true" class="od-btn-icon">
                  <path fill="currentColor" :d="SOURCE_LINK.svgPath" />
                </svg>
                {{ SOURCE_LINK.label }}
              </a>
            </div>
            <p class="cta-skill">
              Working with an AI coding agent? Give it the
              <a href="/guide/agent-skill">Atscript OData skill</a>.
            </p>
          </div>
        </section>
      </div>
    </template>
  </Layout>
</template>

<style scoped>
/* ════════════ Base ════════════ */
.od-home {
  color: var(--od-ink);
  font-size: 16px;
}
.od-home code {
  font-family: var(--vp-font-family-mono);
  font-size: 0.88em;
  padding: 0.12em 0.36em;
  border-radius: 5px;
  background: var(--od-violet-tint);
  color: var(--od-violet);
}
.only-dark {
  display: none;
}
.dark .only-dark {
  display: block;
}
.dark .only-light {
  display: none;
}
.od-home a:focus-visible,
.od-home button:focus-visible,
.od-home [tabindex]:focus-visible {
  outline: 2px solid var(--od-violet);
  outline-offset: 3px;
  border-radius: 6px;
}

/* Buttons */
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.od-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 46px;
  padding: 0 22px;
  border-radius: 12px;
  font-family: var(--od-font-display);
  font-stretch: 112%;
  font-weight: 650;
  font-size: 15px;
  letter-spacing: 0.005em;
  text-decoration: none;
  transition:
    background-color 0.2s,
    border-color 0.2s,
    color 0.2s,
    transform 0.2s;
}
.od-btn-brand {
  background: #471aec;
  color: #fff;
  box-shadow: 0 8px 24px -10px rgba(71, 26, 236, 0.7);
}
.od-btn-brand:hover {
  background: #3a10d4;
}
.dark .od-btn-brand {
  background: #6a45ff;
}
.dark .od-btn-brand:hover {
  background: #7c5bff;
}
.od-btn-alt {
  background: var(--od-panel);
  color: var(--od-ink);
  border: 1px solid var(--od-line-strong);
}
.od-btn-alt:hover {
  border-color: var(--od-violet);
  color: var(--od-violet);
}
.od-btn-ghost {
  color: var(--od-ink-2);
  padding: 0 14px;
}
.od-btn-ghost:hover {
  color: var(--od-violet);
}
.od-btn-icon {
  width: 18px;
  height: 18px;
}

/* ════════════ Sections ════════════ */
.section {
  position: relative;
  padding: 88px 24px;
}
@media (min-width: 768px) {
  .section {
    padding: 112px 48px;
  }
}
.section-inner {
  max-width: 1152px;
  margin: 0 auto;
}
.section-title {
  margin: 0 0 20px;
  max-width: 22ch;
  font-family: var(--od-font-display);
  font-stretch: 112%;
  font-weight: 760;
  font-size: clamp(30px, 4vw, 46px);
  line-height: 1.06;
  letter-spacing: -0.02em;
  color: var(--od-ink);
  border: 0;
  padding: 0;
}
.section-title code {
  font-size: 0.82em;
  font-weight: 600;
}
.text-link {
  display: inline-flex;
  margin-top: 20px;
  font-weight: 600;
  color: var(--od-violet);
  text-decoration: underline;
  text-underline-offset: 4px;
  text-decoration-thickness: 1px;
}
.text-link::after {
  content: "→";
  margin-left: 6px;
  text-decoration: none;
}
.text-link:hover {
  text-decoration-thickness: 2px;
}
.od-reveal {
  opacity: 0;
  transform: translateY(18px);
  transition:
    opacity 0.7s ease,
    transform 0.7s ease;
}
.od-reveal.is-visible {
  opacity: 1;
  transform: none;
}

.od-home .cta-skill a {
  color: var(--od-violet);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
}

/* ════════════ Hero ════════════ */
.hero {
  position: relative;
  overflow: hidden;
  margin-top: calc((var(--vp-nav-height) + var(--vp-layout-top-height, 0px)) * -1);
  padding: calc(var(--vp-nav-height) + var(--vp-layout-top-height, 0px) + 40px) 20px 64px;
  background:
    radial-gradient(1200px 520px at 78% 18%, var(--od-violet-tint), transparent 70%),
    var(--od-paper);
}
@media (min-width: 768px) {
  .hero {
    padding: calc(var(--vp-nav-height) + var(--vp-layout-top-height, 0px) + 64px) 48px 88px;
  }
}
.hero-inner {
  position: relative;
  max-width: 1280px;
  margin: 0 auto;
  display: grid;
  /* Never wider than the page: the skill command scrolls inside its box instead. */
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
  align-items: center;
}
@media (min-width: 1100px) {
  .hero-inner {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 48px;
  }
}
.hero-copy {
  position: relative;
  z-index: 2;
}
.hero-kicker {
  margin: 0 0 18px;
  font-family: var(--od-font-display);
  font-stretch: 125%;
  font-weight: 700;
  font-size: 12px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--od-ink-3);
}
.hero-kicker a {
  color: var(--od-violet);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.hero-title {
  margin: 0 0 24px;
  font-family: var(--od-font-display);
  letter-spacing: -0.02em;
}
.hero-headline {
  display: block;
  font-stretch: 110%;
  font-weight: 820;
  font-size: clamp(32px, 11vw, 64px);
  line-height: 1;
  color: var(--od-ink);
}
.hero-line {
  display: block;
}
/* Room for the amber underline when it sits on a line with another below it. */
.hero-line + .hero-line {
  margin-top: 0.08em;
}
@media (min-width: 1100px) {
  .hero-headline {
    font-size: clamp(38px, 4.2vw, 62px);
  }
  .hero-line {
    white-space: nowrap;
  }
}
.hero-mark {
  white-space: nowrap;
  text-decoration-line: underline;
  text-decoration-color: var(--od-amber);
  text-decoration-thickness: 0.14em;
  text-underline-offset: 0.08em;
  text-decoration-skip-ink: auto;
}
.hero-lead {
  margin: 0 0 32px;
  max-width: 56ch;
  font-size: 18px;
  line-height: 1.65;
  color: var(--od-ink-2);
}
.hero-lead-first {
  display: block;
  margin-bottom: 6px;
  font-family: var(--od-font-display);
  font-stretch: 108%;
  font-weight: 700;
  font-size: 21px;
  line-height: 1.4;
  color: var(--od-ink);
}
.od-btn-icon-out {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* The agent skill: a quiet command box under the buttons. */
.hero-skill {
  margin-top: 28px;
}
.hero-skill-label {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--od-ink-3);
}
.hero-skill-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 18px;
}
.skill-box {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  height: 40px;
  padding: 0 4px 0 14px;
  border: 1px solid var(--od-line-strong);
  border-radius: 10px;
  background: color-mix(in srgb, var(--od-panel) 80%, transparent);
  font-family: var(--vp-font-family-mono);
  font-size: 13.5px;
}
.skill-prompt {
  flex: none;
  margin-right: 10px;
  color: var(--od-ink-3);
  user-select: none;
}
.od-home .skill-command {
  min-width: 0;
  overflow-x: auto;
  white-space: nowrap;
  scrollbar-width: none;
  padding: 0;
  border-radius: 0;
  background: none;
  font-size: inherit;
  color: var(--od-ink);
}
.skill-copy {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 32px;
  height: 32px;
  margin-left: 8px;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  background: none;
  font-family: var(--vp-font-family-base);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--od-ink-3);
  cursor: pointer;
  transition:
    background-color 0.2s,
    color 0.2s;
}
.skill-copy:hover,
.skill-copy.is-copied {
  background: var(--od-violet-tint);
  color: var(--od-violet);
}
.skill-copy svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.hero-skill-link {
  margin-top: 0;
  font-size: 14px;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

/* ── Stage: the three panes, in "How your $metadata becomes a screen" ── */
.stage-wrap {
  position: relative;
  container-type: inline-size;
}
.stage {
  position: relative;
}
/* The hero's mark: the logo, where the generated stream converges. Stacked, it comes first. */
.hero-visual {
  order: -1;
  display: flex;
  justify-content: center;
}
@media (min-width: 1100px) {
  .hero-visual {
    order: 0;
    min-height: 440px;
    align-items: center;
  }
}
.hero-emblem {
  position: relative;
  width: clamp(120px, 34vw, 150px);
  aspect-ratio: 1;
}
@media (min-width: 1100px) {
  .hero-emblem {
    width: clamp(260px, 22vw, 320px);
    margin-left: 18%;
  }
}
/* A soft violet glow behind the logo. */
.hero-emblem::before {
  content: "";
  position: absolute;
  inset: -30%;
  z-index: 0;
  border-radius: 50%;
  background: radial-gradient(
    closest-side,
    color-mix(in srgb, var(--od-violet) 34%, transparent),
    color-mix(in srgb, var(--od-violet) 10%, transparent) 60%,
    transparent
  );
  filter: blur(12px);
}
.dark .hero-emblem::before {
  background: radial-gradient(
    closest-side,
    rgba(124, 91, 255, 0.5),
    rgba(124, 91, 255, 0.14) 60%,
    transparent
  );
}
.hero-logo {
  position: relative;
  z-index: 2;
  width: 100%;
  height: auto;
  filter: drop-shadow(0 18px 36px rgba(52, 9, 210, 0.35));
}
.dark .hero-logo {
  filter: drop-shadow(0 18px 40px rgba(0, 0, 0, 0.55));
}
/* The stream's tip (71% across, 48% down the image) meets the plug's prongs; blending drops the
   image's own background. */
.stream {
  position: absolute;
  z-index: 1;
  left: 4%;
  top: 50%;
  width: 300%;
  pointer-events: none;
  transform: translate(-71%, -48%);
  -webkit-mask-image:
    linear-gradient(90deg, transparent 40%, #000 60%, #000 73%, transparent 84%),
    linear-gradient(180deg, transparent 16%, #000 34%, #000 64%, transparent 82%);
  -webkit-mask-composite: source-in;
  mask-image:
    linear-gradient(90deg, transparent 40%, #000 60%, #000 73%, transparent 84%),
    linear-gradient(180deg, transparent 16%, #000 34%, #000 64%, transparent 82%);
  mask-composite: intersect;
  clip-path: inset(12% 15% 16% 39%);
  mix-blend-mode: multiply;
}
.dark .stream {
  mix-blend-mode: screen;
}
.stream-img {
  width: 100%;
  height: auto;
}
/* A slow glow pulse; nothing else moves in the hero. (A transform on the emblem would isolate the
   stream's blending and show the image's own background.) */
@media (prefers-reduced-motion: no-preference) {
  .hero-emblem::before {
    animation: od-glow 7s ease-in-out infinite;
  }
}
@keyframes od-glow {
  0%,
  100% {
    opacity: 0.75;
    transform: scale(0.96);
  }
  50% {
    opacity: 1;
    transform: scale(1.04);
  }
}

/* ════════════ How $metadata becomes a screen ════════════ */
.section-how {
  overflow: hidden;
  background:
    radial-gradient(ellipse 42% 58% at 70% 56%, rgba(124, 91, 255, 0.1), transparent 70%),
    radial-gradient(ellipse 26% 36% at 20% 52%, rgba(124, 91, 255, 0.06), transparent 70%),
    var(--od-paper);
}
.dark .section-how {
  background:
    radial-gradient(ellipse 42% 58% at 70% 56%, rgba(124, 91, 255, 0.22), transparent 70%),
    radial-gradient(ellipse 26% 36% at 20% 52%, rgba(124, 91, 255, 0.12), transparent 70%),
    var(--od-paper);
}
.section-how .section-inner {
  position: relative;
  z-index: 1;
}
/* The fibres sit behind the content, blended into the section's colour; the panes cover the
   streams' ends. A slow breathe, paused with the animation. */
.how-fibres {
  position: absolute;
  z-index: 0;
  pointer-events: none;
  mix-blend-mode: multiply;
  opacity: 0.85;
  /* Quieter under the steps, so their text stays easy to read. */
  -webkit-mask-image: linear-gradient(90deg, rgb(0 0 0 / 0.3) 0 35%, #000 42%);
  mask-image: linear-gradient(90deg, rgb(0 0 0 / 0.3) 0 35%, #000 42%);
}
.dark .how-fibres {
  mix-blend-mode: screen;
  opacity: 1;
}
.how-fibres img {
  width: 100%;
  height: 100%;
}
@media (max-width: 1099px) {
  .how-fibres {
    opacity: 0.4;
    -webkit-mask-image: none;
    mask-image: none;
  }
  .dark .how-fibres {
    opacity: 0.5;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .how-fibres {
    animation: od-breathe 8s ease-in-out infinite;
  }
  .how-fibres.is-paused {
    animation-play-state: paused;
  }
}
@keyframes od-breathe {
  50% {
    filter: brightness(1.18) saturate(1.1);
  }
}
.how-wiring {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 0;
  pointer-events: none;
}
.how-guide {
  fill: none;
  stroke: none;
}
.how-spark {
  fill: var(--od-amber);
  filter: drop-shadow(0 0 3px var(--od-amber));
}
.how {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 32px;
  margin-top: 40px;
}
/* Side by side, each step sits level with its pane (their tops are at 1%, 35% and 61%). */
@media (min-width: 1100px) {
  .how {
    grid-template-columns: minmax(0, 4fr) minmax(0, 7fr);
    gap: 56px;
  }
}
.how-steps {
  display: grid;
  gap: 24px;
  margin: 0;
  padding: 0;
  list-style: none;
}
@media (min-width: 1100px) {
  .how-steps {
    grid-template-rows: 34fr 26fr 40fr;
    gap: 0;
    padding: 12px 0 56px;
  }
  .how-step {
    align-self: start;
  }
}
.how-step {
  display: flex;
  align-items: flex-start;
  gap: 14px;
}
.how-step p {
  margin: 0;
  font-size: 16px;
  line-height: 1.6;
  color: var(--od-ink-2);
}
.how-step strong {
  color: var(--od-ink);
}
.how-num {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin-top: -1px;
  border-radius: 50%;
  background: var(--od-violet);
  color: var(--od-panel);
  font-family: var(--od-font-display);
  font-weight: 800;
  font-size: 13.5px;
}
.how-stage {
  min-width: 0;
}
/* The step lines follow the panes' 12 s timeline: 1 while the metadata line lights up, 2 for the
   model lines, 3 for the picker. Paused with the animation. */
@media (prefers-reduced-motion: no-preference) {
  .how-step-1 {
    animation: od-step-1 12s infinite both;
  }
  .how-step-2 {
    animation: od-step-2 12s infinite both;
  }
  .how-step-3 {
    animation: od-step-3 12s infinite both;
  }
  .how-steps.is-paused .how-step {
    animation-play-state: paused;
  }
}
@keyframes od-step-1 {
  0%,
  3% {
    opacity: 0.45;
  }
  7%,
  29% {
    opacity: 1;
  }
  33%,
  100% {
    opacity: 0.45;
  }
}
@keyframes od-step-2 {
  0%,
  29% {
    opacity: 0.45;
  }
  33%,
  50% {
    opacity: 1;
  }
  54%,
  100% {
    opacity: 0.45;
  }
}
@keyframes od-step-3 {
  0%,
  50% {
    opacity: 0.45;
  }
  54%,
  94% {
    opacity: 1;
  }
  98%,
  100% {
    opacity: 0.45;
  }
}

.stage-scene {
  position: relative;
  aspect-ratio: 600 / 700;
}
.wires {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 0;
  overflow: visible;
}
.wire {
  fill: none;
  stroke: var(--od-line-strong);
  stroke-width: 2;
}
.socket {
  fill: var(--od-panel);
  stroke: var(--od-violet);
  stroke-width: 2;
}
.pulse {
  fill: none;
  stroke: var(--od-amber);
  stroke-width: 3.5;
  stroke-linecap: round;
  stroke-dasharray: 14 120;
  stroke-dashoffset: 14;
  opacity: 0;
}

.pane {
  position: absolute;
  z-index: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 1.1em;
  background: var(--od-panel);
  border: 1px solid var(--od-line-strong);
  box-shadow: var(--od-shadow);
  font-size: clamp(8px, 1.95cqw, 12.5px);
}
.pane-xml {
  left: 0;
  top: 1%;
  width: 92%;
  height: 37%;
}
/* The CSDL lines are long: a step smaller than the other panes' code. */
.pane-xml .pane-code {
  font-size: 0.88em;
}
.pane-as {
  left: 17%;
  top: 35%;
  width: 70%;
  height: 27%;
}
.pane-ui {
  left: 37%;
  top: 61%;
  width: 63%;
  height: 36%;
  z-index: 2;
}
.pane-head {
  display: flex;
  align-items: center;
  gap: 0.7em;
  padding: 0.75em 1em;
  border-bottom: 1px solid var(--od-line);
  background: color-mix(in srgb, var(--od-violet-tint) 55%, var(--od-panel));
  font-size: 0.95em;
  white-space: nowrap;
}
.pane-step {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  width: 1.6em;
  height: 1.6em;
  border-radius: 50%;
  background: var(--od-violet);
  color: var(--od-panel);
  font-family: var(--od-font-display);
  font-weight: 800;
  font-size: 0.85em;
}
.pane-file {
  font-family: var(--vp-font-family-mono);
  font-weight: 600;
  color: var(--od-ink);
}
.pane-kind {
  margin-left: auto;
  font-family: var(--od-font-display);
  font-stretch: 125%;
  font-weight: 700;
  font-size: 0.78em;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--od-ink-3);
}
.pane-code {
  padding: 0.7em 0;
  font-family: var(--vp-font-family-mono);
  line-height: 1.62;
  color: var(--od-ink-2);
}
.ln {
  padding: 0 1em;
  white-space: pre;
  overflow: hidden;
  text-overflow: ellipsis;
}
.wrap-narrow {
  display: none;
}
.pane-code .t {
  color: var(--od-violet);
}
.pane-code .a {
  color: var(--od-ink-3);
}
.pane-code .s {
  color: var(--od-amber-ink);
}
.pane-code .n {
  color: var(--od-violet);
  font-weight: 700;
}
.pane-code .k {
  color: var(--od-ink-3);
}
.pane-code .ty {
  color: var(--od-ink);
  font-weight: 600;
}
.pane-code .p {
  color: var(--od-ink);
}
.hl {
  background-color: var(--od-amber-soft);
  box-shadow: inset 3px 0 0 var(--od-amber);
}

/* The live form */
.form {
  position: relative;
  display: grid;
  gap: 0.7em;
  padding: 0.9em 1.1em 1em;
}
.field {
  display: grid;
  grid-template-columns: 9.2em 1fr;
  align-items: center;
  gap: 0.8em;
}
.field-label {
  font-weight: 600;
  color: var(--od-ink-2);
  white-space: nowrap;
}
.input {
  position: relative;
  display: flex;
  align-items: center;
  height: 2.3em;
  padding: 0 0.3em 0 0.75em;
  border: 1px solid var(--od-line-strong);
  border-radius: 0.6em;
  background: var(--od-panel);
}
.input-readonly {
  background: color-mix(in srgb, var(--od-violet-tint) 45%, var(--od-panel));
  border-style: dashed;
}
.input-text {
  position: relative;
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  color: var(--od-ink);
}
.input-text em {
  font-style: normal;
  color: var(--od-ink-3);
}
.ph,
.val {
  display: block;
}
.ph {
  position: absolute;
  inset: 0;
  color: var(--od-ink-3);
  opacity: 0;
}
.val-code {
  font-family: var(--vp-font-family-mono);
  font-weight: 600;
}
.select-caret {
  display: grid;
  place-items: center;
  width: 1.8em;
  height: 1.8em;
  color: var(--od-ink-3);
}
.select-caret svg {
  width: 1.1em;
  height: 1.1em;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.form-foot {
  display: flex;
  justify-content: flex-end;
  padding-top: 0.2em;
}
.form-btn {
  padding: 0.45em 1.3em;
  border-radius: 0.55em;
  background: var(--od-violet);
  color: var(--od-panel);
  font-weight: 700;
}
.vh-btn {
  display: grid;
  place-items: center;
  width: 1.8em;
  height: 1.8em;
  border-radius: 0.45em;
  color: var(--od-violet);
}
.vh-btn svg {
  width: 1.25em;
  height: 1.25em;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
  stroke-linecap: round;
}
.picker {
  position: absolute;
  left: calc(1.1em + 9.2em + 0.8em);
  right: 1.1em;
  top: 3.6em;
  z-index: 3;
  overflow: hidden;
  border: 1px solid var(--od-violet);
  border-radius: 0.6em;
  background: var(--od-panel);
  box-shadow: 0 14px 30px -12px rgba(41, 16, 140, 0.45);
  opacity: 0;
  transform: translateY(-0.4em);
  visibility: hidden;
}
.picker-head,
.picker-row {
  display: grid;
  grid-template-columns: 5.2em 1fr;
  gap: 0.6em;
  padding: 0.42em 0.75em;
  white-space: nowrap;
}
.picker-head {
  font-family: var(--od-font-display);
  font-stretch: 112%;
  font-size: 0.82em;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--od-ink-3);
  border-bottom: 1px solid var(--od-line);
  /* Its smaller type shrinks em: these match the rows' 5.2em / 0.6em. */
  grid-template-columns: 6.35em 1fr;
  gap: 0.73em;
}
.picker-row span:first-child {
  font-family: var(--vp-font-family-mono);
  color: var(--od-ink-2);
}
.picker-row-pick {
  background-color: transparent;
}

.stage-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  margin-top: 18px;
}
.stage-caption {
  margin: 0;
  font-size: 14px;
  color: var(--od-ink-3);
}
.stage-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border: 1px solid var(--od-line-strong);
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
  color: var(--od-ink-2);
  background: var(--od-panel);
}
.stage-toggle:hover {
  color: var(--od-violet);
  border-color: var(--od-violet);
}
.stage-toggle svg {
  width: 14px;
  height: 14px;
  fill: currentColor;
}

/* ── The timeline (12 s): metadata line, wire, model lines, wire, picker, pick, filled ── */
@media (prefers-reduced-motion: no-preference) {
  .hl-xml {
    animation: od-hl-xml 12s infinite both;
  }
  .hl-as {
    animation: od-hl-as 12s infinite both;
  }
  .pulse-1 {
    animation: od-pulse-1 12s infinite both;
  }
  .pulse-2 {
    animation: od-pulse-2 12s infinite both;
  }
  .picker {
    animation: od-picker 12s infinite both;
  }
  .picker-row-pick {
    animation: od-pick 12s infinite both;
  }
  .vh-btn {
    animation: od-press 12s infinite both;
  }
  .ph {
    animation: od-placeholder 12s infinite both;
  }
  .val {
    animation: od-value 12s infinite both;
  }
  .stage.is-paused :deep(*) {
    animation-play-state: paused !important;
  }
}
@keyframes od-hl-xml {
  0%,
  7% {
    background-color: transparent;
    box-shadow: inset 0 0 0 transparent;
  }
  11%,
  93% {
    background-color: var(--od-amber-soft);
    box-shadow: inset 3px 0 0 var(--od-amber);
  }
  98%,
  100% {
    background-color: transparent;
    box-shadow: inset 0 0 0 transparent;
  }
}
@keyframes od-hl-as {
  0%,
  30% {
    background-color: transparent;
    box-shadow: inset 0 0 0 transparent;
  }
  34%,
  93% {
    background-color: var(--od-amber-soft);
    box-shadow: inset 3px 0 0 var(--od-amber);
  }
  98%,
  100% {
    background-color: transparent;
    box-shadow: inset 0 0 0 transparent;
  }
}
@keyframes od-pulse-1 {
  0%,
  14% {
    opacity: 0;
    stroke-dashoffset: 14;
  }
  15% {
    opacity: 1;
    stroke-dashoffset: 14;
  }
  28% {
    opacity: 1;
    stroke-dashoffset: -100;
  }
  29%,
  100% {
    opacity: 0;
    stroke-dashoffset: -100;
  }
}
@keyframes od-pulse-2 {
  0%,
  37% {
    opacity: 0;
    stroke-dashoffset: 14;
  }
  38% {
    opacity: 1;
    stroke-dashoffset: 14;
  }
  50% {
    opacity: 1;
    stroke-dashoffset: -100;
  }
  51%,
  100% {
    opacity: 0;
    stroke-dashoffset: -100;
  }
}
@keyframes od-press {
  0%,
  52% {
    background: transparent;
    transform: none;
  }
  54% {
    background: var(--od-violet-tint);
    transform: scale(0.9);
  }
  57%,
  74% {
    background: var(--od-violet-tint);
    transform: none;
  }
  77%,
  100% {
    background: transparent;
  }
}
@keyframes od-picker {
  0%,
  54% {
    opacity: 0;
    visibility: hidden;
    transform: translateY(-0.4em);
  }
  57%,
  73% {
    opacity: 1;
    visibility: visible;
    transform: none;
  }
  76%,
  100% {
    opacity: 0;
    visibility: hidden;
    transform: translateY(-0.4em);
  }
}
@keyframes od-pick {
  0%,
  63% {
    background-color: transparent;
    box-shadow: inset 0 0 0 transparent;
  }
  66%,
  73% {
    background-color: var(--od-amber-soft);
    box-shadow: inset 3px 0 0 var(--od-amber);
  }
  76%,
  100% {
    background-color: transparent;
    box-shadow: inset 0 0 0 transparent;
  }
}
@keyframes od-placeholder {
  0%,
  74% {
    opacity: 1;
  }
  76%,
  95% {
    opacity: 0;
  }
  98%,
  100% {
    opacity: 1;
  }
}
@keyframes od-value {
  0%,
  74% {
    opacity: 0;
    color: var(--od-ink);
  }
  76% {
    opacity: 1;
    color: var(--od-amber-ink);
  }
  84%,
  95% {
    opacity: 1;
    color: var(--od-ink);
  }
  98%,
  100% {
    opacity: 0;
  }
}

/* ── Narrow containers: panes stack, the wires go ── */
@container (max-width: 559px) {
  .stage-scene {
    aspect-ratio: auto;
    display: grid;
    gap: 22px;
  }
  .wires {
    display: none;
  }
  .pane {
    position: relative;
    inset: auto;
    width: auto;
    height: auto;
    font-size: 11.5px;
  }
  .pane-as {
    margin-left: 0;
  }
  .wrap-wide {
    display: none;
  }
  .wrap-narrow {
    display: inline;
  }
  .stage-scene {
    background: linear-gradient(var(--od-line-strong), var(--od-line-strong)) 28px 0 / 2px 100%
      no-repeat;
  }
  .form {
    padding-bottom: 1.2em;
  }
}
@container (max-width: 380px) {
  .field {
    grid-template-columns: 1fr;
    gap: 0.35em;
  }
  .picker {
    left: 1.1em;
    top: 5.2em;
  }
}

/* ════════════ Four pain points ════════════ */
.section-pains .section-title,
.section-how .section-title,
.section-paths .section-title {
  max-width: none;
}
.section-pains {
  background: var(--vp-c-bg);
}
.pains-foot {
  margin-top: 32px;
}

/* ════════════ Three ways ════════════ */
.section-paths {
  background: var(--vp-c-bg);
}
.tiers {
  display: grid;
  gap: 20px;
  margin: 40px 0 0;
  padding: 0;
  list-style: none;
}
.tier {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 0 24px 24px;
  border-radius: 18px;
  border: 1px solid var(--od-line);
  background: var(--od-panel);
  overflow: hidden;
}
@media (min-width: 960px) {
  .tiers {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  /* Side by side, the cards share rows, so their lists and links line up. */
  .tier {
    display: grid;
    grid-row: span 6;
    grid-template-rows: subgrid;
    row-gap: 0;
  }
}
.tier-art {
  aspect-ratio: 3 / 2;
  margin: 0 -24px 4px;
}
.tier-art img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
/* Tablets: one card per row, the art beside the text instead of above it. */
@media (min-width: 640px) and (max-width: 959px) {
  .tier {
    display: grid;
    grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
    column-gap: 28px;
    padding: 24px 24px 24px 0;
  }
  .tier > * {
    grid-column: 2;
  }
  .tier .tier-art {
    grid-column: 1;
    grid-row: 1 / span 5;
    align-self: center;
    margin: 0;
  }
}
.tier-label {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 8px;
  font-family: var(--od-font-display);
  font-stretch: 125%;
  font-weight: 700;
  font-size: 11.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--od-amber-ink);
}
.tier-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--od-violet);
  color: var(--od-panel);
  font-stretch: 100%;
  font-weight: 800;
  font-size: 12.5px;
  letter-spacing: 0;
}
.tier-name {
  margin: 0 0 18px;
  font-family: var(--od-font-display);
  font-stretch: 108%;
  font-weight: 760;
  font-size: 24px;
  line-height: 1.25;
  color: var(--od-ink);
}
.tier-list {
  display: grid;
  align-content: start;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.tier-list li {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  font-size: 15px;
  line-height: 1.45;
  color: var(--od-ink-2);
}
.tier-cons {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid var(--od-line);
}
.tier-mark {
  flex: none;
  width: 20px;
  height: 20px;
  margin-top: 0.5px;
  border-radius: 50%;
  fill: none;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.tier-pro .tier-mark {
  background: var(--od-violet-tint);
  stroke: var(--od-violet);
}
.tier-con .tier-mark {
  stroke: var(--od-ink-3);
}
.tier-links {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 24px;
  margin: auto 0 0;
  padding-top: 20px;
}
.tier-links .text-link {
  margin-top: 0;
}
.tiers-foot {
  margin-top: 24px;
}

/* ════════════ Live demo ════════════ */
.section-demo {
  background: var(--od-paper);
}
.demo {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 40px;
  align-items: center;
}
@media (min-width: 960px) {
  .demo {
    grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
    gap: 56px;
  }
}
.demo-lead {
  margin: 0 0 28px;
  max-width: 46ch;
  font-size: 18px;
  line-height: 1.6;
  color: var(--od-ink-2);
}
.demo-apps {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.demo-app {
  display: flex;
  align-items: stretch;
  border: 1px solid var(--od-line-strong);
  border-radius: 14px;
  background: var(--od-panel);
}
.od-home .demo-app-open {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 18px;
  color: var(--od-violet);
  text-decoration: none;
}
.demo-app-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.demo-app-name {
  font-family: var(--od-font-display);
  font-stretch: 108%;
  font-weight: 720;
  font-size: 18px;
  line-height: 1.3;
  color: var(--od-ink);
  transition: color 0.2s;
}
.demo-app-open:hover .demo-app-name {
  color: var(--od-violet);
}
.demo-app-host {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--vp-font-family-mono);
  font-size: 12.5px;
  color: var(--od-ink-3);
}
.demo-app-open .od-btn-icon-out {
  flex: none;
  margin-left: auto;
}
.od-home .demo-app-source {
  flex: none;
  display: flex;
  align-items: center;
  padding: 0 18px;
  border-left: 1px solid var(--od-line);
  font-size: 14px;
  font-weight: 600;
  color: var(--od-violet);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.section-demo .text-link {
  margin-top: 24px;
}
.demo-note {
  margin: 10px 0 0;
  font-size: 14px;
  color: var(--od-ink-3);
}
.demo-art {
  margin: 0;
  border-radius: 18px;
  border: 1px solid var(--od-line);
  background: var(--od-panel);
  overflow: hidden;
}
.demo-art img {
  width: 100%;
  height: auto;
  vertical-align: top;
}

/* ════════════ CTA ════════════ */
.section-cta {
  overflow: hidden;
  background: var(--od-paper);
  text-align: center;
  border-top: 1px solid var(--od-line);
}
.cta-art {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.cta-art img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: 50% 50%;
  opacity: 0.55;
}
.dark .cta-art img {
  opacity: 0.7;
}
.cta-art::after {
  content: "";
  position: absolute;
  inset: 0;
  background: radial-gradient(
    ellipse 60% 70% at 50% 50%,
    color-mix(in srgb, var(--od-paper) 88%, transparent),
    transparent 75%
  );
}
.cta-inner {
  position: relative;
}
.cta-title {
  margin: 0 auto 16px;
  max-width: 18ch;
  font-family: var(--od-font-display);
  font-stretch: 116%;
  font-weight: 820;
  font-size: clamp(32px, 4.6vw, 56px);
  line-height: 1.02;
  letter-spacing: -0.02em;
  color: var(--od-ink);
}
.cta-lead {
  margin: 0 auto 32px;
  max-width: 52ch;
  font-size: 18px;
  line-height: 1.6;
  color: var(--od-ink-2);
}
.cta-actions {
  justify-content: center;
}
.cta-skill {
  margin: 28px 0 0;
  font-size: 15px;
  color: var(--od-ink-2);
}

/* ════════════ Motion preferences ════════════ */
@media (prefers-reduced-motion: reduce) {
  .od-reveal {
    opacity: 1;
    transform: none;
    transition: none;
  }
  .stage-toggle {
    display: none;
  }
}
</style>
