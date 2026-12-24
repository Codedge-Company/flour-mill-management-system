import { SaleItemRow } from '../../../core/models/sale';

/** One line whose price the cashier changed */
export interface PriceEditLine {
  rowId: number;
  packName: string;
  weightKg: number | null;
  oldPrice: number;      // 0 = there was no price before
  newPrice: number;
  checked: boolean;
}

/** Lines whose price is different from the price that was shown. Lines without a shown price are ignored. */
export function collectPriceEdits(rows: SaleItemRow[], weightOf: (packTypeId: string) => number | null): PriceEditLine[] {
  const out: PriceEditLine[] = [];
  rows.forEach((r, i) => {
    if (!r.packTypeId || r.qty < 1 || !(r.unitPriceSold > 0) || r.shownPrice === undefined) return;
    if (Math.abs(r.unitPriceSold - r.shownPrice) < 0.005) return;
    out.push({
      rowId: r.id ?? i,
      packName: r.packName,
      weightKg: weightOf(r.packTypeId),
      oldPrice: r.shownPrice,
      newPrice: r.unitPriceSold,
      checked: true,
    });
  });
  return out;
}
