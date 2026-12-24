// src/app/features/sales/new-sale/new-sale.component.ts (updated with nextRowId, id in addRow, trackByFn removed, getCustomer, selectedCustomer)
import { Component, OnInit, signal, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormBuilder, FormGroup, Validators } from '@angular/forms';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { SaleService } from '../../../core/services/sale.service';
import { CustomerService } from '../../../core/services/customer.service';
import { InventoryService } from '../../../core/services/inventory.service';
import { ConfigService } from '../../../core/services/config.service';
import { Customer } from '../../../core/models/customer';
import { InventoryItem } from '../../../core/models/inventory';
import { SaleItemRow, PaymentMethod, StockWarning, PriceUpdateResult } from '../../../core/models/sale';
import { PermissionService } from '../../../core/services/permission.service';
import { PriceSaveDialogComponent } from '../price-save-dialog/price-save-dialog.component';
import { PriceEditLine, collectPriceEdits } from '../price-save-dialog/price-edits';
import { PageHeaderComponent, Breadcrumb } from '../../../shared/components/page-header/page-header.component';
import { LkrCurrencyPipe } from '../../../shared/pipes/lkr-currency.pipe';

@Component({
  selector: 'app-new-sale',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    FormsModule,
    PriceSaveDialogComponent,
    PageHeaderComponent,
    LkrCurrencyPipe
  ],
  templateUrl: './new-sale.component.html',
  styleUrl: './new-sale.component.css'
})
export class NewSaleComponent implements OnInit {
  customers = signal<Customer[]>([]);
  packTypes = signal<InventoryItem[]>([]);
  rows = signal<SaleItemRow[]>([]);
  loading = signal(false);
  dataLoading = signal(true);
  error = signal<string | null>(null);
  stockErrors = signal<Record<number, string>>({});

  // ── Selling below stock (admin setting) ──
  allowNegativeStock = signal(false);
  stockNotes         = signal<Record<number, string>>({});   // amber notes, not errors
  savedWarnings      = signal<StockWarning[] | null>(null);  // shown after a sale that took stock below zero

  headerForm: FormGroup;

  // ── Save customer prices from the POS ──
  private permissions = inject(PermissionService);
  priceDialog  = signal<PriceEditLine[] | null>(null);   // edited lines, while the question is open
  priceMessage = signal<PriceUpdateResult | null>(null); // shown after the sale is saved
  saved        = signal(false);                          // sale saved, stay on the page to show messages

  private nextRowId = 0; // Added for unique row ids

  readonly paymentMethods: { value: PaymentMethod; label: string; hint?: string }[] = [
    { value: 'CASH', label: 'Cash' },
    { value: 'CARD', label: 'Card' },
    { value: 'BANK', label: 'Bank Transfer' },
    { value: 'CREDIT', label: 'Credit', hint: 'Payment pending' },
  ];

  readonly breadcrumbs: Breadcrumb[] = [
    { label: 'Sales', route: '/sales' },
    { label: 'New Sale' }
  ];

  // Expose global Object for template use
  protected readonly Object = Object;

  // Computed totals
  totalRevenue = computed(() =>
    this.rows().reduce((s, r) => s + r.lineRevenue, 0));
  totalCost = computed(() =>
    this.rows().reduce((s, r) => s + r.lineCost, 0));
  totalProfit = computed(() =>
    this.rows().reduce((s, r) => s + r.lineProfit, 0));

  hasValidRows = computed(() =>
    this.rows().some(r => r.packTypeId !== null && r.qty >= 1 && r.unitPriceSold >= 0.01)
  );


  canSave = computed(() => {
    const formValid = this.headerForm.valid;
    const rowsValid = this.hasValidRows();
    const noLoading = !this.loading();
    const noErrors = Object.keys(this.stockErrors()).length === 0;
    const notSaved = !this.saved();

    const result = formValid && rowsValid && noLoading && noErrors && notSaved;

    console.log('canSave check:', {
      formValid,
      rowsValid,
      noLoading,
      noErrors,
      result
    });

    return result;
  });

  selectedCustomer = computed(() =>
    this.getCustomer(this.headerForm.get('customerId')?.value)
  );
  // ── Customer advance (money the customer paid ahead) ──
  advanceBalance = signal(0);
  useAdvance     = signal(false);
  advanceInput   = signal<number | null>(null);   // null = use as much as possible

  private round2 = (n: number) => Math.round(n * 100) / 100;
  maxAdvance = computed(() => this.round2(Math.min(this.advanceBalance(), this.totalRevenue())));
  effectiveAdvance = computed(() => {
    if (!this.useAdvance()) return 0;
    const max = this.maxAdvance();
    const v = this.advanceInput();
    return this.round2(v === null ? max : Math.max(0, Math.min(v, max)));
  });
  creditRemaining = computed(() => this.round2(Math.max(0, this.totalRevenue() - this.effectiveAdvance())));
  advanceLeft     = computed(() => this.round2(Math.max(0, this.advanceBalance() - this.effectiveAdvance())));

