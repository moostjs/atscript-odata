import { isAnnotatedType, type TAtscriptAnnotatedType } from "@atscript/typescript/utils";

import type { ServiceModel } from "../edm/model";
import type { ValueHelpDocument } from "../edm/value-help-document";
import type { BuiltTypes } from "../emit/build-types";
import type { ServicePlan } from "../emit/types";
import type { ODataOperationVerdict } from "../operations/verdict";
import { readMetadataDocument, readValueHelpDocuments } from "../service/connect";
import { createODataService } from "../service/service";
import type { ODataConnectOptions, ODataService } from "../service/types";
import type { ODataSendInit } from "../transport";
import { failure } from "../transport/exchange";
import { waitFor } from "../transport/transport";
import { digestOf, metadataDigest } from "./digest";
import type { ODataDrift } from "./drift";
import type { Rebuilt } from "./rebuild";
import { keepSavedValueHelps, takenAsSaved, unreadableDocuments } from "./saved-value-helps";

/** Options of {@link createODataSource}. */
export interface ODataSourceOptions extends ODataConnectOptions {
  /**
   * The name of the service: `@db.space` of its types, its URL segment in the browser client
   * factory. Default: the name the model module was generated with (`model.build.service`);
   * required without `model`.
   */
  name?: string;
  /** The model of the generated model module (`import { model } from "./sales.model.gen"`). */
  model?: ServiceModel;
  /**
   * The generated `.as` module, whole (`import * as sales from "./sales.as"`), after the app's
   * own `annotate` modules were imported. Its classes become the live declarations.
   */
  types?: Record<string, unknown>;
  /**
   * The app's `annotate X as Y` copies of generated declarations that annotate properties of
   * their own: they are made copies of the live X again. A copy without property entries follows
   * X by itself.
   */
  copies?: readonly TAtscriptAnnotatedType[];
  /** Without `model`: limits the types to these entity sets and what they reference. */
  entitySets?: string[];
  /**
   * Asks for the drift report: on the slow path over a generated module the drift is computed,
   * kept as `connection.drift`, and handed here once (`message` is `driftMessage` of it) unless
   * it holds nothing. Without it no drift is computed and nothing is logged: the Moost server's
   * space passes it, the browser client does not.
   */
  onDrift?: (drift: ODataDrift, message: string) => void;
  /**
   * Holds the live service to the build's operations: on the slow path over a generated module
   * every operation the build selected gets a verdict against the live metadata
   * (`operationVerdicts`); those gone or incompatible become `connection.refusals`, which
   * `runOperation` refuses, and with `onDrift` the drift gets `operations`. The Moost server's
   * space (`createODataSpace` of `@atscript/db-odata`) sets it; the browser client, which runs on
   * the live service as it is, never does.
   */
  verdicts?: boolean;
}

/** A connection of a source to the live service. */
export interface ODataConnection {
  readonly name: string;
  /** The engine over the live model (on the fast path the saved one, which is the same). */
  readonly service: ODataService;
  /**
   * The declarations by name: the classes of `types`, rebuilt from the live documents where they
   * differ from the saved ones, and the declarations only the live documents have; without
   * `types`, built from the live documents. A generated declaration the live service no longer
   * has is not among them.
   */
  readonly types: BuiltTypes;
  /** What the types were built from, when they were built (`plan.skipped` among it). */
  readonly plan?: ServicePlan;
  /** The live documents are the saved ones: nothing was parsed or rebuilt. */
  readonly fast: boolean;
  /**
   * What the live metadata changed against the saved one: on the slow path over a generated
   * module, when the source was given `onDrift`; on the fast path only when a value-help document
   * could not be read (`unreadable`).
   */
  readonly drift?: ODataDrift;
  /**
   * The operations of the build the live service no longer fits (verdict `gone` or
   * `incompatible`), by their `<Name>Params` type: on the slow path over a generated module, when
   * the source was given `verdicts`; empty when every one fits.
   */
  readonly refusals?: Readonly<Record<string, ODataOperationVerdict>>;
  /**
   * Makes an app's own view of a generated declaration (`@db.view.for Order`, `interface OrderRow
   * extends Order`) follow the live declaration, once per view: on the slow path its properties
   * become the live entry's, in the live order (one the live service dropped goes, one only it
   * has comes), then the view's own (`@db.compute.host` fields, joined columns); an `annotate`
   * block's change to an inherited property is written again on the live one. The view keeps
   * reading its entry's properties as the same fields (`isSameProp`), as compiled. An `annotate
   * … as` copy (or an alias) of such a view follows its view: the view is rebased, and the copy is
   * made a copy of it again, its own annotations written on it again. Nothing on the fast path,
   * for a type that is no such view, or without a generated module. The hosts call it before they
   * read a view: the Moost server's space in `getView`, the browser client factory when it serves
   * one.
   */
  rebase?(view: TAtscriptAnnotatedType): void;
}

