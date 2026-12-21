import {
  invalidateCompiledValidators,
  isAnnotatedType,
  isSameProp,
  type AtscriptRef,
  type TAtscriptAnnotatedType,
} from "@atscript/typescript/utils";

import type { ServiceModel, ServiceModelBuild } from "../edm/model";
import { parseMetadata } from "../edm/parse";
import { mergeValueHelps, valueHelpReferences, type ValueHelpDocument } from "../edm/value-help";
import { buildServiceTypes, buildTypes, type BuiltTypes } from "../emit/build-types";
import { planService } from "../emit/plan";
import type { ServicePlan } from "../emit/types";
import { readMetadataDocument, readValueHelpDocuments } from "../service/connect";
import { createODataService } from "../service/service";
import type { ODataConnectOptions, ODataService } from "../service/types";
import {
  operationsDrift,
  operationVerdicts,
  type ODataOperationVerdict,
} from "../operations/verdict";
import type { ODataSendInit } from "../transport";
import { failure } from "../transport/exchange";
import { waitFor } from "../transport/transport";
import { digestOf, metadataDigest } from "./digest";
import { driftMessage, driftOf, isNoDrift, noDrift, type ODataDrift } from "./drift";
import {
  copyEntries,
  overlayEntries,
  realias,
  replayOverlay,
  type DroppedEntry,
  type OverlayEntry,
} from "./overlay";
import { keepSavedValueHelps, takenAsSaved, unreadableDocuments } from "./saved-value-helps";

type Node = TAtscriptAnnotatedType;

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
   * ends the waiting of its caller only: the read goes on for the others. Resolves with the same
   * connection ever after.
   *
   * @throws what reading `$metadata` throws (`ODataError`, the parser's `Error`), `ODataError` of
   * kind `aborted` to a caller whose signal aborts, and `Error` when the generated module is
   * already connected to other documents.
   */
  connect(init?: ODataSendInit): Promise<ODataConnection>;
}

/** What a generated module was connected to: one live state per module and process. */
interface Binding {
  key: string;
  model: ServiceModel;
  types: BuiltTypes;
  plan?: ServicePlan;
  fast: boolean;
  /** Slow path: the app's `annotate` changes that could not be carried over. */
  dropped?: string[];
  /** Slow path: the drift, once a source with `onDrift` asked for it. */
  drift?: ODataDrift;
  /** Slow path: the operation verdicts, once a source with `verdicts` asked for them. */
  verdicts?: Record<string, ODataOperationVerdict>;
  /** Slow path: the plan of the saved model, which verdicts and drift judge `plan` against. */
  savedPlan?: ServicePlan;
  /** Slow path: the compiled properties of each generated interface, before the rebuild. */
  compiled?: ReadonlyMap<Node, ReadonlyMap<string, Node>>;
  /** Slow path: whether an annotation value refers only to declarations the live service has. */
  keep?: (value: unknown) => boolean;
  /**
   * The views {@link ODataConnection.rebase} has seen, each with its properties as compiled (what
   * its copies are judged against); `undefined` for one left as it was.
   */
  rebased: WeakMap<Node, ReadonlyMap<string, Node> | undefined>;
}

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

/** The type references (functions) inside an annotation value. */
function referencesIn(
  value: unknown,
  out: TAtscriptAnnotatedType[] = [],
): TAtscriptAnnotatedType[] {
  if (typeof value === "function") {
    const type = (value as () => unknown)();
    if (isAnnotatedType(type)) out.push(type);
  } else if (Array.isArray(value)) {
    for (const item of value) referencesIn(item, out);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) referencesIn(item, out);
  }
  return out;
}

/**
 * The build's selection as it applies to `model`: without the entity sets it does not have. The
 * live service may have dropped one (the drift reports it), and the saved model leaves out the
 * draft machinery's, which a selection may name.
 */
function selectionIn(model: ServiceModel, build: ServiceModelBuild): ServiceModelBuild {
  const { entitySets } = build;
  if (!entitySets) return build;
  return { ...build, entitySets: entitySets.filter((set) => Object.hasOwn(model.entitySets, set)) };
}

const droppedText = (entries: DroppedEntry[]): string[] =>
  entries.map(({ path, keys }) => `${path} (${keys.join(", ")})`);

/**
 * The view an `annotate … as` copy (or an alias) of a view is a copy of (`ref.field === ""`, as
 * Atscript DB reads a copy's fields); `undefined` for any other type.
 */
