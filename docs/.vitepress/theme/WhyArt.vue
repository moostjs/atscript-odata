<script setup>
// Small literal scenes for the landing's "Where it hurts" cards: what each answer promises, shown as UI or code.
defineProps({ kind: { type: String, required: true } });
</script>

<template>
  <div class="why-art" :class="`why-art-${kind}`" aria-hidden="true">
    <!-- Change one field: one cell is a component of the app's own -->
    <div v-if="kind === 'override'" class="table">
      <span class="own-col" />
      <span class="own-tag">your component</span>
      <div class="t-row t-head"><span>Order</span><span>Customer</span><span>Delivery</span></div>
      <div class="t-row">
        <span class="mono">SO-4711</span><span>Kestrel Medical</span
        ><span class="progress"><b style="width: 80%" /></span>
      </div>
      <div class="t-row">
        <span class="mono">SO-4712</span><span>Brightwater Tools</span
        ><span class="progress"><b style="width: 45%" /></span>
      </div>
      <div class="t-row">
        <span class="mono">SO-4715</span><span>Halvorsen Logistik</span
        ><span class="progress"><b style="width: 20%" /></span>
      </div>
    </div>

    <!-- Your design system: one form, two looks -->
    <div v-else-if="kind === 'theme'" class="themes">
      <div class="theme theme-a">
        <span class="th-label">Sold-To Party</span>
        <span class="th-input">C-1004</span>
        <span class="th-btn">Save</span>
      </div>
      <div class="theme theme-b">
        <span class="th-label">Sold-To Party</span>
        <span class="th-input">C-1004</span>
        <span class="th-btn">Save</span>
      </div>
    </div>

    <!-- Typed: the compiler catches a misspelt property -->
    <div v-else-if="kind === 'types'" class="editor">
      <div class="code">
        <div>
          <span class="k">import</span> { <span class="ty">SalesOrder</span> }
          <span class="k">from</span> <span class="s">"./odata/sales.as"</span>
        </div>
        <div>&nbsp;</div>
        <div>
          <span class="k">const</span> name = order.<span class="squiggle">SoldToPary</span>
        </div>
      </div>
      <div class="tip">
        Property <b>'SoldToPary'</b> does not exist on type <b>'SalesOrder'</b>. Did you mean
        <b>'SoldToParty'</b>?
      </div>
    </div>

    <!-- Annotations already work: one $metadata feeds every concern -->
    <div v-else-if="kind === 'plumbing'" class="plumbing">
      <svg class="p-wires" viewBox="0 0 300 130" preserveAspectRatio="none">
        <path class="p-wire p-wire-hot" d="M70 65 C130 65 130 13 190 13" />
        <path class="p-wire" d="M70 65 C130 65 130 39 190 39" />
        <path class="p-wire" d="M70 65 C130 65 130 65 190 65" />
        <path class="p-wire" d="M70 65 C130 65 130 91 190 91" />
        <path class="p-wire" d="M70 65 C130 65 130 117 190 117" />
      </svg>
      <span class="p-source">$metadata</span>
      <div class="p-targets">
        <span class="hot">value helps</span><span>texts</span><span>ETags</span><span>CSRF</span
        ><span>$expand</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.why-art {
  position: relative;
  height: 150px;
  margin-bottom: 22px;
  padding: 14px;
  overflow: hidden;
  border-radius: 14px;
  border: 1px solid var(--od-line);
  background:
    radial-gradient(240px 120px at 80% 0%, var(--od-violet-tint), transparent 70%), var(--od-paper);
  font-size: 11px;
  line-height: 1.35;
  color: var(--od-ink-2);
}
.mono,
.code,
.p-source,
.p-targets span {
  font-family: var(--vp-font-family-mono);
}

/* ── override ── */
.table {
  position: relative;
  display: grid;
  border-radius: 9px;
  border: 1px solid var(--od-line-strong);
  background: var(--od-panel);
  box-shadow: var(--od-shadow);
  overflow: visible;
}
.t-row {
  position: relative;
  display: grid;
  grid-template-columns: 0.9fr 1.5fr 1fr;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border-top: 1px solid var(--od-line);
  color: var(--od-ink);
  white-space: nowrap;
}
.t-head {
  border-top: 0;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--od-ink-3);
}
.t-row span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.progress {
  height: 7px;
  border-radius: 4px;
  background: var(--od-line);
}
.progress b {
  display: block;
  height: 100%;
  border-radius: 4px;
  background: var(--od-violet);
  opacity: 0.6;
}
/* The Delivery column renders with a component of the app's own. */
.own-col {
  position: absolute;
  top: 3px;
  bottom: 3px;
  right: 3px;
  width: calc((100% - 34px) * 1 / 3.4 + 12px);
  border: 1.5px dashed var(--od-amber);
  border-radius: 7px;
  background: var(--od-amber-soft);
  pointer-events: none;
}
.t-row .progress b {
  background: var(--od-amber);
  opacity: 1;
}
.own-tag {
  position: absolute;
  z-index: 1;
  right: 10px;
  bottom: -9px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--od-amber);
  color: #241400;
  font-size: 9px;
  font-weight: 700;
}

