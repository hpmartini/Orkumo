#!/usr/bin/env node
// AC-7 measurement: the real topic model (claude -p --model haiku over the subscription login,
// no API key) on synthetic messages; prints every latency and the p95 as JSON.
// Usage: node scripts/review/topics-latency.mjs [outFile]
import fs from 'fs';
import { createClassifier, TOPIC_MODEL } from '../../server/services/topicClassifier.js';

const candidates = [
  { id: 't1', slug: 'newsletter', name: 'Marketing · Newsletter' },
  { id: 't2', slug: 'team-offsite', name: 'Team · Offsite' },
  { id: 't3', slug: 'invoice-layout', name: 'Billing · Invoice PDF layout' },
  { id: 't4', slug: 'search-synonyms', name: 'Search · Synonym list' },
];
const messages = [
  'Please draft the newsletter for January',
  'Book a venue for the offsite in March',
  'The invoice PDF misses the VAT id',
  'Add "sneaker" as a synonym for "trainer"',
  'Wie weit ist der Newsletter-Entwurf?',
  'Can we move the offsite to April?',
  'Write the onboarding guide for new hires',
  'Thanks!',
  'The footer of the invoice overlaps the total on page 2',
  'Search returns nothing for "tshirt" without the hyphen',
  'Schick mir bitte den Stand der Rechnungsvorlage',
  'Who is responsible for the backup restore drill?',
  'Newsletter: add the product update section',
  'Catering options for the team offsite, vegetarian please',
  'Plan the disk alert thresholds for the database hosts',
  'Typo tolerance for product names',
  'Good morning',
  'Prepare the tax rates for 2027 in the billing service',
  'Can the newsletter go out on Tuesday instead?',
  'Agenda for the offsite: retro, roadmap, dinner',
  'Synonyme für Hose: Jeans, Chino',
  'Set up the release notes for version 4.3',
];
const classify = createClassifier();
const rows = [];
for (const message of messages) {
  const t = Date.now();
  try {
    const v = await classify({ message, candidates });
    rows.push({ message, ms: Date.now() - t, thread: v.thread, newTopic: v.newTopic?.slug ?? null, confidence: v.confidence });
  } catch (e) {
    rows.push({ message, ms: Date.now() - t, error: e.message });
  }
  console.error(JSON.stringify(rows.at(-1)));
}
const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
const p95 = ms[Math.ceil(0.95 * ms.length) - 1];
const result = {
  model: TOPIC_MODEL,
  n: rows.length,
  errors: rows.filter((r) => r.error).length,
  p50: ms[Math.ceil(0.5 * ms.length) - 1],
  p95,
  max: ms.at(-1),
  apiKeyInEnv: !!process.env.ANTHROPIC_API_KEY,
  rows,
};
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(result, null, 2));
console.log(JSON.stringify({ n: result.n, errors: result.errors, p50: result.p50, p95, max: result.max, apiKeyInEnv: result.apiKeyInEnv }));
