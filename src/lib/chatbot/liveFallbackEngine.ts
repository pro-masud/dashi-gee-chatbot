import type { BatchRecord, StoreSettingsDoc } from '../storeTypes';
import { convertBanglaDigitsToEnglish, normalizeWeight } from './domain-guard';
import {
  buildContextualSuggestedReplies,
  buildProductComparisonCards,
  recommendJarVariant,
} from './intentRouter';
import {
  getMissingOrderDraftFields,
  getNextOrderSlotQuestion,
  parseVariantQuantitiesFromText,
} from './sessionStore';
import { getBusinessHoursStatus } from './security';
import { resolveConfiguredDistrictAndZone } from './orderToken';
import {
  buildStoreFactsSnapshot,
  formatZoneFee,
  getActiveApprovedClaimsText,
  type StoreFactsSnapshot,
} from './storeFacts';
import type { ChatBrainMemory } from './brain';
import {
  ALL_BD_DISTRICTS,
  resolveZoneDeliveryFeeAndEta,
} from './orderToken';
import type {
  ChatActionItem,
  ChatbotConfigDoc,
  ChatbotFaqDoc,
  OrderDraftDoc,
  ProductCardItem,
} from './types';

export interface LiveFallbackResult {
  replyText: string;
  intent: string;
  actions: ChatActionItem[];
  productCards?: ProductCardItem[];
  suggestedReplies?: string[];
  extraVerifiedAmounts?: number[];
  noVerifiedInfo?: boolean;
  factsVersion: string;
}

function cleanDigits(phone: string): string {
  const digits = String(phone || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.startsWith('01')) return `88${digits}`;
  return digits;
}

function pushAction(list: ChatActionItem[], action: ChatActionItem) {
  if (!list.some((a) => a.type === action.type && a.value === action.value)) {
    list.push(action);
  }
}

/** Closing line of a price answer; empty when the store has no free delivery offer. */
function freeDeliveryLine(facts: StoreFactsSnapshot, bn: boolean): string {
  const threshold = facts.delivery.freeDeliveryThresholdBdt;
  if (threshold <= 0) return '';
  return bn
    ? `\n\n৳${threshold} বা তার বেশি অর্ডারে সারা দেশে ডেলিভারি ফ্রি!`
    : `\n\nFree delivery nationwide on orders of ৳${threshold} or more!`;
}

function buildDeliveryOverview(facts: StoreFactsSnapshot, bn: boolean): string {
  const d = facts.delivery;
  const lang = bn ? 'bn' : 'en';
  const coreConfigured = d.insideDhakaFeeBdt !== null && d.outsideDhakaFeeBdt !== null;
  const allZones: [string, number | null, string, boolean][] = [
    [bn ? 'ঢাকা সিটির ভেতরে' : 'Inside Dhaka', d.insideDhakaFeeBdt, d.estimatedDhakaDays, true],
    [
      bn ? 'ঢাকা উপকণ্ঠ (সাভার, গাজীপুর, নারায়ণগঞ্জ)' : 'Dhaka Suburbs (Savar, Gazipur, Narayanganj)',
      d.dhakaSuburbanFeeBdt,
      d.estimatedSuburbanDays,
      false,
    ],
    [
      bn ? 'সারা বাংলাদেশ (ঢাকার বাইরে)' : 'Nationwide',
      d.outsideDhakaFeeBdt,
      d.estimatedOutsideDays,
      true,
    ],
    [
      bn ? 'পার্বত্য ও উপকূলীয় জেলা' : 'Remote / Hill & Coastal Districts',
      d.remoteDistrictFeeBdt,
      d.estimatedRemoteDays,
      false,
    ],
  ];
  const visibleZones = coreConfigured
    ? allZones.filter(([, fee, , isCore]) => isCore || fee !== null)
    : allZones;

  const lines = visibleZones.map(
    ([label, fee, eta]) => `• ${label}: ${formatZoneFee(fee, lang)}${eta ? ` (${eta})` : ''}`
  );
  if (d.freeDeliveryThresholdBdt > 0) {
    lines.push(
      bn
        ? `• ৳${d.freeDeliveryThresholdBdt} বা তার বেশি অর্ডারে ডেলিভারি ফ্রি!`
        : `• Free delivery nationwide on orders of ৳${d.freeDeliveryThresholdBdt}+!`
    );
  }
  if (!coreConfigured && visibleZones.some(([, fee]) => fee === null)) {
    lines.push(
      bn
        ? 'যে এলাকার চার্জ এখনো নির্ধারিত হয়নি, সেখানকার অর্ডারের জন্য কলব্যাক রিকোয়েস্ট করুন।'
        : 'For an area whose charge is not set yet, please request a callback to order.'
    );
  }
  const cutoff = bn ? d.cutoffNoticeBn : d.cutoffNoticeEn;
  return [bn ? 'আমাদের ডেলিভারি চার্জ ও সময়সূচী:' : 'Delivery details:', ...lines, cutoff]
    .filter(Boolean)
    .join('\n');
}

