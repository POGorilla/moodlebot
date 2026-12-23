import { BrowserWindow, session, type Session } from 'electron';
import crypto from 'node:crypto';
import { buildLaunchUrl, connectWithSession, decodeLaunchToken, MoodleError, type Fetch, type SiteConfig } from '../core/moodle.ts';

const APP_LINK = 'moodlemobile://';

export function moodleSession(): Session {
  return session.fromPartition('persist:moodle');
}

export const sessionFetch: Fetch = (url, init) => moodleSession().fetch(url, init);

/** Returns the token, or null when the site only allows the browser login. The password stays between the user and the site. */
export function openLogin(site: SiteConfig, title: string, parent: BrowserWindow | null): Promise<string | null> {
  const cookies = moodleSession();
  // Some identity providers turn away browsers that call themselves Electron.
  cookies.setUserAgent(cookies.getUserAgent().replace(/ (Electron|MoodleBot)\/\S+/gi, ''));
  cookies.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));

  const passport = crypto.randomBytes(16).toString('hex');
  const { wwwroot, mobileServiceEnabled } = site;
  const startUrl = mobileServiceEnabled ? buildLaunchUrl(wwwroot, passport) : `${wwwroot}/login/index.php`;

  return new Promise((resolve, reject) => {
    const loginWindow = new BrowserWindow({
      width: 1000,
      height: 760,
      title,
      parent: parent ?? undefined,
      autoHideMenuBar: true,
      webPreferences: { session: cookies, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    loginWindow.on('page-title-updated', (event) => event.preventDefault());
    let finished = false;
    let relaunched = false;

    const finish = (settle: () => void) => {
      if (finished) return;
      finished = true;
      cookies.webRequest.onHeadersReceived(null);
      settle();
      setImmediate(() => loginWindow.destroy());
    };
    const finishWithLink = (link: string) =>
      finish(() => {
        try {
          resolve(decodeLaunchToken(link, wwwroot, passport));
        } catch (error) {
          reject(error);
        }
      });
    const catchAppLink = (event: { preventDefault(): void }, url: string) => {
      if (!url.startsWith(APP_LINK)) return;
      event.preventDefault();
      finishWithLink(url);
    };

    // Reading the header stops the computer from being asked to open the moodlemobile: link.
    cookies.webRequest.onHeadersReceived({ urls: [`${new URL(wwwroot).origin}/*`] }, (details, answer) => {
      const name = Object.keys(details.responseHeaders ?? {}).find((header) => header.toLowerCase() === 'location');
      const location = name && details.responseHeaders?.[name]?.[0];
      if (location && location.startsWith(APP_LINK)) {
        answer({ cancel: true });
        finishWithLink(location);
      } else {
        answer({});
      }
    });
    loginWindow.webContents.on('will-redirect', (event) => catchAppLink(event, event.url));
    loginWindow.webContents.on('will-navigate', (event) => catchAppLink(event, event.url));
    loginWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) void loginWindow.loadURL(url);
      return { action: 'deny' };
    });

    loginWindow.webContents.on('did-navigate', (_event, url) => {
      if (finished || !url.startsWith(`${wwwroot}/`)) return;
      if (!mobileServiceEnabled) {
        connectWithSession(wwwroot, sessionFetch).then(
          () => finish(() => resolve(null)),
          (error: unknown) => {
            // Expected on every page before the user has logged in.
            if (!(error instanceof MoodleError)) finish(() => reject(error));
          },
        );
        return;
      }
      // Some SSO setups land on the dashboard and forget where the login started.
      const page = url.slice(wwwroot.length).split(/[?#]/)[0]!;
      if (['/', '/my/', '/my/courses.php'].includes(page) && !relaunched) {
        relaunched = true;
        void loginWindow.loadURL(startUrl).catch(() => {});
      }
    });

    loginWindow.on('closed', () => finish(() => reject(new MoodleError('login-cancelled'))));
    // Catching the app link also rejects loadURL, so only a real connection failure counts.
    loginWindow.loadURL(startUrl).catch((error: { code?: string }) => {
      if (!['ERR_ABORTED', 'ERR_BLOCKED_BY_CLIENT', 'ERR_FAILED'].includes(error.code ?? '')) {
        finish(() => reject(new MoodleError('offline', error.code)));
      }
    });
  });
}