/* ── theme ── */
.themes {
  position: relative;
  height: 100%;
}
.theme {
  position: absolute;
  top: 0;
  width: 56%;
  display: grid;
  gap: 3px;
  padding: 9px 10px;
  box-shadow: var(--od-shadow);
}
.th-label {
  font-size: 9.5px;
  font-weight: 600;
}
.th-input {
  padding: 3px 6px;
  font-size: 10px;
}
.th-btn {
  justify-self: end;
  margin-top: 4px;
  padding: 3px 10px;
  font-size: 10px;
  font-weight: 700;
}
.theme-a {
  left: 0;
  border-radius: 12px;
  border: 1px solid var(--od-line-strong);
  background: var(--od-panel);
  color: var(--od-ink);
}
.theme-a .th-input {
  border-radius: 7px;
  border: 1px solid var(--od-line-strong);
}
.theme-a .th-btn {
  justify-self: start;
  border-radius: 999px;
  background: var(--vp-c-brand-1);
  color: var(--vp-c-bg);
}
.theme-b {
  right: 0;
  top: 22px;
  border-radius: 2px;
  border: 1px solid #0b4f4a;
  background: #f2fbf9;
  color: #0b2f2c;
  font-family: Georgia, "Times New Roman", serif;
}
.theme-b .th-input {
  border-radius: 0;
  border: 0;
  border-bottom: 2px solid #0f766e;
  background: #e1f3ef;
}
.theme-b .th-btn {
  border-radius: 0;
  background: #0f766e;
  color: #fff;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.dark .theme-b {
  border-color: #2dd4bf;
  background: #0c2a28;
  color: #d5f5ef;
}
.dark .theme-b .th-input {
  background: #123b37;
  border-bottom-color: #2dd4bf;
}
.dark .theme-b .th-btn {
  background: #2dd4bf;
  color: #062420;
}

/* ── types ── */
.editor {
  height: 100%;
  border-radius: 9px;
  border: 1px solid var(--od-line-strong);
  background: var(--vp-code-block-bg, var(--od-panel));
  box-shadow: var(--od-shadow);
  overflow: hidden;
}
.code {
  padding: 9px 10px 4px;
  font-size: 10.5px;
  color: var(--od-ink);
  white-space: nowrap;
}
.code .k {
  color: var(--od-violet);
}
.code .s {
  color: var(--od-amber-ink);
}
.code .ty {
  font-weight: 700;
}
.squiggle {
  text-decoration: underline wavy #e5484d;
  text-decoration-thickness: 1.5px;
  text-underline-offset: 3px;
}
.tip {
  margin: 4px 10px 0 54px;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid var(--od-line-strong);
  background: var(--od-panel);
  box-shadow: var(--od-shadow);
  font-size: 10px;
  line-height: 1.4;
  color: var(--od-ink-2);
}
.tip b {
  font-family: var(--vp-font-family-mono);
  font-weight: 600;
  color: var(--od-ink);
}

/* ── plumbing ── */
.plumbing {
  position: relative;
  height: 100%;
}
.p-wires {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.p-wire {
  fill: none;
  stroke: var(--od-line-strong);
  stroke-width: 1.5;
  vector-effect: non-scaling-stroke;
}
.p-wire-hot {
  stroke: var(--od-amber);
}
.p-source {
  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--vp-c-brand-1);
  color: var(--vp-c-bg);
  font-weight: 700;
  box-shadow: var(--od-shadow);
}
.p-targets {
  position: absolute;
  right: 0;
  top: 0;
  bottom: 0;
  width: 37%;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}
.p-targets span {
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid var(--od-line-strong);
  background: var(--od-panel);
  color: var(--od-ink);
  font-size: 10px;
  white-space: nowrap;
}
.p-targets span.hot {
  border-color: var(--od-amber);
  box-shadow: 0 0 0 3px var(--od-amber-soft);
}
</style>
