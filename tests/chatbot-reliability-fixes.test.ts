import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { Content, GoogleGenAI } from '@google/genai';
import { POST as chatPost } from '../app/api/chat/route';
import {
  setChatLogObserverForTests,
  setRateLimitMemoryModeForTests,
  setSessionDraftMemoryModeForTests,
} from '../src/lib/chatbot/firestoreRest';
import { validateChatbotResponse } from '../src/lib/chatbot/responseValidator';
import {
  buildStoreFactsSnapshot,
  getSeededVerifiedMonetaryAmounts,
} from '../src/lib/chatbot/storeFacts';
import {
  clearPrimaryModelCircuitForTests,
  normalizeGeminiContents,
  setGeminiClientFactoryForTests,
} from '../src/lib/gemini/client';
import {
  TEST_CONFIRMED_BATCH as DEFAULT_ACTIVE_BATCH,
  TEST_CONFIRMED_CHATBOT_CONFIG as DEFAULT_CHATBOT_CONFIG,
  TEST_CONFIRMED_STORE_SETTINGS as DEFAULT_STORE_SETTINGS,
} from './helpers/testStoreFixture';

const ORIGINAL_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  DESHI_GEE_TEST_MODE: process.env.DESHI_GEE_TEST_MODE,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GEMINI_MODEL: process.env.GEMINI_MODEL,
  GEMINI_FALLBACK_MODEL: process.env.GEMINI_FALLBACK_MODEL,
};

function restoreEnv() {
  for (const key of Object.keys(ORIGINAL_ENV) as Array<keyof typeof ORIGINAL_ENV>) {
    const val = ORIGINAL_ENV[key];
    if (val === undefined) delete process.env[key];
    else (process.env as Record<string, string | undefined>)[key] = val;
  }
}

function buildChatRequest(body: Record<string, unknown>): Request {
  return new Request('http://localhost:3000/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:3000',
      'x-requested-with': 'DeshiGeeStorefront',
    },
    body: JSON.stringify(body),
  });
}

async function parseNdjsonWithEvents(res: Response): Promise<{
  finalText: string;
  events: Array<Record<string, unknown>>;
  meta: Record<string, unknown> | null;
}> {
  const raw = await res.text();
  const events: Array<Record<string, unknown>> = [];
  let text = '';
  let meta: Record<string, unknown> | null = null;
  for (const line of raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)) {
    const ev = JSON.parse(line) as Record<string, unknown>;
    events.push(ev);
    if (ev.type === 'delta' && typeof ev.text === 'string') {
      text += ev.text;
    } else if (ev.type === 'replace' && typeof ev.text === 'string') {
      text = ev.text;
    } else if (ev.type === 'meta') {
      meta = ev;
    }
  }
  return { finalText: text, events, meta };
}

