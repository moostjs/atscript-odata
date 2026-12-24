<script setup lang="ts">
import { DEMOS } from "../../links";
import MarkedCode from "./MarkedCode.vue";
import SectionHead from "./SectionHead.vue";

/** The two lines of the demo app that put its own components in. */
const ANNOTATE = `
annotate Coffee {
  ‹anno|@ui.table.component› 'roast'
  roastLevel

  ‹anno|@ui.form.component› 'tags'
  notes
}`;
</script>

<template>
  <section>
    <div class="inner">
      <SectionHead
        title="Make every screen yours."
        line="You lay out the screens in Vue or React and put your own components into cells and fields. The rest stays generated."
        more="/guide/why#customization"
        about="customization"
      />
      <div class="stage show">
        <picture>
          <img
            v-for="theme in ['light', 'dark']"
            :key="theme"
            :class="`in-${theme}`"
            :src="`/img/app-${theme}.webp`"
            width="1760"
            height="1034"
            loading="lazy"
            alt="The demo app: a table of coffees with a bag and roast dots in its cells, and the form of one coffee with a roast scale, tasting notes as tags and a switch."
          />
        </picture>
        <div class="sheet night">
          <p class="file">Your own components for two fields</p>
          <MarkedCode :code="ANNOTATE" />
        </div>
        <ul>
          <li v-for="demo in DEMOS" :key="demo.app">
            <h3>
              <a :href="demo.app">{{ demo.name }}</a>
            </h3>
            <p>{{ demo.text }}</p>
            <a class="source" :href="demo.source"
              >Source<span class="visually-hidden"> of the demo: {{ demo.name }}</span></a
            >
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>

<style scoped>
.stage {
  position: relative;
  display: grid;
  gap: 16px;
}
img {
  width: 100%;
  height: auto;
  border-radius: 14px;
  box-shadow:
    0 0 0 1px var(--od-line),
    var(--od-shadow);
}
/* The live demos: any number of them. */
ul {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
  gap: 14px;
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  position: relative;
  margin: 0;
  padding: 12px 18px;
  border-radius: 12px;
  background: var(--vp-c-brand-soft);
}
li:hover {
  background: color-mix(in srgb, var(--vp-c-brand-1) 24%, transparent);
}
h3 {
  font-size: 18px;
  font-weight: 760;
}
h3 a::after {
  content: "↗";
  content: "↗" / "";
  margin-left: 8px;
  color: var(--vp-c-brand-1);
}
/* The whole card opens the demo. */
h3 a::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 12px;
}
li p {
  margin: 2px 0 0;
  padding-right: 60px;
  font-size: 14.5px;
  line-height: 1.45;
}
.source {
  position: absolute;
  right: 18px;
  bottom: 12px;
  font-size: 14px;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 4px;
}
/* The form of the picture, and the cells next to it. */
@media (max-width: 639px) {
  img {
    aspect-ratio: 6 / 7;
    object-fit: cover;
    object-position: right;
  }
}
@media (min-width: 860px) {
  .stage {
    row-gap: 24px;
  }
  img {
    width: 86%;
    margin-left: auto;
  }
  ul {
    margin-left: 354px;
  }
  .sheet {
    position: absolute;
    bottom: 0;
    left: 0;
    width: 330px;
    box-shadow: 0 24px 50px -20px rgba(22, 14, 58, 0.7);
  }
  .landing .sheet :deep(pre code) {
    font-size: 14.5px;
  }
}
</style>
