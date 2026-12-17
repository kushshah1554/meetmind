import { existsSync } from 'node:fs';
import type { NextConfig } from 'next';

// The repo keeps one .env at the root.
if (existsSync('../../.env')) process.loadEnvFile('../../.env');

const apiUrl = process.env.API_URL;
if (!apiUrl) throw new Error('API_URL is not set (see .env.example)');

const nextConfig: NextConfig = {
  transpilePackages: ['@meetmind/shared'],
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
