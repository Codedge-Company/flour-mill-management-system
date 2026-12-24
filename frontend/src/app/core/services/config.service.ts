import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, catchError, map, of } from 'rxjs';
import { environment } from '../../../environments/environment.prod';

export interface PosSettings {
  allowNegativeStock: boolean;
  /** Print the 3 thermal receipts by themselves when a sale is saved. Default OFF. */
  autoPrintReceipts: boolean;
}

const toSettings = (d: any): PosSettings => ({
  allowNegativeStock: d?.allowNegativeStock === true,
  autoPrintReceipts: d?.autoPrintReceipts === true,
});

@Injectable({ providedIn: 'root' })
export class ConfigService {
  private readonly url = `${environment.apiUrl}/config/pos-settings`;

  constructor(private http: HttpClient) {}

  /** Any logged-in user can read it. On error the safe defaults (OFF) are returned. */
  getPosSettings(): Observable<PosSettings> {
    return this.http.get<any>(this.url).pipe(
      map(res => toSettings(res?.data)),
      catchError(() => of(toSettings(null)))
    );
  }

  /** ADMIN only. Send only the setting that changed. */
  updatePosSettings(settings: Partial<PosSettings>): Observable<PosSettings> {
    return this.http.put<any>(this.url, settings).pipe(
      map(res => toSettings(res?.data))
    );
  }
}
