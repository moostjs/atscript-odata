// A view of the type tests: every field of the service's Coffee, plus Sold, which the service
// doesn't have: the host serving the view fills it after each read. Writes go to Coffees.
import { Coffee } from './roastery'

@db.view 'CoffeeRows'
@db.view.for Coffee
@db.view.writable
@db.space 'roastery'
export interface CoffeeRow extends Coffee {
    @meta.label 'Sold'
    @db.compute.host 'ID'
    soldKg?: number.int
}
