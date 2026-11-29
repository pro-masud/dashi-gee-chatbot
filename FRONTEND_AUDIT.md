# Frontend Audit — Deshi Gee

Tarikh: 2026-11-29. Niche-r list audit-er somoyer obostha. Porer obostha upore-r section gulo-te.

## Shesh dhap: baki code kaj

`npm test` 363/363, `npm run lint` (TypeScript) ar `npm run build` pass.

| Kaj | Obostha | Jachai |
| --- | --- | --- |
| Delivery fee set na thakle ৳0 dhora hoto | Thik: oi zone-er order, order preview, chat order ar thikana bodol atkano hoy; customer-ke karon ar callback button dekhano hoy | Unit/mock test; storefront form ar cart browser-e |
| Chatbot unset zone-ke ৳0 bolto | Thik: "not set yet" bole. Free-delivery shima 0 thakle "free delivery" daabi kore na | Unit test; asol chat-e message pathano hoy ni |
| Ichchha kore free zone | Admin-e "Free delivery in this zone" checkbox. **Save korte notun `firestore.rules` deploy lagbe** | Checkbox browser-e; save kora hoy ni |
| Admin jane na kon zone bondho | Overview-te "Delivery charge not set" shotorkota | Browser |
| Order 1,000-er beshi dekha jeto na | "Load older orders" button, page kore ane | Nokol DB-te 1,250 order; asol data-y order kom, tai button asheni |
| Customer list sudhu 1,000 order dhorto | 10,000 porjonto | Nokol DB |
| Chat log-e 60-tar beshi dekha jeto na | "Show more" ar "Load older logs" | Browser: 300 theke 314 |
| Ticket, feedback, subscriber list-e shima chilo na | Page kore ane, "Load older/more" button. Server-er 200-ticket list ar puro list-ke muche dey na | Typecheck; asol data kom |

Jante hobe:

- **Deploy-er por Dhaka o suburban-er baire-r order bondho thakbe**, jotokkhon na Admin → Pricing, Stock & Delivery-te Nationwide o Remote fee bosano hoy. Sotti free dite chaile age rules deploy, tarpor checkbox.
- Admin-er manual order-o ek-i niyom mane.
- Zone-er fee set na thakleo, order-er zone na bodlale thikana bodol cholbe; ager charge-i thake.
- Customers panel ekhon beshi order porte pare, tai boro store-e Firestore read khoroch barbe.
- `firestore.rules` emulator-e chalano hoy ni (ei PC-te Java / Firebase emulator nei).
- Reviews, coupons ar batches list-e ekhono shima nei.

## Hisab report-er shima

`npm test` 367/367, `npm run lint` ar `npm run build` pass.

| Kothay | Age | Ekhon | Jachai |
| --- | --- | --- | --- |
| Profit report | 5,000 order, notice chara | Page kore sob, 20,000 porjonto; par hole shotorkota | Nokol DB (6,200 order); shotorkota browser-e nokol response diye |
| Khoroch-er list | 1,000, notice chara | 10,000 porjonto; par hole shotorkota | Nokol DB (1,300) |
| COD hisab | Notun 2,000 order, notice chara | 20,000 porjonto; par hole shotorkota | Nokol DB (6,200); browser |
| Settlement history | 50, notice chara | 50-i, beshi thakle lekha thake | Nokol DB; browser |
| Overview-er order ginti | Sudhu load kora order, notice chara | Ashompurno hole shotorkota ar order page-e jawar button | Unit test; browser |

- Profit ar COD ekhon payment screenshot load kore na.
- Order barle ei duto page khulte Firestore read beshi lagbe.
- Asol Firebase-e jachai kora hoy ni (ei PC-te Google credential nei).

## P3 fix-er obostha

Fix-er pore `npm test` 352/352 ar `npm run lint` pass. Tinta-i browser-e dekha.

| Item | Obostha |
| --- | --- |
| 35. Skip link nei; FAQ-e `aria-controls` nei | Thik: Tab chaple "মূল অংশে যান" link ashe; FAQ button ar uttor jukto |
| 36. Chat input-er placeholder kata porto | Thik: choto lekha, ek line-e dhore |
| 37. Tab title load-er por bodle jeto | Thik: Bangla-y title ar bodlay na; English-e switch korle English title |

## P2 fix-er obostha

Fix-er pore `npm test` 352/352 ar `npm run lint` pass. "Browser" mane browser-e dekha (likhte hoy emon request nokol kore).

