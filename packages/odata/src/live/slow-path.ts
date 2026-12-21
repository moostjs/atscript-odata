/**
 * What a connection needs only when the live documents are not the saved ones, or when there are no
 * generated types: the `$metadata` parser, the value-help merge, the type builder, the drift and
 * the operation verdicts. The hosts load it with `import()` when they need it (`slowPath`), so a
 * bundler leaves it out of an app's first chunk; the package's build keeps it a chunk of its own.
 * Nothing the fast path runs imports any of it (`fast-path.spec.ts` holds that).
 */
export { parseMetadata } from "../edm/parse";
export { mergeValueHelps, valueHelpReferences } from "../edm/value-help";
export { buildServiceTypes } from "../emit/build-types";
export { driftMessage, isNoDrift } from "./drift";
export { findingsOf } from "./findings";
export { rebase } from "./rebase";
export { rebuild } from "./rebuild";
