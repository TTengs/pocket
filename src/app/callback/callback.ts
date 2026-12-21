import { Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { SpotifyAuthService } from '../spotify/spotify-auth.service';

/** Landing page for the Spotify OAuth redirect (http://127.0.0.1:4200/callback). */
@Component({
  selector: 'app-callback',
  imports: [RouterLink],
  template: `
    <div class="callback">
      @if (error()) {
        <h2>Spotify login failed</h2>
        <p>{{ error() }}</p>
        <a routerLink="/">Back to Pocket</a>
      } @else {
        <p>Logging in to Spotify…</p>
      }
    </div>
  `,
  styles: `
    .callback {
      padding: 4rem;
      text-align: center;
    }
  `,
})
export class CallbackComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly auth = inject(SpotifyAuthService);

  protected readonly error = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    const params = this.route.snapshot.queryParamMap;
    const code = params.get('code');
    const denied = params.get('error');
    if (denied || !code) {
      this.error.set(denied ?? 'No authorization code in the callback URL.');
      return;
    }
    try {
      await this.auth.handleCallback(code, params.get('state'));
      await this.router.navigateByUrl('/', { replaceUrl: true });
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    }
  }
}
