import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, catchError, map, of } from 'rxjs';
import { environment } from '../../../environments/environment.prod';

export interface PosSettings {
  allowNegativeStock: boolean;
}

@Injectable({ providedIn: 'root' })
export class ConfigService {
  private readonly url = `${environment.apiUrl}/config/pos-settings`;

  constructor(private http: HttpClient) {}

  /** Any logged-in user can read it. On error the safe default (OFF) is returned. */
  getPosSettings(): Observable<PosSettings> {
    return this.http.get<any>(this.url).pipe(
      map(res => ({ allowNegativeStock: res?.data?.allowNegativeStock === true })),
      catchError(() => of({ allowNegativeStock: false }))
    );
  }

  /** ADMIN only. */
  updatePosSettings(settings: PosSettings): Observable<PosSettings> {
    return this.http.put<any>(this.url, settings).pipe(
      map(res => ({ allowNegativeStock: res?.data?.allowNegativeStock === true }))
    );
  }
}
