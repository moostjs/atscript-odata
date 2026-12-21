import type { ODataRequest } from "../protocol";
import { ORIGIN } from "../transport/url";
import { ODataServiceError } from "./errors";

const DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i;
/** What a URL parser reads as a separator or drops, turning a harmless-looking path into another. */
const UNSAFE_PATH = /[\\\t\n\r]/;

/** The URL without its scheme, host and port, and whether it had them. */
function withoutOrigin(url: string): [absolute: boolean, rest: string] {
  const origin = ORIGIN.exec(url)?.[0];
  return origin === undefined ? [false, url] : [true, url.slice(origin.length)];
}

/**
 * Turns a server-driven paging link (`__next` / `@odata.nextLink`) into the path and query string
 * of the next request, relative to the service root, with the query kept exactly as sent.
 *
 * A link may be
 * - absolute (`https://host/root/Orders?$skiptoken=…`) or root-relative
 *   (`/root/Orders?$skiptoken=…`): its path has to lie under the service root. Its scheme, host
 *   and port are not looked at: the next request goes to the configured root either way;
 * - relative (`Orders?$skiptoken=…`): taken as relative to the service root.
 *
 * The service root is compared without regard to case: only the remainder of the link is used.
 *
 * @param root service root without a trailing slash, absolute or root-relative
 * @throws ODataServiceError `PAGING_LINK` for a link that leads anywhere else.
 */
export function pagingLinkPath(link: string, root: string): string {
  const refuse = (why: string): ODataServiceError =>
    new ODataServiceError("PAGING_LINK", `The paging link "${link}" ${why}`, { link });

  const [, rootPath] = withoutOrigin(root);
  const [absolute, linkRest] = withoutOrigin(link.trim());
  let relative = linkRest;
  if (absolute || linkRest.startsWith("/")) {
    const prefix = `${rootPath}/`;
    if (linkRest.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) {
      throw refuse(`points outside the service root (${rootPath || "/"})`);
    }
    relative = linkRest.slice(prefix.length);
  }

  const fragment = relative.indexOf("#");
  if (fragment >= 0) relative = relative.slice(0, fragment);
  const path = relative.split("?", 1)[0]!;
  if (path === "" || path.startsWith("/")) throw refuse("names no resource of the service");
  if (UNSAFE_PATH.test(path) || path.split("/").some((segment) => DOT_SEGMENT.test(segment))) {
    throw refuse("points outside the service root");
  }
  return relative;
}

/**
 * The request of a paging link, which came with the answer to `from`.
 *
 * @throws ODataServiceError `PAGING_LINK` for a link that leaves the service, or leads back to
 * the page it came with.
 */
export function nextPage(link: string, root: string, from?: ODataRequest): ODataRequest {
  const path = pagingLinkPath(link, root);
  if (from && from.query === undefined && path === from.path) {
    throw new ODataServiceError(
      "PAGING_LINK",
      `The paging link "${link}" leads back to the page it came with`,
      { link },
    );
  }
  return { method: "GET", path };
}

/** The pages one call may take, its first one included: `maxPages`, shared by all it follows. */
export interface PageBudget {
  /** What is read, as errors name it: the path of the first request. */
  readonly what: string;
  readonly limit: number;
  used: number;
}

/**
 * Takes `pages` further pages, of which `link` is the first, from the budget.
 *
 * @param more what the service has more of, and what was read of it so far
 * @throws ODataServiceError `PAGE_LIMIT` when there are not that many left.
 */
export function takePages(budget: PageBudget, pages: number, link: string, more: string): void {
  const { what, limit, used } = budget;
  if (used + pages > limit) {
    throw new ODataServiceError(
      "PAGE_LIMIT",
      `Reading "${what}" took ${used} pages ${more}. ` +
        'Ask for fewer rows with "top", or raise "maxPages".',
      { link },
    );
  }
  budget.used += pages;
}