| Item | Obostha | Jachai |
| --- | --- | --- |
| 23. Dam duto line-e vange | Thik | Browser |
| 24. Bangla page-e English | Thik: district-er naam Bangla, notice, error message, delivery note-er status | Browser, test |
| 25. Choto touch target | Thik (24px-er niche kichu nei) | Browser |
| 26. Label chara input | Thik: Batches & Coupons-e 0 ta; Ads & Tracking-er token input-e label | Browser; token input sudhu typecheck |
| 27. Sticky bar form dheke rakhe | Code bodlate hoy ni: order section-e ele bar nijei lukay. Chat button kona-y theke jay | Browser |
| 28. Footer-e contact nei | Bug na: settings-e phone/WhatsApp boshale footer-e dekhay. **Apnar kaj** | Code pore |
| 29. Jar limit 20 vs 10 | Thik: store-er limit ar stock mane; cart-eo | Browser (10-e thame) |
| 30. CMS hero home page-e ase na | Thik: title, highlight, subtitle, button, promise line | Unit test; live CMS diye na |
| 31. Tracking link-e action fail | Thik: age phone number diye unlock korte hoy | Browser |
| 32. Chat-er "Track order" | Thik: phone-e chat minimize hoy, order number bose | Sudhu typecheck |
| 33. Ek click-e delete; approve = verified | Thik: delete/campaign/token-e confirmation; Approve ar "verified" boshay na | Review browser-e; baki typecheck |
| 34. Order 500-e kata; daily summary | Thik: "Load older orders" pagination, customer-e note, daily summary sudhu ajker order | Browser, unit test, nokol DB |

- Item 34-er pagination ar list-er shima upore-r "Shesh dhap"-e thik hoyeche.
- Sathe thik hoyeche: Bangla "য়/ড়" duibhabe lekha district-er naam server ekhon dui rup-ei chene.
- Purono test review-gulo "Verified buyer" hisebe mark kora ache (ager "Approve & Verify" button-er karone). Mucha dorkar.

## P1 fix-er obostha

Abar porikkha korar por `npm test` 337/337 ar `npm run lint` pass (baire-r network bondho rekhe).

- **Browser** = browser-e dekha; server-er uttor nokol kora hoyeche jekhane likhte hoto.
- **Nokol DB** = Firestore-er jaygay memory-te nokol database boshiye code chalano. Asol Firebase na, ar `firestore.rules`-er sudhu field-er naam milano hoyeche.

| Item | Obostha | Jachai |
| --- | --- | --- |
| 7. Mobile menu | Thik | Browser (scroll, landscape, rotate) |
| 8. Phone number | Thik | Unit test, browser |
| 9. Tracking error | Thik (server-er read fail-o ekhon 503) | Test, browser, nokol DB |
| 10. Cart button | Thik | Browser |
| 11. Purchase event | Thik | Browser, nokol Pixel; asol Pixel na |
| 12. Chobi | 4.9 MB theke 387 KB | Browser |
| 13. Coupon total | Thik | Unit test, browser |
| 14. Order retry | Thik (reload ar bhasha bodlaleo) | Test, browser, nokol DB |
| 15. Batch verify error | Thik | Browser |
| 16. CSV formula | Thik | Unit test |
| 17. Knowledge chunk | Thik | Nokol DB |
| 18. Payment verify | Thik, sudhu owner | Nokol DB, browser |
| 19. Courier save | Thik | Mock test |
| 20. Reject & Cancel | Thik | Test, browser |
| 21. Payment screenshot | Thik (owner/accountant) | Nokol DB, browser |
| 22. Batch overwrite | Thik | Nokol DB, form browser-e |

### Abar porikkhay P1-er modhye ja vul chilo (thik kora hoyeche)

1. Reload ba duto tab theke ek-i order duibar save hote parto.
2. Age theke cancel hoya order "Reject" korle review queue-tei theke jeto.
3. Database read fail korle tracking tokhono "order nei" bolto.
4. Mobile menu khola obosthay phone ghurale page atke jeto.
5. Vul batch code likhle "connection somossa" dekhato.
6. Sudhu payment verify korle status-er somoy-o bodle jeto.

### P1-er baire notun ja paoa geche (fix kora hoy ni)