/**
 * The live service of a host: what it reads the `$metadata` with, and the build's artifacts it
 * compares that with.
 */
export interface ODataSource {
  readonly name: string;
  /** The saved model (`options.model`). */
  readonly model?: ServiceModel;
  /** The language the metadata is read in: `options.language`, else the saved model's. */
  readonly language?: string;
  /** The connection, once one succeeded. */
  readonly connection: ODataConnection | undefined;
  /**
   * Reads the live documents and makes the types live (see {@link createODataSource}). One read
   * serves every caller; a failed one is not kept, so the next call reads again. `init.signal`
   * ends the waiting of its caller only: the read goes on while another caller waits; when the
   * last one has given up it is cancelled, and the next call reads anew. Resolves with the same
   * connection ever after.
   *
   * @throws what reading `$metadata` throws (`ODataError`, the parser's `Error`), `ODataError` of
   * kind `aborted` to a caller whose signal aborts, and `Error` when the generated module is
   * already connected to other documents.
   */
  connect(init?: ODataSendInit): Promise<ODataConnection>;
}

/** A read of the live documents under way, and the callers it serves. */
interface Reading {
  result: Promise<ODataConnection>;
  /** The callers that have not given up. */
  waiting: number;
  /** Cancels the read, once nobody waits for it. */
  cancel: AbortController;
}

/** What a generated module was connected to: one live state per module and process. */
interface Binding {
  key: string;
  model: ServiceModel;
  types: BuiltTypes;
  /** Slow path: the module as rebuilt from the live model. */
  rebuilt?: Rebuilt;
}

/** The part of a connection the fast path does without, loaded when it is needed. */
const slowPath = () => import("./slow-path");

const bindings = new WeakMap<object, Binding>();

type Documents = Record<string, ValueHelpDocument | undefined>;

/** The annotated types of a module, by export name. */
function declarationsOf(types: Record<string, unknown>): BuiltTypes {
  const out: BuiltTypes = {};
  for (const [name, value] of Object.entries(types)) {
    if (isAnnotatedType(value)) out[name] = value;
  }
  return out;
}

/**
 * Creates the live source of a service. `connect()` reads the live `$metadata` and the
 * value-help documents (in `language`), then:
 *
 * - **fast path**: every document has the digest the saved model records (`model.build`), and
 *   every reference the build could not read still cannot be read. A value-help document the build
 *   read that fails twice for a passing reason (no answer, `408`, `429`, `5xx`) counts as
 *   unchanged. The engine runs on the saved model; the generated classes stay as compiled.
 * - **slow path** otherwise: the live documents are parsed and planned as at build time, the
 *   changes the app's `annotate` blocks made to the generated classes are taken, the classes are
 *   rebuilt in place from the live plan and the changes written on them again. With `onDrift`
 *   the drift is computed and reported; without it, not.
 *
 * Without `model` and `types` the types are built from the live documents (runtime-only mode).
 *
 * A generated module holds one live state per process: the first connection over it binds it.
 * Another source connecting the same module reuses that state when it reads the same documents
 * and throws when it reads other ones.
 *
 * @throws Error when `types` comes without a `model` with a build record, or no `name` can be
 * told.
 */