export function generateLiveFallbackReply(params: {
  userMessage: string;
  replyLang: 'bn' | 'en';
  settings: StoreSettingsDoc;
  batch: BatchRecord;
  config: ChatbotConfigDoc;
  matchedFaqs: ChatbotFaqDoc[];
  matchedFaqTopScore?: number;
  matchedKbSnippets?: { title: string; category: string; snippet: string }[];
  activeDraft?: OrderDraftDoc | null;
  memory?: ChatBrainMemory | null;
  rewrittenQuery?: string;
  facts?: StoreFactsSnapshot;
}): LiveFallbackResult {
  const { userMessage, replyLang, settings, batch, config, matchedFaqs } = params;
  const facts =
    params.facts || buildStoreFactsSnapshot({ settings, batch, config });
  const isBn = replyLang === 'bn';
  const clean = convertBanglaDigitsToEnglish(userMessage).toLowerCase().trim();
  const actions: ChatActionItem[] = [];

  const displayPhone = facts.contact.phoneConfigured
    ? facts.contact.supportPhone
    : '';
  const displayWhatsApp = facts.contact.whatsappConfigured
    ? facts.contact.whatsappNumber
    : '';
  const rawAddr = String(facts.contact.businessAddress || '').trim();
  const displayAddress =
    !rawAddr || rawAddr.toLowerCase().includes('configurable') || rawAddr.includes('@')
      ? isBn
        ? 'ঢাকা ও পাবনা, বাংলাদেশ'
        : 'Dhaka & Pabna, Bangladesh'
      : rawAddr;
  const displayEmail =
    facts.contact.supportEmail && facts.contact.supportEmail.includes('@')
      ? facts.contact.supportEmail
      : rawAddr.includes('@')
        ? rawAddr
        : '';

  const addPhoneAction = () => {
    const digits = cleanDigits(displayPhone);
    if (!digits) return;
    pushAction(actions, {
      type: 'call',
      labelEn: 'Call Support',
      labelBn: 'ফোন করুন',
      value: displayPhone,
      href: `tel:+${digits}`,
    });
  };

  const addWhatsAppAction = () => {
    const digits = cleanDigits(displayWhatsApp);
    if (!digits) return;
    const waText = encodeURIComponent(
      isBn
        ? 'আসসালামু আলাইকুম, দেশী ঘি সম্পর্কে সাহায্য চাই।'
        : 'Hello, I would like assistance with Deshi Gee.'
    );
    pushAction(actions, {
      type: 'whatsapp',
      labelEn: 'Chat on WhatsApp',
      labelBn: 'WhatsApp-এ যোগাযোগ',
      value: displayWhatsApp,
      href: `https://wa.me/${digits}?text=${waText}`,
    });
  };

  const addOrderAction = () => {
    if (!facts.orderingReady) return;
    pushAction(actions, {
      type: 'open_url',
      labelEn: 'Order Online',
      labelBn: 'অনলাইনে অর্ডার করুন',
      value: '#order',
      href: '/#order',
    });
  };

  const addTrackAction = () => {
    pushAction(actions, {
      type: 'open_url',
      labelEn: 'Track Order',
      labelBn: 'অর্ডার ট্র্যাক করুন',
      value: '/track',
      href: '/track',
    });
  };

  const explicitWeight = normalizeWeight(userMessage);
  const isAnaphoricWeightFollowup =
    /(এটা|এটার|এটির|ওটা|ওটার|সেটা|সেটার|এইটা|etar|otar|this|that|\bit\b|\bits\b)/i.test(clean);
  const detectedWeight =
    explicitWeight ||
    (isAnaphoricWeightFollowup ? params.activeDraft?.weight || params.memory?.preferredWeight || null : null);

  // Guard against false FAQ hijack on live DB truth intents (prices, stock, delivery, tracking, payment)
  const isLiveFactOrActionQuery =
    /(dg-\d+|track|ট্র্যাক|অবস্থা|status|dam|daam|price|cost|koto|taka|tka|\btk\b|দাম|মূল্য|stock|স্টক|মজুদ|delivery|shipping|courier|ডেলিভারি|কুরিয়ার|কুরিয়ার|চার্জ|payment|bkash|nagad|cod|পেমেন্ট|বিকাশ|নগদ|order|অর্ডার|cancel|বাতিল|ক্যানসেল|return|refund|রিটার্ন|রিফান্ড)/i.test(
      clean
    );

  // 1. Matched verified FAQs / Brain-learned entries or KB snippets from hybrid RAG
  if (matchedFaqs.length > 0) {
    const topFaq = matchedFaqs[0];
    const faqText = topFaq.answer.trim();
    const isStrongOrBrainFaq =
      topFaq.category === 'Brain Learned' || (params.matchedFaqTopScore ?? 0.5) >= 0.45;
    const allowFaqBeforeLiveRule = !isLiveFactOrActionQuery || (topFaq.category === 'Brain Learned' && (params.matchedFaqTopScore ?? 0) >= 0.55);
    if (faqText.length > 10 && isStrongOrBrainFaq && allowFaqBeforeLiveRule) {
      addWhatsAppAction();
      addOrderAction();
      return {
        replyText: faqText,
        intent: topFaq.category === 'Brain Learned' ? 'brain_learned_matched' : 'faq_matched',
        actions,
        suggestedReplies: buildContextualSuggestedReplies('product_question', replyLang, params.activeDraft),
        factsVersion: facts.factsVersion,
      };
    }
  }

  if (params.matchedKbSnippets && params.matchedKbSnippets.length > 0 && !isLiveFactOrActionQuery) {
    const topKb = params.matchedKbSnippets[0];
    if (topKb.snippet.trim().length > 12) {
      addWhatsAppAction();
      return {
        replyText: topKb.snippet.trim().slice(0, 520),
        intent: 'kb_matched',
        actions,
        suggestedReplies: buildContextualSuggestedReplies('product_question', replyLang, params.activeDraft),
        factsVersion: facts.factsVersion,
      };
    }
  }

  // 1b. Draft explicitly cancelled by customer
  if (params.activeDraft && params.activeDraft.state === 'cancelled') {
    addOrderAction();
    addWhatsAppAction();
    return {
      replyText: isBn
        ? 'আপনার চলমান অর্ডার ড্রাফটটি বাতিল করা হয়েছে। অন্য কোনো প্রশ্ন থাকলে বা পরে নতুন করে অর্ডার করতে চাইলে জানাবেন।'
        : 'Your in-progress order draft has been cancelled. Let me know if you have any questions or want to start a fresh order later.',
      intent: 'order',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('default', replyLang, null),
      factsVersion: facts.factsVersion,
    };
  }

  // 2. Active Order Draft Slot Guidance (never re-asks already collected slots and never hijacks general questions)
  const isGeneralQuestionDuringDraft =
    /(how\s+much|dam|daam|price|cost|koto|taka|tka|\btk\b|দাম|মূল্য|কত|delivery|ডেলিভারি|track|ট্র্যাক|khanti|khati|pure|খাঁটি|আসল|storage|সংরক্ষণ|মেয়াদ|মেয়াদ|stock|স্টক|মজুদ|offer|discount|coupon|অফার|ছাড়|ছাড়|কুপন|return|refund|রিটার্ন|রিফান্ড|hours|khola|খোলা|contact|যোগাযোগ|whatsapp|হোয়াটসঅ্যাপ|baccha|baby|jome|ranna|cooking|thanks|thank\s*you|dhonnobad|ধন্যবাদ|how\s+to\s+order|kivabe\s+order|কিভাবে\s+অর্ডার|কীভাবে\s+অর্ডার)/i.test(
      clean
    ) ||
    (/(payment|পেমেন্ট|bkash|বিকাশ|নগদ|nagad|cod)/i.test(clean) &&
      /(kivabe|kibhabe|kemne|how|ki|কিভাবে|কীভাবে|কী|কি|পদ্ধতি|option)/i.test(clean));

  if (
    params.activeDraft &&
    params.activeDraft.state === 'collecting_details' &&
    !isGeneralQuestionDuringDraft
  ) {
    const missing = getMissingOrderDraftFields(params.activeDraft);
    const nextQuestion = getNextOrderSlotQuestion(missing[0], replyLang, params.activeDraft, settings);
    addWhatsAppAction();
    return {
      replyText: nextQuestion,
      intent: 'order',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('order', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 3. Variant Recommendation / Comparison
  if (
    /(recommend|suggest|which\s*(size|jar|one)|best\s*for|compare|comparison|family|trial|first\s*time|gift|কোনটা|কোন\s*সাইজ|ভাল\s*হবে|ভালো\s*হবে|সাজেস্ট|তুলনা|পরিবার|গিফট)/i.test(
      clean
    )
  ) {
    const rec = recommendJarVariant(
      {
        purpose: clean,
        isFirstTime: /(trial|first|try|প্রথম|ট্রায়াল|ট্রায়াল)/i.test(clean),
      },
      settings
    );

    if (!facts.orderingReady || rec.priceBdt <= 0) {
      addWhatsAppAction();
      return {
        replyText: isBn
          ? `পাবনার খাঁটি দেশী গাওয়া ঘিয়ের বর্তমান ব্যাচের মূল্য ও ডেলিভারি চার্জ নির্ধারণের কাজ চলছে। চূড়ান্ত হওয়ার সাথে সাথেই অর্ডার গ্রহণ শুরু হবে। যেকোনো তথ্যের জন্য সরাসরি আমাদের সাথে যোগাযোগ করতে পারেন।`
          : `Prices and availability for our authentic Pabna Deshi Ghee are currently being finalized. Please contact us via WhatsApp for any queries.`,
        intent: 'recommendation',
        actions,
        suggestedReplies: buildContextualSuggestedReplies('recommendation', replyLang, params.activeDraft),
        factsVersion: facts.factsVersion,
      };
    }

    const cards = buildProductComparisonCards(settings, rec.recommendedWeight, {
      en: rec.reasonEn,
      bn: rec.reasonBn,
    });
    addOrderAction();
    addWhatsAppAction();
    // A threshold of 0 means the store has no free delivery offer at all.
    const hasFreeOffer = rec.freeDeliveryThresholdBdt > 0;
    const freeNoteBn = !hasFreeOffer
      ? ''
      : rec.qualifiesFreeDelivery
      ? `এবং এটি সরাসরি ফ্রি ডেলিভারি (৳${rec.freeDeliveryThresholdBdt}+) সুবিধা পায়।`
      : `আরো ৳${rec.shortfallForFreeDeliveryBdt} বা তার বেশি যোগ করলে সারা দেশে ডেলিভারি ফ্রি হবে।`;
    const freeNoteEn = !hasFreeOffer
      ? ''
      : rec.qualifiesFreeDelivery
      ? `It also qualifies directly for free nationwide delivery (৳${rec.freeDeliveryThresholdBdt}+).`
      : `Add ৳${rec.shortfallForFreeDeliveryBdt} or more to unlock free nationwide delivery.`;

    return {
      replyText: isBn
        ? `আপনার জন্য **${rec.recommendedWeight}** দেশী ঘিয়ের জার (৳${rec.priceBdt}, স্টকে ${rec.stockJars}টি) সবচেয়ে উপযুক্ত হবে। ${rec.reasonBn} ${freeNoteBn}`
        : `I recommend the **${rec.recommendedWeight}** Deshi Gee jar (৳${rec.priceBdt}, ${rec.stockJars} in stock). ${rec.reasonEn} ${freeNoteEn}`,
      intent: 'recommendation',
      actions,
      productCards: cards,
      suggestedReplies: buildContextualSuggestedReplies('recommendation', replyLang, params.activeDraft),
      extraVerifiedAmounts:
        rec.shortfallForFreeDeliveryBdt > 0 ? [rec.shortfallForFreeDeliveryBdt] : [],
      factsVersion: facts.factsVersion,
    };
  }

  const rawBotName = String(config.botName || 'Surmi').trim() || 'Surmi';
  const botDisplayBn =
    rawBotName.toLowerCase() === 'surmi' ? 'সুরমী (Surmi)' : rawBotName;

  // 3b. Bot Identity / Name ("tomar nam ki?", "what is your name?", "who are you?", "surmi")
  if (
    /(\b(?:your\s+name|who\s+are\s+you|tomar\s+naa?m|apnar\s+naa?m|tumi\s+ke|apni\s+ke)\b|তোমার\s*নাম|আপনার\s*নাম|তুমি\s*কে|আপনি\s*কে)/i.test(
      clean
    ) &&
    !/(dam|daam|price|cost|koto|order|delivery|track|দাম|অর্ডার|ডেলিভারি)/i.test(clean)
  ) {
    addOrderAction();
    addWhatsAppAction();
    return {
      replyText: isBn
        ? `আমার নাম **${botDisplayBn}**—আমি Deshi Gee-এর ভার্চুয়াল সাপোর্ট সহকারী। আমাদের পাবনার খাঁটি গাওয়া ঘিয়ের দাম, সাইজ, ডেলিভারি, ট্র্যাকিং বা অর্ডার নিয়ে আপনাকে সাহায্য করতে সবসময় আছি। কীভাবে সাহায্য করতে পারি?`
        : `My name is **${rawBotName}**—I'm the Deshi Gee virtual support assistant. I can help you with our Pabna cow ghee prices, jar sizes, delivery charges, order tracking, or placing an order. How can I help you today?`,
      intent: 'greeting',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('greeting', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 4. Greetings & Courtesy (only reply "Wa Alaikum Assalam" when customer actually said salam!)
  if (
    /(\b(?:assalamu|salam|hello|hi|hey|valo|bhalo|surmi)\b|সালাম|হ্যালো|হাই|কেমন আছেন|সুরমী|সুরমি)/i.test(clean) &&
    !/(dam|daam|price|cost|koto|order|delivery|track|nibo|nebo|lagbe|kinbo|দাম|অর্ডার|ডেলিভারি|নিব|লাগবে)/i.test(clean)
  ) {
    addOrderAction();
    addWhatsAppAction();
    const saidSalam = /(assalamu|salam|সালাম)/i.test(clean);
    const bnGreeting = saidSalam
      ? 'ওয়ালাইকুম আসসালাম!'
      : 'আসসালামু আলাইকুম!';
    const enGreeting = saidSalam
      ? 'Wa Alaikum Assalam!'
      : 'Hello!';
    return {
      replyText: isBn
        ? `${bnGreeting} আমি **${botDisplayBn}**, Deshi Gee-তে আপনাকে স্বাগতম। আমাদের পাবনার ঐতিহ্যবাহী কাঠের বিলোনার খাঁটি গাওয়া ঘিয়ের দাম, সাইজ, ডেলিভারি বা অর্ডার নিয়ে যেকোনো প্রশ্ন করতে পারেন। কীভাবে সাহায্য করতে পারি?`
        : `${enGreeting} I'm **${rawBotName}**, welcome to Deshi Gee. I can help you with our Pabna bilona cow ghee prices, jar sizes, delivery charges, or placing an order. How can I assist you today?`,
      intent: 'greeting',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('greeting', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 4b. Thanks / Acknowledgement / Goodbye
  if (
    /^(?:thanks|thank\s*you|thx|ty|dhonnobad|shukriya|ok\s*thanks|okay\s*thanks|bye|goodbye|allah\s*hafez|khoda\s*hafez|ধন্যবাদ|অনেক\s*ধন্যবাদ|শুকরিয়া|শুকরিয়া|আল্লাহ\s*হাফেজ|খোদা\s*হাফেজ|ঠিক\s*আছে\s*ধন্যবাদ)[\s!.।]*$/i.test(
      clean
    )
  ) {
    addOrderAction();
    addWhatsAppAction();
    return {
      replyText: isBn
        ? 'আপনাকেও অসংখ্য ধন্যবাদ! Deshi Gee-এর সাথে থাকার জন্য কৃতজ্ঞতা। যেকোনো সময় ঘি অর্ডার বা তথ্যের প্রয়োজনে এখানে মেসেজ দিন।'
        : 'You are very welcome! Thank you for choosing Deshi Gee. Feel free to message anytime if you need help or want to place an order.',
      intent: 'greeting',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('default', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 5. Payment methods (COD, bKash, Nagad — never mention 0% discount!)
  if (/(payment|cod|cash on delivery|পেমেন্ট|ক্যাশ অন|ক্যাশঅন|বিকাশ|নগদ|bkash|nagad)/i.test(clean)) {
    addWhatsAppAction();
    addOrderAction();
    const advDiscountBn =
      facts.payments.advanceDiscountPct > 0
        ? ` অগ্রিম পেমেন্টে ${facts.payments.advanceDiscountPct}% বিশেষ মূল্যছাড় সুবিধা রয়েছে।`
        : '';
    const advDiscountEn =
      facts.payments.advanceDiscountPct > 0
        ? ` Advance payment includes a ${facts.payments.advanceDiscountPct}% special discount.`
        : '';
    const mfsNumbersBn = [
      facts.payments.bkashConfigured ? `bKash: ${facts.payments.bkashNumber}` : '',
      facts.payments.nagadConfigured ? `Nagad: ${facts.payments.nagadNumber}` : '',
    ]
      .filter(Boolean)
      .join(' | ');
    const mfsLineBn = mfsNumbersBn
      ? `২. বিকাশ ও নগদ (${mfsNumbersBn}): অগ্রিম পেমেন্টের মাধ্যমে অর্ডার কনফার্ম করতে পারবেন।${advDiscountBn}`
      : `২. বিকাশ ও নগদ: অগ্রিম পেমেন্টের মাধ্যমেও অর্ডার কনফার্ম করতে পারবেন (চেকআউটে বা সাপোর্ট থেকে নম্বর জেনে নিন)।${advDiscountBn}`;
    const mfsLineEn = mfsNumbersBn
      ? `2. bKash / Nagad (${mfsNumbersBn}): Advance payment option available.${advDiscountEn}`
      : `2. bKash / Nagad: Advance payment is also supported—confirm the receiving number at checkout or via WhatsApp.${advDiscountEn}`;

    return {
      replyText: isBn
        ? `পেমেন্ট পদ্ধতিসমূহ:\n১. ক্যাশ অন ডেলিভারি (COD): সারা দেশে পণ্য হাতে পেয়ে ডেলিভারিম্যানের সামনে জার দেখে নিশ্চিন্তে মূল্য পরিশোধ করুন।\n${mfsLineBn}\n\nনিরাপত্তার স্বার্থে কখনোই কারো সাথে আপনার বিকাশ বা নগদ পিন (PIN) বা OTP শেয়ার করবেন না।`
        : `Payment options:\n1. Cash on Delivery (COD) across all 64 districts in Bangladesh.\n${mfsLineEn}\n\nNever share your PIN or OTP with anyone.`,
      intent: 'payment',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('delivery', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 6. Delivery & Shipping details (check mentioned or remembered district first!)
  const isStorageOrExpiryQuery = /(সংরক্ষণ|মেয়াদ|মেয়াদ|shelf|expir|রাখব|নষ্ট)/i.test(clean);
  if (
    !isStorageOrExpiryQuery &&
    (/(delivery|shipping|courier|ডেলিভারি|কুরিয়ার|কুরিয়ার|পৌঁছাবে|পৌছাবে|pathaben|কয়দিন|কতদিন|koto\s*din)/i.test(clean) ||
      (clean.includes('চার্জ') && !clean.includes('দাম')))
  ) {
    // Handle direct "outside dhaka / dhakar baire" vs "inside dhaka / dhakay / dhakate" phrasing
    if (/(outside\s*dhaka|dhaka\s*r\s*baire|dhakar\s*baire|ঢাকার\s*বাইরে)/i.test(clean)) {
      if (facts.delivery.outsideDhakaFeeBdt !== null) {
        addOrderAction();
        addWhatsAppAction();
        const eta = facts.delivery.estimatedOutsideDays
          ? ` (${facts.delivery.estimatedOutsideDays})`
          : '';
        return {
          replyText: isBn
            ? `ঢাকার বাইরে সারা বাংলাদেশে ডেলিভারি চার্জ **৳${facts.delivery.outsideDhakaFeeBdt}**${eta}।${freeDeliveryLine(facts, true)}`
            : `Delivery outside Dhaka (nationwide) is **৳${facts.delivery.outsideDhakaFeeBdt}**${eta}.${freeDeliveryLine(facts, false)}`,
          intent: 'delivery',
          actions,
          suggestedReplies: buildContextualSuggestedReplies('delivery', replyLang, params.activeDraft),
          factsVersion: facts.factsVersion,
        };
      }
    }

    // Check if the customer mentioned a misspelled or valid district (English, Banglish, or Bangla)
    const candidateTokens = userMessage
      .replace(/[^A-Za-z\u0980-\u09FF\s'-]/g, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3);
    let matchedDistrictName = '';
    if (/(dhakay|dhakate|dhaka\s*te|ঢাকায়|ঢাকায়|ঢাকাতে)/i.test(clean) && !/(বাইরে|baire|outside)/i.test(clean)) {
      matchedDistrictName = 'Dhaka';
    }
    for (const token of candidateTokens) {
      if (matchedDistrictName) break;
      const check = resolveConfiguredDistrictAndZone(token);
      if (check.needsClarification && check.suggestedDistrict) {
        addOrderAction();
        addWhatsAppAction();
        return {
          replyText: isBn
            ? `আপনি কি **${check.suggestedDistrict}** জেলা বোঝাতে চেয়েছেন? সঠিক ডেলিভারি জোন ও চার্জ নিশ্চিত করার আগে অনুগ্রহ করে জেলার নামটি নিশ্চিত করুন।`
            : `Did you mean **${check.suggestedDistrict}**? Please confirm your district name so I can verify the exact delivery zone and fee.`,
          intent: 'delivery_clarification',
          actions,
          suggestedReplies: [
            isBn
              ? `হ্যাঁ, ${check.suggestedDistrict}`
              : `Yes, ${check.suggestedDistrict}`,
            ...(buildContextualSuggestedReplies('delivery', replyLang, params.activeDraft) || []).slice(0, 2),
          ],
          factsVersion: facts.factsVersion,
        };
      }
      if (
        check.valid &&
        (ALL_BD_DISTRICTS.some((d) => d.toLowerCase() === token.toLowerCase()) ||
          /[\u0980-\u09FF]/.test(token) ||
          /^(chittagong|ctg|comilla|bogra|jessore|barisal|savar|gazipur|narayanganj)$/i.test(token))
      ) {
        matchedDistrictName = check.canonicalDistrict;
      }
    }

    const contextDistrict =
      matchedDistrictName ||
      (/(ওখানে|সেখানে|okhane|sekhane|\bthere\b|আমার এলাকায়|আমার এলাকায়|আমার জেলায়|আমার জেলায়|কয়দিন|কতদিন|koto\s*din)/i.test(clean)
        ? params.activeDraft?.district || params.memory?.preferredDistrict || ''
        : '');
    if (contextDistrict) {
      const resolved = resolveConfiguredDistrictAndZone(contextDistrict);
      if (resolved.valid) {
        const feeAndEta = resolveZoneDeliveryFeeAndEta(settings, resolved.deliveryZone);
        const effectiveFee =
          feeAndEta.feeBdt !== null
            ? feeAndEta.feeBdt
            : resolved.deliveryZone !== 'dhaka' && facts.delivery.outsideDhakaFeeBdt !== null
              ? facts.delivery.outsideDhakaFeeBdt
              : null;
        if (effectiveFee !== null) {
          addOrderAction();
          addWhatsAppAction();
          const etaPartBn = feeAndEta.etaText ? ` (সম্ভাব্য সময়: ${feeAndEta.etaText})` : '';
          const etaPartEn = feeAndEta.etaText ? ` (estimated time: ${feeAndEta.etaText})` : '';
          return {
            replyText: isBn
              ? `${resolved.canonicalDistrict} জেলায় ডেলিভারি চার্জ **৳${effectiveFee}**${etaPartBn}।${freeDeliveryLine(facts, true)}`
              : `Delivery to ${resolved.canonicalDistrict} is **৳${effectiveFee}**${etaPartEn}.${freeDeliveryLine(facts, false)}`,
            intent: 'delivery',
            actions,
            suggestedReplies: buildContextualSuggestedReplies('delivery', replyLang, params.activeDraft),
            factsVersion: facts.factsVersion,
          };
        }
      }
    }

    addOrderAction();
    addWhatsAppAction();
    return {
      replyText: buildDeliveryOverview(facts, isBn),
      intent: 'delivery',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('delivery', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 6b. Pre-dispatch Order Cancel / Edit Address Guidance
  if (
    /(cancel\s*(my\s*)?order|change\s*(my\s*)?(delivery\s*)?address|edit\s*(my\s*)?address|অর্ডার\s*বাতিল|অর্ডার\s*ক্যানসেল|ঠিকানা\s*পরিবর্তন)/i.test(
      clean
    )
  ) {
    addTrackAction();
    addWhatsAppAction();
    return {
      replyText: isBn
        ? `আপনার অর্ডারটি যদি এখনো প্রসেসিং বা শিপড না হয়ে থাকে (অবস্থা pending বা confirmed থাকে), তবে আপনি Order Tracker-এ গিয়ে Order ID (যেমন DG-10421) ও মোবাইল নম্বর দিয়ে ঠিকানা পরিবর্তন বা অর্ডার বাতিল করতে পারবেন।`
        : `If your order is still pre-dispatch (status pending or confirmed), you can update your delivery address or cancel it directly in the Order Tracker using your Order ID (e.g. DG-10421) and checkout phone number.`,
      intent: 'order_manage',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('tracking', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 7. Price inquiry (specific weight or all weights)
  if (
    /(how\s+much|dam|daam|price|cost|taka|tka|rate|দাম|মূল্য|টাকা|দর|প্রাইস|\btk\b)/i.test(clean) ||
    (detectedWeight && /(koto|কত|দাম|price|how\s+much|cost)/i.test(clean))
  ) {
    addOrderAction();
    addWhatsAppAction();

    const allPricesZero =
      facts.pricesBdt['500g'] <= 0 &&
      facts.pricesBdt['1kg'] <= 0;

    if (!facts.orderingReady || allPricesZero) {
      return {
        replyText: isBn
          ? `পাবনার ঐতিহ্যবাহী কাঠের বিলোনার খাঁটি গাওয়া ঘিয়ের বর্তমান ব্যাচের মূল্য ও ডেলিভারি চার্জ নির্ধারণের কাজ চলছে। চূড়ান্ত হওয়ার সাথে সাথেই ওয়েবসাইটে ও চ্যাটে প্রকাশ করা হবে। কোনো প্রশ্ন থাকলে সরাসরি আমাদের সাথে যোগাযোগ করতে পারেন।`
          : `Prices and delivery charges for our authentic Pabna Deshi Ghee are currently being finalized by the owner. They will be updated shortly.`,
        intent: 'pricing',
        actions,
        suggestedReplies: buildContextualSuggestedReplies('pricing', replyLang, params.activeDraft),
        factsVersion: facts.factsVersion,
      };
    }

    const cards = buildProductComparisonCards(settings, detectedWeight || '500g');

    // Multi-jar or mixed quantity price calculation (e.g., "2kg dam koto?", "3ta 500g er dam koto?", "1.5kg koto?")
    const parsedMix = parseVariantQuantitiesFromText(userMessage);
    const q500 = parsedMix.qty500g || 0;
    const q1k = parsedMix.qty1kg || 0;
    const totalJarsQuoted = q500 + q1k;
    if (totalJarsQuoted >= 2 || (q500 > 0 && q1k > 0)) {
      const subtotal = q500 * facts.pricesBdt['500g'] + q1k * facts.pricesBdt['1kg'];
      if (subtotal > 0) {
        const partsBn: string[] = [];
        const partsEn: string[] = [];
        if (q500 > 0) {
          partsBn.push(`${q500}টি ৫০০ গ্রাম (৳${q500 * facts.pricesBdt['500g']})`);
          partsEn.push(`${q500}× 500g (৳${q500 * facts.pricesBdt['500g']})`);
        }
        if (q1k > 0) {
          partsBn.push(`${q1k}টি ১ কেজি (৳${q1k * facts.pricesBdt['1kg']})`);
          partsEn.push(`${q1k}× 1kg (৳${q1k * facts.pricesBdt['1kg']})`);
        }
        const extraAmounts = [
          subtotal,
          q500 > 0 ? q500 * facts.pricesBdt['500g'] : 0,
          q1k > 0 ? q1k * facts.pricesBdt['1kg'] : 0,
        ].filter((n) => n > 0);
        return {
          replyText: isBn
            ? `${partsBn.join(' + ')} ঘিয়ের মোট মূল্য **৳${subtotal}** (ডেলিভারি চার্জ ছাড়া)।${freeDeliveryLine(facts, true)}`
            : `Total for ${partsEn.join(' + ')} is **৳${subtotal}** (excluding delivery charge).${freeDeliveryLine(facts, false)}`,
          intent: 'pricing',
          actions,
          productCards: cards,
          suggestedReplies: buildContextualSuggestedReplies('pricing', replyLang, params.activeDraft),
          extraVerifiedAmounts: extraAmounts,
          factsVersion: facts.factsVersion,
        };
      }
    }

    if (detectedWeight === '500g') {
      return {
        replyText: isBn
          ? `আমাদের ৫০০ গ্রাম (500g) পারিবারিক সাইজের দেশী ঘিয়ের জারটির মূল্য ৳${facts.pricesBdt['500g']}। বর্তমান স্টকে ${facts.stockJars['500g']}টি জার উপলব্ধ আছে।${freeDeliveryLine(facts, true)}`
          : `Our 500g Family Kitchen Deshi Gee jar is priced at ৳${facts.pricesBdt['500g']} (${facts.stockJars['500g']} jars in stock).${freeDeliveryLine(facts, false)}`,
        intent: 'pricing',
        actions,
        productCards: cards,
        suggestedReplies: buildContextualSuggestedReplies('pricing', replyLang, params.activeDraft),
        factsVersion: facts.factsVersion,
      };
    }
    if (detectedWeight === '1kg') {
      return {
        replyText: isBn
          ? `আমাদের ১ কেজি (1kg) দেশী ঘিয়ের জারটির মূল্য ৳${facts.pricesBdt['1kg']}। বর্তমান স্টকে ${facts.stockJars['1kg']}টি জার উপলব্ধ আছে।${freeDeliveryLine(facts, true)}`
          : `Our 1kg Deshi Gee jar is priced at ৳${facts.pricesBdt['1kg']} (${facts.stockJars['1kg']} jars in stock).${freeDeliveryLine(facts, false)}`,
        intent: 'pricing',
        actions,
        productCards: cards,
        suggestedReplies: buildContextualSuggestedReplies('pricing', replyLang, params.activeDraft),
        factsVersion: facts.factsVersion,
      };
    }

    return {
      replyText: isBn
        ? `পাবনার ঐতিহ্যবাহী কাঠের বিলোনার গাওয়া ঘিয়ের বর্তমান মূল্য তালিকা:\n• ৫০০ গ্রাম: ৳${facts.pricesBdt['500g']} (স্টক: ${facts.stockJars['500g']}টি)\n• ১ কেজি: ৳${facts.pricesBdt['1kg']} (স্টক: ${facts.stockJars['1kg']}টি)${freeDeliveryLine(facts, true)}`
        : `Current prices for Pabna Grass-Fed Bilona Cow Ghee:\n• 500g: ৳${facts.pricesBdt['500g']} (${facts.stockJars['500g']} in stock)\n• 1kg: ৳${facts.pricesBdt['1kg']} (${facts.stockJars['1kg']} in stock)${freeDeliveryLine(facts, false)}`,
      intent: 'pricing',
      actions,
      productCards: cards,
      suggestedReplies: buildContextualSuggestedReplies('pricing', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 7b. Offers, Discounts, Coupons & Free Delivery Inquiry
  if (/(offer|discount|coupon|promo|free\s*delivery|ছাড়|ছাড়|অফার|কুপন|ডিসকাউন্ট|ফ্রি\s*ডেলিভারি)/i.test(clean)) {
    addOrderAction();
    addWhatsAppAction();
    const offerLinesBn: string[] = [];
    const offerLinesEn: string[] = [];
    if (facts.delivery.freeDeliveryThresholdBdt > 0) {
      offerLinesBn.push(`• ৳${facts.delivery.freeDeliveryThresholdBdt} বা তার বেশি অর্ডারে সারা দেশে ফ্রি ডেলিভারি।`);
      offerLinesEn.push(`• Free nationwide delivery on orders of ৳${facts.delivery.freeDeliveryThresholdBdt}+.`);
    }
    if (facts.payments.advanceDiscountPct > 0) {
      offerLinesBn.push(`• bKash বা Nagad-এ অগ্রিম পেমেন্টে ${facts.payments.advanceDiscountPct}% বিশেষ ছাড়।`);
      offerLinesEn.push(`• ${facts.payments.advanceDiscountPct}% special discount on bKash/Nagad advance payment.`);
    }
    if (config.currentOffers && config.currentOffers.trim().length > 4) {
      offerLinesBn.push(`• ${config.currentOffers.trim()}`);
      offerLinesEn.push(`• ${config.currentOffers.trim()}`);
    }
    const replyText =
      offerLinesBn.length > 0
        ? isBn
          ? `বর্তমান চলমান অফারসমূহ:\n${offerLinesBn.join('\n')}\n\nআপনার কাছে কোনো কুপন কোড থাকলে সেটি লিখে দিলে এখনই যাচাই করে দিতে পারি।`
          : `Current active offers:\n${offerLinesEn.join('\n')}\n\nIf you have a promo coupon code, share it here and I can verify it for you.`
        : isBn
          ? `এই মুহূর্তে আলাদা কোনো ডিসকাউন্ট অফার চালু নেই—আমাদের বর্তমান মূল্য ৫০০ গ্রাম ৳${facts.pricesBdt['500g']} এবং ১ কেজি ৳${facts.pricesBdt['1kg']}। আপনার কাছে কোনো কুপন কোড থাকলে অর্ডারের সময় ব্যবহার করতে পারবেন।`
          : `There are no special promotional discounts active right now—current prices are 500g ৳${facts.pricesBdt['500g']} and 1kg ৳${facts.pricesBdt['1kg']}. If you have a valid coupon code, you can apply it during checkout.`;

    return {
      replyText,
      intent: 'offers',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('pricing', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 8. Size & Packaging inquiry
  if (/(size|sizes|weight|weights|সাইজ|ওজন|বয়াম|বয়াম|boyaam|boyam|জার|প্যাকেট|বোতল|variant)/i.test(clean)) {
    addOrderAction();
    addWhatsAppAction();
    const p500Bn = facts.pricesBdt['500g'] > 0 ? ` (৳${facts.pricesBdt['500g']})` : '';
    const p1kgBn = facts.pricesBdt['1kg'] > 0 ? ` (৳${facts.pricesBdt['1kg']})` : '';
    const p500En = facts.pricesBdt['500g'] > 0 ? ` (৳${facts.pricesBdt['500g']})` : '';
    const p1kgEn = facts.pricesBdt['1kg'] > 0 ? ` (৳${facts.pricesBdt['1kg']})` : '';
    return {
      replyText: isBn
        ? `Deshi Gee ২টি এয়ারটাইট সিলযুক্ত জারে পাওয়া যায়:\n১. ৫০০ গ্রাম — নিয়মিত পারিবারিক সাইজ${p500Bn}\n২. ১ কেজি — বড় সাশ্রয়ী সাইজ${p1kgBn}\n\nসবগুলো জার পরিষ্কার অ্যাপোথেকারি বয়ামে সিল করা হয়। আপনি কোন সাইজটি নিতে চান?`
        : `Deshi Gee is available in 2 sealed apothecary jar sizes:\n1. 500g — Family Kitchen Jar${p500En}\n2. 1kg — Household Reserve Jar${p1kgEn}\n\nEach jar is poured warm and sealed with an airtight tamper-evident closure.`,
      intent: 'pricing',
      actions,
      productCards: buildProductComparisonCards(settings, '500g'),
      suggestedReplies: buildContextualSuggestedReplies('pricing', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 9. Stock check
  if (/(stock|স্টক|মজুদ|available|পাওয়া যাবে|পাওয়া যাবে|ase naki|ache naki)/i.test(clean)) {
    addOrderAction();
    const batchLabelBn = facts.activeBatch.batchCode ? ` (${facts.activeBatch.batchCode})` : '';
    const batchLabelEn = facts.activeBatch.batchCode ? ` for Batch ${facts.activeBatch.batchCode}` : '';
    return {
      replyText: isBn
        ? `বর্তমান ব্যাচের${batchLabelBn} লাইভ স্টক:\n• ৫০০ গ্রাম: ${facts.stockJars['500g']}টি জার উপলব্ধ\n• ১ কেজি: ${facts.stockJars['1kg']}টি জার উপলব্ধ\n\nআপনার প্রয়োজনীয় সাইজ এখনই অর্ডার করে নিশ্চিত করতে পারেন।`
        : `Live stock${batchLabelEn}:\n• 500g: ${facts.stockJars['500g']} jars\n• 1kg: ${facts.stockJars['1kg']} jars`,
      intent: 'stock',
      actions,
      productCards: buildProductComparisonCards(settings),
      suggestedReplies: buildContextualSuggestedReplies('stock', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 10. Craft, Ingredients & Bilona Process
  if (
    /(pure|purity|khanti|খাঁটি|আসল|ভেজাল|উপাদান|উপকরন|বানান|তৈরি|দই|বিলোনা|গাওয়া|bilona|curd|dahi|doi|danadar|দানা|makkhan|মাখন|butter|ঘি কি|ঘিয়ের সুবাস|cooking|halua|polao|paratha)/i.test(
      clean
    )
  ) {
    addOrderAction();
    addWhatsAppAction();
    const activeApproved = getActiveApprovedClaimsText(config);
    const noPreservativeClauseEn = activeApproved.includes('preservative')
      ? 'No vegetable oils, vanaspati, or preservatives added.'
      : 'Slow-clarified in small batches with full batch traceability.';
    const noPreservativeClauseBn = activeApproved.includes('preservative')
      ? 'কোনো ভেজিটেবল অয়েল, ডালডা বা প্রিজারভেটিভ ছাড়াই তৈরি।'
      : 'ছোট ছোট ব্যাচে মৃদু আঁচে যত্নসহকারে প্রস্তুত ও ব্যাচ-ট্রেসেবল।';

    const craftBatchBn = facts.activeBatch.batchCode ? ` (${facts.activeBatch.batchCode})` : '';
    const craftBatchEn = facts.activeBatch.batchCode ? ` (Batch ${facts.activeBatch.batchCode})` : '';
    return {
      replyText: isBn
        ? `Deshi Gee তৈরি ও উপাদান সংক্রান্ত তথ্য${craftBatchBn}:\n• পাবনার গ্রাস-ফেড দেশী গরুর দুধ মাটির হাঁড়িতে দই পেতে কাঠের বিলোনায় মন্থন করে মাখন তোলা হয়।\n• মৃদু আঁচে জ্বাল দিয়ে তৈরি হয় প্রাকৃতিক দানাদার টেক্সচার ও ঐতিহ্যবাহী সুবাস।\n• ${noPreservativeClauseBn}`
        : `Deshi Gee Craft & Ingredients${craftBatchEn}:\n• Single-origin Pabna grass-fed cow milk cultured overnight into whole curd in earthen clay pots and churned by traditional wooden bilona to separate cultured makkhan.\n• Slow-simmered for coarse granular (danadar) texture and rich aroma.\n• ${noPreservativeClauseEn}`,
      intent: 'product_question',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('product_question', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 10b. Seasonal Texture (Winter Crystallization / Summer Liquid) & Everyday Usage / Kids / Cooking
  if (
    /(jome|জমে|জমাট|winter|শীত|summer|গরম|liquid|তরল|baccha|bacha|baby|kids|child|বাচ্চা|শিশু|ranna|রান্না|khawar|খাওয়া|খাওয়া|khichuri|খিচুড়ি|খিচুড়ি|bhaat|ভাত|roti|রুটি|taste|স্বাদ|smell|aroma|গন্ধ|সুবাস|color|colour|রঙ|রং|upokarita|উপকারিতা|benefit)/i.test(
      clean
    )
  ) {
    addOrderAction();
    addWhatsAppAction();
    if (/(jome|জমে|জমাট|winter|শীত|summer|গরম|liquid|তরল)/i.test(clean)) {
      return {
        replyText: isBn
          ? `প্রাকৃতিক গাওয়া ঘিয়ের বৈশিষ্ট্যই হলো শীত বা ঠান্ডা আবহাওয়ায় তা প্রাকৃতিকভাবে দানাদার (জমাট) হয়ে যায়, আর গরমের সময় সোনালি তরল হয়ে থাকে। দুটো অবস্থাই খাঁটি দেশী ঘিয়ের স্বাভাবিক প্রাকৃতিক ধর্ম—স্বাদ ও মান একই থাকে।`
          : `Natural bilona cow ghee naturally crystallizes into a coarse danadar texture in cooler weather and turns clear golden liquid in warm temperatures. Both seasonal textures are completely normal.`,
        intent: 'product_question',
        actions,
        suggestedReplies: buildContextualSuggestedReplies('product_question', replyLang, params.activeDraft),
        factsVersion: facts.factsVersion,
      };
    }
    if (/(baccha|bacha|baby|kids|child|বাচ্চা|শিশু)/i.test(clean)) {
      return {
        replyText: isBn
          ? `আমাদের পাবনার ঐতিহ্যবাহী গাওয়া ঘি সাধারণ পারিবারিক খাবারে (যেমন ভাত, খিচুড়ি বা রুটিতে) ব্যবহার করা হয়। তবে ছোট শিশু বা বিশেষ কোনো খাদ্যাভ্যাসের ক্ষেত্রে নিয়মিত দেওয়ার আগে একজন শিশু বিশেষজ্ঞ বা চিকিৎসকের পরামর্শ নেওয়া সবচেয়ে ভালো।`
          : `Our traditional Pabna bilona cow ghee is widely used in everyday family meals like bhaat, khichuri, and roti. For infants or specific dietary needs, we always recommend consulting a pediatrician or doctor first.`,
        intent: 'product_question',
        actions,
        suggestedReplies: buildContextualSuggestedReplies('product_question', replyLang, params.activeDraft),
        factsVersion: facts.factsVersion,
      };
    }
    return {
      replyText: isBn
        ? `Deshi Gee গরম ভাত, খিচুড়ি, পোলাও, হালুয়া, পরোটা ও দৈনন্দিন রান্নায় দারুণ সুবাস ও সমৃদ্ধ স্বাদ যোগ করে। ঐতিহ্যবাহী কাঠের বিলোনায় তৈরি হওয়ায় এর প্রাকৃতিক সোনালি রঙ ও দানাদার টেক্সচার পাওয়া যায়।`
        : `Deshi Gee is ideal for warm rice, khichuri, polao, halua, paratha, and everyday cooking. Churned from cultured curd via traditional wooden bilona, it offers a rich natural aroma and granular texture.`,
      intent: 'product_question',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('product_question', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 11. Storage, Shelf Life, Fridge & Expiry
  if (/(store|storage|সংরক্ষণ|রাখব|নষ্ট|মেয়াদ|মেয়াদ|expiry|expire|shelf|fridge|friz|refrigerat|ফ্রিজ)/i.test(clean)) {
    const batchLineBn =
      facts.activeBatch.batchCode && facts.craft.shelfLife
        ? `\n• বর্তমান ব্যাচ (${facts.activeBatch.batchCode}): ${facts.craft.shelfLife}`
        : facts.craft.shelfLife
          ? `\n• মেয়াদ: ${facts.craft.shelfLife}`
          : '';
    const batchLineEn =
      facts.activeBatch.batchCode && facts.craft.shelfLife
        ? `\n• Current batch (${facts.activeBatch.batchCode}): ${facts.craft.shelfLife}`
        : facts.craft.shelfLife
          ? `\n• Shelf life: ${facts.craft.shelfLife}`
          : '';
    return {
      replyText: isBn
        ? `ঘি সংরক্ষণের নিয়ম:\n• ঘরের স্বাভাবিক তাপমাত্রায় (১৮°C–২৫°C) শুকনো ও ছায়াযুক্ত স্থানে রাখুন।\n• ফ্রিজে রাখার প্রয়োজন নেই। সবসময় শুকনো ও পরিষ্কার চামচ ব্যবহার করুন এবং ব্যবহারের পর মুখ ভালোভাবে বন্ধ রাখুন।${batchLineBn}`
        : `Storage guidelines:\n• ${facts.craft.storageInstructions || 'Keep tightly sealed in a cool, dry place away from direct sunlight. Refrigeration is not needed—always use a clean, dry spoon.'}${batchLineEn}`,
      intent: 'product_question',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('product_question', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 12. Return / Replacement Policy
  if (/(return|refund|replace|broken|damaged|leak|রিটার্ন|রিফান্ড|ভাঙা|নষ্ট)/i.test(clean)) {
    addPhoneAction();
    addWhatsAppAction();
    return {
      replyText: isBn
        ? `ডেলিভারির সময় জার ভাঙা বা সিল ক্ষতিগ্রস্ত হলে ২৪ ঘণ্টার মধ্যে ছবি সহ আমাদের WhatsApp বা ফোনে জানালে বিনামূল্যে রিপ্লেসমেন্ট বা রিফান্ড করা হয়।`
        : `${facts.policies.returnPolicy} ${facts.policies.replacementPolicy}`.trim(),
      intent: 'policy',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('tracking', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 12b. Payment Dispute / Manual Verification
  if (
    /(pending_verification|unverified|double\s*charged|deducted|money\s*cut|payment\s*(issue|problem|dispute|failed|not\s*verified)|টাকা\s*কেটে|ভেরিফাই\s*হয়নি|ভেরিফাই\s*হয়নি|পেমেন্ট\s*(সমস্যা|যাচাই|ডিসপিউট))/i.test(
      clean
    )
  ) {
    addTrackAction();
    addPhoneAction();
    addWhatsAppAction();
    return {
      replyText: isBn
        ? `bKash ও Nagad পেমেন্ট আমাদের টিম ম্যানুয়ালি যাচাই করে নিশ্চিত করে (তাই ট্রানজেকশন ম্যাচ হওয়ার আগ পর্যন্ত "Pending Verification" দেখাতে পারে)। আপনার Order ID (যেমন DG-10421) ও চেকআউট নম্বর দিলে এখনই অবস্থা দেখতে পারবেন, অথবা /track পেজে ট্রানজেকশন স্ক্রিনশট দিয়ে পেমেন্ট ডিসপিউট টিকিট খুলুন। কখনোই PIN বা OTP দেবেন না।`
        : `bKash and Nagad transfers are reconciled manually by our team (they remain Pending Verification until matched). Share your Order ID (e.g. DG-10421) and checkout phone number to check status, or open a Payment Dispute ticket with your transfer screenshot on Track Order. Never share your PIN or OTP.`,
      intent: 'payment_dispute',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('payment_dispute', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 12c. Late Delivery Follow-up
  if (
    /(late\s*delivery|delay|delayed|not\s*delivered|haven'?t\s*received|still\s*not\s*received|overdue|এখনো\s*পাইনি|দেরি|আসেনি|দেরী)/i.test(
      clean
    )
  ) {
    addTrackAction();
    addPhoneAction();
    addWhatsAppAction();
    return {
      replyText: isBn
        ? `ডেলিভারিতে দেরি হওয়ার জন্য আন্তরিকভাবে দুঃখিত। আপনার Order ID (যেমন DG-10421) এবং চেকআউটের ১১ সংখ্যার মোবাইল নম্বর দিন, আমি ডেলিভারি টাইমলাইন পরীক্ষা করে প্রয়োজনে জরুরি (Urgent) ফলো-আপ টিকিট খুলে দেব অথবা /track পেজ ব্যবহার করুন।`
        : `We apologize for any delivery delay. Please share your Order ID (e.g. DG-10421) and checkout phone number so I can inspect the delivery timeline and open an Urgent Late Delivery follow-up ticket if overdue, or check via Track Order below.`,
      intent: 'late_delivery',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('late_delivery', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 12d. One-Click Reorder & Refill Reminder
  if (
    /(reorder|order\s*again|buy\s*again|same\s*as\s*last|refill\s*reminder|আবার\s*অর্ডার|রিঅর্ডার|আগের\s*মত|আগের\s*মতো|রিফিল\s*রিমাইন্ডার)/i.test(
      clean
    )
  ) {
    addTrackAction();
    addOrderAction();
    return {
      replyText: isBn
        ? `আগের মতোই সহজে রিঅর্ডার করতে বা রিফিল রিমাইন্ডার সেট করতে আপনার আগের Order ID (যেমন DG-10421) এবং চেকআউট মোবাইল নম্বর দিন—আমি লাইভ স্টক ও বর্তমান মূল্য যাচাই করে ওয়ান-ক্লিক রিঅর্ডার লিংক তৈরি করে দেব।`
        : `To prepare a one-click reorder from your previous order or set an opt-in refill reminder, please share your previous Order ID (e.g. DG-10421) and checkout phone number.`,
      intent: 'reorder',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('reorder', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 13. Order Tracking
  if (/(track|ট্র্যাক|অবস্থা|status|কবে আসবে|অর্ডার কোথায়|dg-\d+)/i.test(clean)) {
    addTrackAction();
    return {
      replyText: isBn
        ? `আপনার অর্ডারের বর্তমান অবস্থা জানতে আপনার Order ID (যেমন DG-1042) এবং চেকআউটের ১১ সংখ্যার মোবাইল নম্বর দিন, অথবা নিচের 'অর্ডার ট্র্যাক করুন' বাটন ব্যবহার করুন।`
        : `To check your live order progress, share BOTH your Order ID (e.g. DG-1042) and checkout phone number, or click 'Track Order' below.`,
      intent: 'tracking',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('tracking', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 14. How to place an order (also catches Banglish buying verbs when no draft was started)
  if (/(order|অর্ডার|কিনব|কিনতে|নিব|নিবো|নেব|নেবো|কিনি|buy|purchase|লাগবে|নিতে চাই|\b(?:nibo|nebo|kinbo|kinte|lagbe|pathao|pathan)\b)/i.test(clean)) {
    addOrderAction();
    addWhatsAppAction();

    if (!facts.orderingReady) {
      return {
        replyText: isBn
          ? `দুঃখিত, স্টোরের মূল্য ও ডেলিভারি চার্জ নির্ধারণের কাজ চলমান থাকায় অনলাইন অর্ডার সাময়িকভাবে বন্ধ রয়েছে। চূড়ান্ত হওয়ার সাথে সাথেই অর্ডার গ্রহণ শুরু হবে। যেকোনো তথ্যের জন্য সরাসরি ফোনে বা WhatsApp-এ যোগাযোগ করতে পারেন।`
          : `Online ordering is temporarily unavailable while prices and delivery charges are being finalized by the owner. Please contact us via WhatsApp or phone.`,
        intent: 'order',
        actions,
        suggestedReplies: buildContextualSuggestedReplies('order', replyLang, params.activeDraft),
        factsVersion: facts.factsVersion,
      };
    }

    return {
      replyText: isBn
        ? `অর্ডার করার পদ্ধতি খুবই সহজ:\n১. এখানে আপনার পছন্দের সাইজ (৫০০ গ্রাম ৳${facts.pricesBdt['500g']} বা ১ কেজি ৳${facts.pricesBdt['1kg']}) লিখুন — আমি ধাপে ধাপে অর্ডার সারাংশ তৈরি করে দেব।\n২. অথবা নিচের 'অনলাইনে অর্ডার করুন' বা WhatsApp বাটন ব্যবহার করুন।`
        : `How to place an order:\n1. Tell me your preferred jar size (500g ৳${facts.pricesBdt['500g']} or 1kg ৳${facts.pricesBdt['1kg']}) right here and I will prepare an interactive Order Summary step by step.\n2. Or use 'Order Online' or 'Chat on WhatsApp' below.`,
      intent: 'order',
      actions,
      productCards: buildProductComparisonCards(settings, '500g'),
      suggestedReplies: buildContextualSuggestedReplies('order', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 14b. Business Hours / Open Now
  if (/(hours|open|closed|friday|khola|bondho|shokal|bikal|খোলা|বন্ধ|সময়|সময়|কয়টা|কয়টা|office\s*time)/i.test(clean)) {
    addPhoneAction();
    addWhatsAppAction();
    const hoursStatus = getBusinessHoursStatus(config);
    const hoursDesc = config.businessHours && config.businessHours.trim()
      ? config.businessHours.trim()
      : isBn
        ? 'প্রতিদিন সকাল ৯টা থেকে রাত ১০টা (সাপোর্ট)'
        : 'Daily 9:00 AM – 10:00 PM BST (Customer Support)';
    return {
      replyText: isBn
        ? `অনলাইনে ওয়েবসাইট ও চ্যাটের মাধ্যমে ২৪ ঘণ্টা অর্ডার করতে পারবেন। আমাদের কাস্টমার সাপোর্ট সময়সূচী: ${hoursDesc}। (বর্তমান সময়: ${hoursStatus.currentTimeBst})`
        : `You can place orders online 24/7 via our storefront or chat. Customer support hours: ${hoursDesc} (Current time: ${hoursStatus.currentTimeBst}).`,
      intent: 'policy',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('default', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 15. Contact details & Support
  if (/(contact|phone|whatsapp|email|ফোন|যোগাযোগ|ঠিকানা|address|হোয়াটসঅ্যাপ|হোয়াটসঅ্যাপ|কথা বলতে|help|সাপোর্ট|লোকেশন|location|number|নম্বর)/i.test(clean)) {
    addPhoneAction();
    addWhatsAppAction();
    const phoneLine = displayPhone ? `\nহেল্পলাইন: ${displayPhone}` : '';
    const waLine = displayWhatsApp ? `\nWhatsApp: ${displayWhatsApp}` : '';
    const emailLine = displayEmail ? `\nইমেইল: ${displayEmail}` : '';
    const phoneLineEn = displayPhone ? `\nPhone: ${displayPhone}` : '';
    const waLineEn = displayWhatsApp ? `\nWhatsApp: ${displayWhatsApp}` : '';
    const emailLineEn = displayEmail ? `\nEmail: ${displayEmail}` : '';
    return {
      replyText: isBn
        ? `দেশী ঘি (Deshi Gee) কাস্টমার সাপোর্ট:${phoneLine}${waLine}${emailLine}\nঅবস্থান: ${displayAddress}\n\nসরাসরি কথা বলতে নিচের বাটন ব্যবহার করুন।`
        : `Deshi Gee Customer Support:${phoneLineEn}${waLineEn}${emailLineEn}\nLocation: ${displayAddress}`,
      intent: 'human_help',
      actions,
      suggestedReplies: buildContextualSuggestedReplies('default', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 15b. General Store / Product Overview ("ki ki ache?", "product dekhan", "details", "about")
  if (/(ki\s*ki|কী\s*কী|কি\s*কি|\bproducts?\b|পণ্য|\bmenu\b|\bdetails\b|বিস্তারিত|\babout\b|সম্পর্কে|deshi\s*gee\s*ki|দেশী\s*ঘি\s*কী)/i.test(clean)) {
    addOrderAction();
    addWhatsAppAction();
    const priceInfoBn =
      facts.orderingReady && facts.pricesBdt['500g'] > 0 && facts.pricesBdt['1kg'] > 0
        ? `\n• ৫০০ গ্রাম জার: ৳${facts.pricesBdt['500g']} (স্টক: ${facts.stockJars['500g']}টি)\n• ১ কেজি জার: ৳${facts.pricesBdt['1kg']} (স্টক: ${facts.stockJars['1kg']}টি)`
        : '';
    const priceInfoEn =
      facts.orderingReady && facts.pricesBdt['500g'] > 0 && facts.pricesBdt['1kg'] > 0
        ? `\n• 500g Jar: ৳${facts.pricesBdt['500g']} (${facts.stockJars['500g']} in stock)\n• 1kg Jar: ৳${facts.pricesBdt['1kg']} (${facts.stockJars['1kg']} in stock)`
        : '';
    return {
      replyText: isBn
        ? `Deshi Gee-তে আমরা পাবনার চারণভূমির দেশী গরুর দুধে ঐতিহ্যবাহী কাঠের বিলোনার খাঁটি গাওয়া ঘি সরবরাহ করি:${priceInfoBn}\n\nসারা বাংলাদেশে ক্যাশ অন ডেলিভারিতে অর্ডার করতে পারবেন। কোন সাইজটি দেখতে বা অর্ডার করতে চান?`
        : `Deshi Gee crafts single-origin Pabna grass-fed bilona cow ghee in sealed apothecary jars:${priceInfoEn}\n\nCash on Delivery is available across all 64 districts in Bangladesh. Which size would you like to explore or order?`,
      intent: 'pricing',
      actions,
      productCards: buildProductComparisonCards(settings, '500g'),
      suggestedReplies: buildContextualSuggestedReplies('pricing', replyLang, params.activeDraft),
      factsVersion: facts.factsVersion,
    };
  }

  // 16. Second-chance FAQ / Brain match if none of the specific live rules triggered, otherwise honest fallback
  if (matchedFaqs.length > 0 && (params.matchedFaqTopScore ?? 0) >= 0.35) {
    const topFaq = matchedFaqs[0];
    if (topFaq.answer.trim().length > 10) {
      addWhatsAppAction();
      addOrderAction();
      return {
        replyText: topFaq.answer.trim(),
        intent: topFaq.category === 'Brain Learned' ? 'brain_learned_matched' : 'faq_matched',
        actions,
        suggestedReplies: buildContextualSuggestedReplies('product_question', replyLang, params.activeDraft),
        factsVersion: facts.factsVersion,
      };
    }
  }

  addWhatsAppAction();
  addPhoneAction();
  const honestNoInfoReply = isBn
    ? config.fallbackMessageBn ||
      'দুঃখিত, এই নির্দিষ্ট বিষয়টির যাচাইকৃত তথ্য এই মুহূর্তে আমার কাছে নেই। সঠিক তথ্যের জন্য আমাদের কাস্টমার সাপোর্টে ফোন বা WhatsApp-এ যোগাযোগ করুন।'
    : config.fallbackMessageEn ||
      "Sorry, I don't have verified information on that specific point right now. Please contact our customer support team via Phone or WhatsApp below.";
  return {
    replyText: honestNoInfoReply,
    intent: 'unknown',
    actions,
    noVerifiedInfo: true,
    suggestedReplies: buildContextualSuggestedReplies('default', replyLang, params.activeDraft),
    factsVersion: facts.factsVersion,
  };
}