describe('Chatbot Mid-Conversation Reliability Fixes', () => {
  beforeEach(() => {
    process.env.DESHI_GEE_TEST_MODE = '1';
    process.env.GEMINI_API_KEY = 'AIzaSyReliabilityTestKey1234567890';
    process.env.GEMINI_MODEL = 'gemini-4-hydrogen';
    process.env.GEMINI_FALLBACK_MODEL = 'gemini-3.1-flash-lite';
    setRateLimitMemoryModeForTests(true);
    setSessionDraftMemoryModeForTests(true);
    clearPrimaryModelCircuitForTests();
    setChatLogObserverForTests(null);
    setGeminiClientFactoryForTests(null);
  });

  afterEach(() => {
    setGeminiClientFactoryForTests(null);
    setChatLogObserverForTests(null);
    clearPrimaryModelCircuitForTests();
    setRateLimitMemoryModeForTests(false);
    setSessionDraftMemoryModeForTests(false);
    restoreEnv();
  });

  it('R1: normalizeGeminiContents drops leading assistant turns, merges consecutive same-role turns, and guarantees user-first/user-last alternation', () => {
    const normalized = normalizeGeminiContents([
      { role: 'assistant', text: 'Welcome greeting from earlier window slice' },
      { role: 'assistant', text: 'Second orphan assistant bubble' },
      { role: 'user', text: 'Hi' },
      { role: 'user', text: '500g ghee koto?' },
      { role: 'assistant', text: '   ' },
      { role: 'assistant', text: '500g jar is 1290 BDT.' },
      { role: 'assistant', text: 'Would you like to order?' },
      { role: 'user', text: 'Yes, deliver to Dhanmondi' },
    ]);

    assert.equal(normalized.length, 3);
    assert.equal(normalized[0]?.role, 'user');
    assert.equal(normalized[0]?.parts?.[0]?.text, 'Hi\n\n500g ghee koto?');
    assert.equal(normalized[1]?.role, 'model');
    assert.equal(
      normalized[1]?.parts?.[0]?.text,
      '500g jar is 1290 BDT.\n\nWould you like to order?'
    );
    assert.equal(normalized[2]?.role, 'user');
    assert.equal(normalized[2]?.parts?.[0]?.text, 'Yes, deliver to Dhanmondi');
  });

  it('R2: validateChatbotResponse allows confirming customer phone from earlier conversation turns while still blocking unknown numbers', () => {
    const facts = buildStoreFactsSnapshot({
      settings: DEFAULT_STORE_SETTINGS,
      batch: DEFAULT_ACTIVE_BATCH,
      config: DEFAULT_CHATBOT_CONFIG,
    });
    const seeded = Array.from(getSeededVerifiedMonetaryAmounts(facts));

    const confirmedCustomerPhone = validateChatbotResponse({
      replyText: 'ধন্যবাদ! আপনার ফোন নম্বর 01755443322 নোট করা হয়েছে। ডেলিভারির ঠিকানাটি বলবেন?',
      replyLang: 'bn',
      settings: DEFAULT_STORE_SETTINGS,
      config: DEFAULT_CHATBOT_CONFIG,
      verifiedMonetaryAmounts: seeded,
      hasPreparedOrderSummary: false,
      customerPhonesInConversation: ['01755443322'],
      isMixedQuestion: false,
    });
    assert.equal(confirmedCustomerPhone.passed, true);

    const unknownPhoneBlocked = validateChatbotResponse({
      replyText: 'অনুগ্রহ করে 01999887766 নম্বরে কল করুন।',
      replyLang: 'bn',
      settings: DEFAULT_STORE_SETTINGS,
      config: DEFAULT_CHATBOT_CONFIG,
      verifiedMonetaryAmounts: seeded,
      hasPreparedOrderSummary: false,
      customerPhonesInConversation: ['01755443322'],
      isMixedQuestion: false,
    });
    assert.equal(unknownPhoneBlocked.passed, false);
    assert.equal(unknownPhoneBlocked.errorCategory, 'unverified_contact');
  });

  it('R3: POST /api/chat normalizes leading assistant and consecutive user turns before sending contents to Gemini', async () => {
    let seenContents: Content[] = [];
    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContent: async ({ contents }: { contents: Content[] }) => {
          seenContents = contents;
          return {
            text: 'আমাদের খাঁটি পাবনার ঘি ঐতিহ্যবাহী বিলোণা পদ্ধতিতে তৈরি করা হয়।',
            candidates: [{ finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 25 },
            functionCalls: [],
          };
        },
      },
    }) as unknown as GoogleGenAI);

    const res = await chatPost(
      buildChatRequest({
        mode: 'published',
        uiLang: 'bn',
        stream: false,
        sessionId: 'sess_rel_alternation_01',
        messages: [
          { role: 'assistant', text: 'আগের স্লাইস থেকে আসা মেসেজ' },
          { role: 'user', text: 'হ্যালো' },
          { role: 'user', text: 'আপনাদের ঘি কীভাবে তৈরি হয়?' },
        ],
      })
    );

    assert.equal(res.status, 200);
    const parsed = await parseNdjsonWithEvents(res);
    assert.equal(seenContents.length, 1);
    assert.equal(seenContents[0]?.role, 'user');
    assert.ok(String(seenContents[0]?.parts?.[0]?.text || '').includes('হ্যালো'));
    assert.ok(parsed.finalText.includes('বিলোণা'));
  });

  it('R4: Live stream recovers cleanly via replace event when an upstream error happens AFTER partial tokens were already flushed', async () => {
    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: async () => ({
          async *[Symbol.asyncIterator]() {
            yield {
              text: 'আমাদের খাঁটি ঘি ',
              candidates: [{ finishReason: '' }],
              usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 8 },
            };
            throw new Error('upstream fetch failed: ECONNRESET');
          },
        }),
        generateContent: async () => ({
          text: 'আমাদের ঘি পাবনার নিজস্ব খামার থেকে বিলোণা পদ্ধতিতে ছোট ব্যাচে তৈরি হয়।',
          candidates: [{ finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 60, candidatesTokenCount: 24 },
          functionCalls: [],
        }),
      },
    }) as unknown as GoogleGenAI);

    const res = await chatPost(
      buildChatRequest({
        mode: 'published',
        uiLang: 'bn',
        stream: true,
        sessionId: 'sess_rel_midstream_recover',
        messages: [{ role: 'user', text: 'হ্যালো, কেমন আছেন?' }],
      })
    );

    assert.equal(res.status, 200);
    const parsed = await parseNdjsonWithEvents(res);
    assert.ok(parsed.events.some((e) => e.type === 'delta'));
    assert.ok(parsed.events.some((e) => e.type === 'replace'));
    assert.ok(parsed.finalText.includes('পাবনার নিজস্ব খামার'));
    assert.equal(parsed.meta?.isError, false);
  });

  it('R5: Live stream emits replace event when Gemini streams a brief preamble before invoking a tool call', async () => {
    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: async () => ({
          async *[Symbol.asyncIterator]() {
            yield {
              text: 'একটু অপেক্ষা করুন, দেখছি... ',
              candidates: [{ finishReason: '' }],
              usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 8 },
            };
            yield {
              text: '',
              functionCalls: [{ id: 'fc_1', name: 'get_product_information', args: {} }],
              candidates: [{ finishReason: '' }],
            };
          },
        }),
        generateContent: async () => ({
          text: 'আমাদের খাঁটি ঘি পাবনার বিলোণা পদ্ধতিতে ছোট ব্যাচে তৈরি এবং শুকনো চামচ দিয়ে এয়ারটাইট জারে সংরক্ষণ করলে ভালো থাকে।',
          candidates: [{ finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 28 },
          functionCalls: [],
        }),
      },
    }) as unknown as GoogleGenAI);

    const res = await chatPost(
      buildChatRequest({
        mode: 'published',
        uiLang: 'bn',
        stream: true,
        sessionId: 'sess_rel_preamble_tool',
        messages: [{ role: 'user', text: 'আপনাদের ঘি কেমন এবং কীভাবে সংরক্ষণ করব?' }],
      })
    );

    assert.equal(res.status, 200);
    const parsed = await parseNdjsonWithEvents(res);
    assert.ok(parsed.events.some((e) => e.type === 'replace'));
    assert.ok(parsed.finalText.includes('বিলোণা পদ্ধতিতে'));
    assert.equal(parsed.finalText.includes('একটু অপেক্ষা করুন'), false);
    assert.equal(parsed.meta?.isError, false);
  });

  it('R6: Confirming customer phone number across turns passes response guard without false-positive unverified_contact rejection', async () => {
    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContent: async () => ({
          text: 'ঠিক আছে, আপনার 01755443322 নম্বরটি সংরক্ষণ করা হয়েছে। এবার আপনার ডেলিভারি ঠিকানাটি বলবেন?',
          candidates: [{ finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 110, candidatesTokenCount: 28 },
          functionCalls: [],
        }),
      },
    }) as unknown as GoogleGenAI);

    const res = await chatPost(
      buildChatRequest({
        mode: 'published',
        uiLang: 'bn',
        stream: false,
        sessionId: 'sess_rel_phone_multiturn',
        messages: [
          { role: 'user', text: 'আমার নম্বর 01755443322' },
          { role: 'assistant', text: 'ধন্যবাদ! কোন সাইজের ঘি নিতে চান?' },
          { role: 'user', text: '৫০০ গ্রাম ১টা নিব' },
        ],
      })
    );

    assert.equal(res.status, 200);
    const parsed = await parseNdjsonWithEvents(res);
    assert.ok(parsed.finalText.includes('01755443322'));
    assert.equal(parsed.meta?.errorCode || '', '');
    assert.equal(parsed.meta?.isError, false);
  });

  it('R7: Empty live stream (without safety block) retries via runGeminiPass and returns a complete reply', async () => {
    let passCalled = 0;
    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContentStream: async () => ({
          async *[Symbol.asyncIterator]() {
            yield {
              text: '',
              candidates: [{ finishReason: 'STOP' }],
              usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 0 },
            };
          },
        }),
        generateContent: async () => {
          passCalled += 1;
          return {
            text: 'আসসালামু আলাইকুম! আমি সুরমি, Desi Ghee-এর পক্ষ থেকে আপনাকে কীভাবে সাহায্য করতে পারি?',
            candidates: [{ finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 45, candidatesTokenCount: 22 },
            functionCalls: [],
          };
        },
      },
    }) as unknown as GoogleGenAI);

    const res = await chatPost(
      buildChatRequest({
        mode: 'published',
        uiLang: 'bn',
        stream: true,
        sessionId: 'sess_rel_empty_stream_retry',
        messages: [{ role: 'user', text: 'হ্যালো' }],
      })
    );

    assert.equal(res.status, 200);
    const parsed = await parseNdjsonWithEvents(res);
    assert.equal(passCalled, 1);
    assert.ok(parsed.finalText.includes('সুরমি'));
    assert.equal(parsed.meta?.isError, false);
  });
});
