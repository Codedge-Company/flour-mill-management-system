// src/app/core/models/sale.ts

export type PaymentMethod = 'CASH' | 'CARD' | 'BANK' | 'CREDIT';
export type SaleStatus    = 'SAVED' | 'CANCELLED';
export type PaymentStatus = 'PENDING' | 'PAID';

export interface SaleItem {
  saleItemId?:    string;
  packTypeId:     string;
  packName:       string;
  qty:            number;
  unitPriceSold:  number;
  unitCostAtSale: number;
  lineRevenue:    number;
  lineCost:       number;
  weightKg:       number | null;
  lineProfit:     number;
}

export interface StockWarning {
  name:        string;
  requested:   number;
  stockBefore: number;
  stockAfter:  number;
}

export interface Sale {
  saleId:            string;
  saleNo:            string;
  customerId:        string;
  customerName:      string;
  customerCode:      string;
  createdByUserName: string;
  saleDatetime:      string;
  paymentMethod:     PaymentMethod;
  paymentStatus:     PaymentStatus;
  status:            SaleStatus;
  totalRevenue:      number;
  totalCost:         number;
  totalProfit:       number;
  totalPaid:         number | null;   // sum of all Payment records for this sale
  soldBelowStock?:   boolean;         // true when stock went below zero on this sale
  stockWarnings?:    StockWarning[];
  items:             SaleItem[];
}

export interface CreateSaleRequest {
  customerId:    string;
  paymentMethod: PaymentMethod;
  saleDate?:     string;
  items:         CreateSaleItemRequest[];
  useDefaultPrice?: boolean;  
  advanceAmount?:  number;    // part of the customer's advance to use on this (CREDIT) sale
}

export interface CreateSaleItemRequest {
  packTypeId:    string;
  qty:           number;
  unitPriceSold: number;
  savePrice?:    boolean;   // ticked in the "Save customer price" dialog
}

/** Result of saving customer prices together with a sale */
export interface PriceUpdateEntry {
  packTypeId: string;
  packName:   string;
  weightKg:   number | null;
  unitPrice:  number;
  source:     'manual' | 'auto';
  changed:    boolean;
}
export interface PriceUpdateResult {
  saved:  PriceUpdateEntry[];
  errors: string[];
}

export interface SaleItemRow {
  id?:            number;
  packTypeId:     string | null;
  packName:       string;
  qty:            number;
  unitPriceSold:  number;
  unitCostAtSale: number;
  availableStock: number;
  lineRevenue:    number;
  lineCost:       number;
  lineProfit:     number;
  /** price that was shown for this line (customer or default price); used to see if the cashier changed it */
  shownPrice?:    number;
}

export interface SaleFilters {
  customerId?:    string;
  status?:        SaleStatus;
  paymentMethod?: PaymentMethod;
  paymentStatus?: PaymentStatus;
  dateFrom?:      string;
  dateTo?:        string;
}