function copiedView(type: Node): Node | undefined {
  const source = type.ref?.field === "" ? type.ref.type() : undefined;
  return source?.metadata.has("db.view.for" as never) ? source : undefined;
}

/** See {@link ODataConnection.rebase}. */
function rebase(binding: Binding, view: Node): void {
  const { compiled, rebased } = binding;
  if (!compiled || rebased.has(view)) return;
  const source = copiedView(view);
  if (source) return rebaseCopy(binding, view, source);
  rebased.set(view, undefined);
  // `@db.view.for` as the compiler stores a type reference (atscript-db's `viewEntryType`).
  const ref = view.metadata.get("db.view.for" as never) as AtscriptRef | undefined;
  const target = ref && (typeof ref === "function" ? ref : ref.type)();
  const before = target && compiled.get(target);
  if (!before || view.type.kind !== "object" || target.type.kind !== "object") return;
  const { props } = view.type;
  rebased.set(view, new Map(props));
  const own: [string, Node][] = [];
  const changes: OverlayEntry[] = [];
  for (const [name, node] of props) {
    const old = before.get(name);
    if (!old || !isSameProp(old, node)) own.push([name, node]);
    // An `annotate` block's node over the inherited one: its changes, for the live one.
    else if (node !== old) changes.push(...copyEntries(node, old, [[name, 1]]));
  }
  props.clear();
  for (const [name, node] of target.type.props) props.set(name, node);
  for (const [name, node] of own) props.set(name, node);
  replayOverlay(view.id ?? "view", view, changes, binding.keep!);
  invalidateCompiledValidators();
}

/**
 * A copy of a view follows its view: once the view is rebased, the copy is made a copy of it
 * again (as `copies` does for a copy of a generated declaration), with the annotations it adds to
 * the view as compiled. A copy that adds none to properties shares its view's and follows it
 * already.
 */
function rebaseCopy(binding: Binding, copy: Node, view: Node): void {
  rebase(binding, view);
  const before = binding.rebased.get(view);
  if (!before || copy.type === view.type || copy.type.kind !== "object") {
    binding.rebased.set(copy, before);
    return;
  }
  binding.rebased.set(copy, new Map(copy.type.props));
  const compiledView = { metadata: view.metadata, type: { ...view.type, props: before } } as Node;
  realias(copy.id ?? "copy", copy, view, copyEntries(copy, compiledView), binding.keep!);
  invalidateCompiledValidators();
}

