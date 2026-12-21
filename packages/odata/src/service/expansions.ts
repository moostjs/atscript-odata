import type { DecodedEntity, PartialExpansion } from "../codec";
import type { CollectionPayload, ExpandSpec, ODataRequest, ODataResponse } from "../protocol";
import { nextPage, takePages, type PageBudget } from "./paging";

/** What following the paging links of expansions takes from the engine. */
export interface ExpansionPages {
  /** The service root the links are taken relative to. */
  root: string;
  /** The pages left to the read the expansions belong to. */
  budget: PageBudget;
  /** Sends independent reads and resolves with their answers, in order. */
  send: (requests: ODataRequest[]) => Promise<ODataResponse[]>;
  /** The envelope of a page. */
  page: (response: ODataResponse) => CollectionPayload;
  /** An entity of the given type, decoded. */
  decode: (item: Record<string, unknown>, entityType: string) => DecodedEntity;
}

/** An expansion the service has more rows of. */
interface OpenExpansion {
  partial: PartialExpansion;
  /** What the read asked of it. Absent for an expansion the service made unasked. */
  spec?: ExpandSpec;
  /** The paging link to follow next, and the request it came with when that was a page of it. */
  link: string;
  from?: ODataRequest;
}

const satisfied = ({ partial, spec }: OpenExpansion): boolean =>
  spec?.top !== undefined && partial.rows.length >= spec.top;

/** The partial expansions of an entity that miss rows the read asked for. */
function openOf(entity: DecodedEntity, expand: ExpandSpec[] | undefined): OpenExpansion[] {
  const open: OpenExpansion[] = [];
  for (const partial of entity.partial ?? []) {
    let level = expand;
    let spec: ExpandSpec | undefined;
    for (const name of partial.path) {
      spec = level?.find((expansion) => expansion.navigation === name);
      level = spec?.expand;
    }
    const expansion = { partial, spec, link: partial.link };
    if (!satisfied(expansion)) open.push(expansion);
  }
  return open;
}

/**
 * Completes the expansions the service sent only a first page of, in place and at every depth:
 * follows their paging links until each has the rows its own `top` asks for, or the service has no
 * more. A page may hold further partial expansions, which are followed in turn; the links known at
 * one time are independent of each other and are sent together.
 *
 * @throws ODataServiceError `PAGE_LIMIT` when the pages of the read do not suffice.
 */
export async function completeExpansions(
  entities: readonly DecodedEntity[],
  expand: ExpandSpec[] | undefined,
  { root, budget, send, page, decode }: ExpansionPages,
): Promise<void> {
  let open = entities.flatMap((entity) => openOf(entity, expand));
  while (open.length > 0) {
    const { link, partial } = open[0]!;
    const more = `and the service has more "${partial.path.join(".")}"`;
    takePages(budget, open.length, link, more);
    const requests = open.map((expansion) => nextPage(expansion.link, root, expansion.from));
    const responses = await send(requests);
    open = open.flatMap((expansion, index) => {
      const { rows, target } = expansion.partial;
      const { items, nextLink } = page(responses[index]!);
      const next: OpenExpansion[] = [];
      for (const item of items) {
        if (satisfied(expansion)) break;
        const entity = decode(item, target);
        rows.push(entity.data);
        next.push(...openOf(entity, expansion.spec?.expand));
      }
      if (nextLink !== undefined && !satisfied(expansion)) {
        const { partial, spec } = expansion;
        next.push({ partial, spec, link: nextLink, from: requests[index] });
      }
      return next;
    });
  }
}
