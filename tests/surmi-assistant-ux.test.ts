import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SURMI_AVATAR_URL,
  buildBehavioursPromptDirective,
  getActiveSuggestedQuestions,
  isEditableFormTarget,
  pickNextGreetingIndex,
  resolveAssistantUiConfig,
  sanitizeAvatarUrl,
  sanitizeHexColor,
} from '../src/lib/chatbot/assistantConfig';
import { DEFAULT_CHATBOT_CONFIG } from '../src/lib/chatbot/types';
import { projectPublicChatbotUiConfig } from '../src/lib/server/adminRepository';
import { GET as publicConfigGet } from '../app/api/chatbot/public-config/route';
import { buildSystemPrompt } from '../src/lib/gemini/system-instructions';
import { TEST_CONFIRMED_BATCH, TEST_CONFIRMED_STORE_SETTINGS } from './helpers/testStoreFixture';

describe('Surmi Premium Assistant Config, Security Sanitization, Greetings & AI Behaviours', () => {
  it('sanitizes avatar URLs strictly and rejects XSS / traversal / SVG payloads', () => {
    assert.equal(sanitizeAvatarUrl('/assets/images/fresh/surmi-assistant-avatar.webp'), DEFAULT_SURMI_AVATAR_URL);
    assert.equal(sanitizeAvatarUrl('https://cdn.example.com/surmi.png'), 'https://cdn.example.com/surmi.png');
    assert.equal(
      sanitizeAvatarUrl('data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='),
      'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='
    );
    assert.equal(sanitizeAvatarUrl('javascript:alert(1)'), DEFAULT_SURMI_AVATAR_URL);
    assert.equal(sanitizeAvatarUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), DEFAULT_SURMI_AVATAR_URL);
    assert.equal(sanitizeAvatarUrl('/assets/../../etc/passwd.png'), DEFAULT_SURMI_AVATAR_URL);
    assert.equal(sanitizeAvatarUrl('http://insecure.example.com/a.jpg'), DEFAULT_SURMI_AVATAR_URL);
  });

  it('sanitizes hex colors and clamps avatar sizes & greeting timers', () => {
    assert.equal(sanitizeHexColor('#155B3B', '#000000'), '#155B3B');
    assert.equal(sanitizeHexColor('red; background:url(x)', '#155B3B'), '#155B3B');
    assert.equal(sanitizeHexColor('#123', '#FAF7F2'), '#FAF7F2');

    const ui = resolveAssistantUiConfig({
      desktopAvatarSize: 180,
      mobileAvatarSize: 12,
      greetingDelaySec: 0,
      greetingIntervalSec: 999,
      primaryColor: 'not-a-hex',
      widgetPosition: 'bottom-left',
      onlineStatus: 'away',
    });
    assert.equal(ui.desktopAvatarSize, 68);
    assert.equal(ui.mobileAvatarSize, 44);
    assert.equal(ui.greetingDelaySec, 2);
    assert.equal(ui.greetingIntervalSec, 90);
    assert.equal(ui.primaryColor, '#155B3B');
    assert.equal(ui.widgetPosition, 'bottom-left');
    assert.equal(ui.onlineStatus, 'away');
  });

  it('rotates greeting indices cleanly and respects disabled rotation', () => {
    assert.equal(pickNextGreetingIndex(0, 7, true), 1);
    assert.equal(pickNextGreetingIndex(6, 7, true), 0);
    assert.equal(pickNextGreetingIndex(2, 7, false), 0);
    assert.equal(pickNextGreetingIndex(0, 1, true), 0);
  });

  it('filters and orders suggested questions by enabled state and language', () => {
    const questions = getActiveSuggestedQuestions(
      {
        suggestedQuestionsEnabled: true,
        suggestedQuestions: [
          { id: 'q1', labelBn: 'প্রশ্ন ১', labelEn: 'Question 1', enabled: false },
          { id: 'q2', labelBn: 'প্রশ্ন ২', labelEn: 'Question 2', enabled: true },
          { id: 'q3', labelBn: 'প্রশ্ন ৩', labelEn: 'Question 3', enabled: true },
        ],
      },
      'bn'
    );
    assert.deepEqual(questions, ['প্রশ্ন ২', 'প্রশ্ন ৩']);

    const disabled = getActiveSuggestedQuestions(
      { suggestedQuestionsEnabled: false },
      'en'
    );
    assert.deepEqual(disabled, []);
  });

  it('projects public UI config without leaking prompts, secrets, or private contacts', async () => {
    const ui = projectPublicChatbotUiConfig({
      ...DEFAULT_CHATBOT_CONFIG,
      customInstructions: 'SECRET_PROMPT_DO_NOT_LEAK',
      brandStory: 'PRIVATE_STORY_01788888888',
      primaryColor: '#155B3B',
    });
    const serialized = JSON.stringify(ui);
    assert.equal(serialized.includes('SECRET_PROMPT_DO_NOT_LEAK'), false);
    assert.equal(serialized.includes('01788888888'), false);
    assert.equal(ui.avatarUrl, DEFAULT_SURMI_AVATAR_URL);

    const res = await publicConfigGet(
      new Request('http://localhost:3000/api/chatbot/public-config?ui=1')
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.botName, 'Surmi');
    assert.ok(body.ui && typeof body.ui === 'object');
    const uiPayload = body.ui as Record<string, unknown>;
    assert.equal(uiPayload.avatarUrl, DEFAULT_SURMI_AVATAR_URL);
    assert.equal(uiPayload.primaryColor, '#155B3B');
    assert.equal(uiPayload.backgroundColor, '#FAF7F2');
  });

  it('injects enabled AI behaviour modes into Gemini system prompt while keeping Core Constitution intact', () => {
    const directive = buildBehavioursPromptDirective({
      welcome: true,
      helpful: true,
      curious: false,
      productExpert: true,
      salesAssistant: false,
      customerSupport: true,
      friendly: true,
    });
    assert.match(directive, /Welcome Mode/);
    assert.match(directive, /Product Expert Mode/);
    assert.equal(directive.includes('Curious Mode'), false);
    assert.equal(directive.includes('Sales Assistant Mode'), false);

    const prompt = buildSystemPrompt({
      config: {
        ...DEFAULT_CHATBOT_CONFIG,
        behaviours: {
          welcome: true,
          helpful: true,
          curious: true,
          productExpert: true,
          salesAssistant: true,
          customerSupport: true,
          friendly: true,
        },
      },
      settings: TEST_CONFIRMED_STORE_SETTINGS,
      batch: TEST_CONFIRMED_BATCH,
      replyLang: 'bn',
      matchedFaqs: [],
      matchedKbSnippets: [],
    });
    assert.match(prompt, /PROTECTED CORE CONSTITUTION/);
    assert.match(prompt, /Active Conversational Behaviours/);
    assert.match(prompt, /Product Expert Mode/);
    assert.match(prompt, /Sales Assistant Mode/);
  });

  it('detects editable form inputs for greeting pause and resolves chatWindowStyle safely', () => {
    assert.equal(isEditableFormTarget({ tagName: 'INPUT', type: 'text' }), true);
    assert.equal(isEditableFormTarget({ tagName: 'INPUT', type: 'tel' }), true);
    assert.equal(isEditableFormTarget({ tagName: 'TEXTAREA' }), true);
    assert.equal(isEditableFormTarget({ tagName: 'SELECT' }), true);
    assert.equal(isEditableFormTarget({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(isEditableFormTarget({ tagName: 'INPUT', type: 'checkbox' }), false);
    assert.equal(isEditableFormTarget({ tagName: 'BUTTON' }), false);
    assert.equal(isEditableFormTarget(null), false);

    assert.equal(resolveAssistantUiConfig({ chatWindowStyle: 'crisp' }).chatWindowStyle, 'crisp');
    assert.equal(
      resolveAssistantUiConfig({ chatWindowStyle: 'invalid' as unknown as 'warm' }).chatWindowStyle,
      'warm'
    );
  });
});
