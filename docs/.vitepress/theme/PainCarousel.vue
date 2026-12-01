<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";

/**
 * The landing's four pain points, one slide each: all the copy is here. `title` is also the tab's
 * label; `answer` marks code with `backticks`; `links` are the proof under the answer; `art` names the
 * before/after illustration pair in `public/img/pains/` (`<art>-light.webp`, `<art>-dark.webp`).
 */
const SLIDES = [
  {
    title: "Customization",
    why: "In SAP Fiori® elements, a custom field is an app extension, and SAP leaves its layout and behaviour to you. One is fine; many make upgrades harder.",
    answer: "Customization is a first-class citizen here: supply your own cell or field renderers.",
    links: [
      { text: "A custom cell: Coffees", href: "https://browser.demo.odata.atscript.dev/coffees" },
      {
        text: "Custom fields: Coffee 17",
        href: "https://browser.demo.odata.atscript.dev/coffees/17",
      },
    ],
    art: "field",
  },
  {
    title: "Own layout",
    why: "SAP's smart controls (v2) and building blocks (v4) read value helps, texts and labels from the annotations. With plain controls or another framework, you wire them up yourself.",
    answer:
      "Lay out screens your way. Value helps, texts and labels still come from the annotations.",
    links: [
      {
        text: "Order 1091 in the demo",
        href: "https://browser.demo.odata.atscript.dev/orders/1091",
      },
    ],
    art: "valuehelp",
  },
  {
    title: "Type safety",
    why: "In UI5, binding paths and filter fields are strings, so a misspelled field shows up only when the app runs.",
    answer: "Types come from your `$metadata`, so the compiler catches typos in your code.",
    links: [{ text: "Type safety", href: "/guide/type-safety" }],
    art: "types",
  },
  {
    title: "OData Client",
    why: "In UI5, data calls go through the UI's model, and on a server you need a second, separately generated client.",
    answer:
      "One set of types for your screens and your code, in the browser and in Node scripts and jobs. No CSRF, ETag or `$batch` code of your own.",
    links: [{ text: "Typed calls", href: "/guide/type-safety" }],
    art: "client",
  },
];

/** [text, isCode] pairs: every second part between backticks is code. */
const parts = (text) => text.split("`").map((part, i) => [part, i % 2 === 1]);

const active = ref(0);
/** Auto-advance: on after mount unless the reader prefers reduced motion; off for good once they act. */
const auto = ref(false);
/** Paused while the carousel is off screen, so nobody misses a slide. */
const inView = ref(false);
const root = ref(null);
const tablist = ref(null);
/** The tab buttons by index (a ref array in v-for keeps no order). */
const tabs = [];

function go(index, byUser = true) {
  active.value = (index + SLIDES.length) % SLIDES.length;
  if (byUser) auto.value = false;
  nextTick(() => {
    // Keep the active tab visible where the tabs scroll sideways (phones), without moving the page.
    const list = tablist.value;
    const tab = tabs[active.value];
    if (list && tab && list.scrollWidth > list.clientWidth) {
      list.scrollTo({ left: tab.offsetLeft - list.offsetLeft, behavior: "smooth" });
    }
  });
}

function onKey(event) {
  const target = {
    ArrowRight: active.value + 1,
    ArrowLeft: active.value - 1,
    Home: 0,
    End: SLIDES.length - 1,
  }[event.key];
  if (target === undefined) return;
  event.preventDefault();
  go(target);
  nextTick(() => tabs[active.value]?.focus());
}

/** Swipe on touch screens: a mostly horizontal move of 40px or more turns the slide. */
let start = null;
function onPointerDown(event) {
  if (event.pointerType !== "mouse") start = { x: event.clientX, y: event.clientY };
}
function onPointerUp(event) {
  if (!start) return;
  const dx = event.clientX - start.x;
  const dy = event.clientY - start.y;
  start = null;
  if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy)) go(active.value + (dx < 0 ? 1 : -1));
}

