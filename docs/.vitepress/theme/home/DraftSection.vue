<script setup lang="ts">
import MarkedCode from "./MarkedCode.vue";
import SectionHead from "./SectionHead.vue";

const UPDATE = `
await orders.update({
  ID: 1091,
  ‹relation|city: "Lyon"›,
});`;
/** What this update sends to the demo service, whose orders are draft-enabled, after it read the row. */
const STEPS = [
  ["Edit", "POST", "Orders(ID=1091,IsActiveEntity=true)/Roastery.draftEdit"],
  ["Change", "PATCH", "Orders(ID=1091,IsActiveEntity=false)"],
  ["Prepare", "POST", "Orders(ID=1091,IsActiveEntity=false)/Roastery.draftPrepare"],
  ["Activate", "POST", "Orders(ID=1091,IsActiveEntity=false)/Roastery.draftActivate"],
];
</script>

<template>
  <section class="slant night">
    <div class="inner">
      <SectionHead
        title="Save to draft-enabled services in one call."
        line="Some services take changes only through drafts. You update the row as usual, and the draft steps run inside that one call."
        more="/guide/drafts"
        about="draft-enabled sets"
      />
      <div class="stage show">
        <div class="sheet"><MarkedCode :code="UPDATE" /></div>
        <ol>
          <li v-for="[name, method, path] in STEPS" :key="name">
            <h3>{{ name }}</h3>
            <code
              ><b>{{ method }}</b> {{ path }}</code
            >
          </li>
        </ol>
      </div>
      <p class="note">
        Tested on SAP CAP and on SAP's Fiori® mock server; not yet on a live SAP RAP or SAP Gateway
        system.
      </p>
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
  align-items: center;
  gap: 24px;
}
.landing .sheet :deep(pre code) {
  font-size: clamp(14px, 1.5vw, 18px);
  line-height: 1.8;
}
ol {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  counter-reset: step;
}
li {
  position: relative;
  display: grid;
  gap: 2px;
  min-width: 0;
  margin: 0;
  padding: 12px 18px 12px 64px;
  border-radius: 12px;
  background: #1b1240;
  counter-increment: step;
}
li::before {
  content: counter(step);
  content: counter(step) / "";
  position: absolute;
  top: 50%;
  left: 16px;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  margin-top: -16px;
  border-radius: 50%;
  background: #45e0ab;
  color: #160e3a;
  font-family: var(--od-font-display);
  font-weight: 780;
}
h3 {
  font-size: 18px;
  font-weight: 740;
}
code {
  color: var(--vp-c-text-2);
  font-family: var(--vp-font-family-mono);
  font-size: 13.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
b {
  color: #45e0ab;
}
.note {
  margin: 18px 0 0;
  color: var(--vp-c-text-2);
  font-size: 15px;
}
@media (min-width: 960px) {
  .stage {
    grid-template-columns: minmax(0, 4fr) minmax(0, 7fr);
    gap: 40px;
  }
}
</style>
