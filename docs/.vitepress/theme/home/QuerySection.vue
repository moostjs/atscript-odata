<script setup lang="ts">
import MarkedCode from "./MarkedCode.vue";
import SectionHead from "./SectionHead.vue";

/** One call, and what the client asks a v4 and a v2 service for it (decoded, with line breaks). */
const QUERY = `
orders.pages({
  filter: { ‹filter|Freight: { $gte: "50" }, ShipName: { $regex: /Sant/ }› },
  controls: {
    ‹columns|$select: ["OrderID", "ShipCity"]›,
    ‹sort|$sort: { Freight: -1 }›,
    ‹relation|$with: [{ name: "Customer" }]›,
  },
}, ‹limit|1, 5›);`;
const SENT = [
  [
    "OData v4",
    `
GET Orders?‹limit|$top=5›
&‹filter|$filter=(Freight ge 50 and contains(ShipName,'Sant'))›
&‹columns|$select=OrderID,ShipCity›
&‹sort|$orderby=Freight desc,OrderID desc›
&‹limit|$count=true›
&‹relation|$expand=Customer›`,
  ],
  [
    "OData v2",
    `
GET Orders?‹limit|$top=5›
&‹filter|$filter=(Freight ge 50M and substringof('Sant',ShipName))›
&‹columns|$select=OrderID,ShipCity,Customer›
&‹sort|$orderby=Freight desc,OrderID desc›
&‹limit|$inlinecount=allpages›
&‹relation|$expand=Customer›`,
  ],
];
</script>

<template>
  <section class="slant night">
    <div class="inner">
      <SectionHead
        title="One query for OData v2 and v4."
        line="You write a query once, in TypeScript. The client sends each service the request that its OData version understands."
        more="/guide/browser-client#typed-clients"
        about="typed clients"
      />
      <div class="stage show">
        <div class="sheet">
          <p class="name">You write</p>
          <MarkedCode :code="QUERY" />
        </div>
        <div v-for="[name, url] in SENT" :key="name" class="sheet sent">
          <p class="name">{{ name }} receives</p>
          <MarkedCode :code="url" />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.landing .night {
  padding-block: 92px 88px;
}
.landing .night::before {
  background: #23184d;
}
.stage {
  display: grid;
  gap: 18px;
}
.name {
  margin: 0;
  padding: 14px 18px 0;
  font-family: var(--od-font-display);
  font-size: 18px;
  font-weight: 740;
}
.sent .name {
  padding-block: 11px;
  background: #471aec;
}
.landing .stage :deep(pre code) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
@media (min-width: 640px) {
  .landing .stage :deep(pre code) {
    font-size: 14.5px;
    line-height: 1.75;
  }
}
@media (min-width: 1000px) {
  .stage {
    grid-template-columns: 1fr 1fr;
  }
  .sheet:first-child {
    grid-column: 1 / -1;
    justify-self: center;
    padding: 0 26px;
  }
}
</style>
