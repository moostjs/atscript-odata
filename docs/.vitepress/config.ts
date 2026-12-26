import { defineConfig } from "vitepress";
import llmstxtPlugin from "vitepress-plugin-llmstxt";
import { EDIT_LINK, REPO_URL, SOURCE_LINK } from "./links";

const atscriptGrammar = {
  name: "atscript",
  scopeName: "source.atscript",
  fileTypes: ["atscript", "as"],
  patterns: [
    { include: "#annotation-with-args" },
    { include: "#annotations" },
    { include: "#comments" },
    { include: "#strings" },
    { include: "#property-names" },
    { include: "#import-statement" },
    { include: "#keywords" },
    { include: "#numbers" },
    { include: "#operators" },
    { include: "#punctuation" },
    { include: "#global-types" },
  ],
  repository: {
    comments: {
      patterns: [
        { name: "comment.line.double-slash.atscript", match: "//.*$" },
        {
          name: "comment.block.atscript",
          begin: "/\\*",
          end: "\\*/",
          patterns: [
            {
              match: "\\*/",
              name: "invalid.illegal.stray.end-of-comment.atscript",
            },
          ],
        },
      ],
    },
    strings: {
      patterns: [{ match: "'([^']*)'|\"([^\"]*)\"", name: "string.quoted.atscript" }],
    },
    "import-statement": {
      patterns: [
        {
          name: "meta.import.statement",
          begin: "(?<![A-Za-z0-9_$])\\bimport\\b(?!\\s*[:=])",
          beginCaptures: {
            "0": { name: "keyword.control.import.atscript" },
          },
          end: "(?=;|$)",
          patterns: [
            { match: "\\bfrom\\b", name: "keyword.control.from.atscript" },
            {
              begin: "\\{",
              beginCaptures: { "0": { name: "punctuation.section.braces" } },
              end: "\\}",
              endCaptures: { "0": { name: "punctuation.section.braces" } },
              patterns: [
                {
                  name: "entity.name.type.atscript",
                  match: "\\b[A-Za-z_$][A-Za-z0-9_$]*\\b",
                },
              ],
            },
            {
              match: "'([^']*)'|\"([^\"]*)\"",
              name: "string.quoted.import.atscript",
            },
          ],
        },
      ],
    },
    keywords: {
      patterns: [
        {
          match: "(?<![A-Za-z0-9_$])\\bexport\\b(?!\\s*[:=])",
          name: "keyword.control.export.atscript",
        },
        {
          match: "(\\b(?:type|interface)\\b)\\s+([A-Za-z_][A-Za-z0-9_]*)",
          captures: {
            "1": { name: "storage.type.atscript" },
            "2": { name: "entity.name.type.atscript" },
          },
        },
        {
          match:
            "(\\bannotate\\b)\\s+([A-Za-z_][A-Za-z0-9_]*)(?:\\s+(as)\\s+([A-Za-z_][A-Za-z0-9_]*))?",
          captures: {
            "1": { name: "storage.type.atscript" },
            "2": { name: "entity.name.type.atscript" },
            "3": { name: "keyword.control.as.atscript" },
            "4": { name: "entity.name.type.atscript" },
          },
        },
      ],
    },
    numbers: {
      patterns: [{ name: "constant.numeric.atscript", match: "\\b\\d+(\\.\\d+)?\\b" }],
    },
    operators: {
      patterns: [{ name: "keyword.operator.atscript", match: "[|&=?]" }],
    },
    annotations: {
      patterns: [{ name: "keyword.control.at-rule.atscript", match: "@[A-Za-z0-9_.]+" }],
    },
    "annotation-with-args": {
      patterns: [
        {
          begin: "(@[A-Za-z0-9_.]+)",
          beginCaptures: {
            "1": { name: "keyword.control.at-rule.atscript" },
          },
          end: "(?=$|\\n|\\r|;)",
          patterns: [
            // An end-of-line comment after an annotation reads as a comment, not as its argument.
            { include: "#comments" },
            { name: "constant.numeric.atscript", match: "\\b\\d+(\\.\\d+)?\\b" },
            {
              name: "string.quoted.single.atscript",
              begin: "'",
              end: "(?:'|\\n)",
              patterns: [{ match: "\\\\.", name: "constant.character.escape.atscript" }],
            },
            {
              name: "string.quoted.double.atscript",
              begin: '"',
              end: '(?:"|\\n)',
              patterns: [{ match: "\\\\.", name: "constant.character.escape.atscript" }],
            },
            {
              name: "constant.language.boolean.atscript",
              match: "\\b(?:true|false|undefined|null)\\b",
            },
          ],
        },
      ],
    },
    punctuation: {
      patterns: [
        { name: "punctuation.separator.comma.atscript", match: "," },
        { name: "punctuation.terminator.statement.atscript", match: ";" },
        { name: "punctuation.separator.key-value.atscript", match: ":" },
        { name: "punctuation.section.parens.begin.atscript", match: "\\(" },
        { name: "punctuation.section.parens.end.atscript", match: "\\)" },
        { name: "punctuation.section.braces.begin.atscript", match: "\\{" },
        { name: "punctuation.section.braces.end.atscript", match: "\\}" },
        { name: "punctuation.section.brackets.begin.atscript", match: "\\[" },
        { name: "punctuation.section.brackets.end.atscript", match: "\\]" },
      ],
    },
    "global-types": {
      patterns: [
        {
          name: "support.type.primitive.atscript",
          match:
            "\\b(?:number|string|boolean|void|undefined|null|never|any|unknown|bigint|symbol)\\b(?!\\s*:)",
        },
        {
          name: "support.type.semantic.atscript",
          match: "\\b(string|number|boolean|mongo)\\.(\\w+)\\b",
          captures: {
            "1": { name: "support.type.primitive.atscript" },
            "2": { name: "support.type.semantic.atscript" },
          },
        },
      ],
    },
    "property-names": {
      patterns: [
        {
          name: "variable.other.property.atscript",
          match: "\\b([A-Za-z_$][A-Za-z0-9_$]*)\\b(?=\\s*:)",
        },
        {
          name: "variable.other.property.optional.atscript",
          match: "\\b([A-Za-z_$][A-Za-z0-9_$]*)\\b(?=\\?\\s*:)",
        },
      ],
    },
  },
};

