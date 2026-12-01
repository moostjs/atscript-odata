<script setup>
import { onMounted, nextTick, ref, watch } from "vue";
import { useRoute } from "vitepress";
import DefaultTheme from "vitepress/theme";
import SnippetModel from "./snippets/snippet-model.md";
import SnippetVue from "./snippets/snippet-vue.md";
import WhyArt from "./WhyArt.vue";
import { DEMO, NPM_URL, REPO_URL, SOURCE_LINK } from "../links";

/**
 * The hero's headline and sub-line. Change the wording here: nothing else on the page depends on it.
 * - `headline`: one entry per line; *stars* mark the words underlined in amber.
 * - `lead`: the first sentence under it, set stronger; `sub` follows it in the same paragraph.
 *   `Backticks` in `sub` mark code.
 */
const HERO = {
  headline: ["OData apps.", "*The right way.*"],
  lead: "OData has never been this easy to work with.",
  sub: "Typed from your `$metadata`, with customizable tables, forms and value helps. Works with SAP® OData services, v2 and v4.",
};

/** Splits `text` at `marker`: [part, marked] pairs, where every second part is the marked one. */
const parts = (text, marker) => text.split(marker).map((part, i) => [part, i % 2 === 1]);

const { Layout } = DefaultTheme;
const route = useRoute();

/** The hero animation loops; WCAG 2.2.2 asks for a way to pause it. */
const paused = ref(false);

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