- ✅ **Fix hoyeche (P0): production-e server diye lekha order-e `createdAt` / `updatedAt` boshto na.** `src/lib/server/adminRepository.ts` ekhon server time boshay. Order, tracking, audit log, review, chat log ar feedback ek-i pothe lekha hoy. Nokol DB-te jachai kora; fix soriye dile ek-i check fail kore. Asol Firebase-e jachai kora hoy ni.
- **Baki (apnar kaj): purono record-e timestamp bosano.** Deploy-er por, Google credential soho machine-e:
  1. `node scripts/backfill-timestamps.mjs` (sudhu ginti dekhay, kichu lekhe na)
  2. ginti thik mone hole `node scripts/backfill-timestamps.mjs --apply`
- ✅ **Fix hoyeche (P1): thikana bodlale delivery free hoye jeto.** Free-delivery-r shima 0 thakle ar "free" dhore na; free-delivery coupon thakle chhar thake. Chatbot-er delivery charge bola ar thikana bodlanor preview-teo ek-i bug chilo, tino jaygay ekhon ek-i niyom (`resolveDeliveryFee`, `src/lib/orders/money.ts`). Test-e jachai kora.
- ✅ **Fix hoyeche (P1): order successful hole customer-er kache kena dam o risk score jeto.** Response-e ekhon sudhu customer-er dorkari field jay (`src/lib/orders/customerOrder.ts`). Test ar nokol DB-te jachai kora.

## P0 fix-er obostha

| Item | Obostha | Jachai |
| --- | --- | --- |
| 1. Delivery zone | Fix hoyeche: ek-i niyom `src/lib/orders/deliveryZone.ts` | Unit test; browser-e "House 5, Savar" dile ৳120 |
| 2. Coupon inactive | Fix hoyeche: default Active, toggle, status, Edit button | Unit test, form browser-e dekha; asol save kora hoy ni. **Purono coupon gula Edit kore Active korte hobe** |
| 3. Stock overwrite | Fix hoyeche: sudhu bodlano field lekha hoy; stock majhe bodlale save atke jay | Unit test; asol database-e save kora hoy ni |
| 4. Test review | **Baki.** Database-er data, malik muchben | |
| 5. Config load fail | Fix hoyeche: load na hole save/publish bondho | Integrations browser-e dekha; chatbot-er fail obostha test kora hoy ni |
| 6. Dam chara jar | Thik: dam chara jar ar set-na-kora delivery fee, duto-i order atkay ("Shesh dhap" dekhun) | Unit/mock test, browser |

Fix-er pore `npm test` 328/328 ar `npm run lint` pass (test-er somoy baire-r network bondho chilo).

### Notun, joruri

- **Live settings-e `outsideDhakaFee` ar `remoteDistrictFee` duto-i 0.** Ekhon oi zone-er order ৳0-te na niye atkano hoy. Admin-e fee boshate hobe.
- `ownerConfirmedFields` age settings save korle muche jeto. Ekhon free mark kora zone-er jonno rakha hoy; `firestore.rules`-e field-ta jog hoyeche, deploy baki.

**Chinho**

- ✅ nije jachai kora (browser-e dekha, function chaliye dekha, ba code pore milano)
- 📄 code review-e paoa, ami nije abar milai ni. Fix korar age confirm korte hobe.

## Score

| # | Dimension | Score (0-4) | Mul karon |
| --- | --- | --- | --- |
| 1 | Accessibility | 3 | Home page-e input/button-er label ache; choto touch target, admin-e label chara input |
| 2 | Performance | 2 | Home page-er chobi optimize kora nei (prai 4.8 MB) |
| 3 | Theming | 2 | Onek jaygay hard-coded hex rong |
| 4 | Responsive | 2 | Horizontal overflow nei, kintu mobile menu venge ache |
| 5 | Implementation integrity | 2 | Client ar server-e alada alada hisab (zone, phone, discount) |
| | **Total** | **11/20** | Acceptable, boro kaj baki |

Design detector matro 4 ta choto warning diyeche (font choice 3, border style 1). Egulo ruchir bishoy, bug na. `npm run lint` (TypeScript) pass koreche.

## P0 — age fix kora dorkar

1. ✅ **Customer-ke ek total dekhay, server onno total dhore.** District Dhaka, address "House 5, Savar" dile form `dhaka` zone dhore, server `suburban`. Area "Rupganj" dileo tai. Chapainawabganj address-e likhle server vul kore `suburban` dhore ("nawabganj" substring).
   `src/components/storefront/EmbeddedOrderSection.tsx:97-100`, `src/data/deshiGeeData.ts:355-374`, `src/lib/chatbot/orderToken.ts:387, 483-495`.
   Fix: client ar server-e ekta-i zone function.
