import type { ServiceModel } from "../edm/model";
import { demandsOtherFilter, operationOf, operationWrites } from "../operations/select";
import { identifier } from "./names";
import { claim, member, opsLayout, rowFields, rowType, tableOf, tsType } from "./ops-layout";
import { sourceLines } from "./print-as";
import type { PlanInterface, PlanOperation, ServicePlan } from "./types";

/** Options of {@link printControllersModule}. */
export interface PrintControllersOptions {
  /** How the module imports the `.as` file (`./sales.as`). */
  types: string;
  /** How the module imports the model module (`./sales.model.gen`), for the `ops` handles. */
  model: string;
  /** Entity sets whose base extends `ODataTableController`; the others `ODataReadableController`. */
  writable?: readonly string[];
  /** The saved `$metadata` file, relative to the module (`./sales.xml`): named in the header. */
  source?: string;
}

/** One db action of a set base: what the generation result lists. */
export interface PrintedAction {
  entitySet: string;
  /** The route below the controller's prefix: `actions/<Name>`. */
  route: string;
  /** The operation as the engine calls it (`PlanOperation.operation`). */
  operation: string;
  level: "rows" | "table";
}

/** One route of the operations base: what the generation result lists. */
export interface PrintedRoute {
  /** The route below the controller's prefix: the import name. */
  route: string;
  operation: string;
}

/** What {@link printControllersModule} wrote. */
export interface PrintedControllers {
  text: string;
  actions: PrintedAction[];
  operations: PrintedRoute[];
}

/** The namespace the module imports the `.as` file's classes under. */
const NS = "T";

/** The most identifiers a `'rows'` action takes in one request. */
const MAX_IDS = 50;

/** `sales-orders` → `SalesOrders`. */
function pascal(name: string): string {
  const out = name
    .split(/[^\p{ID_Continue}$]+/u)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
  return identifier(out || "Service");
}

/** The operation's label: the `@meta.label` of its type, else its local name. */
function labelOf(form: PlanInterface | undefined, op: PlanOperation): string {
  const label = form?.annotations.find((a) => a.key === "meta.label")?.args[0]?.value;
  return typeof label === "string" && label !== "" ? label : op.localName;
}

/** A path of a row (`a.b`) as a property access that tolerates a missing parent. */
function access(row: string, path: string): string {
  const segments = path.split(".").map((segment, i) => (i === 0 ? "" : "?") + member(segment));
  return row + segments.join("");
}

/**
 * Writes the controllers module of a service, as the plugin option `controllers` does: a base class
 * per entity set with operations bound to its type, their db actions (moost-db's own decorators,
 * their options written from the metadata, and `@ODataOperation` of `@atscript/moost-odata`),
 * and, when the service has unbound operations, the service's operations base, one POST route per
 * operation. Applications extend these classes and never edit them.
 *
 * @param plan the plan the `.as` file was printed from (`planService`)
 * @param model the service model the plan was made of: its operations' grouping and the sets'
 * required filters
 * @returns the module's text, and its db actions and routes as the generation result lists them
 */
