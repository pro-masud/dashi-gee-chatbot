import { isStoreFieldConfirmed, type StoreSettingsDoc } from './storeTypes';

export interface StorefrontStructuredData {
  '@context': string;
  '@graph': Array<Record<string, unknown>>;
}

/** Resolves canonical site origin cleanly across Vercel production and local dev. */
export function getSiteBaseUrl(): string {
  const explicit = String(process.env.NEXT_PUBLIC_SITE_URL || '').trim();
  if (explicit) return explicit.replace(/\/$/, '');
  const vercelProd = String(process.env.VERCEL_PROJECT_PRODUCTION_URL || '').trim();
  if (vercelProd) return `https://${vercelProd.replace(/^https?:\/\//i, '').replace(/\/$/, '')}`;
  return 'http://localhost:3000';
}

/**
 * S0-10 & Stage 4.10: Build dynamic Storefront JSON-LD grounded in owner-confirmed StoreSettings.
 * When `confirmedFromDb` is false or individual variant prices are not owner-confirmed,
 * omits unconfirmed Product `offers` so search engines never index unconfirmed fallback prices.
 */
export function buildStorefrontStructuredData(params: {
  settings: StoreSettingsDoc;
  confirmedFromDb: boolean;
}): StorefrontStructuredData {
  const { settings, confirmedFromDb } = params;
  const siteUrl = getSiteBaseUrl();
  const productNode: Record<string, unknown> = {
    '@type': 'Product',
    name: settings.productNameEn || 'Desi Ghee — Pabna Grass-Fed Bilona Cow Ghee',
    image: `${siteUrl}/assets/images/fresh/fresh_hero_jar_1795855973640.jpg`,
    description:
      'Single-origin cultured cow milkfat churned using traditional wooden bilona and clarified slowly in earthen pots.',
    brand: {
      '@type': 'Brand',
      name: 'Desi Ghee',
    },
  };

  if (confirmedFromDb) {
    const variants: Array<{
      name: string;
      sku: string;
      price: number;
      stock: number;
      confirmed: boolean;
    }> = [
      {
        name: 'Desi Ghee 500g Sealed Jar',
        sku: 'DG-500G',
        price: Math.round(settings.price500g),
        stock: Math.round(settings.stock500g),
        confirmed: isStoreFieldConfirmed(settings, 'price500g'),
      },
      {
        name: 'Desi Ghee 1kg Sealed Jar',
        sku: 'DG-1KG',
        price: Math.round(settings.price1kg),
        stock: Math.round(settings.stock1kg),
        confirmed: isStoreFieldConfirmed(settings, 'price1kg'),
      },
    ].filter((v) => v.confirmed && Number.isFinite(v.price) && v.price > 0);

    if (variants.length > 0) {
      const prices = variants.map((v) => v.price);
      const anyInStock = variants.some((v) => v.stock > 0);
      productNode.offers = {
        '@type': 'AggregateOffer',
        priceCurrency: 'BDT',
        lowPrice: Math.min(...prices),
        highPrice: Math.max(...prices),
        offerCount: variants.length,
        availability: anyInStock
          ? 'https://schema.org/InStock'
          : 'https://schema.org/OutOfStock',
        offers: variants.map((v) => ({
          '@type': 'Offer',
          name: v.name,
          sku: v.sku,
          price: v.price,
          priceCurrency: 'BDT',
          availability:
            v.stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        })),
      };
    }
  }

  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        name: 'Desi Ghee',
        url: siteUrl,
        description:
          'Bangladeshi artisanal single-product bilona cow ghee house sourcing from Pabna grass-fed farms.',
      },
      productNode,
      {
        '@type': 'FAQPage',
        mainEntity: [
          {
            '@type': 'Question',
            name: 'Is this authentic Desi Ghee?',
            acceptedAnswer: {
              '@type': 'Answer',
              text: 'Yes. Each batch is prepared exclusively from cultured whole cow milk sourced in Pabna, churned by wooden bilona, and sealed in jars with batch traceability.',
            },
          },
          {
            '@type': 'Question',
            name: 'What weight options are available?',
            acceptedAnswer: {
              '@type': 'Answer',
              text: 'Desi Ghee is offered in 500g and 1kg sealed jars.',
            },
          },
          {
            '@type': 'Question',
            name: 'Is Cash on Delivery available across Bangladesh?',
            acceptedAnswer: {
              '@type': 'Answer',
              text: 'Yes, Cash on Delivery is available nationwide with inspect-before-paying assurance at delivery.',
            },
          },
          {
            '@type': 'Question',
            name: 'How can I verify batch authenticity?',
            acceptedAnswer: {
              '@type': 'Answer',
              text: 'Every sealed jar carries a batch code that can be verified on our Batch Verification page.',
            },
          },
        ],
      },
    ],
  };
}