2. ✅ **Admin-er sob coupon inactive hoye save hoy.** Draft-e `active: false`, form-e Active checkbox nei.
   `src/components/AdminDashboardView.tsx:220-233`.
   Fix: default `active: true`, toggle ar list-e status.
3. ✅ **Settings save korle purono stock fire ashte pare.** Page load-er somoyer data puro `setDoc` diye lekha hoy; majhe order-e stock komle seta mucche jabe.
   `src/lib/firebase.ts:285`, `src/components/AdminDashboardView.tsx:236-238, 502-515`.
   Fix: sudhu bodlano field, server transaction diye.
4. ✅ **Test review sobar samne dekhacche** ("asdfasdf", "very good"), "যাচাইকৃত ক্রেতা" badge soho. Egulo database-er data.
   Fix: Admin → Reviews & Subscribers theke muche felun.
5. 📄 **Chatbot/Integrations config load fail korleo Publish/Save chalu thake**, default config live config-ke replace korte pare.
   `src/components/AdminChatbotPanel.tsx:333-443, 758-786`, `src/components/AdminEcosystemPanel.tsx:293-345`.
6. 📄 **Dam set na kora jar select kora jay**, ৳0 dhore order hote pare. Ekhon tinta jar-er-i dam ache, tai ekhon ghotbe na.
   `src/data/freshStorefrontContent.ts:502-517`, `src/lib/chatbot/orderToken.ts:804-861`.

## P1 — boro somossa

### Customer side

7. ✅ **Mobile-e page-er majhkhane menu button chaple menu dekha jay na.** Header upore chole jay (scroll 3000px-e header top -3254px). Karon: `body { overflow: hidden }` + `overflow-x: clip` sticky header venge dey.
   `src/components/StorefrontProvider.tsx:383-392`, `app/globals.css:72, 86-90`. Eki karone drawer/chat-er scroll lock-o hoyto kaj kore na (jachai kora hoy ni).
8. ✅ **Bangla digit-e phone number dile reject.** "০১৭১২৩৪৫৬৭৮" server mene ney, form mane na. `+8801…` cart drawer ar tracking page-e reject.
   `freshStorefrontContent.ts:596-598`, `BagCheckoutDrawer.tsx:515-521`, `TrackOrderView.tsx:247-256`.
9. ✅ **Tracking-e je kono error "order paoa jay ni" hoye jay** (network, 429, 503 sob). `src/lib/firebase.ts:326-331`.
10. ✅ **Cart/bag kholar kono button nei.** Sudhu `?reorder=` link-e khole. `StorefrontProvider.tsx:342`.
11. ✅ **Main order form theke Purchase event jay na** — `orderNumber` pathay, tracker chay `transaction_id`. Ads-er conversion hisab vul hobe.
    `EmbeddedOrderSection.tsx:278-282`, `src/lib/analytics.ts:16-19`.
12. ✅ **Chobi khub bhari.** Home page-er 7 ta file prai 4.8 MB; logo 204 KB (dekhay 68px); upor-er hero chobi `lazy`. `next.config.ts` → `images.unoptimized: true`.
13. 📄 Coupon remove kora jay na; free delivery ar bKash/Nagad advance discount form-er total-e dhora hoy na. `EmbeddedOrderSection.tsx:115-138, 147-149`.
14. 📄 Response hariye gele abar submit korle "ALREADY_EXISTS" error, porer minute-e duplicate order. `app/api/orders/storefront/route.ts:372-428`.
15. 📄 Batch verify-te backend error "Batch Not Found" dekhay. `BatchVerifyView.tsx:62-64`.

### Admin side

16. ✅ **CSV export-e formula injection.** Lead-er naam `=HYPERLINK(...)` hole Excel-e formula hisebe chole. `src/lib/leads/leads.ts:223-229`, `src/lib/customers/customers.ts:125-135`.
17. ✅ **Knowledge document chhoto korle purono chunk theke jay**, bot purono dam/policy bolte pare. `src/lib/firebaseChatbot.ts:356-414`.
18. 📄 bKash/Nagad payment "Verified" korle Firestore rules reject kore, kono message nei. `AdminDashboardView.tsx:533-553`, `firestore.rules`.
19. 📄 Courier details save korle order status-o bodle jay. `src/lib/chatbot/firestoreRest.ts:1666-1744`.
20. 📄 "Reject & Cancel"-e confirmation nei, delivered order-o cancel hoy. `AdminDashboardView.tsx:649-703, 1995-2017`.
21. 📄 Order drawer-e payment screenshot ashe na. `src/lib/server/ordersAdminRepository.ts:29`.
22. 📄 Purono batch code abar save korle record-er onno field muche jay. (✅ form-e milk source, lab status, active field nei.) `AdminDashboardView.tsx:856-861, 2352-2448`.