export function printControllersModule(
  plan: ServicePlan,
  model: ServiceModel,
  options: PrintControllersOptions,
): PrintedControllers {
  const layout = opsLayout(plan);
  const writable = new Set(options.writable ?? []);
  const actions: PrintedAction[] = [];
  const routes: PrintedRoute[] = [];
  const used = { ids: false, rows: false, form: false, readable: false, table: false };
  const classes = new Set<string>();
  const blocks: string[] = [];

  for (const group of layout.sets) {
    const table = tableOf(plan, group.entitySet);
    if (!table) continue;
    const { key: keys, token } = rowFields(plan, table);
    const ids = demandsOtherFilter(model, group.entitySet, keys);
    const base = writable.has(group.entitySet) ? "ODataTableController" : "ODataReadableController";
    if (base === "ODataTableController") used.table = true;
    else used.readable = true;
    const name = claim(classes, `${identifier(group.entitySet)}Base`);
    const methods: string[] = [];
    const handles = `ops${member(group.key)}`;
    for (const { key: action, op } of group.entries) {
      const level = op.level ?? "table";
      const route = `actions/${action}`;
      actions.push({ entitySet: group.entitySet, route, operation: op.operation, level });
      const result = tsType(op.result, NS);
      // The operation's type: its form, which the caller fills when it has properties.
      const form = plan.interfaces.find((i) => i.name === op.type);
      const opts = [`label: ${JSON.stringify(labelOf(form, op))}`];
      const params: string[] = [];
      const input: string[] = [];
      let grouping = "";
      if (level === "rows") {
        opts.push(`maxIds: ${MAX_IDS}`);
        // atscript-ui's "all matching rows": moost-db resolves the query to rows, at most one run.
        if (!ids) opts.push(`queryTarget: { maxRows: ${MAX_IDS} }`);
        const source = operationOf(model, op);
        // The row's token goes with a call that writes only: a function sends `If-Match: *`.
        const sent = token && operationWrites(source) ? token : undefined;
        const gate = !ids && op.available !== undefined;
        if (ids || (!gate && !sent)) {
          // No row to read: the ids, the key alone (an ETag the call needs is read before it).
          used.ids = true;
          params.push(`@DbActionIDs() ids: ${rowType(plan, group.entitySet, NS, "none")}[]`);
          input.push("ids");
        } else {
          const required = [...(gate ? [op.available!] : []), ...(sent ? [sent] : [])];
          opts.push(`requiredFields: [${required.map((f) => JSON.stringify(f)).join(", ")}]`);
          if (gate) {
            opts.push(
              `disabled: (rows) => rows.map((row) => ${access("row", op.available!)} === false)`,
              'onDisabledRows: "skip"',
            );
          }
          used.rows = true;
          params.push(
            `@DbActionRows() rows: ${rowType(plan, group.entitySet, NS, sent ? "required" : "none")}[]`,
          );
          input.push("rows");
        }
        grouping = `, { grouping: ${JSON.stringify(source?.grouping ?? "isolated")} }`;
      }
      if ((form?.props.length ?? 0) > 0) {
        used.form = true;
        params.push(`@InputForm(${NS}.${op.type}) params: ${NS}.${op.type}`);
        input.push("params");
      }
      const answer = level === "rows" ? `ODataRowsAnswer<${result}>` : `ODataCallAnswer<${result}>`;
      const decorator =
        opts.length === 1
          ? [`  @DbAction(${JSON.stringify(action)}, { ${opts[0]} })`]
          : [
              `  @DbAction(${JSON.stringify(action)}, {`,
              ...opts.map((opt) => `    ${opt},`),
              "  })",
            ];
      methods.push(
        [
          `  @Post(${JSON.stringify(route)})`,
          ...decorator,
          `  @ODataOperation(${handles}${member(action)}${grouping})`,
          `  op_${identifier(action)}(${params.length > 0 ? `\n${params.map((p) => `    ${p},`).join("\n")}\n  ` : ""}): Promise<${answer}> {`,
          `    return this.runOperation({ ${input.join(", ")} });`,
          "  }",
        ].join("\n"),
      );
    }
    blocks.push(
      [
        "/**",
        ` * The operations bound to the entities of ${group.entitySet}, as db actions. Extend it in the`,
        ` * controller of ${group.entitySet} (\`@${base === "ODataTableController" ? "TableController" : "ReadableController"}(${NS}.${table.name}, path)\`).`,
        " */",
        "@Inherit()",
        `export class ${name} extends ${base}<typeof ${NS}.${table.name}> {`,
        methods.join("\n\n"),
        "}",
      ].join("\n"),
    );
  }

  if (layout.unbound.length > 0) {
    const name = claim(classes, `${pascal(plan.service)}OperationsBase`);
    const methods: string[] = [];
    const taken = new Set<string>();
    for (const { key: handle, op } of layout.unbound) {
      const route = claim(taken, op.operation);
      routes.push({ route, operation: op.operation });
      methods.push(
        [
          `  @Post(${JSON.stringify(route)})`,
          `  @ODataOperation(ops${member(handle)})`,
          `  op_${identifier(route)}(@Body() params: ${NS}.${op.type}): Promise<ODataCallAnswer<${tsType(op.result, NS)}>> {`,
          "    return this.runOperation({ params });",
          "  }",
        ].join("\n"),
      );
    }
    blocks.push(
      [
        "/**",
        ` * The unbound operations of ${JSON.stringify(plan.service)} as POST routes, the parameters as the JSON`,
        " * body: typed and validated, no UI. Extend it in a controller of your own",
        " * (`@Inherit()` and `@Controller(path)`).",
        " */",
        "@Inherit()",
        `export class ${name} extends ODataOperationsController {`,
        methods.join("\n\n"),
        "}",
      ].join("\n"),
    );
  }

  const moostDb = [
    actions.length > 0 && "DbAction",
    used.ids && "DbActionIDs",
    used.rows && "DbActionRows",
    used.form && "InputForm",
  ].filter(Boolean);
  const moostOData = [
    "ODataOperation",
    routes.length > 0 && "ODataOperationsController",
    used.readable && "ODataReadableController",
    used.table && "ODataTableController",
  ].filter(Boolean);
  const http = [routes.length > 0 && "Body", "Post"].filter(Boolean);
  const lines = [
    "/* eslint-disable */",
    "/* oxlint-disable */",
    `// Generated by @atscript/odata from the $metadata of the OData ${plan.version} service ${JSON.stringify(plan.service)}.`,
    ...sourceLines(options.source),
    "// Do not edit: the file is overwritten when the metadata changes. Extend these classes.",
  ];
  if (blocks.length === 0) {
    lines.push("// The service has no operations the build selected.", "export {};", "");
    return { text: lines.join("\n"), actions, operations: routes };
  }
  if (moostDb.length > 0) lines.push(`import { ${moostDb.join(", ")} } from "@atscript/moost-db";`);
  const answers = [
    (routes.length > 0 || actions.some((a) => a.level !== "rows")) && "ODataCallAnswer",
    actions.some((a) => a.level === "rows") && "ODataRowsAnswer",
  ];
  lines.push(
    `import type { ${answers.filter(Boolean).join(", ")} } from "@atscript/odata";`,
    `import { ${moostOData.join(", ")} } from "@atscript/moost-odata";`,
    `import { ${http.join(", ")} } from "@moostjs/event-http";`,
    'import { Inherit } from "moost";',
    "",
    `import * as ${NS} from ${JSON.stringify(options.types)};`,
    `import { ops } from ${JSON.stringify(options.model)};`,
    "",
    blocks.join("\n\n"),
    "",
  );
  return { text: lines.join("\n"), actions, operations: routes };
}
