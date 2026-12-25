import { useData, useRouter } from "vitepress";
import { nextTick, onMounted, watch } from "vue";

/** Headings that keep their id on the page they went to. */
const sameIds = (page: string, ids: string[]): Record<string, string> =>
  Object.fromEntries(ids.map((id) => [id, `${page}#${id}`]));

/**
 * Headings that went to another page: the old page, the id of the heading, the new address. A
 * server never sees `#…`, so the site itself follows them. A page that goes is in
 * `public/_redirects`.
 */
export const movedHeadings: Record<string, Record<string, string>> = {
  "/api/odata": {
    "building-blocks": "/api/odata-building-blocks",
    "operations-1": "/api/odata-building-blocks#operation-planning",
    ...sameIds("/api/odata-building-blocks", [
      "metadata",
      "parsemetadata",
      "odataversionfromedmx",
      "mergevaluehelps",
      "valuehelpreferences",
      "valuehelptarget",
      "types-at-runtime",
      "buildservicetypes",
      "buildtypes",
      "planservice",
      "printas",
      "printmodelmodule",
      "printcontrollersmodule",
      "opslayout",
      "servicemodeldeclarations",
      "prunemodel",
      "dialects",
      "dialectfor",
      "defaultdialectname",
      "resolvedialect",
      "odatadialectname",
      "odatadialect",
      "protocolcontext",
      "capabilities-and-write-rules",
      "describeentityset",
      "describefield",
      "writerefusal",
      "allowedwrites",
      "entitysetdescription",
      "fielddescription",
      "aggregatefunctions",
      "annotations",
      "odata-annotations",
      "odataannotationdef",
      "read-planning",
      "aggregation-planning",
      "write-planning",
      "codecs",
      "declared-fields",
      "transport",
      "annotation-and-emitter-internals",
      "model-and-plan-types",
      "servicemodelbuild",
    ]),
    ...sameIds("/api/odata-errors", [
      "errors",
      "odataerror",
      "odataqueryerror",
      "odatawriteerror",
      "odataserviceerror",
      "odatavalueerror",
      "odatapayloaderror",
      "isodataerror",
      "writefailureof",
      "isnotfounderror",
      "isconcurrencyerror",
      "retrywhilechanged",
      "completepatch",
      "changebykey",
      "dbfailureof",
      "storefailure",
      "rowsfailure",
      "messages",
      "messageentries",
      "messagepath",
      "hasmessagetarget",
      "odatamessage",
    ]),
  },
  "/guide/browser-client": {
    batching: "/guide/batching",
    "computed-columns": "/guide/computed-columns",
    "factory-options": "/api/odata-client#odataclientfactoryoptions",
    "reads-and-writes-through-a-view": "/guide/computed-columns#reads-and-writes-through-a-view",
    "registration-options": "/api/odata-client#liveserviceregistration",
    "the-view-s-url": "/guide/computed-columns#the-view-s-url",
    "view-errors": "/guide/computed-columns#view-errors",
    "when-the-computation-runs": "/guide/computed-columns#when-the-computation-runs",
    "which-views": "/guide/computed-columns#which-views",
  },
  "/guide/generating-models": {
    "edm-types": "/guide/what-is-generated#edm-types",
    operations: "/guide/what-is-generated#operations",
    "plugin-options": "/api/odata-plugin#todatapluginoptions",
    "service-options": "/api/odata-plugin#todatapluginservice",
    "the-as-file": "/guide/what-is-generated#the-as-file",
    "the-model-module": "/guide/what-is-generated#the-model-module",
    "the-trailer-what-the-types-cannot-express":
      "/guide/what-is-generated#the-trailer-what-the-types-cannot-express",
    "what-is-generated": "/guide/what-is-generated",
    "without-a-build-step": "/guide/browser-client#without-a-build-step",
  },
  "/guide/limitations": {
    "not-supported-yet": "/guide/limitations#not-supported",
  },
  "/guide/operations": {
    "a-button-over-an-unbound-operation":
      "/guide/operations-override#a-button-over-an-unbound-operation",
    "actions-in-atscript-ui": "/guide/operations-browser#actions-in-atscript-ui",
    availability: "/guide/operations-browser#availability",
    "calling-an-operation": "/guide/operations-browser#calling-an-operation",
    "calling-them": "/guide/operations-server#calling-them",
    "from-a-moost-page": "/guide/operations-server#from-a-moost-page",
    "in-the-browser": "/guide/operations-browser",
    overriding: "/guide/operations-override",
    "several-rows": "/guide/operations-rows",
    "the-controllers-module": "/guide/operations-server#the-controllers-module",
    "what-differs-from-the-moost-server": "/guide/limitations#operations-host-differences",
    "what-you-write": "/guide/operations-server#what-you-write",
    "when-the-service-changes": "/guide/operations-server#when-the-service-changes",
    "when-the-service-changes-in-the-browser":
      "/guide/operations-browser#when-the-service-changes-in-the-browser",
  },
  "/guide/relations": {
    "nested-writes": "/guide/relations-in-writes#nested-writes",
  },
  "/guide/server": {
    "computed-columns": "/guide/computed-columns",
    "declaring-one-by-hand": "/guide/value-help-controllers#declaring-one-by-hand",
    "from-scripts-and-jobs": "/guide/scripts-and-jobs",
    "hide-fields": "/guide/own-rules#hide-fields",
    limits: "/guide/value-help-controllers#limits",
    "moost-db-s-own-classes-and-aooth-s-arbac-controllers":
      "/guide/own-rules#moost-db-s-own-classes-and-aooth-s-arbac-controllers",
    select: "/guide/what-a-read-returns#select",
    "value-help-controllers": "/guide/value-help-controllers",
    "value-help-targets": "/guide/value-help-controllers#value-help-targets",
    "what-a-row-holds": "/guide/what-a-read-returns#what-a-row-holds",
    "what-meta-says": "/guide/what-a-read-returns#what-meta-says",
    "who-may-read-them": "/guide/value-help-controllers#who-may-read-them",
    "your-own-base-class": "/guide/own-rules#your-own-base-class",
  },
  "/guide/why": {
    "what-it-builds-on": "/guide/",
    "why-we-built-this": "/guide/why",
  },
  "/guide/writes": {
    "csrf-tokens": "/guide/version-tokens#csrf-tokens",
    "version-tokens": "/guide/version-tokens",
    "what-the-service-maintains-is-not-sent": "/guide/maintained-fields",
  },
};

/** Takes the reader of an old link to the place where its heading is now. */
export function useMovedHeadings(): void {
  const { page, hash } = useData();
  const router = useRouter();
  const follow = async () => {
    // After the router is done with the address of the page.
    await nextTick();
    const id = hash.value.slice(1);
    if (!id || document.getElementById(id)) return;
    const path = page.value.relativePath.replace(/(^|\/)index\.md$/, "$1").replace(/\.md$/, "");
    const target = movedHeadings[`/${path}`]?.[id];
    if (target) await router.go(target, { replace: true });
  };
  onMounted(() => {
    watch([() => page.value.relativePath, hash], follow, { immediate: true, flush: "post" });
  });
}
