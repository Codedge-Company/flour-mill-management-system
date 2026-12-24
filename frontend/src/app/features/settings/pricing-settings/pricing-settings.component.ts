import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../../core/services/auth.service';
import { CustomerPricingService, PackGroupRow, PricingSettings } from '../../../core/services/customer-pricing.service';

@Component({
  selector: 'app-pricing-settings',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './pricing-settings.component.html',
  styleUrl: './pricing-settings.component.css'
})
export class PricingSettingsComponent implements OnInit {
  private svc = inject(CustomerPricingService);
  readonly isAdmin = inject(AuthService).isAdmin;

  loading = signal(true);
  busy = signal(false);
  message = signal<{ type: 'success' | 'error'; text: string } | null>(null);

  settings: PricingSettings = { autoCalculate: true, roundWhole: true, extras: {} };
  packs: PackGroupRow[] = [];
  sizes: number[] = [];               // different pack sizes (kg), small to large
  extraInputs: Record<string, number> = {};

  ngOnInit(): void { if (this.isAdmin()) this.load(); }

  private load(): void {
    this.loading.set(true);
    this.svc.getSettings().subscribe({
      next: s => { this.settings = s; this.svc.getPacks().subscribe({ next: p => { this.setPacks(p); this.loading.set(false); }, error: () => this.loading.set(false) }); },
      error: () => this.loading.set(false)
    });
  }

  private setPacks(p: PackGroupRow[]): void {
    this.packs = p;
    this.sizes = Array.from(new Set(p.map(x => x.weightKg))).sort((a, b) => a - b);
    this.extraInputs = {};
    this.sizes.forEach(kg => { this.extraInputs[String(kg)] = Number(this.settings.extras[String(kg)] ?? 0); });
  }

  get productNames(): string[] {
    return Array.from(new Set(this.packs.map(p => p.productName.trim()).filter(Boolean))).sort();
  }

  saveFormula(): void {
    const extras: Record<string, number> = {};
    this.sizes.forEach(kg => { extras[String(kg)] = Number(this.extraInputs[String(kg)]) || 0; });
    this.run(this.svc.saveSettings({ autoCalculate: this.settings.autoCalculate, roundWhole: this.settings.roundWhole, extras }),
      s => { this.settings = s; this.message.set({ type: 'success', text: 'Price formula saved.' }); });
  }

  saveGroups(): void {
    this.run(this.svc.saveProductNames(this.packs), p => { this.setPacks(p); this.message.set({ type: 'success', text: 'Product groups saved.' }); });
  }

  private run<T>(obs: import('rxjs').Observable<T>, ok: (r: T) => void): void {
    this.busy.set(true); this.message.set(null);
    obs.subscribe({
      next: r => { this.busy.set(false); ok(r); },
      error: err => { this.busy.set(false); this.message.set({ type: 'error', text: err?.error?.message ?? 'Could not save.' }); }
    });
  }
}
