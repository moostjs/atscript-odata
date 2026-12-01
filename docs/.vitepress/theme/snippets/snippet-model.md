```atscript
// Generated from $metadata. Do not edit.
@db.table 'SalesOrder'
export interface SalesOrder {
    @meta.label 'Sold-To Party'
    @expect.maxLength 10
    @ui.valueHelp CustomerVH, 'Customer'
    @ui.valueHelp.fill 'SoldToPartyName', 'CustomerName'
    SoldToParty: string

    @db.column.precision 15, 2
    NetAmount?: decimal

    // … one field per property of the entity set
}
```
