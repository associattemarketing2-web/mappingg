import type { Metadata } from 'next';
import SiteHeader from '@/components/SiteHeader';
import { buildMetadata } from '@/lib/seo/metadata';
import './event-embed.css';

// The launch event page lives as static files in /public/event (its own styles,
// form script and popups). It is shown here under the site header in a frame
// that fills the rest of the screen, so the event's CSS can't clash with the
// site's and its popups / sticky "Register" bar still work.
export const metadata: Metadata = buildMetadata({
  title: 'Mappingg Official Grand Launch · 12 Dec 2026',
  description:
    'Mappingg Official Grand Launch — live online on Saturday, 12 December 2026, 12:00 PM – 1:00 PM IST. Register for the live launch.',
  path: '/event',
  image: '/event/assets/img/hero-launch.jpg',
});

export default function EventPage() {
  return (
    <>
      <SiteHeader />
      <main className="evt-embed">
        <iframe src="/event/index.html" title="Mappingg Official Grand Launch — registration" />
      </main>
    </>
  );
}
