import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Hind_Siliguri, IBM_Plex_Mono, Noto_Serif_Bengali } from 'next/font/google';
import { Analytics } from '@vercel/analytics/next';
import { SpeedInsights } from '@vercel/speed-insights/next';
import './globals.css';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import { StorefrontProvider } from '../src/components/StorefrontProvider';
import { fetchStorefrontBootstrap } from '../src/lib/server/storefrontBootstrap';
import { buildStorefrontStructuredData, getSiteBaseUrl } from '../src/lib/seo';
import { SITE_TITLE, SITE_TITLE_BN } from '../src/lib/siteTitle';

const hindSiliguri = Hind_Siliguri({
  subsets: ['bengali', 'latin'],
  weight: ['400', '600', '700'],
  display: 'swap',
  preload: true,
  variable: '--font-hind',
});

const notoSerifBengali = Noto_Serif_Bengali({
  subsets: ['bengali', 'latin'],
  weight: ['700'],
  display: 'swap',
  preload: false,
  variable: '--font-serif-bn',
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['600'],
  display: 'swap',
  preload: false,
  variable: '--font-ibm-mono',
});

export const metadata: Metadata = {
  metadataBase: new URL(getSiteBaseUrl()),
  title: SITE_TITLE,
  description:
    'দেশি গরুর খাঁটি দুধের ক্রিম থেকে ধীরে জ্বাল দিয়ে তৈরি দানাদার ও সুঘ্রাণযুক্ত খাঁটি গাওয়া ঘি। সারা বাংলাদেশে হোম ডেলিভারি ও ক্যাশ অন ডেলিভারি।',
  keywords: [
    'Desi Ghee',
    'খাঁটি গাওয়া ঘি',
    'দেশি ঘি',
    'দানাদার ঘি',
    'Pabna Ghee',
    'Bilona Cow Ghee Bangladesh',
  ],
  alternates: {
    canonical: '/',
  },
  icons: {
    icon: '/assets/images/fresh/desi-ghee-favicon.png',
    apple: '/assets/images/fresh/desi-ghee-favicon.png',
  },
  openGraph: {
    type: 'website',
    locale: 'bn_BD',
    alternateLocale: ['en_US'],
    siteName: 'Desi Ghee',
    title: SITE_TITLE_BN,
    description:
      'ধীরে জ্বাল দেওয়া, দানাদার আর খাঁটি সুঘ্রাণে ভরা Desi Ghee গাওয়া ঘি। পণ্য হাতে পেয়ে দেখে, ঘ্রাণ নিয়ে তারপর পরিশোধ করুন।',
    images: [
      {
        url: '/assets/images/fresh/fresh_hero_jar_1795855973640.jpg',
        alt: 'Desi Ghee pure golden granular cow ghee jar',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: SITE_TITLE_BN,
    description:
      'দেশি গরুর দুধ থেকে ঐতিহ্যবাহী উপায়ে তৈরি দানাদার খাঁটি গাওয়া ঘি।',
    images: ['/assets/images/fresh/fresh_hero_jar_1795855973640.jpg'],
  },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const bootstrap = await fetchStorefrontBootstrap({ timeoutMs: 1800 });
  const structuredData = buildStorefrontStructuredData({
    settings: bootstrap.settings,
    confirmedFromDb: bootstrap.confirmedFromDb,
  });
  const serializedBootstrap = JSON.parse(JSON.stringify(bootstrap)) as typeof bootstrap;

  return (
    <html
      lang="bn"
      data-lang="bn"
      data-sf-theme="light"
      className={`${hindSiliguri.variable} ${notoSerifBengali.variable} ${ibmPlexMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <link
          rel="preload"
          as="image"
          href="/assets/images/fresh/fresh_hero_jar_1795855973640.jpg"
          fetchPriority="high"
        />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(structuredData).replace(/</g, '\\u003c'),
          }}
        />
      </head>
      <body suppressHydrationWarning>
        <ErrorBoundary>
          <StorefrontProvider
            initialSettings={serializedBootstrap.settings}
            initialBootstrap={serializedBootstrap}
          >
            {children}
          </StorefrontProvider>
        </ErrorBoundary>
        {Boolean(process.env.VERCEL) && (
          <>
            <SpeedInsights />
            <Analytics />
          </>
        )}
      </body>
    </html>
  );
}