export function createODataSource(options: ODataSourceOptions): ODataSource {
  const {
    name: named,
    model: saved,
    types: compiled,
    copies = [],
    entitySets,
    onDrift,
    verdicts,
    onWarning,
    language: languageOption,
    ...settings
  } = options;
  const build = saved?.build;
  if (compiled && !build) {
    throw new Error(
      "createODataSource: `types` needs the model of the generated model module, which records what it was built from (`model.build`); regenerate the models with this version of @atscript/odata",
    );
  }
  const name = named ?? build?.service;
  if (!name) throw new Error("createODataSource: name the service (`name`) or pass its `model`");
  const language = languageOption ?? build?.language;
  const reading: ODataConnectOptions = { ...settings, ...(language ? { language } : {}) };
  const engine = (model: ServiceModel) => createODataService({ ...settings, model });

  let connection: ODataConnection | undefined;
  let pending: Reading | undefined;

  /** Starts a read; it is kept in `pending` until it ends or its last caller gives up. */
  function start(init: ODataSendInit): Reading {
    const cancel = new AbortController();
    const settled = () => {
      if (pending === reading) pending = undefined;
    };
    const result = read({ ...init, signal: cancel.signal })
      .then((made) => (connection ??= made))
      .finally(settled);
    const reading: Reading = { result, waiting: 0, cancel };
    return reading;
  }

  async function read(init: ODataSendInit): Promise<ODataConnection> {
    const references = build ? Object.keys(build.valueHelps) : [];
    const [xml, documents] = await Promise.all([
      readMetadataDocument(reading, init),
      readValueHelpDocuments(reading, references, init),
    ]);
    const digest = build && metadataDigest(xml);
    const asSaved = build ? takenAsSaved(documents, build) : new Set<string>();
    const digestOfRead = (reference: string, document: ValueHelpDocument | undefined) =>
      asSaved.has(reference) ? build!.valueHelps[reference] : digestOf(document);
    const fast =
      !!build &&
      digest === build.metadata &&
      references.every(
        (reference) =>
          digestOfRead(reference, documents[reference]) === build.valueHelps[reference],
      );

    let slow = fast ? undefined : await slowPath();
    let model: ServiceModel;
    /** The documents the live service references. */
    let used: Documents = documents;
    if (!slow) {
      model = saved!;
    } else {
      const live = slow.parseMetadata(xml, { onWarning });
      const wanted = slow.valueHelpReferences(live);
      const missing = wanted.filter((reference) => !Object.hasOwn(documents, reference));
      const all = { ...documents, ...(await readValueHelpDocuments(reading, missing, init)) };
      used = Object.fromEntries(wanted.map((reference) => [reference, all[reference]]));
      model = slow.mergeValueHelps(live, used);
      if (saved) keepSavedValueHelps(model, saved, asSaved);
    }

    if (!compiled || !build) {
      slow ??= await slowPath();
      const { types, plan } = slow.buildServiceTypes(model, { service: name!, entitySets });
      return { name: name!, service: engine(model), types, plan, fast };
    }

    const key = JSON.stringify([
      digest,
      Object.keys(used)
        .toSorted()
        .map((reference) => [reference, digestOfRead(reference, used[reference])]),
    ]);
    let binding = bindings.get(compiled);
    if (binding && binding.key !== key) {
      throw new Error(
        `OData service "${name}": its generated module is already connected to other metadata. A process runs one live version of a generated module; connect it to one service.`,
      );
    }
    if (!binding) {
      const generated = { name: name!, model: saved!, build, module: compiled, copies };
      const rebuilt = slow?.rebuild(model, generated);
      binding = {
        key,
        model,
        types: rebuilt?.types ?? declarationsOf(compiled),
        ...(rebuilt ? { rebuilt } : {}),
      };
      bindings.set(compiled, binding);
    }

    // What this source asked to be told, also over a module another source bound.
    const unreadable = onDrift ? unreadableDocuments(used, build, asSaved) : [];
    if (unreadable.length > 0) slow ??= await slowPath();
    const { rebuilt } = binding;
    const findings =
      slow?.findingsOf(rebuilt, { drift: !!onDrift, verdicts: !!verdicts, unreadable }) ?? {};
    const { drift } = findings;
    if (onDrift && drift && !slow!.isNoDrift(drift)) {
      onDrift(drift, slow!.driftMessage(name!, drift));
    }
    return {
      name: name!,
      service: engine(binding.model),
      types: binding.types,
      fast,
      ...(rebuilt ? { plan: rebuilt.plan } : {}),
      ...findings,
      rebase: (view) => {
        if (rebuilt) slow!.rebase(rebuilt.views, view);
      },
    };
  }

  return {
    name,
    ...(saved ? { model: saved } : {}),
    ...(language ? { language } : {}),
    get connection() {
      return connection;
    },
    connect(init) {
      if (connection) return Promise.resolve(connection);
      const { signal, ...rest } = init ?? {};
      const line = { method: "GET", url: `${settings.baseUrl}/$metadata` };
      if (signal?.aborted) return Promise.reject(failure(signal.reason, signal, line));
      // One read serves every caller, so no caller's signal ends it: each stops waiting by its own,
      // and the last one to leave cancels it (it may hang).
      const reading = (pending ??= start(rest));
      reading.waiting++;
      return waitFor(reading.result, signal, line, () => {
        if (--reading.waiting > 0) return;
        if (pending === reading) pending = undefined;
        reading.cancel.abort(signal!.reason);
      });
    },
  };
}
