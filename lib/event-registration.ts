import { z } from 'zod';
import { PHONE_ERROR, normalizePhone } from './phone';
import { buildConsent, type ConsentRecord } from './consent';

// Validation for the public Mappingg Events registration form (the separate
// mappinggevent landing site posts to app/api/event-registration). Free of I/O
// so it can be unit-tested; the route does the saving and emails.
// Registrations are stored in `contact_leads` with source EVENT_SOURCE and show
// only in the admin's "Event registrations" tab (left out of the CRM leads list).

export const EVENT_SOURCE = 'Event registration';
export const DEFAULT_EVENT = 'Mappingg App Launch — Pune';
// Shown in the confirmation email and WhatsApp (same details as public/event/config.js).
export const EVENT_WHEN = 'Saturday, 12 December 2026, 12:00 PM – 1:00 PM IST';
export const EVENT_WHERE = 'Live online on YouTube, Instagram, Facebook and LinkedIn';
export const ATTENDEE_TYPES = ['Home buyer', 'Investor', 'Developer', 'Channel partner', 'Other'] as const;

const schema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().max(200),
  phone: z.string().trim().max(40),
  attendee_type: z.enum(ATTENDEE_TYPES),
  city: z.string().trim().max(80).optional().default(''), // optional so older copies of the form still work
  event: z.string().trim().max(120).optional().default(''),
  agree: z.literal(true),
  consent_call: z.boolean().optional().default(false),
  consent_whatsapp: z.boolean().optional().default(false),
  company: z.string().optional(), // old honeypot name, ignored
  hp_check: z.string().optional(), // honeypot, checked before parsing
});

export interface EventRegistration {
  name: string; email: string; phone: string; attendee_type: string; city: string; event: string;
  subject: string; message: string; consent: ConsentRecord;
}

export type EventResult =
  | { kind: 'spam' }
  | { kind: 'invalid'; message: string }
  | { kind: 'ok'; registration: EventRegistration };

export function parseEventRegistration(raw: unknown, now: Date = new Date()): EventResult {
  // Honeypot. It used to be called `company`, but browsers autofill a saved
  // company name into that field even when it is hidden, so real channel
  // partners were silently treated as bots and never saved. `company` is now
  // ignored (older cached copies of the form still send it).
  const hp = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).hp_check : undefined;
  if (hp != null && String(hp).trim() !== '') return { kind: 'spam' };

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] || '');
    const msg: Record<string, string> = {
      name: 'Please enter your full name.',
      city: 'Please enter a shorter city name.',
      attendee_type: 'Please choose an attendee type.',
      agree: 'Please accept the Event Terms & Conditions and Privacy Policy.',
    };
    return { kind: 'invalid', message: msg[field] || 'Please fill in all the fields.' };
  }
  const d = parsed.data;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) return { kind: 'invalid', message: 'Please enter a valid email address.' };
  const phone = normalizePhone(d.phone, { required: true });
  if (!phone) return { kind: 'invalid', message: PHONE_ERROR };

  const event = d.event || DEFAULT_EVENT;
  return {
    kind: 'ok',
    registration: {
      name: d.name, email: d.email.toLowerCase(), phone, attendee_type: d.attendee_type, city: d.city, event,
      subject: `Event: ${event}`,
      message: `Registered for ${event} as ${d.attendee_type}${d.city ? ` from ${d.city}` : ''}.`,
      consent: buildConsent('event', { enquiry: true, call: d.consent_call, whatsapp: d.consent_whatsapp }, now),
    },
  };
}

// ---- Admin add / edit (Admin → Event registrations) --------------------------------------

export const EVENT_STATUSES = ['new', 'contacted', 'not_answered', 'call_back', 'site_visit', 'negotiation', 'won', 'lost', 'spam'] as const;

const adminSchema = z.object({
  name: z.string().trim().min(2, 'Please enter the full name.').max(120),
  email: z.string().trim().toLowerCase().max(200).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please enter a valid email address.'),
  phone: z.string().trim().max(40),
  attendee_type: z.enum(ATTENDEE_TYPES, { errorMap: () => ({ message: 'Please choose an attendee type.' }) }),
  city: z.string().trim().max(80).optional().default(''),
  event: z.string().trim().max(120).optional().default(''),
  status: z.enum(EVENT_STATUSES).optional().default('new'),
  notes: z.string().max(4000).optional().default(''),
  consent_call: z.boolean().optional().default(false),
  consent_whatsapp: z.boolean().optional().default(false),
});

export type AdminEventInput = Omit<z.infer<typeof adminSchema>, 'consent_call' | 'consent_whatsapp'> & {
  consent_call: boolean; consent_whatsapp: boolean;
};

/** Validates a registration typed in by an admin. Free of I/O (unit-tested). */
export function parseAdminEventInput(raw: unknown): { ok: true; value: AdminEventInput } | { ok: false; message: string } {
  const parsed = adminSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message || 'Please fill in all the fields.' };
  const phone = normalizePhone(parsed.data.phone, { required: true });
  if (!phone) return { ok: false, message: PHONE_ERROR };
  return { ok: true, value: { ...parsed.data, phone, event: parsed.data.event || DEFAULT_EVENT } };
}
