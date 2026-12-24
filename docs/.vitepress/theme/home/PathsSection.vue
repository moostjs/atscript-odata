<script setup lang="ts">
import SectionHead from "./SectionHead.vue";

const PATHS = [
  {
    art: "browser",
    name: "Browser app",
    pros: ["Each user's own login", "No server code of your own", "Can run in your SAP system"],
    also: "Deploy as a BSP app",
    href: "/guide/deploy-bsp",
  },
  {
    art: "moost",
    name: "Moost server",
    pros: [
      "Your own users and rules",
      "The browser never calls the service",
      "Scripts and jobs, too",
    ],
    also: "Set up the server",
    href: "/guide/server",
  },
  {
    art: "open",
    name: "Open stack",
    pros: [
      "For services your team owns",
      "Move the data to your own database",
      "You keep your screens",
    ],
    also: "From SAP CAP",
    href: "/from-cap/",
  },
];
</script>

<template>
  <section class="slant">
    <div class="inner">
      <SectionHead
        title="Three ways to run your app."
        line="Start with an app that runs only in the browser. Add a server of your own, on the Moost framework, when you need one."
        more="/guide/choose-your-path"
        about="the three ways"
      />
      <ol class="show">
        <li v-for="(path, i) in PATHS" :key="path.art">
          <img
            v-for="theme in ['light', 'dark']"
            :key="theme"
            :class="`in-${theme}`"
            :src="`/img/paths/${path.art}-${theme}.webp`"
            width="800"
            height="533"
            loading="lazy"
            alt=""
          />
          <h3>
            <a :href="`/guide/choose-your-path#path-${i + 1}`">{{ path.name }}</a>
          </h3>
          <ul>
            <li v-for="pro in path.pros" :key="pro">{{ pro }}</li>
          </ul>
          <p class="links">
            <a :href="path.href">{{ path.also }}</a>
          </p>
        </li>
      </ol>
    </div>
  </section>
</template>

<style scoped>
ol {
  display: grid;
  gap: 20px;
  padding: 0;
  list-style: none;
}
ol > li {
  margin: 0;
  padding: 12px 26px 24px;
  border-radius: 16px;
  background: var(--vp-c-bg);
  box-shadow: var(--od-shadow);
}
/* The ground of the dark pictures. */
.dark ol > li {
  background: var(--vp-c-bg-soft);
}
img {
  width: 100%;
  height: auto;
}
h3 {
  margin-top: 6px;
  font-size: 23px;
  font-weight: 780;
}
h3 a:hover {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
  text-underline-offset: 4px;
}
ul {
  margin: 12px 0 0;
  padding: 0;
  list-style: none;
}
ul li {
  margin: 0;
  padding: 4px 0 4px 26px;
  background: linear-gradient(var(--od-amber), var(--od-amber)) 0 50% / 14px 4px no-repeat;
  font-size: 16.5px;
  line-height: 1.45;
}
.links {
  margin: 14px 0 0;
  font-size: 16px;
}
@media (min-width: 560px) and (max-width: 859px) {
  ol > li {
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-template-rows: 1fr auto auto 1fr;
    column-gap: 26px;
    padding-block: 16px;
  }
  img {
    grid-row: 1 / -1;
    align-self: center;
  }
  ol > li > :not(img) {
    grid-column: 2;
  }
  h3 {
    align-self: end;
  }
}
@media (min-width: 860px) {
  ol {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