/**
 * Creates the live source of a service. `connect()` reads the live `$metadata` and the
 * value-help documents (in `language`), then:
 *
 * - **fast path**: every document has the digest the saved model records (`model.build`), and
 *   every reference the build could not read still cannot be read. A value-help document the build
 *   read that fails twice for a passing reason (no answer, `408`, `429`, `5xx`) counts as
 *   unchanged. The engine runs on the saved
 *   model; the generated classes stay as compiled.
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
  let pending: Promise<ODataConnection> | undefined;

  async function read(init?: ODataSendInit): Promise<ODataConnection> {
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

    let model: ServiceModel;
    /** The documents the live service references. */
    let used: Documents = documents;
    if (fast) {
      model = saved!;
    } else {
      const live = parseMetadata(xml, { onWarning });
      const wanted = valueHelpReferences(live);
      const missing = wanted.filter((reference) => !Object.hasOwn(documents, reference));
      const all = { ...documents, ...(await readValueHelpDocuments(reading, missing, init)) };
      used = Object.fromEntries(wanted.map((reference) => [reference, all[reference]]));
      model = mergeValueHelps(live, used);
      if (saved) keepSavedValueHelps(model, saved, asSaved);
    }

    if (!compiled) {
      const built = buildServiceTypes(model, { service: name!, entitySets });
      return { name: name!, service: engine(model), types: built.types, plan: built.plan, fast };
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
      binding = fast
        ? { key, model, types: declarationsOf(compiled), fast: true, rebased: new WeakMap() }
        : rebuild(model, key);
      bindings.set(compiled, binding);
    }
    // Each source with `onDrift` gets the report, also over a module another source bound.
    const result = withService(binding, unreadableDocuments(used, build!, asSaved));
    if (onDrift && result.drift && !isNoDrift(result.drift)) {
      onDrift(result.drift, driftMessage(name!, result.drift));
    }
    return result;
  }

  function withService(binding: Binding, unreadable: string[]): ODataConnection {
    const { plan, savedPlan, dropped } = binding;
    let judged: Record<string, ODataOperationVerdict> | undefined;
    let drift: ODataDrift | undefined;
    if (plan && savedPlan && dropped) {
      const before = { plan: savedPlan, model: saved! };
      const after = { plan, model: binding.model };
      if (verdicts) judged = binding.verdicts ??= operationVerdicts(before, after);
      if (onDrift) {
        drift = binding.drift ??= driftOf(before, after, dropped);
        if (judged) drift = { ...drift, operations: operationsDrift(judged, savedPlan, plan) };
      }
    }
    if (onDrift && unreadable.length > 0) drift = { ...(drift ?? noDrift()), unreadable };
    const refusals = judged
      ? Object.fromEntries(Object.entries(judged).filter(([, v]) => v.verdict !== "compatible"))
      : undefined;
    return {
      name: name!,
      service: engine(binding.model),
      types: binding.types,
      fast: binding.fast,
      ...(plan ? { plan } : {}),
      ...(drift ? { drift } : {}),
      ...(refusals ? { refusals } : {}),
      rebase: (view) => rebase(binding, view),
    };
  }

  /** The slow path over the generated module: overlay, rebuild in place, replay. */
  function rebuild(model: ServiceModel, key: string): Binding {
    const module = compiled!;
    const savedPlan = planService(saved!, selectionIn(saved!, build!));
    const baseline = buildTypes(savedPlan);
    const names = [...savedPlan.aliases, ...savedPlan.interfaces]
      .map((declaration) => declaration.name)
      .filter((declaration) => isAnnotatedType(module[declaration]));
    const entries = new Map<string, OverlayEntry[]>();
    for (const declaration of names) {
      const found = overlayEntries(
        declaration,
        module[declaration] as TAtscriptAnnotatedType,
        baseline[declaration]!,
        savedPlan,
        module,
      );
      if (found.length > 0) entries.set(declaration, found);
    }
    const copied = copies.map((copy) => {
      const target = copy.ref?.type();
      const of = names.find((declaration) => module[declaration] === target);
      if (!of || copy.ref?.field) {
        throw new Error(
          `OData service "${name}": "${copy.id ?? "a copy"}" in \`copies\` is no \`annotate … as\` copy of a declaration of its generated module`,
        );
      }
      return { copy, of, entries: copyEntries(copy, target!) };
    });

    // What an owned view of a declaration took at import: its properties, before the rebuild.
    const before = new Map<Node, ReadonlyMap<string, Node>>();
    for (const { name: declaration } of savedPlan.interfaces) {
      const type = module[declaration];
      if (isAnnotatedType(type) && type.type.kind === "object") {
        before.set(type, new Map(type.type.props));
      }
    }
    const livePlan = planService(model, selectionIn(model, build!));
    const types = buildTypes(livePlan, { into: module });
    const live = new Set(Object.keys(types));
    const generated = new Set(names);
    const keep = (value: unknown) =>
      referencesIn(value).every((type) => !generated.has(type.id ?? "") || live.has(type.id!));
    const dropped: DroppedEntry[] = [];
    for (const [declaration, found] of entries) {
      if (live.has(declaration))
        dropped.push(...replayOverlay(declaration, types[declaration]!, found, keep));
      else
        dropped.push({
          path: declaration,
          keys: found.flatMap((entry) => entry.annotations.map((a) => a.key)),
        });
    }
    for (const { copy, of, entries: own } of copied) {
      const copyName = copy.id ?? of;
      if (live.has(of)) dropped.push(...realias(copyName, copy, types[of]!, own, keep));
      else dropped.push({ path: copyName, keys: ["(copy of a declaration gone live)"] });
    }
    invalidateCompiledValidators();
    return {
      key,
      model,
      types,
      plan: livePlan,
      fast: false,
      dropped: droppedText(dropped),
      savedPlan,
      compiled: before,
      keep,
      rebased: new WeakMap(),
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
      const { signal, ...shared } = init ?? {};
      const line = { method: "GET", url: `${settings.baseUrl}/$metadata` };
      if (signal?.aborted) return Promise.reject(failure(signal.reason, signal, line));
      // One read serves every caller, so no caller's signal ends it: each stops waiting by its own.
      pending ??= read(shared).then(
        (result) => {
          connection = result;
          pending = undefined;
          return result;
        },
        (error: unknown) => {
          pending = undefined;
          throw error;
        },
      );
      return waitFor(pending, signal, line);
    },
  };
}
