import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: process.env.VERCEL ? undefined : 'standalone',
  serverExternalPackages: ['firebase-admin'],
  compress: true,
  poweredByHeader: false,
  allowedDevOrigins: [
    '*.run.app',
    '*.asia-northeast1.run.app',
    'ais-dev-suqzhew43ibjkkiaxm6kcs-852078909534.asia-northeast1.run.app',
  ],
  reactStrictMode: true,
  images: {
    unoptimized: !process.env.VERCEL,
    formats: ['image/avif', 'image/webp'],
  },
  async headers() {
    return [
      {
        source: '/assets/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=31536000, immutable',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
