import type { Theme } from "vitepress";
import DefaultTheme from "vitepress/theme";
import { nextTick } from "vue";

import { useMovedHeadings } from "./moved-headings";
import "./style.css";

/** Marks annotation tokens of `atscript` code blocks, so the stylesheet can color them per theme. */
function markAtscriptAnnotations() {
  const lines = window.document.querySelectorAll(".language-atscript code .line");
  lines.forEach((line: Element) => {
    line.querySelectorAll("span").forEach((span: HTMLElement) => {
      if (span.textContent?.trim().startsWith("@")) span.classList.add("as-annotation");
    });
  });
}

export default {
  extends: DefaultTheme,
  setup: useMovedHeadings,
} satisfies Theme;

if (typeof window !== "undefined") {
  const observer = new MutationObserver(() => {
    void nextTick(markAtscriptAnnotations);
  });
  const start = () => observer.observe(document.body, { childList: true, subtree: true });
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
}
