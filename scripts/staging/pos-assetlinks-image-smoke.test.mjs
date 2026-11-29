// فحص صورة الـPOS لملفات ارتباط التطبيق (#1398، O-6) — بيشتغل مع `node --test`.
// الفحص بيبني `deploy/Dockerfile.pos` الحقيقي (نفس صورة الـPOS اللي CI بينشرها) ويسأل
// الحاوية نفس الأسئلة اللي الـAndroid و iOS هيسألوها، بالبصمة المعتمدة في
// `apps/pos/assetlinks/staging.json`. البصمة دي عامة بطبيعتها، فمفيش سر بيتنشر.
// جهاز من غير docker daemon بيخطّي الفحص بدل ما يفشله؛ الـCI بيشغّله على الـubuntu runners.

import test from 'node:test';
import assert from 'node:assert/strict';

import { dockerAvailable, runSmoke } from './pos-assetlinks-image-smoke.mjs';

const available = dockerAvailable();

/** الأسئلة اللي لازم الفحص يسألها، فلو واحدة اتشالت الفحص بيبقى ناقص. */
const REQUIRED_SCENARIOS = [
  'the staging host answers the association document',
  'the staging host answers 404 for the Apple document',
  'the production host answers 404 until Play App Signing',
  'the production host answers 404 for the Apple document',
  'an unknown host answers 404',
  'any other well-known path answers 404',
  'the bare well-known path answers 404',
  '/personal still falls back to the app shell',
];

test(
  'the POS image serves the association document as JSON and 404s every other well-known path',
  { skip: available ? false : 'no docker daemon answers here' },
  async () => {
    const report = await runSmoke();
    const asked = new Map(report.checks.map((entry) => [entry.name, entry]));
    for (const [name, entry] of asked) {
      assert.ok(entry.ok, `${name}: ${entry.detail}`);
    }
    for (const scenario of REQUIRED_SCENARIOS) {
      assert.ok(asked.has(scenario), `the image smoke no longer asks: ${scenario}`);
    }
    assert.ok(report.ok, 'the image smoke check is green');
  },
);