  customerSearchText = signal<string>('');
  customerDropdownOpen = signal<boolean>(false);
  filteredCustomers = computed(() => {
    const search = this.customerSearchText().toLowerCase().trim();
    if (!search) return this.customers();
    return this.customers().filter(c =>
      c.name.toLowerCase().includes(search) ||
      c.customerCode.toLowerCase().includes(search)
    );
  });

  constructor(
    private fb: FormBuilder,
    private saleService: SaleService,
    private customerService: CustomerService,
    private inventoryService: InventoryService,
    private configService: ConfigService,
    private router: Router
  ) {
    this.headerForm = this.fb.group({
      customerId: [null, Validators.required],
      paymentMethod: ['CASH', Validators.required],
      saleDate: [this.todayDateString(), Validators.required]
    });
  }

  ngOnInit(): void {
    this.loadData();
    this.addRow();
  }
  protected todayDateString(): string {
    return new Date().toISOString().split('T')[0];
  }
  private loadData(): void {
    this.dataLoading.set(true);
    let done = 0;
    const check = () => { if (++done === 3) this.dataLoading.set(false); };

    this.configService.getPosSettings().subscribe(s => {
      this.allowNegativeStock.set(s.allowNegativeStock);
      this.rows().forEach((_, i) => this.validateStock(i));
      check();
    });

    this.customerService.getAll().subscribe({
      next: res => { this.customers.set(res.data); check(); },
      error: () => check()
    });

    this.inventoryService.getAll().subscribe({
      next: res => {
        this.packTypes.set(res.data.map(p => ({ ...p, isLowStock: p.stockQty <= 10 })));
        check();
      },
      error: () => check()
    });
  }

  // ── Row management ──────────────────────────────────────────────

  addRow(): void {
    this.rows.update(rows => [
      ...rows,
      {
        id: this.nextRowId++, // Added
        packTypeId: null, packName: '',
        qty: 1, unitPriceSold: 0,
        unitCostAtSale: 0, availableStock: 0,
        lineRevenue: 0, lineCost: 0, lineProfit: 0
      }
    ]);
  }

  removeRow(index: number): void {
    this.rows.update(rows => rows.filter((_, i) => i !== index));
    this.clearStockError(index);
    this.recomputeAll();
  }

  onPackChange(index: number, packTypeId: string | null): void {
    if (!packTypeId) return;
    const pack = this.packTypes().find(p => p.packTypeId === packTypeId);
    if (!pack) return;

    const customerId = this.headerForm.value.customerId;

    // Load effective price for customer + pack
    if (customerId) {
      this.customerService.getEffectivePrice(customerId, packTypeId).subscribe({
        next: res => {
          this.updateRow(index, {
            packTypeId: packTypeId,
            packName: pack.packName,
            unitPriceSold: res.unitSellPrice,
            shownPrice: res.unitSellPrice,
            unitCostAtSale: pack.currentCost,
            availableStock: pack.stockQty
          });
          this.recomputeRow(index);
          this.validateStock(index);
          console.log('Effective price loaded:', res); // Debug
        }
      });
    } else {
      this.updateRow(index, {
        packTypeId: packTypeId,
        packName: pack.packName,
        unitPriceSold: 0,
        unitCostAtSale: pack.currentCost,
        availableStock: pack.stockQty
      });
      this.recomputeRow(index);
    }
    console.log('form', this.headerForm.value); // Debug
  }

  // ── Advance helpers ─────────────────────────────────────────────
  selectPayment(method: PaymentMethod): void {
    this.headerForm.patchValue({ paymentMethod: method });
    if (method !== 'CREDIT') this.useAdvance.set(false);   // advance only goes on credit sales
  }

  onToggleAdvance(on: boolean): void {
    this.useAdvance.set(on);
    this.advanceInput.set(null);
    if (on) this.headerForm.patchValue({ paymentMethod: 'CREDIT' });
  }

  onAdvanceInput(value: number | string | null): void {
    this.advanceInput.set(value === null || value === '' ? null : +value);
  }

  private loadAdvance(customerId: string | null): void {
    this.advanceBalance.set(0);
    this.useAdvance.set(false);
    this.advanceInput.set(null);
    if (!customerId) return;
    this.customerService.getAdvance(customerId).subscribe(info => {
      if (this.headerForm.value.customerId === customerId) this.advanceBalance.set(info.balance);
    });
  }

  onCustomerChange(customerId: string | null): void {
    this.loadAdvance(customerId);
    if (!customerId) return;
    // Reload prices for all already-selected packs
    this.rows().forEach((row, index) => {
      if (row.packTypeId) {
        this.onPackChange(index, row.packTypeId);
      }
    });
  }

  onQtyChange(index: number, qty: number): void {
    this.updateRow(index, { qty: Math.max(1, +qty || 1) });
    this.recomputeRow(index);
    this.validateStock(index);
  }

  onPriceChange(index: number, price: number): void {
    this.updateRow(index, { unitPriceSold: +price || 0 });
    this.recomputeRow(index);
  }

  private updateRow(index: number, partial: Partial<SaleItemRow>): void {
    this.rows.update(rows =>
      rows.map((r, i) => i === index ? { ...r, ...partial } : r)
    );
  }

