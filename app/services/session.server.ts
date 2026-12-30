import { createCookieSessionStorage } from 'react-router';
import type { SessionData } from '#app/types/session';

const isProduction = process.env.NODE_ENV === 'production';

// Use the `__Host-` cookie prefix in production so preview subdomains
// (`<slug>.daedalus...`) cannot shadow or overwrite the hub session cookie
// via a parent-domain `Domain=` Set-Cookie header.
export const sessionStorage = createCookieSessionStorage<SessionData>({
  cookie: {
    name: isProduction ? '__Host-_session' : '_session',
    sameSite: 'lax',
    path: '/',
    httpOnly: true,
    secrets: [isProduction ? process.env.SESSION_SECRET! : 's3cr3t'],
    secure: isProduction,
  },
});

export const { getSession, commitSession, destroySession } = sessionStorage;