let observer;
onMounted(() => {
  auto.value = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!("IntersectionObserver" in window)) {
    inView.value = true;
    return;
  }
  observer = new IntersectionObserver(([entry]) => (inView.value = entry.isIntersecting), {
    threshold: 0.5,
  });
  observer.observe(root.value);
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <div ref="root" class="pc" :class="{ 'pc-off': !inView }">
    <div class="pc-bar">
      <div
        ref="tablist"
        class="pc-tabs"
        role="tablist"
        aria-label="Four pain points"
        @keydown="onKey"
      >
        <button
          v-for="(slide, i) in SLIDES"
          :id="`pain-tab-${i}`"
          :key="slide.art"
          :ref="(el) => (tabs[i] = el)"
          class="pc-tab"
          :class="{ 'is-running': active === i && auto }"
          type="button"
          role="tab"
          :aria-selected="active === i"
          :aria-controls="`pain-panel-${i}`"
          :tabindex="active === i ? 0 : -1"
          @click="go(i)"
        >
          <span v-if="active === i && auto" class="pc-progress" @animationend="go(i + 1, false)" />
          {{ slide.title }}
        </button>
      </div>
      <div class="pc-nav">
        <button
          class="pc-arrow"
          type="button"
          aria-label="Previous pain point"
          @click="go(active - 1)"
        >
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12 4.5 6.5 10l5.5 5.5" /></svg>
        </button>
        <button class="pc-arrow" type="button" aria-label="Next pain point" @click="go(active + 1)">
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8 4.5 13.5 10 8 15.5" /></svg>
        </button>
      </div>
    </div>

    <div class="pc-slides" @pointerdown="onPointerDown" @pointerup="onPointerUp">
      <div
        v-for="(slide, i) in SLIDES"
        :id="`pain-panel-${i}`"
        :key="slide.art"
        class="pc-slide"
        :class="{ 'is-active': active === i }"
        role="tabpanel"
        :aria-labelledby="`pain-tab-${i}`"
      >
        <div class="pc-text">
          <h3 class="pc-title">{{ slide.title }}</h3>
          <p class="pc-why">{{ slide.why }}</p>
          <p class="pc-label">Atscript OData</p>
          <p class="pc-answer">
            <template v-for="([text, code], j) in parts(slide.answer)" :key="j"
              ><code v-if="code">{{ text }}</code
              ><template v-else>{{ text }}</template></template
            >
          </p>
          <p class="pc-links">
            <a v-for="link in slide.links" :key="link.href" class="pc-link" :href="link.href">{{
              link.text
            }}</a>
          </p>
        </div>
        <figure class="pc-visual" aria-hidden="true">
          <img class="pc-light" :src="`/img/pains/${slide.art}-light.webp`" alt="" loading="lazy" />
          <img class="pc-dark" :src="`/img/pains/${slide.art}-dark.webp`" alt="" loading="lazy" />
          <figcaption><span>Before</span><span>With Atscript OData</span></figcaption>
        </figure>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pc {
  display: flex;
  flex-direction: column;
  margin-top: 36px;
}
.pc button,
.pc a {
  -webkit-tap-highlight-color: transparent;
}
.pc button:focus-visible,
.pc a:focus-visible {
  outline: 2px solid var(--od-violet);
  outline-offset: 3px;
  border-radius: 6px;
}

/* ── Tabs and arrows ── */
.pc-bar {
  display: contents;
}
.pc-tabs {
  display: flex;
  gap: 20px;
  margin: 0 -24px;
  padding: 0 24px;
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  scroll-padding: 0 24px;
  scrollbar-width: none;
}
.pc-tabs::-webkit-scrollbar {
  display: none;
}
.pc-tab {
  position: relative;
  flex: 0 0 auto;
  align-self: start;
  max-width: 72%;
  padding: 14px 0 0;
  border: 0;
  border-top: 2px solid var(--od-line-strong);
  background: none;
  font: inherit;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.35;
  text-align: left;
  text-wrap: balance;
  color: var(--od-ink-3);
  cursor: pointer;
  scroll-snap-align: start;
  transition: color 0.2s;
}
.pc-tab:hover {
  color: var(--od-ink-2);
}
.pc-tab[aria-selected="true"] {
  border-top-color: var(--od-violet);
  color: var(--od-ink);
}
/* While slides turn on their own, the active tab's line fills up to the next turn. */
.pc-tab.is-running {
  border-top-color: var(--od-line-strong);
}
.pc-progress {
  position: absolute;
  left: 0;
  top: -2px;
  height: 2px;
  width: 100%;
  background: var(--od-violet);
  transform-origin: left;
  animation: pc-fill 7s linear forwards;
}
.pc:hover .pc-progress,
.pc:focus-within .pc-progress,
.pc-off .pc-progress {
  animation-play-state: paused;
}
@keyframes pc-fill {
  from {
    transform: scaleX(0);
  }
  to {
    transform: scaleX(1);
  }
}
.pc-nav {
  order: 3;
  display: flex;
  justify-content: center;
  gap: 12px;
  margin-top: 20px;
}
.pc-arrow {
  display: inline-grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border-radius: 50%;
  border: 1px solid var(--od-line-strong);
  background: var(--od-panel);
  color: var(--od-ink-2);
  cursor: pointer;
  transition:
    border-color 0.2s,
    color 0.2s;
}
.pc-arrow:hover {
  border-color: var(--od-violet);
  color: var(--od-violet);
}
.pc .pc-arrow:focus-visible {
  border-radius: 50%;
}
.pc-arrow svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* ── Slides: stacked in one cell, so the tallest sets the height and nothing below jumps ── */
.pc-slides {
  display: grid;
  margin-top: 24px;
  touch-action: pan-y;
}
.pc-slide {
  grid-area: 1 / 1;
  display: flex;
  flex-direction: column-reverse;
  justify-content: flex-end;
  gap: 24px;
  min-width: 0;
  opacity: 0;
  visibility: hidden;
  transform: translateX(16px);
  transition:
    opacity 0.45s ease,
    transform 0.45s ease,
    visibility 0s linear 0.45s;
}
.pc-slide.is-active {
  opacity: 1;
  visibility: visible;
  transform: none;
  transition:
    opacity 0.45s ease,
    transform 0.45s ease;
}
.pc-title {
  margin: 0;
  font-family: var(--od-font-display);
  font-stretch: 108%;
  font-weight: 760;
  font-size: 26px;
  line-height: 1.15;
  letter-spacing: -0.015em;
  color: var(--od-ink);
}
.pc-why {
  margin: 10px 0 0;
  font-size: 16px;
  line-height: 1.6;
  color: var(--od-ink-3);
}
.pc-label {
  margin: 24px 0 0;
  font-family: var(--od-font-display);
  font-stretch: 125%;
  font-weight: 700;
  font-size: 11.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--od-violet);
}
.pc-answer {
  margin: 8px 0 0;
  font-family: var(--od-font-display);
  font-stretch: 108%;
  font-weight: 700;
  font-size: 19px;
  line-height: 1.4;
  color: var(--od-ink);
}
.pc-answer code {
  font-family: var(--vp-font-family-mono);
  font-size: 0.84em;
  font-weight: 600;
  padding: 0.12em 0.36em;
  border-radius: 5px;
  background: var(--od-violet-tint);
  color: var(--od-violet);
}
.pc-links {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 24px;
  margin: 16px 0 0;
}
.pc-link {
  display: inline-block;
  font-size: 15px;
  font-weight: 600;
  color: var(--od-violet);
  text-decoration: underline;
  text-underline-offset: 4px;
  text-decoration-thickness: 1px;
}
.pc-link::after {
  content: " →";
}
.pc-link:hover {
  text-decoration-thickness: 2px;
}

