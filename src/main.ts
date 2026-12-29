import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';

// On 127.0.0.1 the inline script in index.html is already forwarding to localhost.
if (location.hostname !== '127.0.0.1') {
  bootstrapApplication(App, appConfig).catch((err) => console.error(err));
}
