import type { Metadata } from 'next';

import { buildMetadata } from '@/lib/seo/metadata';

// SEO metadata for /map lives here; page.tsx renders the content.
export const metadata: Metadata = buildMetadata({
  title: 'Live Property Map — Pune, Mumbai, Bengaluru & NCR',
  description:
    'Mappingg property map: every real estate project on one live map, colour-coded by status — developer, price, configuration, RERA, possession and nearby infrastructure.',
  path: '/map',
});

export default function MapLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