/* The illustration: left half the pain, right half the fix, on a card like the path tiers. */
.pc-visual {
  margin: 0;
  border-radius: 18px;
  border: 1px solid var(--od-line);
  background: var(--od-panel);
  overflow: hidden;
}
.pc-visual img {
  display: block;
  width: 100%;
  aspect-ratio: 3 / 2;
  object-fit: contain;
}
.pc-visual .pc-dark,
.dark .pc-visual .pc-light {
  display: none;
}
.dark .pc-visual .pc-dark {
  display: block;
}
/* Each label sits centred under its half of the picture. */
.pc-visual figcaption {
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding: 0 0 16px;
  font-family: var(--od-font-display);
  font-stretch: 105%;
  font-weight: 700;
  font-size: 10px;
  line-height: 1.3;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  text-align: center;
  color: var(--od-ink-3);
}
.pc-visual figcaption span:last-child {
  color: var(--od-amber-ink);
}

@media (min-width: 760px) {
  .pc-bar {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    gap: 32px;
  }
  .pc-tabs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    margin: 0;
    padding: 0;
    overflow: visible;
  }
  .pc-tab {
    max-width: none;
  }
  .pc-nav {
    margin-top: 6px;
  }
  .pc-slides {
    margin-top: 36px;
  }
  .pc-slide {
    display: grid;
    grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
    align-items: center;
    gap: 48px;
  }
  .pc-title {
    font-size: 32px;
  }
  .pc-why {
    font-size: 17px;
  }
  .pc-label {
    margin-top: 32px;
  }
  .pc-answer {
    font-size: 21px;
  }
  .pc-visual figcaption {
    font-stretch: 125%;
    font-size: 11.5px;
    letter-spacing: 0.14em;
  }
}

@media (prefers-reduced-motion: reduce) {
  .pc-slide,
  .pc-slide.is-active {
    transform: none;
    transition: none;
  }
}
</style>