const TITLE = "Atscript OData";
const DESCRIPTION =
  "Typed models from the $metadata of your OData v2 or v4 service, and customizable tables, forms and value helps for Vue and React. Works with SAP OData services. MIT-licensed and open source.";
const HOST = "https://odata.atscript.dev";

const guideSidebar = [
  {
    text: "Getting Started",
    items: [
      { text: "What Is Atscript OData", link: "/guide/" },
      { text: "Why Atscript OData", link: "/guide/why" },
      { text: "Quick Start", link: "/guide/quick-start" },
      { text: "Core Concepts", link: "/guide/atscript-primer" },
    ],
  },
  {
    text: "Set Up",
    items: [
      { text: "Installation", link: "/guide/installation" },
      { text: "Choose Your Path", link: "/guide/choose-your-path" },
      { text: "Browser Client", link: "/guide/browser-client" },
      { text: "Deploy into an SAP System (BSP)", link: "/guide/deploy-bsp" },
    ],
  },
  {
    text: "Moost Server",
    items: [
      { text: "Add a Moost Server", link: "/guide/moost-quick-start" },
      { text: "Moost Server", link: "/guide/server" },
      { text: "Credentials and Sessions", link: "/guide/credentials-sessions" },
      { text: "Value-help Controllers", link: "/guide/value-help-controllers" },
      { text: "Your Own Rules", link: "/guide/own-rules" },
      { text: "Scripts and Jobs", link: "/guide/scripts-and-jobs" },
    ],
  },
  {
    text: "Models",
    items: [
      { text: "Generating Models", link: "/guide/generating-models" },
      { text: "What Is Generated", link: "/guide/what-is-generated" },
      { text: "Live Metadata", link: "/guide/live-metadata" },
      { text: "Value Helps", link: "/guide/value-helps" },
      { text: "Type Safety", link: "/guide/type-safety" },
    ],
  },
  {
    text: "Reading",
    items: [
      { text: "What a Read Returns", link: "/guide/what-a-read-returns" },
      { text: "Relations", link: "/guide/relations" },
      { text: "Computed Columns", link: "/guide/computed-columns" },
      { text: "Aggregation", link: "/guide/aggregation" },
      { text: "Charts, KPI Tiles and Totals", link: "/guide/analytics" },
      { text: "Batching", link: "/guide/batching" },
    ],
  },
  {
    text: "Writing",
    items: [
      { text: "Writes", link: "/guide/writes" },
      { text: "Version Tokens and CSRF", link: "/guide/version-tokens" },
      { text: "What the Service Maintains", link: "/guide/maintained-fields" },
      { text: "Relations in Writes", link: "/guide/relations-in-writes" },
      { text: "Draft-enabled Sets", link: "/guide/drafts" },
      { text: "Errors", link: "/guide/errors" },
    ],
  },
  {
    text: "Operations",
    items: [
      { text: "Operations", link: "/guide/operations" },
      { text: "On a Moost Server", link: "/guide/operations-server" },
      { text: "In the Browser", link: "/guide/operations-browser" },
      { text: "Several Rows", link: "/guide/operations-rows" },
      { text: "Change a Generated Operation", link: "/guide/operations-override" },
    ],
  },
  {
    text: "Reference",
    items: [
      { text: "API", link: "/api/" },
      { text: "Annotations at a Glance", link: "/guide/annotations" },
      { text: "Dialects and Vendors", link: "/guide/dialects" },
      { text: "Limitations", link: "/guide/limitations" },
    ],
  },
  {
    text: "Resources",
    items: [
      { text: "Demo Apps", link: "/demo/" },
      { text: "AI Agent Skill", link: "/guide/agent-skill" },
      { text: "Changelog", link: `${REPO_URL}/blob/main/CHANGELOG.md` },
    ],
  },
];

