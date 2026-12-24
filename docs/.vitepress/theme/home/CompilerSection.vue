<script setup lang="ts">
import MarkedCode from "./MarkedCode.vue";
import SectionHead from "./SectionHead.vue";

/** Each call, and what TypeScript says about it (the first two are cut). */
const MISTAKES = [
  [
    "A wrong field",
    `
orders.query({
  filter: { ‹wrong|status_cod›: "N" },
});`,
    "'status_cod' does not exist in type 'FilterExpr<{ ID: number; … }>'",
  ],
  [
    "A missing parameter",
    `
odata.call(ops.bestsellers, {
  ‹wrong|params›: { weeks: 12 },
});`,
    "Property 'count' is missing in type '{ weeks: number; }' …",
  ],
  [
    "A number for a decimal",
    `
coffees.update({
  ID: 1, ‹wrong|price›: 14.2,
});`,
    "Type 'number' is not assignable to type 'decimal'.",
  ],
];
</script>

<template>
  <section>
    <div class="inner">
      <SectionHead
        title="Typos stop at the compiler."
        line="Your service's fields, filters and action parameters become TypeScript types, so a wrong name is an error before the app runs."
        more="/guide/type-safety"
        about="type safety"
      />
      <div class="cards show">
        <article v-for="[name, code, message] in MISTAKES" :key="name">
          <h3>{{ name }}</h3>
          <div class="sheet night">
            <MarkedCode :code="code" />
            <p>{{ message }}</p>
          </div>
        </article>
      </div>
    </div>
  </section>
</template>

<style scoped>
.cards {
  display: grid;
  gap: 22px;
}
article {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
h3 {
  font-size: 20px;
  font-weight: 760;
}
.sheet {
  display: flex;
  flex: 1;
  flex-direction: column;
  justify-content: space-between;
}
.landing .sheet :deep(pre code) {
  font-size: 14.5px;
  line-height: 1.8;
}
.sheet p {
  flex: none;
  box-sizing: border-box;
  margin: 0;
  padding: 13px 18px;
  background: #c5204e;
  color: #fff;
  font-family: var(--vp-font-family-mono);
  font-size: 13.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
@media (min-width: 960px) {
  .cards {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .sheet p {
    min-height: 87px;
  }
}
</style>
