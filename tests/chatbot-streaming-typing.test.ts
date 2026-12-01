import test from 'node:test';
import assert from 'node:assert/strict';
import { extractSafeStreamDelta } from '../src/lib/chatbot/streamGuard';
import { computeTypingStepChars, splitGraphemes } from '../src/lib/chatbot/typingStream';
import {
  clearPrimaryModelCircuitForTests,
  getPrimaryModelCooldownReason,
  recordPrimaryModelFailure,
  recordPrimaryModelSuccess,
} from '../src/lib/gemini/client';

test('extractSafeStreamDelta streams safe English/Bangla prose at word boundaries', () => {
  const verified = new Set([550, 1200, 2300, 60, 120]);

  let acc = 'Deshi Gee is crafted ';
  const r1 = extractSafeStreamDelta(acc, 0, verified);
  assert.equal(r1.hold, false);
  assert.equal(r1.delta, 'Deshi Gee is crafted ');
  assert.equal(r1.nextFlushedLen, acc.length);

  // Incomplete word stays buffered until delimiter arrives
  acc += 'using tradi';
  const r2 = extractSafeStreamDelta(acc, r1.nextFlushedLen, verified);
  assert.equal(r2.hold, false);
  assert.equal(r2.delta, 'using ');

  acc += 'tional Pabna bilona method.';
  const r3 = extractSafeStreamDelta(acc, r2.nextFlushedLen, verified);
  assert.equal(r3.hold, false);
  assert.equal(r3.delta, 'traditional Pabna bilona method.');
  assert.equal(r3.nextFlushedLen, acc.length);
});

test('extractSafeStreamDelta allows verified Bangla/English prices, jar weights, and ETA to stream live', () => {
  const verified = new Set([650, 1200, 2300, 70, 130]);

  const chunk1 = '৫০০ গ্রাম দেশী ঘির দাম ৳১,২০০ ';
  const r1 = extractSafeStreamDelta(chunk1, 0, verified);
  assert.equal(r1.hold, false);
  assert.equal(r1.delta, chunk1);

  const chunk2 = `${chunk1}এবং ঢাকায় ডেলিভারি ১-২ দিন সময় লাগে।`;
  const r2 = extractSafeStreamDelta(chunk2, r1.nextFlushedLen, verified);
  assert.equal(r2.hold, false);
  assert.equal(r2.delta, 'এবং ঢাকায় ডেলিভারি ১-২ দিন সময় লাগে।');
});

test('extractSafeStreamDelta holds back unverified prices in English and Bangla digits', () => {
  const verified = new Set([650, 1200, 2300]);

  const r1 = extractSafeStreamDelta('৫০০ গ্রাম ঘির দাম ৳৯৯৯ টাকা।', 0, verified);
  assert.equal(r1.hold, true);
  assert.equal(r1.delta, '');
  assert.equal(r1.nextFlushedLen, 0);

  // Trailing bare unverified 3+ digit number waits before flushing so "999 " + "টাকা" cannot leak
  const partial = 'বিশেষ অফারে দাম ৯৯৯ ';
  const r2 = extractSafeStreamDelta(partial, 0, verified);
  assert.equal(r2.hold, false);
  assert.equal(r2.delta.includes('৯৯৯'), false);

  const completed = `${partial}টাকা মাত্র।`;
  const r3 = extractSafeStreamDelta(completed, r2.nextFlushedLen, verified);
  assert.equal(r3.hold, true);
  assert.equal(r3.delta, '');
});

test('extractSafeStreamDelta holds back unapproved medical/organic/BSTI/100% claims and secrets', () => {
  const verified = new Set([1200]);

  const riskySamples = [
    'Deshi Gee is 100% certified organic and cures diabetes!',
    'আমাদের ঘি ১০০% অর্গানিক এবং ডায়াবেটিস ভালো করে।',
    'This jar is BSTI lab-tested A2 cow ghee.',
    'কল করুন 01712345678 নম্বরে।',
    'Internal key GEMINI_API_KEY exposed.',
  ];

  for (const sample of riskySamples) {
    const res = extractSafeStreamDelta(sample, 0, verified);
    assert.equal(res.hold, true, `Expected hold for: ${sample}`);
    assert.equal(res.delta, '');
  }
});

test('splitGraphemes preserves Bangla vowel matras and conjuncts without splitting clusters', () => {
  const sample = 'খাঁটি গাওয়া ঘি — ক্ষীর ও সুন্দর সুঘ্রাণ।';
  const clusters = splitGraphemes(sample);

  assert.equal(clusters.join(''), sample);
  // "খাঁ" (খ + া + ঁ) should be a single grapheme cluster
  assert.equal(clusters[0], 'খাঁ');
  assert.equal(clusters[1], 'টি');
  // "ক্ষী" (ক + ্ + ষ + ী) should stay intact as one cluster
  assert.ok(clusters.includes('ক্ষী'), `Expected intact conjunct cluster ক্ষী in ${JSON.stringify(clusters)}`);
  // No standalone leading Bangla combining sign/virama in any cluster
  for (const cluster of clusters) {
    assert.equal(
      /^[\u09BC\u09BE-\u09CC\u09CD\u09D7\u0981-\u0983]/.test(cluster),
      false,
      `Found broken standalone combining mark: ${cluster}`
    );
  }
});

test('computeTypingStepChars scales smoothly with backlog and stream state', () => {
  assert.equal(computeTypingStepChars(0, false), 0);
  assert.equal(computeTypingStepChars(0, true), 0);
  assert.equal(computeTypingStepChars(5, false), 1);
  assert.equal(computeTypingStepChars(25, false), 2);
  assert.ok(computeTypingStepChars(120, false) >= 6);
  assert.ok(computeTypingStepChars(300, true) >= computeTypingStepChars(300, false));
});

test('primary model circuit breaker tolerates single transient timeout and resets on success', () => {
  clearPrimaryModelCircuitForTests();
  const model = 'gemini-4-hydrogen';

  // Single transient timeout should NOT ban primary model
  recordPrimaryModelFailure(model, 'gemini_timeout', { allowInTest: true });
  assert.equal(getPrimaryModelCooldownReason(model, { allowInTest: true }), '');

  // Second consecutive transient timeout trips short cooldown
  recordPrimaryModelFailure(model, 'gemini_timeout', { allowInTest: true });
  assert.equal(getPrimaryModelCooldownReason(model, { allowInTest: true }), 'gemini_timeout');

  // Recovery clears cooldown and resets transient failure count
  recordPrimaryModelSuccess(model, { allowInTest: true });
  assert.equal(getPrimaryModelCooldownReason(model, { allowInTest: true }), '');

  recordPrimaryModelFailure(model, 'gemini_transient_error', { allowInTest: true });
  assert.equal(getPrimaryModelCooldownReason(model, { allowInTest: true }), '');

  // Hard errors trip cooldown immediately
  recordPrimaryModelFailure(model, 'gemini_model_retired', { allowInTest: true });
  assert.equal(getPrimaryModelCooldownReason(model, { allowInTest: true }), 'gemini_model_retired');

  clearPrimaryModelCircuitForTests();
});