const fromCapSidebar = [
  {
    text: "Migrating from SAP CAP",
    items: [
      { text: "Choose Your Path", link: "/guide/choose-your-path" },
      { text: "Overview", link: "/from-cap/" },
      { text: "Concept Map: SAP CAP to Atscript", link: "/from-cap/concepts" },
    ],
  },
  {
    text: "The Three Steps",
    items: [
      { text: "1. A browser app served by SAP CAP", link: "/from-cap/browser-app" },
      { text: "2. A Moost server in front of SAP CAP", link: "/from-cap/moost-server" },
      { text: "3. Replace SAP CAP with Atscript DB", link: "/from-cap/atscript-db" },
    ],
  },
];

const demoSidebar = [
  {
    text: "Demo Apps",
    items: [
      { text: "Overview", link: "/demo/" },
      { text: "Browser Client App", link: "/demo/browser" },
      { text: "Browser App in React", link: "/demo/react" },
      { text: "Moost Server App", link: "/demo/moost" },
    ],
  },
];

const apiSidebar = [
  {
    text: "API",
    items: [
      { text: "Packages", link: "/api/" },
      {
        text: "@atscript/odata",
        link: "/api/odata",
        items: [
          { text: "Errors and messages", link: "/api/odata-errors" },
          { text: "Building blocks", link: "/api/odata-building-blocks" },
        ],
      },
      { text: "@atscript/odata/plugin", link: "/api/odata-plugin" },
      { text: "@atscript/odata-client", link: "/api/odata-client" },
      { text: "@atscript/db-odata", link: "/api/db-odata" },
      { text: "@atscript/moost-odata", link: "/api/moost-odata" },
    ],
  },
];

const ATTRIBUTION =
  "SAP, SAP S/4HANA, SAP Fiori, SAPUI5, SAP BTP and other SAP products and services mentioned herein, as well as their respective logos, are trademarks or registered trademarks of SAP SE (or an SAP affiliate company) in Germany and other countries. Atscript OData is an independent open-source project and is not affiliated with, sponsored or endorsed by SAP SE.";

