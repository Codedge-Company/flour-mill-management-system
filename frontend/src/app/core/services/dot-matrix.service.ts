import { Injectable, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, map } from 'rxjs';
import { environment } from '../../../environments/environment.prod';

export type DotPaperPreset = 'full' | 'half' | 'custom';

export interface DotMatrixSettings {
  enabled: boolean;
  printerName: string;
  preset: DotPaperPreset;
  widthMm: number;
  heightMm: number;
  offsetXmm: number;
  offsetYmm: number;
}

export interface DotPrinter { name: string; driver?: string; port?: string; isDefault?: boolean; }
export interface DotPreview { pages: string[]; pageCount: number; widthMm: number; heightMm: number; }

const KEY = 'flour.dotMatrixInvoice';
const DEFAULTS: DotMatrixSettings = {
  enabled: false, printerName: '', preset: 'full', widthMm: 241, heightMm: 279, offsetXmm: 0, offsetYmm: 0,
};

/** Settings are kept per PC (localStorage), because the printer is connected to one PC only. */
@Injectable({ providedIn: 'root' })
export class DotMatrixService {
  private readonly api = `${environment.apiUrl}/sales`;
  readonly settings = signal<DotMatrixSettings>(this.load());

  constructor(private http: HttpClient) {}

  enabled(): boolean {
    const s = this.settings();
    return s.enabled && !!s.printerName;
  }

  update(patch: Partial<DotMatrixSettings>): void {
    const next = { ...this.settings(), ...patch };
    this.settings.set(next);
    try { if (typeof window !== 'undefined') window.localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* ignore */ }
  }

  private load(): DotMatrixSettings {
    try {
      if (typeof window === 'undefined') return { ...DEFAULTS };
      const raw = window.localStorage.getItem(KEY);
      return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : { ...DEFAULTS };
    } catch { return { ...DEFAULTS }; }
  }

  private body(): any {
    const s = this.settings();
    return {
      printerName: s.printerName,
      paper: { preset: s.preset, widthMm: Number(s.widthMm), heightMm: Number(s.heightMm) },
      offsetXmm: Number(s.offsetXmm) || 0,
      offsetYmm: Number(s.offsetYmm) || 0,
    };
  }

  getPrinters(): Observable<{ supported: boolean; printers: DotPrinter[] }> {
    return this.http.get<any>(`${this.api}/dot-matrix/printers`).pipe(
      map(r => ({ supported: r?.data?.supported !== false, printers: r?.data?.printers ?? [] }))
    );
  }
  printSale(saleId: string): Observable<any> {
    return this.http.post<any>(`${this.api}/${saleId}/dot-print`, this.body());
  }
  previewSale(saleId: string): Observable<DotPreview> {
    return this.http.post<any>(`${this.api}/${saleId}/dot-preview`, this.body()).pipe(map(r => r.data));
  }
  printTest(): Observable<any> {
    return this.http.post<any>(`${this.api}/dot-matrix/test-print`, this.body());
  }
  previewTest(): Observable<DotPreview> {
    return this.http.post<any>(`${this.api}/dot-matrix/test-preview`, this.body()).pipe(map(r => r.data));
  }

  getLogo(): Observable<string | null> {
    return this.http.get<any>(`${this.api}/dot-matrix/logo`).pipe(map(r => r?.data?.dataUrl ?? null));
  }
  saveLogo(dataUrl: string): Observable<string | null> {
    return this.http.put<any>(`${this.api}/dot-matrix/logo`, { dataUrl }).pipe(map(r => r?.data?.dataUrl ?? null));
  }
  removeLogo(): Observable<any> {
    return this.http.delete<any>(`${this.api}/dot-matrix/logo`);
  }
}
