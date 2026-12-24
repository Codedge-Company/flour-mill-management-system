import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { forkJoin } from 'rxjs';
import { SaleService } from '../../../core/services/sale.service';
import { CustomerService } from '../../../core/services/customer.service';
import { Sale, SaleFilters, SaleStatus, PaymentStatus } from '../../../core/models/sale';
import { AuthService } from '../../../core/services/auth.service';
import { Customer } from '../../../core/models/customer';
import { PageHeaderComponent } from '../../../shared/components/page-header/page-header.component';
import { LkrCurrencyPipe } from '../../../shared/pipes/lkr-currency.pipe';
import { StatusBadgePipe } from '../../../shared/pipes/status-badge.pipe';
import { ConfirmDialogComponent } from '../../../shared/components/confirm-dialog/confirm-dialog.component';
import { InvoicePdfService } from '../../../core/services/invoice-pdf.service';
import { Router } from '@angular/router';
import { SaleDetailDialogComponent } from '../sale-detail/sale-detail-dialog.component';
import { VehicleNoDialogComponent } from './vehicle-no-dialog/vehicle-no-dialog.component';
import { PaymentApiService } from '../../../core/services/payment-api.service';
import { DotMatrixService } from '../../../core/services/dot-matrix.service';
import { PrintDialogComponent } from './print-dialog/print-dialog.component';

@Component({
  selector: 'app-sale-list',
  standalone: true,
  imports: [
    CommonModule,
    RouterLink,
    FormsModule,
    PageHeaderComponent,
    LkrCurrencyPipe,
    StatusBadgePipe,
    ConfirmDialogComponent,
    SaleDetailDialogComponent,
    VehicleNoDialogComponent,
    PrintDialogComponent
  ],
  templateUrl: './sale-list.component.html',
  styleUrl: './sale-list.component.css'
})
export class SaleListComponent implements OnInit {
  sales = signal<Sale[]>([]);
  customers = signal<Customer[]>([]);
  loading = signal(true);
  error = signal<string | null>(null);
  successMessage = signal<string | null>(null);

  filterCustomerId = signal<string | null>(null);
  filterStatus = signal<SaleStatus | ''>('');
  filterPaymentStatus = signal<PaymentStatus | ''>('');
  filterDateFrom = signal('');
  filterDateTo = signal('');

  currentPage = signal(0);
  totalPages = signal(0);
  totalElements = signal(0);
  pageSize = 20;

  cancelTarget = signal<Sale | null>(null);
  cancelLoading = signal(false);
  deleteTarget = signal<Sale | null>(null);
  deleteLoading = signal(false);
  viewSaleId = signal<string | null>(null);
  downloadingId = signal<string | null>(null);

  markPaidTarget = signal<Sale | null>(null);
  markPaidLoading = signal(false);

  filteredRevenue = signal(0);
  filteredCost = signal(0);
  filteredProfit = signal(0);
  deliveryTarget = signal<Sale | null>(null);
  printTarget = signal<Sale | null>(null);
  private dotMatrix = inject(DotMatrixService);

  constructor(
    private saleService: SaleService,
    private customerService: CustomerService,
    private invoicePdf: InvoicePdfService,
    private authService: AuthService,
    private router: Router,
    private paymentApi:PaymentApiService 
  ) { }

  ngOnInit(): void {
    this.loadCustomers();
    this.load();
  }

  // ── Getters for template ──────────────────────────────────────────────────

  // All roles now see the full sales list like admin - only the Profit
  // figures are restricted, not the row count or which sales are visible.
  get displaySales(): Sale[] {
    return this.sales();
  }

  get showTable(): boolean {
    return true;
  }
  get isAdmin(): boolean {
    return this.authService.currentUser()?.role === 'ADMIN';
  }

  get hasActiveFilters(): boolean {
    return !!(
      this.filterCustomerId() ||
      this.filterStatus() ||
      this.filterPaymentStatus() ||
      this.filterDateFrom() ||
      this.filterDateTo()
    );
  }
   get skeletonCols(): number[] {
    const base = 10; // Sale No, Customer, Date, Method, Pay Status, Credit Progress, Revenue, Cost, Status, Actions
    const count = this.isAdmin ? base + 1 : base; // +1 for Profit
    return Array.from({ length: count }, (_, i) => i + 1);
  }
  get pages(): number[] {
    const total = this.totalPages();
    const cur = this.currentPage();
    const range: number[] = [];
    for (let i = Math.max(0, cur - 2); i <= Math.min(total - 1, cur + 2); i++) range.push(i);
    return range;
  }

  // ── Data loading ──────────────────────────────────────────────────────────

