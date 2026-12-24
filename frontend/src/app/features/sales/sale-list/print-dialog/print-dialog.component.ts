import { Component, EventEmitter, Input, Output, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Observable } from 'rxjs';
import { SaleService } from '../../../../core/services/sale.service';
import { DotMatrixService } from '../../../../core/services/dot-matrix.service';

type PrintKey = 'receipt' | 'storeroom' | 'delivery' | 'invoice';
type PrintState = 'idle' | 'busy' | 'done' | 'error';

/**
 * One window for every print job of a sale:
 * sales receipt, store room receipt and delivery note go to the receipt (thermal) printer,
 * the invoice goes to the dot matrix printer when it is switched on for this PC.
 */
@Component({
  selector: 'app-print-dialog',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './print-dialog.component.html',
  styleUrl: './print-dialog.component.css'
})
export class PrintDialogComponent {
  @Input({ required: true }) saleId!: string;
  @Input() saleNo = '';
  @Output() closed = new EventEmitter<void>();

  private saleService = inject(SaleService);
  private dotMatrix = inject(DotMatrixService);

  vehicleNo = signal('');
  vehicleTouched = signal(false);
  state = signal<Record<PrintKey, PrintState>>({ receipt: 'idle', storeroom: 'idle', delivery: 'idle', invoice: 'idle' });
  messages = signal<Partial<Record<PrintKey, string>>>({});

  get dotMatrixOn(): boolean { return this.dotMatrix.enabled(); }
  get vehicleMissing(): boolean { return this.vehicleTouched() && !this.vehicleNo().trim(); }

  private set(key: PrintKey, s: PrintState, msg?: string): void {
    this.state.update(v => ({ ...v, [key]: s }));
    this.messages.update(v => ({ ...v, [key]: msg }));
  }

  private run(key: PrintKey, call: Observable<any>, failText: string): void {
    if (this.state()[key] === 'busy') return;
    this.set(key, 'busy');
    call.subscribe({
      next: () => this.set(key, 'done', 'Sent to printer'),
      error: (err) => this.set(key, 'error', err?.error?.message ?? failText),
    });
  }

  printReceipt(): void   { this.run('receipt', this.saleService.reprintReceipt(this.saleId), 'Could not print the sales receipt'); }
  printStoreRoom(): void { this.run('storeroom', this.saleService.printStoreRoomReceipt(this.saleId), 'Could not print the store room receipt'); }

  printDelivery(): void {
    this.vehicleTouched.set(true);
    const v = this.vehicleNo().trim();
    if (!v) return;
    this.run('delivery', this.saleService.printDeliveryNote(this.saleId, v), 'Could not print the delivery note');
  }

  printInvoice(): void {
    const call = this.dotMatrixOn ? this.dotMatrix.printSale(this.saleId) : this.saleService.reprintInvoice(this.saleId);
    this.run('invoice', call, this.dotMatrixOn ? 'Could not print on the dot matrix printer' : 'Could not print the invoice');
  }
}
