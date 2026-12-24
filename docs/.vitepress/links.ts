/**
 * Where the site sends a visitor who wants "the code": the nav icon and the "Edit
 * this page" link read from here.
 *
 * With `REPO_PUBLIC` the site points at the GitHub repository and shows an edit link. Set it to
 * `false` while the repository is private (a link to it would 404): the site then points at the npm
 * package instead and shows no edit link. Nothing else needs to change.
 */
export const REPO_PUBLIC = true;

export const REPO_URL = "https://github.com/moostjs/atscript-odata";
export const NPM_URL = "https://www.npmjs.com/package/@atscript/odata";

/** The nav's social icon. `icon` is a VitePress social icon name. */
export const SOURCE_LINK = REPO_PUBLIC
  ? {
      label: "GitHub",
      url: REPO_URL,
      icon: "github",
    }
  : {
      label: "npm",
      url: NPM_URL,
      icon: "npm",
    };

/**
 * The demo apps over one OData v4 service, as the home page shows them: one card each, in this order,
 * and the first is the hero's "Live demo". The repositories are public on their own, so they are linked
 * whatever `REPO_PUBLIC` says. The demo pages and the guide's "See it live" tips write the URLs out.
 */
export const DEMOS = [
  {
    name: "Browser app in Vue",
    text: "Live demo that calls the service directly",
    app: "https://browser.demo.odata.atscript.dev",
    source: "https://github.com/moostjs/atscript-odata-demo-browser",
  },
  {
    name: "Browser app in React",
    text: "Live demo that calls the service directly",
    app: "https://react.demo.odata.atscript.dev",
    source: "https://github.com/moostjs/atscript-odata-demo-react",
  },
  {
    name: "Moost server",
    text: "Live demo in Vue with a server in between",
    app: "https://moost.demo.odata.atscript.dev",
    source: "https://github.com/moostjs/atscript-odata-demo-moost",
  },
];

/** VitePress `editLink`: off while the repository is private. */
export const EDIT_LINK = REPO_PUBLIC
  ? { pattern: `${REPO_URL}/edit/main/docs/:path`, text: "Edit this page on GitHub" }
  : undefined;
