<script setup lang="ts">
import MarkedCode from "./MarkedCode.vue";
import SectionHead from "./SectionHead.vue";

/** From the demo service: the $metadata of an order, and what the generator makes of it. */
const METADATA = `
<Property Name="cafe_ID" Type="Edm.Int32" ‹must|Nullable="false"›>
  ‹label|<Annotation Term="Common.Label" String="Café"/>›
  …
  ‹help|<Annotation Term="Common.ValueList">›
    … ‹help|<PropertyValue Property="CollectionPath" String="Cafes"/>›
    … ‹fill|<PropertyValue Property="LocalDataProperty" PropertyPath="city"/>›
      ‹fill|<PropertyValue Property="ValueListProperty" String="city"/>› …
  </Annotation>
</Property>`;
const MODEL = `
‹label|@meta.label 'Café'›
‹help|@ui.valueHelp Cafe, 'ID', \`country_code = Order.country_code\`›
…
‹fill|@ui.valueHelp.fill 'city', 'city'›
…
‹must|cafe_ID: Cafe.ID›`;

const FACTS = [
  ["label", "Label"],
  ["help", "Value help"],
  ["fill", "Auto-filled field"],
  ["must", "Required"],
];
const CAFES = ["Café Brise", "Koffiehuis De Mol", "Café Ecke", "Kaffe Fjell", "Bar Fiume"];
</script>

<template>
  <section class="slant">
    <div class="inner">
      <SectionHead
        title="From $metadata to form."
        line="Your $metadata becomes a typed model, and the form follows it: labels, value helps, required fields. Pick one to trace it."
        more="/guide/generating-models"
        about="generated models"
      />
      <div class="stage show">
        <fieldset>
          <legend class="visually-hidden">What to trace</legend>
          <label v-for="[id, name] in FACTS" :key="id" :class="id">
            <input
              class="visually-hidden"
              type="radio"
              name="fact"
              autocomplete="off"
              :value="id"
              :checked="id === 'help'"
            />{{ name }}
          </label>
        </fieldset>
        <div class="code">
          <div class="sheet night">
            <p class="file"><b>Your service</b> $metadata</p>
            <MarkedCode :code="METADATA" />
          </div>
          <div class="sheet night">
            <p class="file"><b>Generated model</b> roastery.as</p>
            <MarkedCode :code="MODEL" />
          </div>
        </div>
        <div
          class="form"
          role="img"
          aria-label="The form of a new order. Café is required and has a value help with a list of cafés. Picking Café Brise fills Ship-to country with France and Ship-to city with Lyon."
        >
          <p class="top"><b>On the screen</b> New order</p>
          <div class="field cafe">
            <p><span class="is-label">Café</span> <i class="is-must">*</i></p>
            <div class="input is-help"><span class="picked">Café Brise (1)</span></div>
            <div class="list">
              <p v-for="(cafe, i) in CAFES" :key="cafe">
                <small>{{ i + 1 }}</small
                >{{ cafe }}
              </p>
            </div>
          </div>
          <div class="field">
            <p>Ship-to country</p>
            <div class="input">France</div>
          </div>
          <div class="field">
            <p>Ship-to city</p>
            <div class="input is-fill">Lyon</div>
          </div>
          <div class="field cafe">
            <p>Note</p>
            <div class="input"></div>
          </div>
          <span class="button">Create order</span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.stage {
  display: grid;
  gap: 20px;
}
.stage > * {
  min-width: 0;
}