  private recomputeRow(index: number): void {
    const row = this.rows()[index];
    const lineRevenue = row.qty * row.unitPriceSold;
    const lineCost = row.qty * row.unitCostAtSale;
    const lineProfit = lineRevenue - lineCost;
    this.updateRow(index, { lineRevenue, lineCost, lineProfit });
  }

  private recomputeAll(): void {
    this.rows().forEach((_, i) => this.recomputeRow(i));
  }

  private validateStock(index: number): void {
    const row = this.rows()[index];
    if (!row.packTypeId) return;

    const errors = { ...this.stockErrors() };
    const notes = { ...this.stockNotes() };
    delete errors[index];
    delete notes[index];
    if (row.qty > row.availableStock) {
      if (this.allowNegativeStock()) {
        // allowed: only warn that the stock will go below zero
        notes[index] = `Stock will go to ${row.availableStock - row.qty}`;
      } else {
        errors[index] = `Only ${row.availableStock} packs available`;
      }
    }
    this.stockErrors.set(errors);
    this.stockNotes.set(notes);
  }

  private clearStockError(index: number): void {
    const errors = { ...this.stockErrors() };
    const notes = { ...this.stockNotes() };
    delete errors[index];
    delete notes[index];
    this.stockErrors.set(errors);
    this.stockNotes.set(notes);
  }

  getAvailablePacks(currentIndex: number): InventoryItem[] {
    const usedIds = this.rows()
      .filter((_, i) => i !== currentIndex)
      .map(r => r.packTypeId)
      .filter(Boolean) as string[];
    return this.packTypes().filter(p => !usedIds.includes(p.packTypeId));
  }

  // ── Submit ───────────────────────────────────────────────────────

  /** Ask "Save this as the customer's price?" first when the cashier changed prices */
  onSave(): void {
    if (!this.canSave()) return;
    const c = this.selectedCustomer();
    const canOffer = !!c && !c.isWalkIn && this.permissions.canAccess('save-customer-prices');
    const edits = canOffer
      ? collectPriceEdits(this.rows(), id => this.packTypes().find(p => p.packTypeId === id)?.weightKg ?? null)
      : [];
    if (edits.length) { this.priceDialog.set(edits); return; }
    this.doSave(new Set());
  }

  onPriceSaveConfirmed(rowIds: number[]): void { this.priceDialog.set(null); this.doSave(new Set(rowIds)); }
  onPriceSaveOnlyBill(): void { this.priceDialog.set(null); this.doSave(new Set()); }
  onPriceSaveCancelled(): void { this.priceDialog.set(null); }

  private doSave(priceRowIds: Set<number>): void {
    this.error.set(null);
    this.loading.set(true);

    const validRows = this.rows().filter(
      r => r.packTypeId !== null && r.qty > 0 && r.unitPriceSold > 0
    );

    this.saleService.createSale({
      customerId: this.headerForm.value.customerId,
      paymentMethod: this.headerForm.value.paymentMethod,
      saleDate: this.headerForm.value.saleDate,
      advanceAmount: this.effectiveAdvance() > 0 ? this.effectiveAdvance() : undefined,
      items: validRows.map(r => ({
        packTypeId: r.packTypeId!,
        qty: r.qty,
        unitPriceSold: r.unitPriceSold,
        savePrice: priceRowIds.has(r.id ?? -1)
      }))
    }).subscribe({
      next: res => {
        this.loading.set(false);
        this.saved.set(true);
        const warnings = res.data?.stockWarnings ?? [];
        const stay = res.data?.soldBelowStock && warnings.length > 0;
        if (stay) this.savedWarnings.set(warnings);   // tell the user which stock went below zero
        const pu = res.priceUpdate;
        const showPrices = !!pu && (pu.saved.length > 0 || pu.errors.length > 0);
        if (showPrices) this.priceMessage.set(pu!);   // the customer's new prices
        if (stay || showPrices) return;
        this.router.navigate(['/sales']);
      },
      error: err => {
        this.loading.set(false);
        this.error.set(err?.error?.message ?? 'Failed to save sale. Please check stock and try again.');
      }
    });
  }
  goToSales(): void {
    this.router.navigate(['/sales']);
  }

  onCancel(): void {
    this.router.navigate(['/sales']);
  }

  getCustomer(customerId: string | null): Customer | null {
    return customerId ? this.customers().find(c => c.customerId === customerId) ?? null : null;
  }
  onCustomerSearch(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.customerSearchText.set(value);
    this.customerDropdownOpen.set(true);
    // Clear selection if user edits the text
    if (this.headerForm.value.customerId) {
      this.headerForm.patchValue({ customerId: null });
      this.loadAdvance(null);
    }
  }

  selectCustomer(customer: Customer): void {
    this.headerForm.patchValue({ customerId: customer.customerId });
    this.customerSearchText.set(`${customer.name} (${customer.customerCode})`);
    this.customerDropdownOpen.set(false);
    this.headerForm.get('customerId')?.markAsTouched();
    this.onCustomerChange(customer.customerId);
  }
}
