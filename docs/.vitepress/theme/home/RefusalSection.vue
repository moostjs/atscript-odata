<script setup lang="ts">
import MarkedCode from "./MarkedCode.vue";
import SectionHead from "./SectionHead.vue";

/** Calls that OData cannot express, and the client's answers. */
const REFUSED = [
  [
    `$with: [{ name: "Order_Details", ‹filter|filter: …› }]`,
    `"Order_Details": a filter on an expansion cannot be expressed in OData v2`,
  ],
  [
    `stockKg: { ‹filter|$inc: 5› }`,
    `"stockKg": $inc cannot be sent to OData, which has no arithmetic in an update; send the new value`,
  ],
  [
    `name: { ‹filter|$regex: /^(Huila|Cauca)/› }`,
    `"name": the pattern /^(Huila|Cauca)/ cannot be translated to OData ("(" is a regular expression operator); only literal text, optionally anchored with ^ and $, is supported`,
  ],
];
</script>

<template>
  <section>
    <div class="inner">
      <SectionHead
        title="Clear errors, before anything is sent."
        line="When OData has no way to express your call, the call is refused, and the error tells you the reason."
        more="/guide/limitations"
        about="the limits"
      />
      <dl class="show">
        <div v-for="[code, answer] in REFUSED" :key="code">
          <dt class="night"><MarkedCode :code="code" /></dt>
          <dd><b>400</b>{{ answer }}</dd>
        </div>
      </dl>
    </div>
  </section>
</template>

<style scoped>
dl {
  display: grid;
  gap: 12px;
}
dl > div {
  display: grid;
  overflow: hidden;
  border-radius: 14px;
}
dt {
  display: flex;
  align-items: center;
  background: var(--vp-c-bg);
}
.landing dt :deep(pre code) {
  font-size: 14.5px;
  white-space: pre-wrap;
}
dd {
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: 0;
  margin: 0;
  padding: 14px 20px;
  background: var(--od-amber-soft);
  font-size: 15.5px;
  line-height: 1.5;
}
b {
  flex: none;
  padding: 2px 11px;
  border-radius: 7px;
  background: #f2a516;
  color: #160e3a;
  font-family: var(--od-font-display);
  font-size: 15px;
  font-weight: 760;
}
@media (min-width: 860px) {
  dl > div {
    grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  }
}
</style>