/** Lines of the hero's panes as [class, text] parts: spacing lives in the strings, not the template. */
const xmlLines = [
  {
    parts: [
      ["t", "<Annotations "],
      ["a", "Target"],
      ["", "="],
      ["s", '"SalesOrder/SoldToParty"'],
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
      ["t", ">"],
    ],
  },
  {
    parts: [
      ["t", "    <PropertyValue "],
      ["a", "Property"],
      ["", "="],
      ["s", '"CollectionPath"'],
    ],
  },
  {
    parts: [
      ["", "      "],
      ["a", "String"],
      ["", "="],
      ["s", '"CustomerVH"'],
      ["t", "/>"],
    ],
  },
  {
    hl: true,
    parts: [["t", "    <ValueListParameterOut"]],
  },
  {
    hl: true,
    parts: [
      ["a", "      LocalDataProperty"],
      ["", "="],
      ["s", '"SoldToPartyName"'],
    ],
  },
  {
    hl: true,
    parts: [
      ["a", "      ValueListProperty"],
      ["", "="],
      ["s", '"CustomerName"'],
      ["t", "/>"],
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
            </div>
            <div class="hero-visual">
              <div class="stream" aria-hidden="true">
                <img class="stream-img only-light" src="/img/hero-stream-light.webp" alt="" />
                <img class="stream-img only-dark" src="/img/hero-stream-dark.webp" alt="" />
              </div>
              <div class="stage-wrap">
                <div class="stage" :class="{ 'is-paused': paused }">
                  <div
                    class="stage-scene"
                    role="img"
                    aria-label="Animation: the Common.ValueList annotation in the $metadata of the service becomes @ui.valueHelp in the generated sales.as model, and then a value-help picker in a live form. Picking customer C-1004 fills Sold-To Party and Sold-To Name."
                  >
                    <svg
                      class="wires"
                      viewBox="0 0 600 585"
                      preserveAspectRatio="xMidYMid meet"
                      aria-hidden="true"
                    >
                      <path class="wire" d="M44 240 C44 280 70 284 102 284" />
                      <path class="wire" d="M150 415 C150 440 184 438 222 438" />
                      <path
                        class="pulse pulse-1"
                        pathLength="100"
                        d="M44 240 C44 280 70 284 102 284"
                      />
                      <path
                        class="pulse pulse-2"
                        pathLength="100"
                        d="M150 415 C150 440 184 438 222 438"
                      />
                      <circle class="socket" cx="44" cy="240" r="4" />
                      <circle class="socket" cx="102" cy="284" r="4" />
                      <circle class="socket" cx="150" cy="415" r="4" />
                      <circle class="socket" cx="222" cy="438" r="4" />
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
                          <span v-for="(part, j) in line.parts" :key="j" :class="part[0]">{{
                            part[1]
                          }}</span>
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
        </section>

        <!-- ═══════════ Where it hurts ═══════════ -->
        <section class="section section-pains" aria-labelledby="pains-title">
          <div class="section-inner od-reveal">
            <p class="eyebrow">Why Atscript OData</p>
            <h2 id="pains-title" class="section-title">Where it hurts, and what we do instead.</h2>
            <p class="section-lead">
              Four things SAP developers keep writing about, and our answer to each. Every answer
              links to something you can open and check; the sources are on the
              <a href="/guide/why">Why page</a>.
            </p>
            <ul class="pairs">
              <li class="pair">
                <WhyArt kind="override" />
                <p class="pair-pain">
                  A template app is quick until one screen has to be different. Then a small change
                  can cost as much as a rewrite.
                </p>
                <h3>Change one field. Keep the rest.</h3>
                <p>
                  Tables, forms and value helps come from the model. When one field must look or
                  work differently, you name your own Vue component for it, and the rest stays
                  generated.
                </p>
                <a class="text-link" href="https://browser.demo.odata.atscript.dev/coffees/17"
                  >Five custom fields on Coffee 17</a
                >
              </li>
              <li class="pair">
                <WhyArt kind="plumbing" />
                <p class="pair-pain">
                  Value lists, texts and labels are already in your <code>$metadata</code>. Wiring
                  them up again by hand, screen after screen, is wasted work.
                </p>
                <h3>Your service's annotations already work.</h3>
                <p>
                  Value lists become pickers that filter by the form, fill related fields and show
                  the text next to the code. What we can't bind is listed at the end of the
                  generated file. Nothing is dropped quietly.
                </p>
                <a class="text-link" href="https://browser.demo.odata.atscript.dev/orders/1091"
                  >Pick a café on order 1091</a
                >
              </li>
              <li class="pair">
                <WhyArt kind="types" />
                <p class="pair-pain">
                  Without types for the service's data, a misspelled field in a filter shows up at
                  runtime, not in your editor.
                </p>
                <h3>Types from <code>$metadata</code>, not by hand.</h3>
                <p>
                  Every entity set becomes a TypeScript type on each build. Misspell a field in a
                  filter, or pass a number where the service wants a decimal string, and the
                  compiler tells you.
                </p>
                <a class="text-link" href="/guide/type-safety">What the compiler checks</a>
              </li>
              <li class="pair">
                <WhyArt kind="theme" />
                <p class="pair-pain">
                  Your company has a brand. Making an app built on someone else's design system wear
                  it takes real work.
                </p>
                <h3>Your look, your fonts.</h3>
                <p>
                  The screens take your palette and your fonts, and any built-in style can be
                  overridden. Our demo is a coffee roaster's back office, in the roaster's own
                  brand.
                </p>
                <a class="text-link" href="/demo/browser#your-own-look"
                  >How the demo got its look</a
                >
              </li>
            </ul>
            <p class="pairs-foot">
              Also handled for you: the <a href="/guide/writes#csrf-tokens">CSRF token</a>,
              <a href="/guide/writes#version-tokens">ETags as <code>If-Match</code></a
              >, <a href="/guide/browser-client#batching"><code>$batch</code></a
              >, and
              <a href="/guide/errors#messages-by-field"
                >the service's messages on the fields they name</a
              >.
            </p>
          </div>
        </section>

        <!-- ═══════════ Three paths ═══════════ -->
        <section class="section section-paths" aria-labelledby="paths-title">
          <div class="section-inner od-reveal">
            <p class="eyebrow">Three paths</p>
            <h2 id="paths-title" class="section-title">Start small, go further, no rewrite.</h2>
            <p class="section-lead">
              Each path builds on the one before, and your screens come along. Some code around them
              changes:
              <a href="/guide/choose-your-path#switching-later">what changes when you switch</a>.
            </p>
            <div class="paths">
              <article class="mode">
                <div class="mode-copy">
                  <p class="mode-tag">
                    <span class="mode-num" aria-hidden="true">1</span> Simplest
                  </p>
                  <h3>A browser app on your service</h3>
                  <p>
                    Your Vue app talks OData to the service, with each user's own login. Host it
                    inside your SAP system as a BSP app, or behind a reverse proxy, so the page and
                    the service share one origin.
                  </p>
                  <p class="mode-links">
                    <a
                      class="text-link"
                      href="/guide/choose-your-path#path-1"
                      aria-label="Path 1 in detail: a browser app"
                      >In detail</a
                    >
                    <a
                      class="text-link"
                      :href="DEMO.browser.app"
                      aria-label="Live demo: browser client app"
                      >Live demo</a
                    >
                  </p>
                </div>
                <div class="lane" aria-label="Browser, then your OData service">
                  <span class="node">Browser<small>Atscript UI</small></span>
                  <span class="link"><span class="link-label">OData</span></span>
                  <span class="node node-service">Your OData service<small>v2 or v4</small></span>
                </div>
              </article>
              <article class="mode">
                <div class="mode-copy">
                  <p class="mode-tag">
                    <span class="mode-num" aria-hidden="true">2</span> More control
                  </p>
                  <h3>Your Moost server in front</h3>
                  <p>
                    Your server signs in your own users, applies your rules and calls the service
                    with one technical account. It adds actions on all matching rows, and scripts
                    and jobs.
                  </p>
                  <p class="mode-links">
                    <a
                      class="text-link"
                      href="/guide/choose-your-path#path-2"
                      aria-label="Path 2 in detail: your Moost server"
                      >In detail</a
                    >
                    <a
                      class="text-link"
                      :href="DEMO.moost.app"
                      aria-label="Live demo: Moost server app"
                      >Live demo</a
                    >
                  </p>
                </div>
                <div
                  class="lane"
                  aria-label="Browser, then your Moost server, then your OData service"
                >
                  <span class="node">Browser<small>Atscript UI</small></span>
                  <span class="link"><span class="link-label">REST</span></span>
                  <span class="node node-server">Moost server<small>your rules</small></span>
                  <span class="link"><span class="link-label">OData</span></span>
                  <span class="node node-service">Your OData service<small>v2 or v4</small></span>
                </div>
              </article>
              <article class="mode">
                <div class="mode-copy">
                  <p class="mode-tag">
                    <span class="mode-num" aria-hidden="true">3</span> Services your team owns
                  </p>
                  <h3>Move to the open stack</h3>
                  <p>
                    For services your team owns, such as SAP CAP® apps: move one group of related
                    collections at a time to Atscript DB, behind the same server. You copy the data
                    and rewrite the actions; the rest stays on OData until you move it.
                  </p>
                  <p class="mode-links">
                    <a
                      class="text-link"
                      href="/guide/choose-your-path#path-3"
                      aria-label="Path 3 in detail: the open stack"
                      >In detail</a
                    >
                    <a class="text-link" href="/from-cap/">Migrating from SAP CAP</a>
                  </p>
                </div>
                <div
                  class="lane"
                  aria-label="Browser, then your Moost server, then Atscript DB for what you moved and your OData service for the rest"
                >
                  <span class="node">Browser<small>Atscript UI</small></span>
                  <span class="link"><span class="link-label">REST</span></span>
                  <span class="node node-server">Moost server<small>your rules</small></span>
                  <span class="link link-fork" />
                  <span class="fork">
                    <span class="node node-db"
                      >Atscript DB<small
                        >what you moved: PostgreSQL, MySQL, SQLite, MongoDB</small
                      ></span
                    >
                    <span class="node node-service">Your OData service<small>the rest</small></span>
                  </span>
                </div>
              </article>
            </div>
            <p class="paths-note">
              Since v9, SAP CAP's licence allows productive use for applications “operated on BTP or
              any other platform licensed from SAP”.
              <a href="/from-cap/#the-license">Quoted with its source</a>. Not legal advice.
            </p>
          </div>
        </section>

        <!-- ═══════════ How it works ═══════════ -->
        <section class="section section-how" aria-labelledby="how-title">
          <div class="section-inner od-reveal">
            <p class="eyebrow">How it works</p>
            <h2 id="how-title" class="section-title">
              From <code>$metadata</code> to a screen in three steps.
            </h2>
            <ol class="steps">
              <li class="step">
                <span class="step-num" aria-hidden="true">1</span>
                <h3 class="step-title">Save</h3>
                <p class="step-text">
                  Open the service's <code>$metadata</code> in your browser and save it. One file
                  holds every entity set.
                </p>
                <div class="mini mini-browser" aria-hidden="true">
                  <span class="mb-bar"
                    ><i /><i /><i /><span class="mb-url">…/ZSALES_SRV/<b>$metadata</b></span></span
                  >
                  <span class="mb-save"
                    ><span class="mb-icon">↓</span> Save as <b>src/odata/sales.xml</b></span
                  >
                </div>
              </li>
              <li class="step">
                <span class="step-num" aria-hidden="true">2</span>
                <h3 class="step-title">Generate</h3>
                <p class="step-text">
                  Every build writes typed models, tweakable in <code>annotate</code> blocks. At
                  runtime they follow the live service.
                </p>
                <pre class="mini"><code><span class="c">// atscript.config.ts</span>
odata({
  services: [{
    name: <span class="s">"sales"</span>,
    metadata: <span class="s">"odata/sales.xml"</span>,
    language: <span class="s">"EN"</span>,
  }],
})</code></pre>
              </li>
              <li class="step">
                <span class="step-num" aria-hidden="true">3</span>
                <h3 class="step-title">Render</h3>
                <p class="step-text">
                  Point Atscript UI at an entity set. Tables, forms and value helps appear.
                </p>
                <pre class="mini"><code>&lt;<span class="t">AsTableRoot</span>
  url=<span class="s">"/odata/sales/SalesOrder"</span>&gt;
  &lt;<span class="t">AsFilters</span> /&gt; &lt;<span class="t">AsTable</span> /&gt;
&lt;/<span class="t">AsTableRoot</span>&gt;</code></pre>
              </li>
            </ol>

            <div class="code-block">
              <h3 class="code-title">The model is generated. The screen is plain Vue.</h3>
              <p class="code-lead">
                Generated on every build, imported like any module, checked by the compiler.
              </p>
              <div class="code-pair">
                <figure class="code-card">
                  <figcaption>
                    <span class="file">src/odata/sales.as</span><span class="tag">generated</span>
                  </figcaption>
                  <div class="vp-doc snippet"><SnippetModel /></div>
                </figure>
                <figure class="code-card">
                  <figcaption>
                    <span class="file">src/views/SalesOrders.vue</span
                    ><span class="tag tag-yours">your code</span>
                  </figcaption>
                  <div class="vp-doc snippet"><SnippetVue /></div>
                </figure>
              </div>
            </div>

            <figure class="demo-shot">
              <a class="demo-shot-link" :href="DEMO.browser.app">
                <img
                  src="/img/demo-overview.webp"
                  width="1440"
                  height="900"
                  loading="lazy"
                  alt="The demo app's Overview: a coffee roaster's back office in its own brand, with the order pipeline, revenue by month and the bestsellers, all read from an OData v4 service"
                />
              </a>
              <figcaption>
                The demo: a coffee roaster's back office on an OData v4 service, in the roaster's
                own brand.
                <a :href="DEMO.browser.app">Open it live</a> ·
                <a href="/demo/">Walkthrough</a>
              </figcaption>
            </figure>
          </div>
        </section>

        <!-- ═══════════ Open and honest ═══════════ -->
        <section class="section section-open" aria-labelledby="open-title">
          <div class="section-inner od-reveal">
            <p class="eyebrow">Open and honest</p>
            <h2 id="open-title" class="section-title">Open source, and plain about its limits.</h2>
            <ul class="facts">
              <li class="fact">
                <h3>MIT-licensed and open source</h3>
                <p>
                  Every package: Atscript, Atscript DB, Atscript UI, Moost and the OData packages.
                </p>
                <p class="fact-links">
                  <a class="text-link" :href="REPO_URL">Source on GitHub</a>
                  <a class="text-link" :href="NPM_URL">npm</a>
                </p>
              </li>
              <li class="fact">
                <h3>A preview, said plainly</h3>
                <p>
                  The packages are 0.0.x, and their APIs may still change. No drafts and no
                  floorplans yet, and no benchmarks.
                </p>
                <p class="fact-links">
                  <a class="text-link" href="/guide/limitations">Limitations</a>
                </p>
              </li>
              <li class="fact">
                <h3>Sometimes SAP's tools fit better</h3>
                <p>
                  Standard floorplans, draft editing, an app that lives in the launchpad, or the SAP
                  look: there, SAP's own tools are the better choice.
                </p>
                <p class="fact-links">
                  <a class="text-link" href="/guide/why#when-sap-tools-fit-better"
                    >When SAP Fiori® elements is the better fit</a
                  >
                </p>
              </li>
            </ul>
          </div>
        </section>

        <!-- ═══════════ CTA ═══════════ -->
        <section class="section section-cta" aria-labelledby="cta-title">
          <div class="cta-art" aria-hidden="true">
            <img class="only-light" src="/img/art-panes-light.webp" alt="" loading="lazy" />
            <img class="only-dark" src="/img/art-panes-dark.webp" alt="" loading="lazy" />
          </div>
          <div class="section-inner cta-inner od-reveal">
            <h2 id="cta-title" class="cta-title">Start with your OData service.</h2>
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
.eyebrow {
  margin: 0 0 14px;
  font-family: var(--od-font-display);
  font-stretch: 125%;
  font-weight: 700;
  font-size: 12px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--od-amber-ink);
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
.section-lead {
  margin: 0 0 40px;
  max-width: 64ch;
  font-size: 18px;
  line-height: 1.65;
  color: var(--od-ink-2);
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

.od-home .section-lead a,
.od-home .pairs-foot a,
.od-home .paths-note a,
.od-home .demo-shot figcaption a,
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
  gap: 48px;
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
  font-size: clamp(32px, 8.6vw, 64px);
  line-height: 1;
  color: var(--od-ink);
}
.hero-line {
  display: block;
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

/* ── Stage: the three panes ── */
.hero-visual {
  position: relative;
  min-width: 0;
}
.stage-wrap {
  position: relative;
  container-type: inline-size;
}
.stage {
  position: relative;
}
/* The generated stream flows into pane 1; blending drops the image's own background. */
.stream {
  position: absolute;
  left: 0;
  top: 17%;
  width: 150%;
  pointer-events: none;
  transform: translate(-72%, -48%);
  -webkit-mask-image:
    linear-gradient(90deg, transparent 40%, #000 60%, #000 73%, transparent 84%),
    linear-gradient(180deg, transparent 16%, #000 34%, #000 64%, transparent 82%);
  -webkit-mask-composite: source-in;
  mask-image:
    linear-gradient(90deg, transparent 40%, #000 60%, #000 73%, transparent 84%),
    linear-gradient(180deg, transparent 16%, #000 34%, #000 64%, transparent 82%);
  mask-composite: intersect;
  clip-path: inset(12% 15% 16% 39%);
}
.stream {
  mix-blend-mode: multiply;
}
.dark .stream {
  mix-blend-mode: screen;
}
.stream-img {
  width: 100%;
  height: auto;
}
@media (max-width: 1099px) {
  .stream {
    display: none;
  }
}
.stage-scene {
  position: relative;
  aspect-ratio: 600 / 585;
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
  top: 2%;
  width: 62%;
  height: 39%;
}
.pane-as {
  left: 17%;
  top: 35.4%;
  width: 70%;
  height: 35%;
}
.pane-ui {
  left: 37%;
  top: 60%;
  width: 63%;
  height: 40%;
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

/* ════════════ Where it hurts ════════════ */
.section-pains {
  background: var(--vp-c-bg);
}
.pairs {
  display: grid;
  gap: 48px 40px;
  margin: 0;
  padding: 0;
  list-style: none;
}
@media (min-width: 760px) {
  .pairs {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.pair {
  display: flex;
  flex-direction: column;
  margin: 0;
  min-width: 0;
}
.pair-pain {
  margin: 0 0 16px;
  padding-left: 14px;
  border-left: 3px solid var(--od-amber);
  font-size: 15px;
  line-height: 1.6;
  color: var(--od-ink-3);
}
.pair-pain code {
  font-size: 0.85em;
}
.pair h3 {
  margin: 0 0 8px;
  font-family: var(--od-font-display);
  font-stretch: 108%;
  font-weight: 750;
  font-size: 21px;
  line-height: 1.3;
  letter-spacing: -0.01em;
  color: var(--od-ink);
}
.pair h3 code {
  font-size: 0.85em;
}
.pair > p:not(.pair-pain) {
  margin: 0;
  font-size: 16px;
  line-height: 1.65;
  color: var(--od-ink-2);
}
.pair .text-link {
  margin-top: 14px;
  align-self: flex-start;
}
.pairs-foot {
  margin: 56px 0 0;
  padding-top: 24px;
  border-top: 1px solid var(--od-line-strong);
  font-size: 16px;
  line-height: 1.7;
  color: var(--od-ink-2);
}

/* ════════════ How it works ════════════ */
.section-how {
  background: var(--od-paper);
}
.steps {
  list-style: none;
  margin: 40px 0 0;
  padding: 0;
  display: grid;
  /* One column that never grows past the page: the code minis scroll inside it. */
  grid-template-columns: minmax(0, 1fr);
  gap: 20px;
}
@media (min-width: 960px) {
  .steps {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
.step {
  position: relative;
  display: flex;
  flex-direction: column;
  padding: 26px 24px 24px;
  border-radius: 18px;
  background: var(--od-panel);
  border: 1px solid var(--od-line);
}
.step-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  width: 34px;
  height: 34px;
  margin-bottom: 18px;
  border-radius: 50%;
  background: var(--od-violet);
  color: var(--od-panel);
  font-family: var(--od-font-display);
  font-weight: 800;
  font-size: 15px;
}
.step-title {
  margin: 0 0 8px;
  font-family: var(--od-font-display);
  font-stretch: 112%;
  font-weight: 760;
  font-size: 22px;
  color: var(--od-ink);
}
.step-text {
  margin: 0 0 18px;
  line-height: 1.65;
  color: var(--od-ink-2);
}
.mini {
  margin: auto 0 0;
  padding: 14px 16px;
  overflow-x: auto;
  border-radius: 12px;
  background: #160e3a;
  color: #e7e2ff;
  font-size: 12.5px;
  line-height: 1.6;
}
.dark .mini {
  background: #0b0819;
  border: 1px solid var(--od-line);
}
.mini-browser {
  display: grid;
  gap: 12px;
  font-family: var(--vp-font-family-mono);
}
.mb-bar {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 7px 10px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.07);
}
.mb-bar i {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: rgba(183, 164, 255, 0.35);
}
.mb-url {
  margin-left: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #c3bce3;
}
.mb-url b,
.mb-save b {
  color: #ffb938;
  font-weight: 600;
}
.mb-save {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 2px;
}
.mb-icon {
  display: inline-grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: #7c5bff;
  color: #fff;
  font-weight: 700;
}
.mini code {
  padding: 0;
  background: none;
  color: inherit;
  font-size: inherit;
}
.mini .c {
  color: #9c94c4;
}
.mini .s {
  color: #ffc65c;
}
.mini .t {
  color: #b7a4ff;
}

/* ════════════ Three paths ════════════ */
.section-paths {
  background: var(--vp-c-bg);
  border-top: 1px solid var(--od-line);
}
.paths {
  margin-top: 8px;
}
.mode {
  display: grid;
  gap: 20px 48px;
  align-items: center;
  padding: 32px 0;
  border-bottom: 1px solid var(--od-line);
}
.mode:last-child {
  border-bottom: 0;
}
@media (min-width: 960px) {
  .mode {
    grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  }
}
.mode-tag {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 10px;
  font-family: var(--od-font-display);
  font-stretch: 125%;
  font-weight: 700;
  font-size: 11.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--od-amber-ink);
}
.mode-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--od-violet);
  color: var(--od-panel);
  font-stretch: 100%;
  font-weight: 800;
  font-size: 13px;
  letter-spacing: 0;
}
.mode-copy h3 {
  margin: 0 0 8px;
  font-family: var(--od-font-display);
  font-stretch: 108%;
  font-weight: 750;
  font-size: 22px;
  line-height: 1.3;
  color: var(--od-ink);
}
.mode-copy p {
  margin: 0;
  line-height: 1.7;
  color: var(--od-ink-2);
}
.mode-copy .mode-links {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 24px;
  margin-top: 12px;
}
.mode-links .text-link {
  margin-top: 0;
}
.lane {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  row-gap: 10px;
}
.node {
  display: inline-flex;
  flex-direction: column;
  padding: 12px 16px;
  border-radius: 12px;
  border: 1px solid var(--od-line-strong);
  background: var(--od-panel);
  font-family: var(--od-font-display);
  font-stretch: 108%;
  font-weight: 700;
  font-size: 15px;
  color: var(--od-ink);
  white-space: nowrap;
}
.node small {
  font-family: var(--vp-font-family-base);
  font-weight: 500;
  font-size: 12.5px;
  color: var(--od-ink-3);
}
.node-server {
  border-color: var(--od-violet);
  background: var(--od-violet-tint);
}
.node-service {
  border-style: dashed;
}
.node-db {
  border-color: var(--od-amber);
  background: var(--od-amber-soft);
  white-space: normal;
}
.link {
  position: relative;
  flex: 1 1 44px;
  min-width: 44px;
  max-width: 140px;
  height: 2px;
  margin: 0 6px;
  background: var(--od-line-strong);
  overflow: visible;
}
.link::after {
  content: "";
  position: absolute;
  right: -1px;
  top: -4px;
  border: 5px solid transparent;
  border-left: 7px solid var(--od-line-strong);
  border-right: 0;
}
.link-label {
  position: absolute;
  left: 50%;
  bottom: 8px;
  transform: translateX(-50%);
  font-family: var(--vp-font-family-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--od-amber-ink);
}
.link-fork {
  flex: 0 1 32px;
  min-width: 28px;
}
.fork {
  display: inline-flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  flex: 1 1 200px;
}
.fork .node {
  max-width: 260px;
}
.paths-note {
  margin: 24px 0 0;
  padding: 16px 20px;
  border-radius: 14px;
  border: 1px solid var(--od-line-strong);
  border-left: 4px solid var(--od-amber);
  background: var(--od-panel);
  font-size: 15px;
  line-height: 1.7;
  color: var(--od-ink-2);
}

@media (max-width: 640px) {
  .lane {
    flex-direction: column;
    align-items: flex-start;
  }
  .link {
    flex: none;
    width: 2px;
    min-width: 0;
    height: 30px;
    margin: 6px 0 6px 22px;
  }
  .link::after {
    right: auto;
    left: -4px;
    top: auto;
    bottom: -1px;
    border: 5px solid transparent;
    border-top: 7px solid var(--od-line-strong);
    border-bottom: 0;
  }
  .link-label {
    left: 12px;
    bottom: auto;
    top: 50%;
    transform: translateY(-50%);
  }
  .link-fork {
    height: 22px;
  }
  .fork {
    flex: none;
    width: 100%;
  }
}

/* ════════════ The code, and the demo ════════════ */
.code-block {
  margin-top: 72px;
}
.code-title {
  margin: 0 0 8px;
  font-family: var(--od-font-display);
  font-stretch: 112%;
  font-weight: 760;
  font-size: 26px;
  line-height: 1.25;
  color: var(--od-ink);
}
.code-lead {
  margin: 0 0 28px;
  font-size: 17px;
  line-height: 1.65;
  color: var(--od-ink-2);
}
.code-pair {
  display: grid;
  gap: 24px;
  align-items: start;
}
@media (min-width: 1024px) {
  .code-pair {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
}
.code-card {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  border-radius: 16px;
  border: 1px solid var(--od-line-strong);
  background: var(--vp-code-block-bg);
  box-shadow: var(--od-shadow);
}
.code-card figcaption {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--od-line);
  background: var(--od-panel);
}
.code-card .file {
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  font-weight: 600;
  color: var(--od-ink);
}
.code-card .tag {
  margin-left: auto;
  padding: 2px 9px;
  border-radius: 999px;
  font-family: var(--od-font-display);
  font-stretch: 125%;
  font-weight: 700;
  font-size: 10.5px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--od-ink-3);
  border: 1px solid var(--od-line-strong);
}
.code-card .tag-yours {
  color: var(--od-amber-ink);
  border-color: var(--od-amber);
}
.snippet :deep(div[class*="language-"]) {
  margin: 0 !important;
  border-radius: 0 !important;
}
.snippet :deep(code) {
  padding: 0;
  border-radius: 0;
  background: none;
  color: inherit;
}
.demo-shot {
  margin: 72px 0 0;
}
.demo-shot-link {
  display: block;
  overflow: hidden;
  border-radius: 16px;
  border: 1px solid var(--od-line-strong);
  box-shadow: var(--od-shadow);
  transition:
    border-color 0.2s,
    transform 0.2s;
}
.demo-shot-link:hover {
  border-color: var(--od-violet);
  transform: translateY(-2px);
}
.demo-shot img {
  display: block;
  width: 100%;
  height: auto;
}
.demo-shot figcaption {
  margin-top: 14px;
  font-size: 15px;
  line-height: 1.6;
  color: var(--od-ink-3);
}

/* ════════════ Open and honest ════════════ */
.section-open {
  background: var(--vp-c-bg);
}
.facts {
  display: grid;
  gap: 16px;
  margin: 32px 0 0;
  padding: 0;
  list-style: none;
}
@media (min-width: 900px) {
  .facts {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
.fact {
  display: flex;
  flex-direction: column;
  padding: 24px;
  border-radius: 16px;
  border: 1px solid var(--od-line);
  background: var(--od-panel);
}
.fact h3 {
  margin: 0 0 8px;
  font-family: var(--od-font-display);
  font-stretch: 108%;
  font-weight: 750;
  font-size: 19px;
  line-height: 1.3;
  color: var(--od-ink);
}
.fact p {
  margin: 0;
  line-height: 1.65;
  color: var(--od-ink-2);
}
.fact .fact-links {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 20px;
  margin-top: auto;
  padding-top: 14px;
}
.fact-links .text-link {
  /* Inline, so a link that wraps keeps its arrow after the last word. */
  display: inline;
  margin-top: 0;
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
