# Goaz / Glory — تقرير شامل بكل اللي بايظ والوحش في البوت

# Complete defect & quality report

**Repo:** `C:\Users\Admin\Desktop\Goaz-main\Goaz-main` (HEAD `56ac693`, working tree uncommitted)
**Date:** 2026-12-30
**Scope:** كل حاجة اتمسكت واتحدثت في الكود، والحاجات اللى لسه مفتوحة، والوحش (التصميم/التناسق)، والحاجات اللى مينفعش تتجرب من غير سيرفر حقيقي.

---

## 1. ملخص سريع (Arabic summary)

- **البوت حالياً أخضر:** 9 سويتات اختبار، **200/200 اختبار ناجح** (`npm test` exit 0)، و `npm run check` على **218 ملف JavaScript بدون أي مشكلة**.
- **اتصلح 4 باجات مؤكدة** (Bug #1–#4) + **حماية المالك** + **باوج التذاكر `@unknown-role`** + **باوج اختبارات `economy-games-upgrade`** (كان واخد 1/4 بس).
- **شوية حاجات لسه مفتوحة بقصد:** عملتين عملة منفصلتين (محتاجة موافقتك)، رولز hard-coded، سلاش بدون `setDefaultMemberPermissions`، ولغة البوت مخلوطة عربي/إنجليزي.
- **حاجات اتحللت وبقت زينة/تشويه بس:** اسم «Glory» في 69 مكان مقابل «Goaz» مرة واحدة، `cache.first()` fallback في 5 أماكن، نص `@everyone` خام في تفاصيل التذاكر.
- **`??` مش باج في البوت:** صفر مرات في `data/milan-db.json` والملفات UTF-8 سليم 100% — الـ `??` اللى شايفها جاي من العرض/الكبينت مش من البوت (تفاصيل §6).
- **متحددش أي حاجة على الإنتاج:** مفيش commit/push/deploy، مفيش قراءة لـ `.env`، ومفيش لمسة لمجلد Glory pr.

---

## 2. نتائج الفحص النهائية (كلها اترنمت النهارده)

| السويتة                          | النتيجة                                          |
| -------------------------------- | ------------------------------------------------ |
| `tests/run-tests.js` (unit)      | 73/73 ✅                                         |
| `tests/badwords.js`              | 19/19 ✅                                         |
| `tests/integration-flows.js`     | 68/68 ✅ (67 قديم + اختبار ريجريشن جديد للتذاكر) |
| `tests/economy-bridge.js`        | 3/3 ✅                                           |
| `tests/artist-playlist.js`       | 9/9 ✅                                           |
| `tests/saved-playlists.js`       | 6/6 ✅                                           |
| `tests/security-hardening.js`    | 9/9 ✅                                           |
| `tests/bot777-atomicity.js`      | 9/9 ✅                                           |
| `tests/economy-games-upgrade.js` | **4/4 ✅ (كان 1/4 قبل الإصلاح — §5.9)**          |
| **الإجمالي**                     | **200/200 — `npm test` exit 0**                  |
| `npm run check`                  | **218 ملف، 0 مشكلة** ✅                          |

**سلامة البيانات بعد الاختبارات:** `data/` و `badwords.json` اترجعوا من الباك أب واتأكدوا بالـ SHA-256:

- `badwords.json` = `cb27bc03…e9a9e` ✅ مطابق
- `data/milan-db.json` = `0813eb7d…9d5de` ✅ مطابق
- كل الـ 25 ملف في `data.sha256` manifest: **0 اختلاف، 0 ناقص** ✅
- (ملاحظة: كان فيه مجلد مكرر `data/data` من عملية استرجاع سابقة غلط — اتشال، وهو بالظبط نسخة من الباك أب.)

> ⚠️ تصحيح على التقارير القديمة: `AUDIT_REPORT.md`/`MISSION_SUMMARY.txt` كانو بيقولوا «218 اختبار» — الرقم الصح للإجمالي الحالي **200 اختبار في 9 سويتات** (218 هو عدد ملفات الـ check مش الاختبارات).

---

## 3. الباچات المصلحة والموثقة (fixed + verified)

### 3.1 الباچات الأربعة المؤكدة

| #      | المشكلة                                                   | الملف                                                            | الحالة                            |
| ------ | --------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------- |
| Bug #1 | `/xp` كان بيقرأ إعدادات قديمة (متجمدة عند تشغيل الموديول) | `src/slash/index.js`                                             | ✅ مصلح + موثق بالاختبارات        |
| Bug #2 | سجلات TempVoice بتفضل بعد حذف الروم يدوياً (timers يتيمة)  | `src/events/memberAndGuildEvents.js`, `src/systems/tempVoice.js` | ✅ مصلح (channelDelete + pruning) |
| Bug #3 | «الثقة بعد الحظر» كانت بتمسح قائمة الحظر                  | `src/systems/tempVoice.js`                                       | ✅ مصلح + ريجريشن تست             |
| Bug #4 | أزرار pagination في `/queue` بتفضل قديمة (Prev/Next غلط)  | `src/musicbot/buttons/queue.js`                                  | ✅ مصلح + ريجريشن تست             |

### 3.2 حماية المالك (`1093503191951347783`)

- `src/systems/ownerProtection.js` + `src/utils/permissions.js` (`canModerate`) + `src/commands/helpers.js` + `src/events/memberAndGuildEvents.js`.
- المالك ينفذ أي أمر حتى على أدمن أعلى منه؛ الرول الاتشال بيرجع تلقائي؛ التايم أوت بيتشال؛ البان يتفك؛ الكيكت بيرجع بانفitations؛ والأمر على المالك بيرد `دا اسد السجون يبنفاجره <@1093503191951347783>`.
- ✅ مدمج في مسار الصلاحيات ومحسوب في الاختبارات.

### 3.3 باوج التذاكر `@unknown-role` (اتصلح النهارده)

**الجذر (متأكد من الكود):** `ticketMessage()` كانت بترندّر `<@&${this.supportTeamRoleId(...)}>` بدون ما تتأكد إن الرول موجود في السيرفر أصلاً. `displayRoleFor` في `src/tickets/types.js` بترجع `settings.role('escalation') || SUPPORT_TEAM_FALLBACK ('1565446860359868508')` و partner fallback `1580863075307884635` — أى رول اتحذف من السيرفر والـ id فضل في الكونفيج = منشن مكسور بيظهر `@unknown-role`.
**الإصلاح في `src/tickets/tickets.js`:**

1. دالة جديدة `roleExists(guild, roleId)` — ترجع `false` لو الرول مش في `roles.cache` (ولو الجيلد مش مكشوف بنسيب Mention عشان نكسرش حاجة).
2. `ticketMessage()` بتحلّل الجيلد مرة واحدة وتبعت `teamMention = roleExists ? '<@&id>' : '—'` — حقل **Support Team** بيعرض `—` بدل منشن مكسور.
3. رسالة الترحيب في `openLocked()`: الـ roleIds بتفلتر عبر `roleExists` وبتبعت `allowedMentions.roles` متطابقة مع اللي فعلاً هيتبنج (مفيش منشن لرول مش موجود).
4. أمر **Escalate**: بيترفض برسالة واضحة `The escalation role is not configured in this server.` بدل ما يعمل overwrite ميت ويببنج رول غايب.
   **الاختبار:** اختبار ريجريشن جديد `tickets: a deleted escalation role never renders as @unknown-role` (يتأكد إن الحقل `—`، مفيش `<@&` في الكونتنت، `allowedMentions.roles = []`، و الـ escalate مرفوض والريكورد افضل `escalated: false`).
   **النتيجة:** `integration-flows` 68/68 ✅ + كل السويتات ✅.
   (كمان زرعت الرولز ناقصة في `tests/helpers/mocks.js` — partner/buy-bot roles كانو ناقصين في mock guild رغم إن السيرفر الحقيقي عندهم.)

### 3.4 إصلاحات مرحلة التدقيق من `docs/AUDIT.md` (متأكد منها في الكود دلوقتي)

| البند                                           | الحالة          | الدليل                                                                                                                                                                                                  |
| ----------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1 سباق التذكرة المكررة                         | ✅ مصلح         | قفل `pendingOpens` قبل أول `await` (`tickets.js:616-631`)                                                                                                                                               |
| T2/T3 صلاحية الإغلاق + ضغط مزدوج                | ✅ مصلح         | `canCloseTicket()` (`:979`,`:1005`) + قفل `this.closing` (`:1008`)                                                                                                                                      |
| T4 `submitRemove` بيقبل أي snowflake            | ✅ مصلح         | مش مسموح إزالة إلا الأعضاء المضافين للمذكرة (`:1259-1264`)                                                                                                                                              |
| T5 الترانسكربت 100 رسالة/نص فقط                 | ✅ مصلح         | `collectMessages` بينقّي لحد 5000 رسالة صفحات + ملف `.txt` و `.html` (`:725`, `:929-930`)                                                                                                                |
| T6 مؤقت الحذف بيضيع بعد ريستارت                 | ✅ مصلح         | `restoreDeleteTimers()` (`:494-504`)                                                                                                                                                                    |
| T7 الحذف التلقائي من `createdAt` مش النشاط      | ✅ مصلح         | `lastActivityOf()` (`:384`) + تذكير «inactive» قبل الحذف (`:431`)                                                                                                                                       |
| T10 `warningText` بتستخدم `cache.first()`       | ✅ مصلح (جزئياً) | بقت تاخد `guild` كباراميتر (`:1199`)؛ الفولباك `cache.first()` لسه موجود (§6.4)                                                                                                                         |
| T11 مميزات ناقصة في التذاكر                     | ✅ اتضافت       | priority (`:1053`), lock (`setLocked`), claim/transfer (`:1152`,`:1175`), rating (`:864`), تذكير الخمول, blacklist (`:611`)                                                                             |
| P1 `engines` node قديم                          | ✅ مصلح         | `package.json` = `node >=22.13.0` (متوافق مع `node:sqlite`)                                                                                                                                             |
| P2 `start.js` بيكتب فوق الكود الحي بدون staging | ✅ مصلح         | staging + تحقق + rollback + manifest (`start.js:405+`, `normalizeEntryPath:119` يرفض مسارات مطلقة/`..`/أقراص)                                                                                           |
| P3 قاعدة JSON تترح وتفتح فاضية بدون استرجاع     | ✅ مصلح         | `store.js` بتحاول أحدث باك أب صالح + rotating backups (`:143-170`)                                                                                                                                      |
| P4 `/rst` و `/rec restore` بدون تأكيد           | ✅ مصلح         | زرار تأكيد بنفس العضو + باك أب قبل التنفيذ (`slash/index.js:432-438`, `:853-883`, `:1237+`)                                                                                                             |
| P6 عمليات 777 غير ذرية                          | ✅ مصلح         | `atomic()` + SAVEPOINTs (`bot777/database/db.js:282+`)، `give` عليه حارس `settled` ضد الدبل-كليك، **9/9 اختبارات ذرية**                                                                                 |
| S1 SSRF في رفع الصور                            | ✅ مصلح         | `utils/safeFetch.js` (حجب private/loopback/metadata، re-validate ريدايكت، DNS pinning) + `assertSafeHttpUrl` في `shop.js:84` + `app.fetchBuffer` = `safeFetchBuffer` واللى `roleImages.js:233` بيستخدمه |
| S2 مسارات zip غير آمنة                          | ✅ مصلح         | `normalizeEntryPath` يرفض `\0`، مطلقة، `C:`, `..` (`start.js:119-132`)                                                                                                                                  |
| S5 منشنات `say`/`embed`                         | ✅ مصلح         | `allowedMentions: { parse: [] }` في كل ردود `general.js` (41,75,100,121,157,241…)                                                                                                                       |

---

## 4. باچات جديدة اكتشفتها واتصلحت في الجلسة دي

### 4.1 `tests/economy-games-upgrade.js` كان واخد 1/4 (جزء من `npm test`)

ده ملف untracked كان **فاشل من أساسه** (متسجّل في `npm test` لكن محدش شغال عليه):

1. **`newWorld is not a function`** — الملف بيستورد `newWorld` من `helpers/mocks` واللى بيصدّر `createWorld` أصلاً (حتى في HEAD). → استبدلت بالـ import الصح + نفس الـ wrapper بتاع `integration-flows` (createWorld sync + `loadEmojis` async).
2. **`leaderboard()` بترجع `[]`** — الاختبار كان بيصنع fake store **مسطح** (Map بمفاتيح نقطية)، و `leaderboard` بيقرا `getPath('coins.g1')` (مسار أب) والمسطح بيرجّع fallback. الـ Store الحقيقي nested وشغّال. → عملت `fakeStore()` محاكية لسلوك `src/database/store.js` (nested dot-path + محاكاة خطأ الكتابة لاختبار الـ refund).
3. **`fields.length >= 4` فشل** — `infoEmbed()` (ستايل البوت) بيعرض الأقسام كـ blockquote واحد مش 4 fields؛ المحتوى كله موجود فعلاً. → assertion بقى يتحقق من المحتوى (Daily/Work/XP/Activity).
   **النتيجة: 4/4 ✅** — وده كان **بيخفي باج حقيقي محتمل**: أي حد شغال على `npm test` كان هيشوف 3 فشل ويتجاهلهم.

### 4.2 باوج `@unknown-role` — ر.ق §3.3.

---

## 5. لسه مفتوح (open — بهدف أو بقرار مطلوب)

| #   | البند                                             | التفاصيل                                                                                                                                                                                                                                           | محتاج                                                      |
| --- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| O1  | **عملتين عملة منفصلتين (P5)**                     | JSON `app.coins` (الشوب/المستويات/`.top`) مقابل SQLite `cowoncy` في `data/777.db` (أوامر `777`) — مفيش تحويل بينهم وشوبين منفصلين. دمجهم هيوصلح أرصدة ناس موجودة.                                                                                  | **قرار/موافقة المالك — مفيش دمج بدونها**                   |
| O2  | **رولز hard-coded (T9)**                          | أنواع التذاكر (`support`/`buy_bot`/`partner`) مكتوبة في أماكن كتير + fallback ids في `src/tickets/types.js` (`1565446860359868508`, `1580863075307884635`) + `config.buyBotId`. الإصلاح دلوقتي بيتعامل مع الرول الغايب بأمان بس الفضل في الكونفيج. | refactor (متحذرش السلوك)                                   |
| O3  | **S4: السلاش بدون `setDefaultMemberPermissions`** | مفيش `setDefaultMemberPermissions` في تعريفات `src/slash/index.js` — الفحص موجود في الـ handlers (`isAdmin`/`isStaffManager`…) بس Discord مش بيخفي الأمر عن الأدمنز العاديين في القائمة.                                                           | إضافة صلاحيات على التعريفات (مش خطر أمني، بس تجربة مستخدم) |
| O4  | **S3: صلاحية أدمن الـ 777 hard-coded**            | `COIN_ADMIN_ROLE_ID: '1561045275643215992'` في `src/bot777/config.js` — مش مربوط بـ `utils/permissions.js` الرئيسي.                                                                                                                                | ربط اختياري                                                |
| O5  | **باقي T9/T11**                                   | الترانسكربت بقى txt+html لكن مفيش أرشفة مركزية/بحث، ومفيش إحصائيات تذاكر UI.                                                                                                                                                                       | تحسينات (مش باچات)                                         |

---

## 6. الحاجات الوحشة / التشويه (ugly — مش باچات بس لازم تتصلح)

### 6.1 الهوية: «Glory» مقابل «Goaz»

- **69** occurrence لكلمة `Glory` في `src/` (فوتر كل الإمبيدات: `setFooter({ text: 'Glory' })` في `slash/index.js`, `tickets.js`, `general.js`, `badwords.js`, `afk.js`…) مقابل **1** مرة `Goaz`.
- الاسم الرسمي للريبو Goaz بس البوت بيقول Glory في كل مكان — أو حددهم في مكان واحد (`embedStyle.js`) وغيّرهم مرة واحدة.

### 6.2 لغة مخلوطة عربي/إنجليزي

- **67 ملف من 193** في `src/` فيها نص عربي جنب إنجليزي داخل نفس الأوامر.
- مثال: `src/slash/index.js` ≈ 83 نص عربي مقابل 514 إنجليزي؛ `moderationCommands.js` ≈ 127 عربي / 166 إنجليزي.
- النتيجة: ردود البوت بتغير لغتها في نص الجملة («تم إلغاء التحويل» بعدها `Error`). مفيش نظام i18n — قرار تصميمي محتاج اختيار لغة واحدة أو ترجمة كاملة.

### 6.3 `??` — **مش باج في البوت** (سؤالك)

- `data/milan-db.json`: **0** مرة `??`، **0** تسلسلات mojibake كلاسيكية (`Ã…`, `ï¿½`, `�`)، والملف UTF-8 صحيح 100% (round-trip مطابق للبايتات).
- كل occurrences لـ `??` في الكود هي **nullish coalescing operator** (`??`) — كود صح مش تلف نص.
- الـ `??` اللى في اللصق بتاعك جاي من طرف العرض (الكبينت/التصدير) مش من البوت. **ملاحظة:** ملف `C:\Users\Admin\Desktop\Goaz_Mission_All.txt` نفسه مكتوب **UTF-16LE بـ BOM** وفيه علامات `â?` مكسورة (الـ em-dash اتكتب غلط وقت التصدير) — لو بتفتحه وبتشوف `??` يبقى مصدرها هناك، هعيد كتابته UTF-8 نظيف مع التقرير ده.

### 6.4 `client.guilds.cache.first()` في 5 أماكن (unsafe لو أكتر من سيرفر)

`src/voice/voice.js:18`, `src/tickets/tickets.js:1200`, `src/events/ready.js:21`, `src/systems/stats.js:95`, `src/moderation/dmEmbeds.js:143` — كلهم بياخدوا «أول سيرفر» كفولباك. البوت شغال على سيرفر واحد دلوقتي فشغّال، بس أي إضافة سيرفر تاني هتعرض بيانات الغلط.

### 6.5 نص `@everyone`/`@here` خام في تفاصيل التذاكر (partner)

- حقل التفاصيل في التذكرة partner بياخد نص المستخدم زي ما هو ويحطه في الإمببد — **الإمببيدات مش بتببنج** فمفيش خطر ping، بس بيظهر `@everyone @here` كنص مقروء وحش.
- (الـ `Márs` اللى في اللصق: ده نص مستخدم خام برضه، مش تلف من البوت.)
- الإصلاح المقترح: replace `@everyone|@here` بـ `@\u200beveryone` في العرض.

### 6.6 Snowflakes مكتوبة في الكود

- **150** id مكتوب hard-coded في `src/` — أغلبهم **إيموجيات** (`bot777/utils/emojis.js`, `logs/logEmojis.js`, `musicbot/emojis.js` — ده شائع ومقروء)، بس فيهم رولز/رومات كمان: `welcome/welcome.js`, `systems/picturePanel.js`, `systems/stats.js`, `systems/voiceCategory.js`, `systems/forum.js`, `logs/logChannels.js`, `tickets/types.js`. لو الرومات اتغيرت الكود هيسكت.

### 6.7 ملفات قديمة في الريبو

- `docs/AUDIT.md` لسه بيقول إن T1–T11/P1–P6 «مفتوحة» — ده baseline قديم (`a21cc05`) والأغلب اتصلح (§3.4). محتاج تحديث أو وسم «أصلح في…».
- `AUDIT_REPORT.md` / `MISSION_SUMMARY.txt` / `CHANGELOG_PHASE2.md` / `AUDIT_FINAL.md` متضاربة في الأرقام (§2 تصحيح الـ 218).
- `CHAT-SUMMARY.md` (67KB) في `.gitignore` أصلاً.

### 6.8 logs بت acumulate

- `data/music-logs/bot-*.log` و `data/local-run.log` بتفضل بتتكتب (gitignored) — على استضافة 1GB ده بينفد. مفيش rotation/تنظيف.

---

## 7. مينفعش يتجرب محلياً (live-only — محتاج سيرفر حقيقي)

- تسجيل البوت (login)، تسجيل أوامر السلاش على السيرفر، واستقبالها فعلاً.
- التفاعلات الحقيقية: كيك/بان/تايم أوت/إزالة رول/رجوع عضو — يتأكدوا إن حماية المالك بتشتغل على Discord نفسه (محسوبة في الاختبارات لكن مش على API مباشر).
- الـ voice/music على سيرفر حقيقي (Lavalink/استضافة)، ولوست `panel` واللوحة الصوتية.
- التذاكر على سيرفر حقيقي: فتح/إغلاق/ترقية + التأكد إن الرولز المصححة موجودة فعلاً في السيرفر.
- `start.js selfUpdate` على الاستضافة (Pterodactyl) — متحطش على الإنتاج.

---

## 8. الإجراءات الملتزمة بيها (Compliance)

- ✅ مفيش commit / push / merge / deploy — كل التعديلات في الـ working tree بس.
- ✅ مفيش قراءة أو كشف لـ `.env`.
- ✅ مفيش لمسة لـ `C:\Users\Admin\Desktop\Glory pr`.
- ✅ `data/` و `badwords.json` اترجعوا بعد كل تشغيل اختبار واتأكدوا بـ SHA-256 (0 اختلاف).
- ✅ مفيش refactor مش مطلوب، مفيش dependencies جديدة، مفيش تغيير في السلوك غير المقصود.
- ✅ كل إصلاح اتجرب باختبار ريجريشن لما يكون عملي.

---

_End of report — 2026-12-30, 200/200 tests, check 218 files 0 problems._
