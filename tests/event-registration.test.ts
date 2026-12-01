import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_EVENT, parseAdminEventInput, parseEventRegistration } from '../lib/event-registration';

const NOW = new Date('2026-11-21T10:00:00.000Z');
const valid = { name: 'Asha Patil', email: 'Asha@Example.com', phone: '+91 9876543210', attendee_type: 'Investor', agree: true, hp_check: '' };

test('valid registration is accepted and normalised', () => {
  const r = parseEventRegistration(valid, NOW);
  assert.equal(r.kind, 'ok');
  if (r.kind !== 'ok') return;
  assert.equal(r.registration.email, 'asha@example.com');
  assert.equal(r.registration.phone, '+91 9876543210');
  assert.equal(r.registration.event, DEFAULT_EVENT);
  assert.equal(r.registration.consent.enquiry, true);
  assert.equal(r.registration.consent.captured_at, NOW.toISOString());
});

test('terms must be accepted', () => {
  const r = parseEventRegistration({ ...valid, agree: false }, NOW);
  assert.equal(r.kind, 'invalid');
});

test('bad email, phone or attendee type is rejected', () => {
  assert.equal(parseEventRegistration({ ...valid, email: 'nope' }, NOW).kind, 'invalid');
  assert.equal(parseEventRegistration({ ...valid, phone: '12345' }, NOW).kind, 'invalid');
  assert.equal(parseEventRegistration({ ...valid, attendee_type: 'Alien' }, NOW).kind, 'invalid');
});

test('honeypot submissions are flagged as spam', () => {
  assert.equal(parseEventRegistration({ ...valid, hp_check: 'http://spam' }, NOW).kind, 'spam');
  // Browser autofill puts a company name into a field called `company` — never spam.
  assert.equal(parseEventRegistration({ ...valid, company: 'Crystal Consultancy' }, NOW).kind, 'ok');
});

test('city is saved when given and optional for older forms', () => {
  const r = parseEventRegistration({ ...valid, city: '  Pune ' }, NOW);
  assert.equal(r.kind, 'ok');
  if (r.kind === 'ok') assert.equal(r.registration.city, 'Pune');
  const old = parseEventRegistration(valid, NOW);
  assert.equal(old.kind, 'ok');
  if (old.kind === 'ok') assert.equal(old.registration.city, '');
});

test('admin add: accepts a hand-typed registration and fills the default event', () => {
  const r = parseAdminEventInput({ name: 'Asha Patil', email: 'Asha@Example.com', phone: '9876543210', attendee_type: 'Investor' });
  assert.equal(r.ok, true);
  if (r.ok) { assert.equal(r.value.email, 'asha@example.com'); assert.equal(r.value.event, DEFAULT_EVENT); assert.equal(r.value.status, 'new'); }
});

test('admin add: rejects a bad email, phone or status', () => {
  const base = { name: 'Asha Patil', email: 'a@b.co', phone: '9876543210', attendee_type: 'Investor' };
  assert.equal(parseAdminEventInput({ ...base, email: 'nope' }).ok, false);
  assert.equal(parseAdminEventInput({ ...base, phone: '12' }).ok, false);
  assert.equal(parseAdminEventInput({ ...base, status: 'whatever' }).ok, false);
});
