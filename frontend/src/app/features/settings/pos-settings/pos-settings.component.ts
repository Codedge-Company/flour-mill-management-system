import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ConfigService, PosSettings } from '../../../core/services/config.service';
import { AuthService } from '../../../core/services/auth.service';

@Component({
  selector: 'app-pos-settings',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './pos-settings.component.html',
  styleUrl: './pos-settings.component.css'
})
export class PosSettingsComponent implements OnInit {
  private config = inject(ConfigService);
  readonly isAdmin = inject(AuthService).isAdmin;

  allowNegativeStock = signal(false);
  autoPrintReceipts = signal(false);
  loading = signal(true);
  saving = signal(false);
  message = signal<{ type: 'success' | 'error'; text: string } | null>(null);

  ngOnInit(): void {
    this.config.getPosSettings().subscribe(s => {
      this.apply(s);
      this.loading.set(false);
    });
  }

  private apply(s: PosSettings): void {
    this.allowNegativeStock.set(s.allowNegativeStock);
    this.autoPrintReceipts.set(s.autoPrintReceipts);
  }

  toggleNegativeStock(): void {
    this.save({ allowNegativeStock: !this.allowNegativeStock() }, s =>
      s.allowNegativeStock ? 'Selling below stock is now allowed.' : 'Sales are blocked when stock is not enough.');
  }

  toggleAutoPrint(): void {
    this.save({ autoPrintReceipts: !this.autoPrintReceipts() }, s =>
      s.autoPrintReceipts ? 'Receipts will print automatically when a sale is saved.'
                          : 'Receipts will not print automatically. Use the Print button in the sales list.');
  }

  private save(change: Partial<PosSettings>, okText: (s: PosSettings) => string): void {
    if (!this.isAdmin() || this.saving()) return;
    this.saving.set(true);
    this.message.set(null);
    this.config.updatePosSettings(change).subscribe({
      next: s => {
        this.apply(s);
        this.saving.set(false);
        this.message.set({ type: 'success', text: okText(s) });
      },
      error: err => {
        this.saving.set(false);
        this.message.set({ type: 'error', text: err?.error?.message ?? 'Could not save the setting.' });
      }
    });
  }
}
