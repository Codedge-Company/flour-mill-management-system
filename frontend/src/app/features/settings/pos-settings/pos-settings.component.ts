import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ConfigService } from '../../../core/services/config.service';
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
  loading = signal(true);
  saving = signal(false);
  message = signal<{ type: 'success' | 'error'; text: string } | null>(null);

  ngOnInit(): void {
    this.config.getPosSettings().subscribe(s => {
      this.allowNegativeStock.set(s.allowNegativeStock);
      this.loading.set(false);
    });
  }

  toggle(): void {
    if (!this.isAdmin() || this.saving()) return;
    const next = !this.allowNegativeStock();
    this.saving.set(true);
    this.message.set(null);
    this.config.updatePosSettings({ allowNegativeStock: next }).subscribe({
      next: s => {
        this.allowNegativeStock.set(s.allowNegativeStock);
        this.saving.set(false);
        this.message.set({
          type: 'success',
          text: s.allowNegativeStock ? 'Selling below stock is now allowed.' : 'Sales are blocked when stock is not enough.'
        });
      },
      error: err => {
        this.saving.set(false);
        this.message.set({ type: 'error', text: err?.error?.message ?? 'Could not save the setting.' });
      }
    });
  }
}