## P2 — choto somossa

23. ✅ Mobile order summary-te "৳ ১,৮০০" duto line-e venge jay.
24. ✅ Bangla UI-te English: "ডেলিভারি চার্জ (Dhaka)". 📄 Kichu error message-o English.
25. ✅ Mobile home page-e 7 ta target 24px-er niche (callback link, promo code, tracking link, footer link).
26. ✅ Admin → Batches & Coupons-e 11 ta input-er label screen reader-er sathe jukto na. Ads & Tracking-e 1 ta.
27. ✅ Mobile-e sticky order bar ar chat button order form-er lekha dheke rakhe.
28. ✅ Footer-e phone/contact tothyo nei. (Policy link ichchha kore off: `NEXT_PUBLIC_ENABLE_POLICY_DRAFTS=false`.)
29. 📄 Quantity limit form-e 20, server-e default 10. `EmbeddedOrderSection.tsx:113`.
30. 📄 CMS-e hero title/CTA bodlaleo home page-e ashe na. `HomeStorefrontView.tsx:135-144`.
31. 📄 Token link diye tracking khulle cancel/edit/review fail kore. `TrackOrderView.tsx:144-183`.
32. 📄 Chat-er "Track order" chaple chat bondho hoy na. `ChatPanel.tsx:1292`.
33. 📄 Admin-e onek delete ek click-e hoy; review approve korlei "verified" hoy.
34. 📄 Order 500, customer 1000-e kete jay; daily summary-te sob loaded order-er total jay. `AdminDashboardView.tsx:286, 909-918`.

## P3 — polish

35. ✅ Skip link nei; FAQ button-e `aria-controls` nei.
36. ✅ Mobile chat input-er placeholder kata pore.
37. ✅ Page load-er por tab title bodle onno banan/lekha hoye jay. `StorefrontProvider.tsx:240-243`.

## Pattern

- Ek-i niyom client ar server-e alada kore lekha (1, 8, 13, 29). Shared pure function dorkar.
- Error ke "paoa jay ni" ba nirobota-y porinoto kora (9, 15, 18, 22).
- Admin-er kichu write sorasori browser theke Firestore-e jay (3, 18, 22, 17).
- Boro file: `AdminChatbotPanel.tsx` 4249 line, `AdminDashboardView.tsx` 2807, `AdminEcosystemPanel.tsx` 2107.

## Ja bhalo ache

- Mobile-e home, track, batch, 404 ar admin tab-gulo te horizontal overflow paoa jay ni.
- Home page-er input-e label ache, chobite alt ache, nam-chara button nei.
- Chat dialog Escape-e bondho hoy ar focus fire ashe.
- Focus outline ar reduced-motion CSS ache.
- Desktop home page-e solid background-er lekhar contrast thik; sudhu lal `*` chihno 4.46:1 (lagbe 4.5:1).

## Ja test kora hoy ni

- Kono order, chat message, form submit ba admin save/delete kora hoy ni, karon app asol Firebase project-er sathe jukto.
- Mobile sudhu emulated 375px viewport-e, asol phone-e na.
- Firestore rules emulator-e chalano hoy ni. (Audit-er somoy `npm test` o `npm run build` chalano hoy ni; porer fix-gulo-te chalano hoyeche.)
- Gradient background-er contrast mapa hoy ni.
- Admin-er `/api/admin/notifications`, `/marketing`, `/staff` ei PC-te `503` dey. Sombhoboto Google credential na thakar jonno (jachai kora hoy ni), tai oi panel-er data check kora jay ni.

## Poroborti dhap

1. P0: item 1-3, 5 → `/impeccable harden`; item 4 database theke muche fela.
2. P1: item 7 → `/impeccable adapt`; item 12 → `/impeccable optimize`; baki → `/impeccable harden`.
3. P2/P3: `/impeccable clarify`, `/impeccable adapt`, sheshe `/impeccable polish`.
