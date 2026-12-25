---
outline: deep
---

# What the Service Maintains

Some fields are the service's to fill: a number it assigns, a total it computes, a creation date. The generated types mark them, forms show them read-only, and a write leaves them out for you. So you can send a row back as you read it.

| In the `$metadata`                                                                                    | In the generated type                                                                                                | A create        | An update |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------- | --------- |
| Computed: `Core.Computed`, v2 `StoreGeneratedPattern`, `sap:creatable` and `sap:updatable` both false | [`@meta.readonly`](./annotations#meta-readonly), a scalar also [`@db.default.store`](./annotations#db-default-store) | not sent        | not sent  |
| Set on create only: `Core.Immutable`, a v2 `sap:updatable="false"` alone                              | [`@db.writable.create`](./annotations#db-writable-create)                                                            | sent            | not sent  |
| Never set on create: a v2 `sap:creatable="false"` alone                                               | [`@db.writable.update`](./annotations#db-writable-update); when it is never null, also `@db.default.store`           | not sent        | sent      |
| A key the service assigns: a v2 `sap:creatable="false"` alone                                         | as a computed field                                                                                                  | not sent        | not sent  |
| A GUID the service can fill in: `Core.ComputedDefaultValue`, SAP CAP's `cuid` keys                    | [`@db.default.uuid`](./annotations#db-default-uuid)                                                                  | sent when given | sent      |
| A number an SAP® service declares `Nullable="false"`                                                  | `@db.default.store`                                                                                                  | sent when given | sent      |

- **A create does not ask** for a field it does not send, nor for the last two. The key that the service assigned comes back in `insertedId`.
- **A GUID left out** is made by a Moost server; the browser client leaves it to the service. A number left out is stored as 0 by the service.
- **An update refuses an empty value** for a field that is never null, and for such a number, as SAP does.
- **The last row** is for SAP Gateway and RAP, and not for a key, a foreign key, a `Mandatory` property or one the entity set requires on create.
- **`null` for a field never set on create** counts as not set in a create.
- **A replace** (`PUT`) resets what it leaves out: a number to 0, an update-only field to its default. A create-only field keeps its value, and a replace doesn't need it.
- **An update made only of such fields** sends nothing and reports `modifiedCount: 0`. On a Moost server, one that also carries the row's version token is refused, `400` `NOT_SUPPORTED`; an Atscript UI edit form never sends one.

## Refuse instead of drop {#unwritable}

On a Moost server, Atscript DB drops a field that a write may not set, and writes the rest. To refuse such a write, create the space with `unwritable: "reject"`:

```ts
const space = createODataSpace({ baseUrl, model, types: sales, init, unwritable: "reject" }); // default: "strip"
```

The answer is then `400` `FIELD_NOT_WRITABLE`, one entry per property, with `params: { field, write }` (see Atscript DB's [write lifecycle](https://db.atscript.dev/api/write-lifecycle#unwritable)). A row that was read is then written back without its create-only fields.

The browser client refuses nothing: it leaves the field out without notice. The engine's own [`ODataWriteResult`](/api/odata#odatawriteresult) names it in `dropped`.

## The type of an inherited entity {#odata-type}

On OData v4, an entity whose type has a base type, or is one, is sent with its type as `@odata.type` (`"#Namespace.Type"`, the entity set's type), related rows of a deep insert included: some services refuse it without ("Type information must be specified for types that take part in inheritance"). A service takes the base type for a row of a derived type too.
