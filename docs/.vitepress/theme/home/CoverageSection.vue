<script setup lang="ts">
import SectionHead from "./SectionHead.vue";

/** The strongest of each kind, and the page that leads to the rest. */
type Link = [text: string, href: string];
const GROUPS: Array<[title: string, all: string, links: Link[]]> = [
  [
    "Models",
    "/guide/generating-models",
    [
      ["Codes shown with their texts", "/guide/value-helps#texts-next-to-codes"],
      ["Relations between entity sets", "/guide/relations"],
      ["Runs on the live $metadata", "/guide/live-metadata"],
      ["Server warning when the service changed", "/guide/live-metadata#drift-report"],
      ["Add your own annotations", "/guide/generating-models#enrich-the-generated-types"],
    ],
  ],
  [
    "Reading",
    "/guide/browser-client",
    [
      ["Typed clients", "/guide/browser-client#typed-clients"],
      ["Sums and counts per group, on v4", "/guide/aggregation"],
      ["Computed columns of your own", "/guide/browser-client#computed-columns"],
      ["Several calls in one $batch", "/guide/browser-client#batching"],
      ["SAP and standard OData dialects", "/guide/dialects"],
    ],
  ],
  [
    "Writing",
    "/guide/writes",
    [
      ["ETags checked on save", "/guide/writes#version-tokens"],
      ["Actions and functions", "/guide/operations"],
      ["Save several rows at once", "/guide/writes#several-rows-at-once"],
      ["Service messages at their fields", "/guide/errors#messages-by-field"],
    ],
  ],
  [
    "Running",
    "/guide/server",
    [
      ["Deploy as a BSP app", "/guide/deploy-bsp"],
      ["Scripts and jobs", "/guide/server#from-scripts-and-jobs"],
      ["Credentials and sessions", "/guide/credentials-sessions"],
      [
        "Your own database tables next to OData",
        "/guide/value-helps#your-own-models-next-to-odata-sets",
      ],
    ],
  ],
];
</script>

<template>
  <section>
    <div class="inner">
      <SectionHead title="What else you get." />
      <div class="groups show">
        <div v-for="[title, all, links] in GROUPS" :key="title">
          <h3>{{ title }}</h3>
          <ul>
            <li v-for="[text, href] in links" :key="text">
              <a :href="href">{{ text }}</a>
            </li>
          </ul>
          <p class="links">
            <a :href="all"
              >See all<span class="visually-hidden"> of {{ title }}</span></a
            >
          </p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.groups {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 32px 40px;
}
h3 {
  padding-bottom: 10px;
  border-bottom: 3px solid var(--vp-c-brand-1);
  font-size: 20px;
  font-weight: 760;
}
ul {
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
}
li {
  margin: 0;
}
li a {
  display: block;
  padding: 4px 0;
  font-size: 15.5px;
  line-height: 1.45;
}
li a:hover {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
  text-underline-offset: 4px;
}
.links {
  margin: 10px 0 0;
  font-size: 15px;
}
@media (min-width: 960px) {
  .groups {
    grid-template-columns: repeat(4, 1fr);
  }
}
@media (max-width: 639px) {
  .groups {
    column-gap: 20px;
  }
  li a {
    font-size: 14px;
  }
}
</style>
