import { getSessionCookie } from 'better-auth/cookies';
import { NextResponse, type NextRequest } from 'next/server';

// Only a cheap "is there a cookie" redirect. The API is what verifies the session.
export function proxy(request: NextRequest) {
  if (getSessionCookie(request)) return NextResponse.next();
  return NextResponse.redirect(new URL('/login', request.url));
}

// Everything is private except these.
export const config = {
  matcher: ['/((?!login|signup|share|invite|api/|_next/|favicon.ico|icon.svg).*)'],
};
