import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../../core/services/auth.service';
import { DotMatrixService, DotPaperPreset, DotPreview, DotPrinter } from '../../../core/services/dot-matrix.service';

@Component({
  selector: 'app-dot-matrix-settings',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './dot-matrix-settings.component.html',
  styleUrl: './dot-matrix-settings.component.css'
})
export class DotMatrixSettingsComponent implements OnInit {
  private svc = inject(DotMatrixService);
  readonly isAdmin = inject(AuthService).isAdmin;
  readonly s = this.svc.settings;

  printers = signal<DotPrinter[]>([]);
  listSupported = signal(true);
  loadingPrinters = signal(false);
  busy = signal(false);
  preview = signal<DotPreview | null>(null);
  message = signal<{ type: 'success' | 'error'; text: string } | null>(null);

  logo = signal<string | null>(null);

  ngOnInit(): void {
    if (!this.isAdmin()) return;
    this.loadPrinters();
    this.svc.getLogo().subscribe({ next: l => this.logo.set(l), error: () => this.logo.set(null) });
  }

  /** Reads the chosen image, shrinks it to 420 px wide and saves it as the invoice logo. */
  onLogoPicked(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) { this.message.set({ type: 'error', text: 'Choose an image file (PNG or JPG).' }); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxW = 420;
        const r = Math.min(1, maxW / img.width);
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * r));
        c.height = Math.max(1, Math.round(img.height * r));
        const x = c.getContext('2d')!;
        x.fillStyle = '#fff';
        x.fillRect(0, 0, c.width, c.height);
        x.drawImage(img, 0, 0, c.width, c.height);
        this.run(this.svc.saveLogo(c.toDataURL('image/png')), l => {
          this.logo.set(l);
          this.message.set({ type: 'success', text: 'Logo saved. It prints in black & white at the top left of the invoice.' });
        });
      };
      img.onerror = () => this.message.set({ type: 'error', text: 'Could not read that image.' });
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  }

  removeLogo(): void {
    this.run(this.svc.removeLogo(), () => { this.logo.set(null); this.message.set({ type: 'success', text: 'Logo removed.' }); });
  }

  loadPrinters(): void {
    this.loadingPrinters.set(true);
    this.svc.getPrinters().subscribe({
      next: r => {
        this.listSupported.set(r.supported);
        this.printers.set(r.printers);
        this.loadingPrinters.set(false);
      },
      error: () => { this.loadingPrinters.set(false); this.listSupported.set(false); }
    });
  }

  toggleEnabled(): void {
    const next = !this.s().enabled;
    if (next && !this.s().printerName) {
      this.message.set({ type: 'error', text: 'Select the dot matrix printer first.' });
      return;
    }
    this.svc.update({ enabled: next });
    this.message.set({ type: 'success', text: next ? 'Print Invoice now uses the dot matrix printer on this PC.' : 'Print Invoice uses the normal invoice printer.' });
  }

  setPrinter(name: string): void {
    this.svc.update({ printerName: name, enabled: name ? this.s().enabled : false });
  }

  setPreset(p: DotPaperPreset): void {
    if (p === 'full') this.svc.update({ preset: p, widthMm: 241, heightMm: 279 });
    else if (p === 'half') this.svc.update({ preset: p, widthMm: 241, heightMm: 140 });
    else this.svc.update({ preset: p });
  }

  setNum(key: 'widthMm' | 'heightMm' | 'offsetXmm' | 'offsetYmm', value: any): void {
    const n = Number(value);
    this.svc.update({ [key]: Number.isFinite(n) ? n : 0 } as any);
  }

  previewTest(): void {
    this.run(this.svc.previewTest(), r => this.preview.set(r));
  }

  printTest(): void {
    if (!this.s().printerName) { this.message.set({ type: 'error', text: 'Select the dot matrix printer first.' }); return; }
    this.run(this.svc.printTest(), () => this.message.set({ type: 'success', text: 'Test page sent to the printer.' }));
  }

  closePreview(): void { this.preview.set(null); }

  private run<T>(obs: import('rxjs').Observable<T>, ok: (r: T) => void): void {
    this.busy.set(true);
    this.message.set(null);
    obs.subscribe({
      next: r => { this.busy.set(false); ok(r); },
      error: err => {
        this.busy.set(false);
        this.message.set({ type: 'error', text: err?.error?.message ?? 'Request failed.' });
      }
    });
  }
}
