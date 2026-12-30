import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';

// The header menus are native popovers, which iOS/iPadOS only has from 17: polyfill them first.
const popovers =
  'popover' in HTMLElement.prototype
    ? Promise.resolve()
    : import('@oddbird/popover-polyfill').catch((err) => console.error(err));

// On 127.0.0.1 the inline script in index.html is already forwarding to localhost.
if (location.hostname !== '127.0.0.1') {
  popovers
    .then(() => bootstrapApplication(App, appConfig))
    .catch((err) => console.error(err));
}
