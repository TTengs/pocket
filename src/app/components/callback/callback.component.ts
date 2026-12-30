import { Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { SpotifyAuthService } from '../../services/spotify-auth.service';
import { RouteNavigationService } from '../../services/route-navigation.service';

/**
 * Landing page for the Spotify OAuth redirect. Locally Spotify redirects to
 * http://127.0.0.1:4200/callback, which index.html forwards to http://localhost:4200/callback,
 * where the login was started. When hosted it redirects to the site's own /callback.
 */
@Component({
  selector: 'app-callback',
  imports: [RouterLink],
  templateUrl: './callback.component.html',
  styleUrl: './callback.component.scss',
})
export default class CallbackComponent implements OnInit {
  private readonly activatedRoute = inject(ActivatedRoute);
  private readonly routeNavigationService = inject(RouteNavigationService);
  private readonly spotifyAuthService = inject(SpotifyAuthService);

  protected readonly error = signal<string | null>(null);

  public async ngOnInit(): Promise<void> {
    const params = this.activatedRoute.snapshot.queryParamMap;
    const code = params.get('code');
    const denied = params.get('error');
    if (denied || !code) {
      this.error.set(denied ?? 'No authorization code in the callback URL.');
      return;
    }
    try {
      await this.spotifyAuthService.handleCallback(code, params.get('state'));
      await this.routeNavigationService.navigateToPractice({ replaceUrl: true });
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    }
  }
}