  loadCustomers(): void {
    this.customerService.getAll().subscribe({ next: res => this.customers.set(res.data) });
  }

  load(page = 0): void {
    this.loading.set(true);
    this.error.set(null);

    const filters: SaleFilters = {};
    if (this.filterCustomerId()) filters.customerId = this.filterCustomerId()!;
    if (this.filterStatus()) filters.status = this.filterStatus() as SaleStatus;
    if (this.filterPaymentStatus()) filters.paymentStatus = this.filterPaymentStatus() as PaymentStatus;
    if (this.filterDateFrom()) filters.dateFrom = this.filterDateFrom();
    if (this.filterDateTo()) filters.dateTo = this.filterDateTo();

    this.saleService.getSales(filters, page, this.pageSize).subscribe({
      next: (res) => {
        const paged = res.data;
        this.sales.set(paged.content);
        this.currentPage.set(paged.page || 0);
        this.totalPages.set(paged.totalPages || 0);
        this.totalElements.set(paged.totalElements || 0);
        this.computeSummary(paged.totals);
        this.loading.set(false);
      },
      error: () => {
        this.error.set('Failed to load sales.');
        this.loading.set(false);
      }
    });
  }

  applyFilters(): void { this.load(0); }

  clearFilters(): void {
    this.filterCustomerId.set(null);
    this.filterStatus.set('');
    this.filterPaymentStatus.set('');
    this.filterDateFrom.set('');
    this.filterDateTo.set('');
    this.load(0);
  }

  goToPage(page: number): void {
    if (page < 0 || page >= this.totalPages()) return;
    this.load(page);
  }

  changePageSize(size: number): void {
    this.pageSize = size;
    this.currentPage.set(0);
    this.load(0);
  }

  // ── Cancel ────────────────────────────────────────────────────────────────

  confirmCancel(sale: Sale): void { this.cancelTarget.set(sale); }
  cancelDialog(): void { this.cancelTarget.set(null); }

  onCancelSale(): void {
    const sale = this.cancelTarget();
    if (!sale) return;
    this.cancelLoading.set(true);
    this.saleService.cancelSale(sale.saleId).subscribe({
      next: () => {
        this.cancelLoading.set(false);
        this.cancelTarget.set(null);
        this.showSuccess(`Sale ${sale.saleNo} cancelled.`);
        this.load(this.currentPage());
      },
      error: err => {
        this.cancelLoading.set(false);
        this.cancelTarget.set(null);
        this.error.set(err?.error?.message ?? 'Failed to cancel sale.');
      }
    });
  }

  // ── Delete ────────────────────────────────────────────────────────────────

  confirmDelete(sale: Sale): void { this.deleteTarget.set(sale); }
  deleteDialog(): void { this.deleteTarget.set(null); }

  onDeleteSale(): void {
    const sale = this.deleteTarget();
    if (!sale) return;
    this.deleteLoading.set(true);
    this.saleService.deleteSale(sale.saleId).subscribe({
      next: () => {
        this.deleteLoading.set(false);
        this.deleteTarget.set(null);
        this.showSuccess(`Sale ${sale.saleNo} deleted.`);
        this.load(this.currentPage());
      },
      error: err => {
        this.deleteLoading.set(false);
        this.deleteTarget.set(null);
        this.error.set(err?.error?.message ?? 'Failed to delete sale.');
      }
    });
  }

  // ── Mark as Paid ──────────────────────────────────────────────────────────

  confirmMarkPaid(sale: Sale): void { this.markPaidTarget.set(sale); }
  markPaidDialog(): void { this.markPaidTarget.set(null); }

  onMarkAsPaid(): void {
    const sale = this.markPaidTarget();
    if (!sale) return;
    this.markPaidLoading.set(true);
    this.saleService.markAsPaid(sale.saleId).subscribe({
      next: () => {
        this.markPaidLoading.set(false);
        this.markPaidTarget.set(null);
        this.showSuccess(`Payment for ${sale.saleNo} marked as received.`);
        this.load(this.currentPage());
      },
      error: err => {
        this.markPaidLoading.set(false);
        this.markPaidTarget.set(null);
        this.error.set(err?.error?.message ?? 'Failed to mark payment as paid.');
      }
    });
  }

  // ── View ──────────────────────────────────────────────────────────────────

  openView(sale: Sale): void { this.viewSaleId.set(sale.saleId); }
  closeView(): void { this.viewSaleId.set(null); }

