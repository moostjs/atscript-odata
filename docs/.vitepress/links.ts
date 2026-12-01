/**
 * Where the site sends a visitor who wants "the code": the nav icon, the landing's buttons and the
 * "Edit this page" link all read from here.
 *
 * With `REPO_PUBLIC` the site points at the GitHub repository and shows an edit link. Set it to
 * `false` while the repository is private (a link to it would 404): the site then points at the npm
 * package instead and shows no edit link. Nothing else needs to change.
 */
export const REPO_PUBLIC = true;

export const REPO_URL = "https://github.com/moostjs/atscript-odata";
export const NPM_URL = "https://www.npmjs.com/package/@atscript/odata";

/**
 * The nav's social icon and the landing's ghost buttons. `icon` is a VitePress social icon name;
 * `svgPath` draws the same icon in a 24×24 box for the landing button.
 */
export const SOURCE_LINK = REPO_PUBLIC
  ? {
      label: "GitHub",
      url: REPO_URL,
      icon: "github",
      svgPath:
        "M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.7 5.38-5.27 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z",
    }
  : {
      label: "npm",
      url: NPM_URL,
      icon: "npm",
      svgPath:
        "M1.763 0C.786 0 0 .786 0 1.763v20.474C0 23.214.786 24 1.763 24h20.474c.977 0 1.763-.786 1.763-1.763V1.763C24 .786 23.214 0 22.237 0zM5.13 5.323l13.837.019l-.009 13.836h-3.464l.01-10.382h-3.456L12.04 19.17H5.113z",
    };

/**
 * The demo apps over one OData v4 service: each app's live URL and its repository. The repositories are
 * public on their own, so they are linked whatever `REPO_PUBLIC` says. The home page reads these; the
 * demo pages and the guide's "See it live" tips write the URLs out in full.
 */
export const DEMO = {
  browser: {
    app: "https://browser.demo.odata.atscript.dev",
    source: "https://github.com/moostjs/atscript-odata-demo-browser",
  },
  moost: {
    app: "https://moost.demo.odata.atscript.dev",
    source: "https://github.com/moostjs/atscript-odata-demo-moost",
  },
  service: {
    url: "https://demo.odata.atscript.dev",
    source: "https://github.com/moostjs/atscript-odata-demo-service",
  },
};

/** VitePress `editLink`: off while the repository is private. */
export const EDIT_LINK = REPO_PUBLIC
  ? { pattern: `${REPO_URL}/edit/main/docs/:path`, text: "Edit this page on GitHub" }
  : undefined;
