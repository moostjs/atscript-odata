---
outline: deep
---

# Browser App in React

The Coffees, Orders and Sales screens of the [browser client app](./browser), written in React over the same service. The page talks OData v4 to the service itself, with no server of your own. This walkthrough shows what is React in the app. The code is shortened; each part links to its file.

[Open the app](https://react.demo.odata.atscript.dev/) · [Source: atscript-odata-demo-react](https://github.com/moostjs/atscript-odata-demo-react)

These parts work as in the Vue app, and its walkthrough explains them: [the types generated from `$metadata`](./browser#from-metadata-to-types), the [proxy](./browser#run-it), the [Sold column](./browser#a-column-the-page-adds) and the [theme](./browser#your-own-look). Orders are draft-enabled on the service and saved like any other record ([Draft-enabled Sets](/guide/drafts)).

## Run the React app {#run-it}

```bash
git clone https://github.com/moostjs/atscript-odata-demo-react
cd atscript-odata-demo-react
pnpm install
pnpm dev
```

It uses the public service. For your own one, see [Run the app on your own service](./browser#on-your-own-service): the steps are the same.

## The first screen waits for `$metadata` {#the-first-screen}

[`src/odata.ts`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/odata.ts) makes the OData client factory, which gives Atscript UI's tables and forms their data, and starts reading the live `$metadata`:

```ts
import "./model/roastery.ui.as"; // the app's annotate blocks, before the types are used

export const odata = createODataClientFactory({
  services: [{ baseUrl: "/odata/v4/roastery", model, types: roastery }],
});
setDefaultClientFactory(odata);

/** `false`: the service does not answer. */
export const connected = odata.connect().then(
  () => true,
  () => false,
);
```

The shell in [`src/app.tsx`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/app.tsx) shows at once. The routed screen reads the promise with React's `use()`, so `Suspense` shows Loading… until the generated types follow the running service:

```tsx
function Shell() {
  return (
    <Suspense fallback={<Loading />}>
      <Screen />
    </Suspense>
  );
}

function Screen() {
  if (use(connected)) return <Outlet />;
  return <p role="alert">The service is not answering. Try again in a minute.</p>;
}
```

See [Live Metadata](/guide/live-metadata).

## A list {#list}

`useTable` makes a table and returns its handle. The table reads columns, filters, value helps and actions from the service's metadata; the screen names the ones to start with. From [`orders-screen.tsx`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/screens/orders-screen.tsx):

```tsx
const columns: (keyof roastery.Order)[] = [
  "ID",
  "status_code",
  "cafe_ID",
  "country_code",
  "orderDate",
  "deliveryDate",
  "total",
];
const filters: (keyof roastery.Order)[] = ["status_code", "country_code", "cafe_ID", "orderDate"];

const table = useTable({
  url: odata.urlOf(roastery.Order), // the entity set of a generated type
  ...useListAddress(),
  defaultColumnNames: columns,
  defaultFilterFields: filters,
  defaultSorters: [{ field: "ID", direction: "desc" }],
  onMainAction: open, // a double click, or Enter
});

const cells = defineCells<typeof roastery.Order>({
  status_code: ({ row }) => <OrderStatus order={row} />,
});
```

`defineCells` replaces single cells, and types `row` by the entity set. To type the rows that callbacks like `onMainAction` get, name the row type, as [`coffees-screen.tsx`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/screens/coffees-screen.tsx) does: `useTable<CoffeeRow>({ … })`. The table component takes it too, for `onRowClick`: `<AsTable<roastery.OrderItem>>` in [`order-screen.tsx`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/screens/order-screen.tsx). [`list-page.tsx`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/components/list-page.tsx) puts the table on the page; what is inside `AsTableRoot` finds it without props:

```tsx
<AsTableRoot table={table} types={cellTypes}>
  <TableToolbar title={title} item={item} onNew={onNew} />
  <AsWindowTable cells={cells} select="multi" onRowClick={onOpen} />
</AsTableRoot>
```

`AsWindowTable` loads more rows as you scroll. `useListAddress` keeps search, filters and sorters in the address, so a filtered list is a link. It connects Atscript UI's `useTableUrlQuery` to React Router:

```ts
export function useListAddress() {
  const { search } = useLocation();
  const navigate = useNavigate();
  return useTableUrlQuery({
    search,
    replace: (next) => navigate({ search: next }, { replace: true }),
  });
}
```

See Atscript UI's [tables](https://ui.atscript.dev/tables/) and [URL state](https://ui.atscript.dev/tables/url-state).

## A form that creates {#create}

A form is made from the generated type: its fields, labels, lengths, value helps and defaults. `useNewForm` in [`src/lib/forms.ts`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/lib/forms.ts) makes it once and keeps it in state:

```tsx
const [{ def, formData }] = useState(() => createAsFormDef(type));
const { busy, errors, send } = useSend();
const form = useAsForm({
  def,
  formData,
  errors,
  loading: busy,
  trackChanges: true, // for the question about unsaved edits
  onSubmit: (value) => send(() => submit(value)),
});
```

The form starts at the service's defaults: a new coffee has roast 3 and is on sale. A required number without a default, such as the price, starts empty, and the form asks for it.

`onSubmit` runs when the form's own checks pass. `useSend`, in the same file, sends the request and puts a refusal of the service on the fields it names ([Messages by field](/guide/errors#messages-by-field)). For a coffee, `submit` calls `odata.client(roastery.Coffee).insert(coffee)`.

## A form that edits, and a version conflict {#edit}

`EditRecordForm` in [`record-form.tsx`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/components/record-form.tsx) starts from the record as read, and sends only what the user has changed. `type`, `record`, `save` and `reload` are its props:

```tsx
const [data] = useState(record);
const { def, formData } = useAsFormDef(type, { data, mode: "edit" });
const { busy, errors, send } = useSend();
const form = useAsForm({
  def,
  formData,
  errors,
  loading: busy,
  trackChanges: true,
  onSubmit: () => send(submit),
});

// A version read later goes under the user's edits
useLayoutEffect(() => void form.rebaseOnto(record), [form, record]);

async function submit() {
  try {
    await save(form.getPatch<PatchOf<T>>());
  } catch (error) {
    if (!(error instanceof VersionMismatchError)) throw error;
    await reload();
    setNotice("Changed by someone else since you opened it. …");
    return;
  }
  form.rebase(); // what was saved is the new start
  await reload(); // its new version, for the next save
}
```

`PatchOf<T>`, from `@atscript/db-client`, is the type of a patch to a record of type `T`. The patch carries the record's version token, its ETag. If someone else has saved the record since, the service refuses the update, and the client throws `VersionMismatchError`. The form then reads the record again, keeps the user's edits on top, and asks to save again. Try it with [coffee 17](https://react.demo.odata.atscript.dev/coffees/17) in two tabs. See [Version tokens](/guide/version-tokens) and Atscript UI's [change tracking](https://ui.atscript.dev/forms/change-tracking).

## A form field of your own {#own-field}

The Cup score field shows the grade beside the number. One line in the app's [`annotate` blocks](/guide/atscript-primer#how-atscript-odata-uses-it), its additions to the generated types, names the component ([`@ui.form.component`](/guide/annotations#ui-form-component)):

```atscript
export annotate Coffee {
    @ui.form.component 'cup-score'
    score
}
```

[`cup-score.tsx`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/components/fields/cup-score.tsx) is an input of the app's own in Atscript UI's field shell. Here without its ARIA attributes:

```tsx
export function CupScore(props: AsComponentProps<string | null>) {
  const { value, inputId, disabled, readonly } = props;
  const { inputProps } = useAsDecimalInput(props);
  const grade = value ? GRADES.find(({ from }) => Number(value) >= from) : undefined;
  return (
    <AsFieldShell {...props}>
      <div className="cup-score">
        <input
          {...inputProps}
          id={inputId}
          type="text"
          inputMode="decimal"
          disabled={disabled}
          readOnly={readonly}
        />
        {grade && <span className="grade">{grade.name}</span>}
      </div>
    </AsFieldShell>
  );
}
```

`AsFieldShell` gives it the label, error and change marker of every other field. `useAsDecimalInput` gives the input its text and handlers, and keeps the value a string, as the generated types have a decimal, so no digit is lost.

`fieldComponents` in `src/lib/forms.ts` maps the names to the components, and every record form gets it: `<AsForm components={fieldComponents}>`. The roast scale and the quantity stepper are built the same way. See [custom components](https://ui.atscript.dev/forms/custom-components).

## An action by its typed handle {#action}

The tables offer the service's bound actions without code. On an order's page they are buttons of the app, in [`order-actions.tsx`](https://github.com/moostjs/atscript-odata-demo-react/blob/main/src/components/order-actions.tsx):

```tsx
async function run(label: string, action: typeof ops.Orders.confirm | typeof ops.Orders.ship) {
  const { message } = await odata.call(action, { row: order });
  toast("good", label, message);
}

return order.canShip && <button onClick={() => run("Ship", ops.Orders.ship)}>Ship</button>;
```

`ops` is generated with the types. The handle `ops.Orders.ship` fixes what the call takes and answers, so a wrong parameter is a compile error. `canShip` is a field of the order, which the service names in its metadata as the condition of the action. See [Calling an operation](/guide/operations-browser#calling-an-operation) and [Availability](/guide/operations-browser#availability).

## What it leaves out {#left-out}

The app has no Overview, no Cafés and no CSV export. The [Vue app](./browser) shows them, with [grouped reads and calls that go out as one `$batch`](./browser#calls-made-together-go-out-together).
