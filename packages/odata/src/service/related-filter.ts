import type { FilterExpr } from "@uniqu/core";

import type {
  CollectionPayload,
  ODataRequest,
  ODataResponse,
  ProtocolContext,
  ReadSpec,
} from "../protocol";
import type { ServiceModel } from "../edm/model";
import { planRead, type RelatedFilter } from "../query";
import { nextPage, takePages, type PageBudget } from "./paging";

/** What asking the related sets takes from the engine. */
export interface RelatedFilterCalls {
  model: ServiceModel;
  context: ProtocolContext;
  /** The service root the paging links are taken relative to. */
  root: string;
  /** The most pages one of the answers may take. */
  limit: number;
  /** Sends independent reads, as the read the rows belong to was sent, and resolves in order. */
  send: (requests: ODataRequest[]) => Promise<ODataResponse[]>;
  /** The envelope of a page. */
  page: (response: ODataResponse) => CollectionPayload;
  /** The data of an entity of the given type, decoded. */
  decode: (item: Record<string, unknown>, entityType: string) => Record<string, unknown>;
}

type Row = Record<string, unknown>;

/** A related row, where it is held. */
interface Held {
  holder: Row;
  name: string;
  id: string;
}

/** A read of the keys that match, and what it answers. */
interface Question {
  key: readonly string[];
  entityType: string;
  request: ODataRequest;
  budget: PageBudget;
  matching: Set<string>;
}

/** The most keys one request asks about: a filter of 50 keys stays short for the service. */
const KEYS_PER_REQUEST = 50;

const isRow = (value: unknown): value is Row =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** What tells the row apart by its key; `undefined` when a part of the key is missing. */
function idOf(row: Row, key: readonly string[]): string | undefined {
  const values = key.map((name) => row[name]);
  if (values.some((value) => value === undefined || value === null)) return undefined;
  return JSON.stringify(values.map(String));
}

/** The rows that hold the relation at the end of `path`. */
function holdersOf(rows: readonly unknown[], path: readonly string[]): Row[] {
  let holders = rows.filter(isRow);
  for (const name of path.slice(0, -1)) {
    holders = holders.flatMap((row) => [row[name]].flat()).filter(isRow);
  }
  return holders;
}

/** The filter that names the rows of these keys. */
function namedBy(key: readonly string[], rows: readonly Row[]): FilterExpr {
  const [name] = key;
  if (key.length === 1) return { [name!]: { $in: rows.map((row) => row[name!]) } } as FilterExpr;
  return {
    $or: rows.map((row) => Object.fromEntries(key.map((part) => [part, row[part]]))),
  } as FilterExpr;
}

/**
 * Applies the filters on to-one expansions to the rows of a read, in place: asks the entity set of
 * each relation which of the related rows match (`(<filter>) and (<key> or <key> …)`), and puts
 * `null` where one does not. The service is the only judge of its filter: how it compares text,
 * times and numbers is not repeated here. The questions of all relations go out together, one
 * round trip more than the read; none for rows without the relation. A related row whose key is
 * not whole cannot be asked about and is answered as `null`.
 *
 * A failed question fails the read: a row is never answered unchecked.
 */
export async function applyRelatedFilters(
  rows: readonly unknown[],
  related: readonly RelatedFilter[],
  { model, context, root, limit, send, page, decode }: RelatedFilterCalls,
): Promise<void> {
  const questions: Question[] = [];
  const checks = related.map(({ path, entitySet, key, filter }) => {
    const name = path.at(-1)!;
    const held: Held[] = [];
    const distinct = new Map<string, Row>();
    for (const holder of holdersOf(rows, path)) {
      const row = holder[name];
      if (!isRow(row)) continue;
      const id = idOf(row, key);
      if (id === undefined) {
        holder[name] = null;
        continue;
      }
      held.push({ holder, name, id });
      distinct.set(id, row);
    }
    const matching = new Set<string>();
    const asked = [...distinct.values()];
    for (let from = 0; from < asked.length; from += KEYS_PER_REQUEST) {
      const named = namedBy(key, asked.slice(from, from + KEYS_PER_REQUEST));
      const spec: ReadSpec = {
        entitySet,
        filter: { $and: [filter, named] } as FilterExpr,
        select: [...key],
      };
      const { request, target } = planRead(spec, model, context);
      const budget = { what: request.path, limit, used: 1 };
      questions.push({ key, entityType: target.entityType, request, budget, matching });
    }
    return { held, matching };
  });

  let open = questions;
  while (open.length > 0) {
    const responses = await send(open.map(({ request }) => request));
    open = open.flatMap((question, index) => {
      const { key, entityType, request, budget, matching } = question;
      const { items, nextLink } = page(responses[index]!);
      for (const item of items) {
        const id = idOf(decode(item, entityType), key);
        if (id !== undefined) matching.add(id);
      }
      if (nextLink === undefined) return [];
      takePages(budget, 1, nextLink, "and the service has more");
      return [{ ...question, request: nextPage(nextLink, root, request) }];
    });
  }

  for (const { held, matching } of checks) {
    for (const { holder, name, id } of held) if (!matching.has(id)) holder[name] = null;
  }
}
