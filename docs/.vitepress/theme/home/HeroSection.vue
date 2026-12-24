<script setup lang="ts">
import { DEMOS } from "../../links";
import FrameworkLogo from "./FrameworkLogo.vue";
import StartLinks from "./StartLinks.vue";
</script>

<template>
  <section class="hero">
    <div class="paper" aria-hidden="true"></div>
    <div class="inner">
      <div class="text">
        <p class="name">
          Atscript OData <a href="/guide/why#where-it-stands-today">Preview · 0.0.x</a>
        </p>
        <h1>Apps from your $metadata.</h1>
        <p class="line">
          <span>Typed tables, forms and value helps.</span>
          <span>{{ " " }}Works with SAP® OData services, v2 and v4.</span>
        </p>
        <ul class="frameworks" aria-label="For">
          <li><FrameworkLogo of="vue" /> Vue</li>
          <li><FrameworkLogo of="react" /> React</li>
        </ul>
        <StartLinks also="Live demo" :href="DEMOS[0].app" />
      </div>
      <div class="emblem" aria-hidden="true">
        <div class="stream">
          <img class="in-light" src="/img/hero-stream-light.webp" alt="" />
          <img class="in-dark" src="/img/hero-stream-dark.webp" alt="" />
        </div>
        <img class="logo in-light" src="/logo.svg" width="128" height="128" alt="" />
        <img class="logo in-dark" src="/logo-dark.svg" width="128" height="128" alt="" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.landing .hero {
  margin-top: calc((var(--vp-nav-height) + var(--vp-layout-top-height, 0px)) * -1);
  padding-top: calc(var(--vp-nav-height) + var(--vp-layout-top-height, 0px) + 44px);
  padding-bottom: 52px;
  background: linear-gradient(var(--band), var(--vp-c-bg));
}
.paper {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(var(--vp-c-brand-soft) 1px, transparent 1px),
    linear-gradient(90deg, var(--vp-c-brand-soft) 1px, transparent 1px);
  background-size: 64px 64px;
  opacity: 0.45;
  mask-image: linear-gradient(#000, transparent 85%);
  pointer-events: none;
}
.inner {
  display: grid;
  justify-items: center;
  gap: 40px;
  text-align: center;
}
.text {
  position: relative;
  z-index: 2;
}
.name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 6px 14px;
  margin: 0 0 14px;
  color: var(--vp-c-brand-1);
  font-family: var(--od-font-display);
  font-stretch: 112%;
  font-size: 22px;
  font-weight: 760;
  letter-spacing: -0.01em;
}
.name a {
  padding: 3px 12px;
  border-radius: 999px;
  background: var(--od-amber-soft);
  color: var(--od-amber-ink);
  font-stretch: 100%;
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0;
}
.name a:hover {
  text-decoration: underline;
}
h1 {
  max-width: 12em;
  font-size: clamp(34px, 9.6vw, 52px);
  font-weight: 820;
  line-height: 1.05;
  letter-spacing: -0.03em;
}
.line {
  margin: 16px 0 0;
  color: var(--vp-c-text-2);
  font-size: 20px;
  line-height: 1.5;
  text-wrap: balance;
}
.frameworks {
  display: flex;
  justify-content: center;
  gap: 24px;
  margin: 20px 0 0;
  padding: 0;
  list-style: none;
  font-size: 18px;
  font-weight: 650;
}
.frameworks li {
  display: flex;
  align-items: center;
  gap: 8px;
}
.frameworks :deep(svg) {
  width: 24px;
  height: 24px;
}
.start-links {
  justify-content: center;
  margin-top: 28px;
}
/* The way in. */
.start-links :deep(a:first-child) {
  background: #471aec;
  color: #fff;
}
.start-links :deep(a:first-child:hover) {
  background: #6240dd;
}

/* The plug, and the data that streams to it. */
.emblem {
  position: relative;
  order: -1;
  width: clamp(120px, 34vw, 150px);
  aspect-ratio: 1;
}
.emblem::before {
  content: "";
  position: absolute;
  inset: -30%;
  border-radius: 50%;
  background: radial-gradient(
    closest-side,
    color-mix(in srgb, var(--vp-c-brand-1) 34%, transparent),
    color-mix(in srgb, var(--vp-c-brand-1) 10%, transparent) 60%,
    transparent
  );
  filter: blur(12px);
}
.logo {
  position: relative;
  z-index: 1;
  width: 100%;
  height: auto;
  filter: drop-shadow(0 18px 36px rgba(52, 9, 210, 0.35));
}
/* The stream ends 71% across and 48% down the picture, at the prongs of the plug. Blending drops
   the ground of the picture. */
.stream {
  position: absolute;
  top: 50%;
  left: 4%;
  width: 300%;
  transform: translate(-71%, -48%);
  mask-image:
    linear-gradient(90deg, transparent 40%, #000 60%, #000 73%, transparent 84%),
    linear-gradient(180deg, transparent 16%, #000 34%, #000 64%, transparent 82%);
  mask-composite: intersect;
  clip-path: inset(12% 15% 16% 39%);
  mix-blend-mode: multiply;
  pointer-events: none;
}
.dark .stream {
  mix-blend-mode: screen;
}
.stream img {
  width: 100%;
}
@media (min-width: 560px) {
  .line span {
    display: block;
  }
}
@media (min-width: 860px) {
  .landing .hero {
    padding-top: calc(var(--vp-nav-height) + var(--vp-layout-top-height, 0px) + 72px);
    padding-bottom: 96px;
  }
  .inner {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    justify-items: start;
    text-align: left;
  }
  .name,
  .frameworks,
  .start-links {
    justify-content: flex-start;
  }
  .emblem {
    order: 0;
    width: clamp(200px, 21vw, 300px);
    margin-right: 24px;
  }
}
</style>