export default defineConfig({
  title: TITLE,
  description: DESCRIPTION,
  lang: "en-US",
  lastUpdated: true,
  cleanUrls: true,

  sitemap: { hostname: HOST },
  // One address per page for search engines: the same as in the sitemap.
  transformHead: ({ pageData }) => {
    if (pageData.isNotFound) return [];
    const path = pageData.relativePath.replace(/(^|\/)index\.md$/, "$1").replace(/\.md$/, "");
    const url = `${HOST}/${path}`;
    return [
      ["link", { rel: "canonical", href: url }],
      ["meta", { property: "og:url", content: url }],
      ["meta", { property: "og:title", content: pageData.title || TITLE }],
      ["meta", { property: "og:description", content: pageData.description || DESCRIPTION }],
    ];
  },

  vite: {
    plugins: [
      llmstxtPlugin({
        hostname: "odata.atscript.dev",
      }),
    ],
  },

  head: [
    ["link", { rel: "icon", href: "/favicon.ico", sizes: "48x48" }],
    ["link", { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" }],
    ["link", { rel: "apple-touch-icon", href: "/apple-touch-icon.png" }],
    [
      "link",
      {
        rel: "preload",
        href: "/fonts/archivo-var-latin.woff2",
        as: "font",
        type: "font/woff2",
        crossorigin: "",
      },
    ],
    ["meta", { name: "theme-color", content: "#471AEC" }],
    ["meta", { property: "og:type", content: "website" }],
    ["meta", { property: "og:site_name", content: TITLE }],
    ["meta", { property: "og:image", content: `${HOST}/og.png` }],
    ["meta", { property: "og:image:width", content: "1200" }],
    ["meta", { property: "og:image:height", content: "630" }],
    [
      "meta",
      {
        property: "og:image:alt",
        content: "Atscript OData: Flexible OData Apps",
      },
    ],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
    ["meta", { name: "twitter:image", content: `${HOST}/og.png` }],
  ],

  markdown: {
    theme: { light: "github-light", dark: "github-dark" },
    lineNumbers: true,
    languages: ["typescript", "javascript", "json", "bash", "xml", "vue", atscriptGrammar as any],
    // `.cds` code (the SAP CAP migration pages) has no bundled grammar; TypeScript highlights it closely enough.
    languageAlias: { cds: "typescript" },
  },

  themeConfig: {
    logo: { light: "/logo.svg", dark: "/logo-dark.svg", alt: "" },
    siteTitle: TITLE,

    nav: [
      { text: "Guide", link: "/guide/", activeMatch: "^/guide/" },
      { text: "From SAP CAP", link: "/from-cap/", activeMatch: "^/from-cap/" },
      { text: "API", link: "/api/", activeMatch: "^/api/" },
      {
        text: "Demo",
        activeMatch: "^/demo/",
        items: [
          { text: "Demo apps", link: "/demo/" },
          { text: "Browser client app", link: "/demo/browser" },
          { text: "Browser app in React", link: "/demo/react" },
          { text: "Moost server app", link: "/demo/moost" },
        ],
      },
      {
        text: "Ecosystem",
        items: [
          { text: "Atscript", link: "https://atscript.dev" },
          { text: "Atscript DB", link: "https://db.atscript.dev" },
          { text: "Atscript UI", link: "https://ui.atscript.dev" },
          { text: "Atscript for Java", link: "https://java.atscript.dev" },
          { text: "Moost", link: "https://moost.org" },
          { text: "Aooth", link: "https://aooth.moost.org" },
        ],
      },
    ],

    sidebar: {
      "/guide/": guideSidebar,
      "/from-cap/": fromCapSidebar,
      "/demo/": demoSidebar,
      "/api/": apiSidebar,
    },

    // GitHub while the repository is public, npm while it is private: see ./links.ts.
    socialLinks: [{ icon: SOURCE_LINK.icon, link: SOURCE_LINK.url, ariaLabel: SOURCE_LINK.label }],

    search: {
      provider: "local",
    },

    editLink: EDIT_LINK,

    footer: {
      message: `<span class="od-footer-attribution">${ATTRIBUTION}</span><br>Released under the MIT License.`,
      copyright: "Copyright © 2026-present Artem Maltsev",
    },
  },
});
