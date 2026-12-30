import { createCookieSessionStorage } from 'react-router';
import { CONFIG } from '#app/config';
import type { SessionData } from '#app/types/session';

// Use the `__Host-` cookie prefix in production so preview subdomains
// (`<slug>.daedalus...`) cannot shadow or overwrite the hub session cookie
// via a parent-domain `Domain=` Set-Cookie header.
export const sessionStorage = createCookieSessionStorage<SessionData>({
  cookie: {
    name: CONFIG.app.isProduction ? '__Host-_session' : '_session',
    sameSite: 'lax',
    path: '/',
    httpOnly: true,
    secrets: [CONFIG.session.secret],
    secure: CONFIG.app.isProduction,
  },
});

export const { getSession, commitSession, destroySession } = sessionStorage;
