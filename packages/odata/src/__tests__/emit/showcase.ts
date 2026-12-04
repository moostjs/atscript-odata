import type { ServiceModel } from "../../edm/model";
import {
  complex,
  complexRef,
  entity,
  entitySet,
  enumeration,
  enumRef,
  nav,
  prop,
  q,
  service,
  valueList,
} from "./builders";

/** One model exercising every mapping the generator knows, in a form that compiles. */
export function showcase(): ServiceModel {
  return service({
    version: "v2",
    enumTypes: [
      enumeration("Status", [{ name: "Open", label: "Open order" }, { name: "Closed" }]),
      enumeration("Permissions", ["Read", "Write"], { isFlags: true }),
    ],
    complexTypes: [
      complex(
        "Address",
        [
          prop("Street", "String", { maxLength: 60, label: "Street" }),
          // A value help inside a complex type: its host is the complex type's interface.
          prop("City", "String", {
            text: { path: "CityName" },
            valueLists: [
              valueList("Cities", [
                { kind: "InOut", localProperty: "Country", valueListProperty: "Country" },
                { kind: "InOut", localProperty: "City", valueListProperty: "City" },
                { kind: "Out", localProperty: "CityName", valueListProperty: "Name" },
                { kind: "DisplayOnly", valueListProperty: "Region" },
              ]),
            ],
          }),
          prop("CityName", "String", { maxLength: 40 }),
          prop("Country", "String", { maxLength: 3, upperCase: true }),
        ],
        { label: "Address" },
      ),
    ],
    entityTypes: [
      entity(
        "Currency",
        ["Code"],
        [
          prop("Code", "String", {
            maxLength: 5,
            semantics: "currency-code",
            label: "Currency",
            text: { path: "Name" },
          }),
          prop("Name", "String", { maxLength: 40 }),
        ],
        { label: "Currency" },
      ),
      // Keyed by country and city: a value help on the city pins the country through its host.
      entity(
        "City",
        ["Country", "City"],
        [
          prop("Country", "String", { maxLength: 3 }),
          prop("City", "String", { maxLength: 40 }),
          prop("Name", "String", { maxLength: 40 }),
          prop("Region"),
        ],
      ),
      entity(
        "Language",
        ["Code"],
        [
          prop("Code", "String", { maxLength: 2 }),
          prop("Name"),
          prop("Active", "Boolean"),
          prop("Rank", "Int32"),
        ],
      ),
      entity(
        "Customer",
        ["Customer"],
        [
          prop("Customer", "String", { maxLength: 10, upperCase: true, label: "Customer" }),
          prop("Name", "String", {
            maxLength: 80,
            label: "Customer name",
            heading: "Name",
            quickInfo: "Name of the customer",
          }),
          prop("Address", complexRef("Address"), { immutable: true }),
          prop("Tags", "String", { collection: true, maxLength: 20, updateOnly: true }),
        ],
        {
          label: "Customer",
          navs: [
            nav("to_Orders", "SalesOrder", {
              collection: true,
              dependent: "target",
              constraints: [["Customer", "SoldTo"]],
              label: "Orders",
            }),
            nav("to_People", "Person", {
              collection: true,
              dependent: "target",
              constraints: [["Customer", "Customer"]],
            }),
          ],
        },
      ),
      entity(
        "SalesOrder",
        ["SalesOrder"],
        [
          prop("SalesOrder", "String", { maxLength: 10, digitSequence: true, immutable: true }),
          prop("SoldTo", "String", {
            maxLength: 10,
            upperCase: true,
            label: "Sold-to party",
            immutable: true,
          }),
          prop("ShipTo", "String", { maxLength: 10, upperCase: true }),
          prop("Amount", "Decimal", {
            precision: 15,
            scale: 2,
            unit: { kind: "currency", path: "Currency" },
          }),
          prop("Currency", "String", {
            maxLength: 5,
            valueListFixed: true,
            valueLists: [
              valueList("Currencies", [
                { kind: "InOut", localProperty: "Currency", valueListProperty: "Code" },
                { kind: "DisplayOnly", valueListProperty: "Name" },
              ]),
            ],
          }),
          prop("Language", "String", {
            maxLength: 2,
            text: { path: "LanguageName", arrangement: "TextFirst" },
            valueLists: [
              valueList("Languages", [
                { kind: "InOut", localProperty: "Language", valueListProperty: "Code" },
                { kind: "Out", localProperty: "LanguageName", valueListProperty: "Name" },
                { kind: "Constant", valueListProperty: "Active", constant: "true" },
                { kind: "Constant", valueListProperty: "Rank", constant: "1" },
              ]),
            ],
          }),
          prop("LanguageName"),
          prop("Quantity", "Decimal", {
            precision: 13,
            scale: 3,
            unit: { kind: "unit", path: "Unit" },
          }),
          prop("Weight", "Double", { unit: { kind: "unit", path: "Unit" } }),
          prop("Unit", "String", { maxLength: 3 }),
          prop("CreatedAt", "DateTime", { computed: true, nullable: false }),
          prop("Status", enumRef("Status")),
          prop("Permissions", enumRef("Permissions")),
          prop("Internal", "String", { hidden: true }),
          prop("Note", "String", {
            maxLength: 255,
            multiLineText: true,
            description: "Free text of the order",
          }),
          prop("Reason", "String", {
            updateOnly: true,
            text: { path: "ReasonText", arrangement: "TextLast" },
            fieldControl: { path: "Reason_fc" },
          }),
          prop("ReasonText", "String", { fieldControl: { static: "ReadOnly" } }),
          prop("Reason_fc", "Byte"),
        ],
        {
          label: "Sales order",
          navs: [
            nav("to_Customer", "Customer", {
              dependent: "local",
              constraints: [["SoldTo", "Customer"]],
            }),
            nav("to_ShipTo", "Customer", {
              dependent: "local",
              constraints: [["ShipTo", "Customer"]],
            }),
            nav("to_Items", "SalesOrderItem", {
              collection: true,
              dependent: "target",
              constraints: [["SalesOrder", "SalesOrder"]],
            }),
            nav("to_Notes", "Note", { collection: true }),
          ],
        },
      ),
      entity(
        "SalesOrderItem",
        ["SalesOrder", "Item"],
        [prop("SalesOrder", "String", { maxLength: 10 }), prop("Item", "String", { maxLength: 6 })],
        {
          navs: [
            nav("to_Order", "SalesOrder", {
              dependent: "local",
              constraints: [["SalesOrder", "SalesOrder"]],
            }),
            nav("to_Lines", "ScheduleLine", {
              collection: true,
              dependent: "target",
              constraints: [
                ["Item", "Item"],
                ["SalesOrder", "SalesOrder"],
              ],
            }),
          ],
        },
      ),
      entity(
        "ScheduleLine",
        ["SalesOrder", "Item", "Line"],
        [
          prop("SalesOrder", "String", { maxLength: 10 }),
          prop("Item", "String", { maxLength: 6 }),
          prop("Line", "String", { maxLength: 4 }),
        ],
        {
          navs: [
            nav("to_Item", "SalesOrderItem", {
              dependent: "local",
              constraints: [
                ["SalesOrder", "SalesOrder"],
                ["Item", "Item"],
              ],
            }),
          ],
        },
      ),
      // A key the service fills in when a create leaves it out (CAP's `cuid`), and a GUID it
      // always computes.
      entity(
        "Note",
        ["Id"],
        [
          prop("Id", "Guid", { computedDefault: true }),
          prop("Text"),
          prop("Revision", "Guid", { computed: true }),
        ],
      ),
      entity(
        "AllTypes",
        ["Id"],
        [
          prop("Id", "Int32"),
          prop("String", "String", { maxLength: 12, nullable: false, defaultValue: "new" }),
          prop("Email", "String", { semantics: "email" }),
          prop("Boolean", "Boolean"),
          prop("Byte", "Byte"),
          prop("SByte", "SByte"),
          prop("Int16", "Int16"),
          prop("Int64", "Int64", { defaultValue: "9007199254740993" }),
          prop("Decimal", "Decimal", { precision: 9, scale: 4 }),
          prop("FloatingDecimal", "Decimal", { precision: 34, scale: "floating" }),
          prop("Double", "Double"),
          prop("Single", "Single"),
          prop("Guid", "Guid"),
          prop("DateOnly", "DateTime", { dateOnly: true }),
          prop("DateTime", "DateTime"),
          prop("DateTimeOffset", "DateTimeOffset"),
          prop("Date", "Date"),
          prop("TimeOfDay", "TimeOfDay"),
          prop("Time", "Time"),
          prop("Duration", "Duration"),
          prop("Binary", "Binary", { maxLength: 16 }),
          prop("Stream", "Stream"),
          prop("Geography", "Geography"),
          prop("Geometry", "Geometry"),
          prop("Untyped", "Untyped"),
          prop("Dates", "Date", { collection: true }),
        ],
      ),
      entity(
        "Document",
        ["Id"],
        [
          prop("Id", "Guid"),
          prop("Title", "String", { maxLength: 40 }),
          prop("Currency", "String", { maxLength: 5 }),
        ],
        { abstract: true },
      ),
      entity(
        "Invoice",
        [],
        [
          prop("Total", "Decimal", {
            precision: 15,
            scale: 2,
            unit: { kind: "currency", path: "Currency" },
          }),
        ],
        {
          baseType: "Document",
          navs: [
            nav("to_Payments", "Payment", {
              collection: true,
              dependent: "target",
              constraints: [["Id", "Invoice"]],
            }),
          ],
        },
      ),
      entity("Payment", ["Id"], [prop("Id", "Int32"), prop("Invoice", "Guid")], {
        navs: [
          nav("to_Invoice", "Invoice", { dependent: "local", constraints: [["Invoice", "Id"]] }),
        ],
      }),
      entity(
        "Person",
        ["Id"],
        [
          prop("Id", "Int32"),
          prop("Name"),
          prop("Customer", "String", { maxLength: 10 }),
          prop("Boss", "Int32"),
        ],
        {
          label: "Person",
          navs: [
            nav("to_Customer", "Customer", {
              dependent: "local",
              constraints: [["Customer", "Customer"]],
            }),
            nav("to_Boss", "Person", { dependent: "local", constraints: [["Boss", "Id"]] }),
            nav("reports", "Person", {
              collection: true,
              dependent: "target",
              constraints: [["Id", "Boss"]],
            }),
          ],
        },
      ),
      entity("type", ["from"], [prop("from"), prop("as"), prop("interface")]),
    ],
    sets: [
      entitySet("Currencies", "Currency"),
      entitySet("Cities", "City"),
      entitySet("Languages", "Language"),
      entitySet("Customers", "Customer", {}, { navigationBindings: { to_People: "People" } }),
      entitySet("SalesOrders", "SalesOrder", {
        nonSortable: ["Amount", "Internal"],
        nonFilterable: ["Internal"],
      }),
      entitySet("SalesOrderItems", "SalesOrderItem", { sortable: false }),
      entitySet("ScheduleLines", "ScheduleLine"),
      entitySet("Notes", "Note"),
      entitySet("AllTypesSet", "AllTypes"),
      entitySet("Invoices", "Invoice", { nonFilterable: ["Id", "Title", "Currency"] }),
      entitySet("Payments", "Payment"),
      entitySet(
        "People",
        "Person",
        {},
        { label: "People", navigationBindings: { to_Boss: "People", reports: "People" } },
      ),
      entitySet(
        "Friends",
        "Person",
        { sortable: false, filterable: false },
        { navigationBindings: { to_Boss: "People", reports: "People" } },
      ),
      entitySet("Types", q("type")),
    ],
  });
}
