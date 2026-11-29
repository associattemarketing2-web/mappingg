import { SITE, abs } from './config';
import { EMAIL, SOCIALS, WHATSAPP_DISPLAY } from '@/lib/contact';

// JSON-LD builders. Keep schema in sync with what is actually visible on the
// page — never emit fake ratings/reviews. Each returns a plain object that a
// page renders inside <script type="application/ld+json">.

export function organizationSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': `${SITE.url}/#organization`,
    name: SITE.name,
    alternateName: [...SITE.alternateNames],
    legalName: SITE.legalName,
    url: SITE.url,
    logo: SITE.logo,
    description: SITE.description,
    // Cities with mapped projects (hub pages in lib/seo/city.ts), plus Dubai listings.
    areaServed: ['Pune', 'Mumbai Metropolitan Region', 'Bengaluru', 'Delhi NCR', 'Hyderabad', 'Dubai'],
    email: EMAIL,
    telephone: WHATSAPP_DISPLAY,
    sameAs: SOCIALS.map((s) => s.href),
    contactPoint: {
      '@type': 'ContactPoint',
      contactType: 'customer support',
      email: EMAIL,
      telephone: WHATSAPP_DISPLAY,
      availableLanguage: ['English', 'Hindi', 'Marathi'],
    },
  };
}

// The one site-wide WebSite node (rendered by the root layout). No SearchAction:
// the map has no ?q= search URL to point it at, and Google no longer shows the
// sitelinks search box anyway.
export function websiteSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${SITE.url}/#website`,
    name: SITE.name,
    alternateName: [...SITE.alternateNames],
    url: SITE.url,
    publisher: { '@id': `${SITE.url}/#organization` },
  };
}

export function breadcrumbSchema(items: { name: string; path: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: it.name,
      item: abs(it.path),
    })),
  };
}

export function itemListSchema(items: { name: string; path: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    numberOfItems: items.length,
    itemListElement: items.map((it, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      url: abs(it.path),
      name: it.name,
    })),
  };
}

export function faqSchema(qas: { q: string; a: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: qas.map((x) => ({
      '@type': 'Question',
      name: x.q,
      acceptedAnswer: { '@type': 'Answer', text: x.a },
    })),
  };
}

/** A single project (pin). Uses Residence inside a Place for a real-estate listing. */
export function projectSchema(opts: {
  name: string;
  description?: string;
  url: string;
  /** One image, or the project's photo gallery (shown on the page). */
  image?: string | string[];
  locality?: string;
  city?: string;
  lat?: number;
  lng?: number;
  /** RERA registration id, shown on the page; emitted as an identifier. */
  reraNumber?: string;
  /** Listed price range in INR, only when the page shows a cleanly parsed price. */
  priceInr?: { low: number; high: number };
}) {
  const geo = opts.lat && opts.lng ? { '@type': 'GeoCoordinates', latitude: opts.lat, longitude: opts.lng } : undefined;
  return {
    '@context': 'https://schema.org',
    '@type': 'Residence',
    name: opts.name,
    description: opts.description || undefined,
    url: abs(opts.url),
    image: Array.isArray(opts.image)
      ? (opts.image.length ? opts.image.map((i) => abs(i)) : undefined)
      : opts.image ? abs(opts.image) : undefined,
    // The listed starting/maximum price shown on the page (never invented).
    ...(opts.priceInr
      ? {
          offers: {
            '@type': 'AggregateOffer',
            priceCurrency: 'INR',
            lowPrice: opts.priceInr.low,
            highPrice: opts.priceInr.high,
            url: abs(opts.url),
          },
        }
      : {}),
    identifier: opts.reraNumber ? { '@type': 'PropertyValue', propertyID: 'RERA registration number', value: opts.reraNumber } : undefined,
    address: {
      '@type': 'PostalAddress',
      addressLocality: opts.locality || undefined,
      addressRegion: opts.city || undefined,
      addressCountry: 'IN',
    },
    ...(geo ? { geo } : {}),
  };
}

/** Extract a YouTube video id from the common URL forms, or null. */
export function youtubeId(url?: string): string | null {
  if (!url) return null;
  const m = /(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([A-Za-z0-9_-]{11})/.exec(url);
  return m ? m[1] : null;
}

/** VideoObject for a project's YouTube walkthrough. Only emit when a video exists. */
export function videoSchema(opts: { id: string; name: string; description?: string; uploadDate?: string }) {
  return {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: opts.name,
    description: opts.description || opts.name,
    thumbnailUrl: [`https://i.ytimg.com/vi/${opts.id}/hqdefault.jpg`],
    embedUrl: `https://www.youtube.com/embed/${opts.id}`,
    contentUrl: `https://www.youtube.com/watch?v=${opts.id}`,
    uploadDate: opts.uploadDate || undefined,
  };
}

/** Serialize one or more schema objects for a single <script> tag. */
export function jsonLd(...schemas: object[]): string {
  return JSON.stringify(schemas.length === 1 ? schemas[0] : schemas);
}
