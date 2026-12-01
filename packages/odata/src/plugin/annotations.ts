import { AnnotationSpec, annotationExample } from "@atscript/core";
import type { TAnnotationArgument, TAnnotationsTree } from "@atscript/core";

import { ODATA_ANNOTATIONS } from "../emit/annotations";
import type { AnnotationArgDef, ODataAnnotationDef } from "../emit/annotations";

function argument(arg: AnnotationArgDef): TAnnotationArgument {
  return {
    name: arg.name,
    type: arg.type,
    ...(arg.optional ? { optional: true } : {}),
    ...(arg.description ? { description: arg.description } : {}),
    ...(arg.userText ? { userText: true } : {}),
  };
}

function spec(def: ODataAnnotationDef): AnnotationSpec {
  const args = def.args.map(argument);
  return new AnnotationSpec({
    description: annotationExample(def.description, ...def.example),
    nodeType: def.nodeType,
    multiple: def.multiple ?? false,
    mergeStrategy: def.append ? "append" : "replace",
    passedWhenReferred: def.passedWhenReferred,
    // A list of arguments is stored as an object keyed by their names, a single one as its value.
    ...(def.shape === "object" ? { argument: args } : {}),
    ...(def.shape === "value" ? { argument: args[0] } : {}),
  });
}

/** The `@odata.*` annotation specs, as the tree an Atscript config takes under `annotations`. */
export function odataAnnotations(): TAnnotationsTree {
  const root: TAnnotationsTree = {};
  const defs: Record<string, ODataAnnotationDef> = ODATA_ANNOTATIONS;
  for (const [key, def] of Object.entries(defs)) {
    const path = key.split(".");
    const name = path.pop()!;
    // No key is a prefix of another (`odata.valueHelpService`), so nothing needs a `$self`.
    let tree = root;
    for (const segment of path) tree = (tree[segment] ??= {}) as TAnnotationsTree;
    tree[name] = spec(def);
  }
  return root;
}