/* The facts: one colour each, on the page and in the code. */
.label {
  --tone: #2b6cb8;
}
.help {
  --tone: #96590a;
}
.fill {
  --tone: #0b7a52;
}
.must {
  --tone: #c0306a;
}
fieldset {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin: 0;
  padding: 0;
  border: 0;
}
label {
  padding: 11px 14px;
  border: 2px solid var(--tone);
  border-radius: 12px;
  background: #fff;
  color: var(--tone);
  font-family: var(--od-font-display);
  font-stretch: 106%;
  font-size: 16px;
  font-weight: 740;
  line-height: 1.3;
  text-align: center;
  cursor: pointer;
}
label:hover {
  background: color-mix(in srgb, var(--tone) 14%, #fff);
}
label:has(:checked) {
  background: var(--tone);
  color: #fff;
}
label:has(:focus-visible) {
  outline: 2px solid var(--vp-c-text-1);
  outline-offset: 2px;
}

.code {
  display: grid;
  gap: 20px;
}
.landing .code :deep(pre code) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
:is(.file, .top) b {
  margin-right: 8px;
  color: var(--vp-c-text-1);
  font-family: var(--od-font-display);
  font-size: 15px;
  font-weight: 720;
}
/* The picked fact, everywhere it is. It works without JavaScript. */
.stage:has([value="label"]:checked) :deep(.part.label),
.stage:has([value="help"]:checked) :deep(.part.help),
.stage:has([value="fill"]:checked) :deep(.part.fill),
.stage:has([value="must"]:checked) :deep(.part.must) {
  background: var(--part);
  box-shadow: 0 0 0 3px var(--part);
  color: #160e3a;
}

/* The form */
.form {
  --ring: #2b6cb8;

  display: grid;
  grid-template-columns: 1fr 1fr;
  grid-template-rows: auto auto auto auto 1fr;
  gap: 18px 16px;
  padding: 0 22px 22px;
  border-radius: 14px;
  background: var(--vp-c-bg);
  box-shadow: var(--od-shadow);
}
.form p {
  margin: 0;
}
.top {
  grid-column: 1 / -1;
  margin: 0 -22px;
  padding: 14px 22px 12px;
  border-bottom: 1px solid var(--vp-c-divider);
  color: var(--vp-c-text-2);
  font-size: 15px;
}
.form .top {
  margin: 0 -22px;
}
.field {
  position: relative;
  min-width: 0;
}
.cafe {
  grid-column: 1 / -1;
}
.field > p {
  margin-bottom: 6px;
  font-size: 15px;
  font-weight: 650;
}
.is-must {
  margin-left: 4px;
  display: inline-grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  color: #c0306a;
  font-style: normal;
  line-height: 1;
}
.dark .is-must {
  color: #ff9dbb;
}
.input {
  height: 44px;
  padding: 0 14px;
  overflow: hidden;
  border: 1px solid var(--od-line-strong);
  border-radius: 9px;
  font-size: 16px;
  line-height: 42px;
  white-space: nowrap;
}
.list {
  position: absolute;
  z-index: 1;
  top: calc(100% + 6px);
  right: 0;
  left: 0;
  display: none;
  padding: 8px;
  border: 1px solid var(--od-line-strong);
  border-radius: 11px;
  background: var(--vp-c-bg-elv);
  box-shadow: 0 18px 40px -14px rgba(22, 14, 58, 0.45);
}
.form .list p {
  padding: 5px 12px;
  border-radius: 7px;
  font-size: 16px;
  line-height: 26px;
}
.form .list p:first-child {
  background: color-mix(in srgb, #f2a516 26%, var(--vp-c-bg-elv));
}
small {
  display: inline-block;
  width: 28px;
  color: var(--vp-c-text-2);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}
.button {
  grid-column: 1 / -1;
  align-self: end;
  justify-self: end;
  margin-top: 32px;
  padding: 9px 20px;
  border-radius: 9px;
  background: #471aec;
  color: #fff;
  font-size: 15px;
  font-weight: 700;
}
/* The picked fact on the screen. */
.stage:has([value="label"]:checked) .is-label {
  border-radius: 3px;
  background: #2b6cb8;
  box-shadow: 0 0 0 5px #2b6cb8;
  color: #fff;
}
.stage:has([value="help"]:checked) .is-help {
  border-color: #f2a516;
  box-shadow: 0 0 0 3px color-mix(in srgb, #f2a516 55%, transparent);
}
.stage:has([value="help"]:checked) .list {
  display: block;
}
.stage:has([value="help"]:checked) .picked {
  visibility: hidden;
}
.stage:has([value="fill"]:checked) .is-fill {
  border-color: #17a672;
  background: color-mix(in srgb, #17a672 16%, transparent);
  box-shadow: 0 0 0 3px color-mix(in srgb, #17a672 50%, transparent);
  font-weight: 650;
}
.stage:has([value="must"]:checked) .is-must {
  background: #c0306a;
  box-shadow: 0 0 0 4px #c0306a;
  color: #fff;
}

@media (min-width: 640px) {
  fieldset {
    grid-template-columns: repeat(4, 1fr);
  }
}
@media (min-width: 1000px) {
  .stage {
    grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
    gap: 20px 32px;
  }
  fieldset {
    grid-column: 1 / -1;
  }
  .code {
    gap: 16px;
  }
}
@media (max-width: 479px) {
  .form {
    padding-inline: 16px;
  }
  .form .top {
    margin-inline: -16px;
    padding-inline: 16px;
  }
}
</style>
