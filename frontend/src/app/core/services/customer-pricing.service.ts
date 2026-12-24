import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, map } from 'rxjs';
import { environment } from '../../../environments/environment.prod';

export interface PricingSettings {
  autoCalculate: boolean;
  roundWhole: boolean;
  /** extra rupees per kg for each pack size, key = size in kg ("1", "5", "0.4") */
  extras: Record<string, number>;
}

export interface PackGroupRow {
  packTypeId: string;
  packName: string;
  weightKg: number;
  productName: string;
}

/** Price formula settings and product groups (admin only) */
@Injectable({ providedIn: 'root' })
export class CustomerPricingService {
  private readonly api = `${environment.apiUrl}/pricing`;
  constructor(private http: HttpClient) {}

  getSettings(): Observable<PricingSettings> {
    return this.http.get<any>(`${this.api}/settings`).pipe(map(r => this.toSettings(r.data)));
  }
  saveSettings(s: PricingSettings): Observable<PricingSettings> {
    return this.http.put<any>(`${this.api}/settings`, s).pipe(map(r => this.toSettings(r.data)));
  }
  getPacks(): Observable<PackGroupRow[]> {
    return this.http.get<any>(`${this.api}/packs`).pipe(map(r => (r.data ?? []).map((p: any) => this.toRow(p))));
  }
  saveProductNames(rows: PackGroupRow[]): Observable<PackGroupRow[]> {
    const items = rows.map(r => ({ pack_type_id: r.packTypeId, product_name: r.productName }));
    return this.http.put<any>(`${this.api}/packs/product-names`, { items }).pipe(map(r => (r.data ?? []).map((p: any) => this.toRow(p))));
  }

  private toSettings(d: any): PricingSettings {
    return { autoCalculate: d?.autoCalculate !== false, roundWhole: d?.roundWhole !== false, extras: { ...(d?.extras ?? {}) } };
  }
  private toRow(p: any): PackGroupRow {
    return { packTypeId: p._id, packName: p.pack_name, weightKg: p.weight_kg, productName: p.product_name ?? '' };
  }
}
