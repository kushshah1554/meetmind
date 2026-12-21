import { existsSync } from 'node:fs';
import type { NextConfig } from 'next';

// The repo keeps one .env at the root.
if (existsSync('../../.env')) process.loadEnvFile('../../.env');

const apiUrl = process.env.API_URL;
if (!apiUrl) throw new Error('API_URL is not set (see .env.example)');

// The API sets its own headers (helmet); these are for the pages. No CSP yet: Next.js needs
// per-request nonces for its inline scripts, which is its own piece of work.
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), geolocation=(), microphone=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
];

const nextConfig: NextConfig = {
  transpilePackages: ['@meetmind/shared'],
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  // The browser only talks to this origin, so the session cookie stays first-party.
  async rewrites() {
    return [
      { source: '/api/auth/:path*', destination: `${apiUrl}/api/auth/:path*` },
      { source: '/admin/queues/:path*', destination: `${apiUrl}/admin/queues/:path*` },
      { source: '/api/:path*', destination: `${apiUrl}/:path*` },
    ];
  },
};

export default nextConfig;
