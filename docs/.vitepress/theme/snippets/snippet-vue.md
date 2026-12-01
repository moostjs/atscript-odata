```vue
<script setup lang="ts">
import { SalesOrder } from "../odata/sales.as";
// … Atscript UI imports, save()

const { def, formData } = createAsFormDef(SalesOrder);
const fields = createDefaultTypes();
</script>

<template>
  <AsTableRoot url="/odata/sales/SalesOrder"> <AsFilters /> <AsTable /> </AsTableRoot>
  <AsForm :def="def" :form-data="formData" :types="fields" @submit="save" />
</template>
```