  // ── Invoice ───────────────────────────────────────────────────────────────

downloadInvoice(sale: Sale): void {
  if (this.downloadingId()) return;
  this.downloadingId.set(sale.saleId);
  forkJoin({
    saleDetail: this.saleService.getById(sale.saleId),
    customer: this.customerService.getById(sale.customerId),
    outstanding: this.paymentApi.getCustomerOutstanding(sale.customerId)
  }).subscribe({
    next: ({ saleDetail, customer, outstanding }) => {
      try {
        this.invoicePdf.generate(saleDetail.data, customer.data, outstanding?.data?.outstanding ?? 0);
        this.downloadingId.set(null);
        this.showSuccess(`Invoice ${sale.saleNo} downloaded.`);
      } catch {
        this.downloadingId.set(null);
        this.error.set('Failed to generate invoice PDF.');
      }
    },
    error: () => {
      this.downloadingId.set(null);
      this.error.set('Failed to load invoice data.');
    }
  });
}
  // ── Helpers ───────────────────────────────────────────────────────────────

  private computeSummary(totals?: any): void {
    if (totals) {
      this.filteredRevenue.set(totals.total_revenue ?? 0);
      this.filteredCost.set(totals.total_cost ?? 0);
      this.filteredProfit.set(totals.total_profit ?? 0);
    } else {
      const saved = this.sales().filter(s => s.status === 'SAVED');
      this.filteredRevenue.set(saved.reduce((a, s) => a + s.totalRevenue, 0));
      this.filteredCost.set(saved.reduce((a, s) => a + s.totalCost, 0));
      this.filteredProfit.set(saved.reduce((a, s) => a + s.totalProfit, 0));
    }
  }

  getPaymentPct(sale: Sale): number {
    if (!sale.totalRevenue) return 0;
    return Math.min(100, Math.round(((sale.totalPaid ?? 0) / sale.totalRevenue) * 100));
  }

  private showSuccess(msg: string): void {
    this.successMessage.set(msg);
    setTimeout(() => this.successMessage.set(null), 3500);
  }

  formatDate(dateStr: string): string {
    return new Date(dateStr).toLocaleString('en-LK', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  }

  isPendingCredit(sale: Sale): boolean {
    return sale.paymentMethod === 'CREDIT' && sale.paymentStatus === 'PENDING';
  }
  openPrintDialog(sale: Sale): void { this.printTarget.set(sale); }
  closePrintDialog(): void { this.printTarget.set(null); }

  printReceipt(sale: Sale): void {
    this.saleService.reprintReceipt(sale.saleId).subscribe({
      next: () => this.showSuccess(`Receipt for ${sale.saleNo} sent to printer.`),
      error: () => this.error.set('Failed to print receipt.'),
    });
  }
  printInvoice(sale: Sale): void {
    if (this.dotMatrix.enabled()) {
      this.dotMatrix.printSale(sale.saleId).subscribe({
        next: () => this.showSuccess(`Invoice for ${sale.saleNo} sent to the dot matrix printer.`),
        error: (err) => this.error.set(err?.error?.message ?? 'Failed to print invoice on the dot matrix printer.'),
      });
      return;
    }
    this.saleService.reprintInvoice(sale.saleId).subscribe({
      next: () => this.showSuccess(`Invoice for ${sale.saleNo} sent to printer.`),
      error: () => this.error.set('Failed to print invoice.'),
    });
  }
  printStoreRoom(sale: Sale): void {
  this.saleService.printStoreRoomReceipt(sale.saleId).subscribe({
    next: () => this.showSuccess(`Store room receipt for ${sale.saleNo} sent to printer.`),
    error: () => this.error.set('Failed to print store room receipt.'),
  });
}

printDelivery(sale: Sale): void {
  const vehicleNo = window.prompt('Enter vehicle number for the delivery note:');
  if (!vehicleNo || !vehicleNo.trim()) return;
  this.saleService.printDeliveryNote(sale.saleId, vehicleNo.trim()).subscribe({
    next: () => this.showSuccess(`Delivery note for ${sale.saleNo} sent to printer.`),
    error: () => this.error.set('Failed to print delivery note.'),
  });
}
openDeliveryDialog(sale: Sale): void {
  this.deliveryTarget.set(sale);
}

closeDeliveryDialog(): void {
  this.deliveryTarget.set(null);
}

onDeliveryConfirmed(vehicleNo: string): void {
  const sale = this.deliveryTarget();
  if (!sale) return;
  this.deliveryTarget.set(null);
  this.saleService.printDeliveryNote(sale.saleId, vehicleNo).subscribe({
    next: () => this.showSuccess(`Delivery note for ${sale.saleNo} sent to printer.`),
    error: () => this.error.set('Failed to print delivery note.'),
  });
}
}