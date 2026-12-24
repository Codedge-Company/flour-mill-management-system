import { Component, EventEmitter, Input, OnInit, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { LkrCurrencyPipe } from '../../../shared/pipes/lkr-currency.pipe';
import { PriceEditLine } from './price-edits';

/** "Save this as <customer>'s price?" - shown when the cashier changed prices on a bill */
@Component({
  selector: 'app-price-save-dialog',
  standalone: true,
  imports: [CommonModule, LkrCurrencyPipe],
  templateUrl: './price-save-dialog.component.html',
  styleUrl: './price-save-dialog.component.css'
})
export class PriceSaveDialogComponent implements OnInit {
  @Input() customerName = '';
  @Input() lines: PriceEditLine[] = [];
  /** ids (rowId) of the ticked lines */
  @Output() saveBillAndPrices = new EventEmitter<number[]>();
  @Output() onlyThisBill = new EventEmitter<void>();
  @Output() cancelled = new EventEmitter<void>();

  items: PriceEditLine[] = [];

  ngOnInit(): void { this.items = this.lines.map(l => ({ ...l })); }

  get count(): number { return this.items.filter(i => i.checked).length; }

  toggle(item: PriceEditLine): void { item.checked = !item.checked; }

  confirm(): void {
    this.saveBillAndPrices.emit(this.items.filter(i => i.checked).map(i => i.rowId));
  }
}
