import { Injectable, inject } from '@angular/core';
import { NavigationBehaviorOptions, Router } from '@angular/router';

/** Route paths and navigation helpers. The Spotify redirect URI points at `CALLBACK`. */
@Injectable({ providedIn: 'root' })
export class RouteNavigationService {
  public static readonly PRACTICE = '';
  public static readonly CALLBACK = 'callback';

  private readonly router = inject(Router);

  public navigateToPractice(extras?: NavigationBehaviorOptions): Promise<boolean> {
    return this.router.navigate([RouteNavigationService.PRACTICE], extras);
  }
}
