# ملخّص الشات — Glory Discord Bot (لاستكمال الشغل)

> **⚠️ تنبيه حالة (16 ديسمبر 2026):** نظام الموسيقى اتشال نهائياً من البوت (`src/music/` + `MUSIC*.md` + سكربتات Lavalink والوركرز اتمسحوا)، والبوت بقى **بوت واحد** = شات + إشراف + ليفلز + تذاكر + رياكشن رولز + ترحيب + شوب + TempVoice. أي بند في الملخص ده بيذكر «موسيقى / Lavalink / وركرز» يعتبر **مؤرخ وانتهى**. اختبارات الشغل دلوقتي: `check.js` + `run-tests.js` (40) + `integration-flows.js` (51).

> تاريخ آخر تحديث: 14 ديسمبر 2026
> الريبو: `https://github.com/fahodamoh-stack/Goaz.git` (فرع `main`)
> المسار المحلي: `C:\Users\Admin\Desktop\faodsadasd-main\faodsadasd-main`
> آخر كوميت كود: **`9fd1eae`** (والملخّص ده نفسه اترفع بعده في `47c9759`) — الحالة: المحلي = الريموت.

---

## 0) أهم حاجة تقرأها الأول (الحالة الحالية)

- البوت شغال على هوستنج **Orihost (Pterodactyl)** بس. البوت المحلي **موقوف نهائياً** (0 عمليات node/java) — ممنوع تشغيل الاتنين مع بعض.
- الهوستنج بيحدّث نفسه من GitHub عند كل **Restart**: `MAIN_FILE=start.js` بينزّل زيب الريبو ويفكّه مع الحفاظ على `.env` و `data/` و `node_modules/`. (لإيقاف التحديث الذاتي: `GLORY_AUTO_UPDATE=0`.) عشان كده **بعد أي Push لازم تقول للمستخدم يعمل Restart على Orihost** وبدونها التعديل مش هيوصل.
- **أوامر للمالك بس:** البوت يشتغل/يقف محلياً بس لما المستخدم يقول «شغّل» / «وقف البوت». ممنوع لمس `.env` خالص. التوكن موجود في `.env` بس.
- **لازم Restart دلوقتي على Orihost** عشان يوصله `9fd1eae` (Partner ticket + استثناء روم البادووردز).

### إزاي تشتغل على أي تعديل جديد (نفس الـ workflow اللي ماشي بيه الشغل كله)

```powershell
node scripts/check.js        # لازم: 86 ملف JavaScript، 0 problem(s)
node tests/run-tests.js      # unit — آخر نتيجة موثّقة: 40/40
node tests/integration-flows.js  # آخر نتيجة موثّقة: 53/53
git add <الملفات> ; git commit -m "..." ; git push origin main
```

وبعد الـ push قلّ للمستخدم يعمل **Restart على Orihost**.

---

## 1) قواعد عامة وثوابت (اتفقنا عليها ومش بتتغير من غير سؤال)

- الأوامر المعروفة بتشتغل **من غير بريفكس**، و `.say` / `.say!` بالنقطة بس. رسايل أوامر البوت **ما بتتمسحش** — باستثناء `.مسح` اللي بيمسح رسالته هو كمان بعد ما تأكيد يطلع (والتأكيد نفسه بيتمسح بعد 5 ثواني).
- كل نتيجة أمر ناجحة = إمبد دهبي كبير «✅ Mission completed successfully!» (أفاتار المستدعي + فوتر، بيختفي بعد 5 دقائق؛ و5 ثواني في حالة `.مسح`). الأخطاء ومنع الصلاحيات والـ cooldown بتفضل نص قصير عادي من غير إمبد.
- رياكشن نجاح الأوامر: إيموجي `1580923175489896448`.
- أوامر `رانك` و `.top` و `.i` شغالة **بس في روم الرانك** `1579929924712669416`.
- `رول` / `شيل`: اختيار بصفحات 25 في الصفحة، للطالب بس.
- كارت الترحيب بينزل في **رومَين**: `1560996836808855593` + `1567429021707538562`.
- كارت الرانك: من غير أيقونة سيرفر، من غير إيموجي بوست، اسم العضو تاج أبيض فوق شمال، كابشن XP، رقم الـ level عادي في البيل، وصورة أعلى رول.
- صور الرولات في الـ DB (`roleImages`)، والافتراضي `fahd.png`. أمر `/lvl edit` شغّال **بس** على الرول `1561045275643215992`.
- الردود تكون بالعامية المصرية، مختصرة وواضحة، من غير إيموجي في كلام المساعد.

---

## 2) اللي اتعمل واترفع (بالترتيب، من الأقدم للأحدث)

| الكوميت | اللي اتعمل فيه |
|---|---|
| `bf82142` | إصلاح OggOpus في محرك الموسيقى |
| `90ec98b` | تسريع الموسيقى |
| `93602f8` | `.مسح` يمسح رسالة الأمر نفسه بعد التأكيد (4 مسحات: 3 هدف + الأمر) |
| `ccf34a2` | إعادة تصميم كارت **الليفل-أب**: شيلنا الـ GIF المتحرك، 3 أجزاء بفواصل (ترحيب \| الليفل/الريواردز \| البار والكابشن)، البار من صور `bar.1.png`…`bar.4.png`، اسم العضو آخر سطر تحت صورة الرول. وإصلاح كابشن الـ XP في `levelMath.progress()`: بيعد جوه الليفل الحالي (`0 / 156 XP to level 2 · 0%` مش `100 / 256 · 0%`) — المستخدم اختار «عدل الكبشن» |
| `845d498` | إعادة بناء نظام **AFK** كله (المستخدم اختار الأربعة): (1) رد كارت دهبي + رياكشن نجاح عند التعيين، وشكل ترحيب بالرجوع محسن؛ (2) بيشتغل من نص الرسالة («انا afk شوية») بس مش على نص الأوامر؛ (3) إشعار واحد مجمعّ لما أكتر من عضو AFK يتعملهم منشن؛ (4) بيتشال مع أي رسالة **أو** أي نشاط صوتي |
| `7d6a3e5` | **الموسيقى**: بعد ما آخر مستمع يسيب الروم، البوت بيرجع لروم الـ voice247 بعد **10 ثواني** مهلة (حتى مع وضع 24/7 أو إطفاء الـ auto-disconnect)؛ لو حد رجع جوه المهلة الإلغاء بيتلغي |
| `cd0cc55` | **TempVoice**: خروج المالك بيحذف الروم + غرفة الانتظار + السجل كله؛ قاعدة «رومَين بانل بس»: بانل التحكم + بانل الموسيقى، والزايد بيتمسح؛ كارت الهيلب بتاع الموسيقى ما بينزلش في الرومات المؤقتة. وفيه كوميت ده اترفع معاه ملف `EMOJI-INVENTORY.md` (جرد الإموجيهات — شوف قسم 3-ج) |
| `9fd1eae` | **تذكرة Partner** نوع تالت جديد في السيلكت (إيموجي `1581981736726695987`، الرول `1579914535022628955` يقدر يشوف التذكرة وبيتعمله بينج) + **DM للمالك** أول ما تذكرة Partner تتفتح (ولوق روم لو الـ DM مقفول). ونفس الكوميت: إضافة روم `1578405381577773209` لقايمة استثناءات البادووردز |

### تفاصيل أنظمة موجودة من قبل (ما تتكسرش)

- **TempVoice:** الرومات بس في الكاتجوري `1565806593726087300`، الاسم `੭୧-𝒈֟𝗹𑄝ִ𝗼𝗿𝘆๋`، بانل لوبي + بانل تحكم بالروم مكتوب فيه `Copyright © فهد اسد السججون`. خروج المالك من غرفة الانتظار بتاعته **مش** خروج (الروم ما بتتمسحش لو راح الانتظار).
- **الموسيقى:** مفيش أوامر سلاش؛ بانل واحد للروم بيتعدّل في مكانه؛ تحديث كل 5 ثواني؛ `⏳ Loading...` لحد ما يشتغل فعلاً، والفشل بيظهر 90 ثانية؛ توقيع `Made by فهد اسد السججون` + إيموجي `1580575004016246925` + كوبيرايت. المحرك: `config.lavalink.engine: "auto"` — Lavalink الأول وNative (yt-dlp، بايب OggOpus، بري-فليتش لأول نتيجة بحث + قارئ ملف بينمو + تجهيز التراك اللي بعده) فال باك. مفيش Java على Orihost و yt-dlp بيتنزل هناك.
- **اختبارات:** عند تعديل أي نظام زوّد اختبار في `tests/integration-flows.js` أو `tests/run-tests.js` عشان الأرقام تفضل 40 + 53. الـ fake player والـ mocks جاهزين في `tests/helpers/mocks.js` (هيلبرز الاختبارات: `cmd(w, member, text, opts)` و `act(w, i)` و `lastText(w)` و `w.sentTo(id)` و `newWorld()`).

---

## 3) الباقي اللي وقفنا عنده — بالترتيب (ده أهم قسم)

### أ) طلبات المستخدم الأخيرة — لسه **ما اتنفذتش** (وصلت في آخر رسالتين قبل الملخّص)

1. **الـ INVITES — العدد الحقيقي مش من ساعة ما البوت دخل**
   - الوضع الحالي (`src/systems/invites.js`): عند بدء تشغيل البوت بياخد snapshot بعدد مرات استخدام كل إنفايت، وبيحسب لكل عضو الانضمامات اللي حصلت **بعد** الـ snapshot ده بس (مخزّنة في `data.invites.<userId>`)، وأمر `.i` بيعرض الرقم ده. يعني الأعداد ناقصة تاريخياً — بتبدأ من صفر من ساعة ما البوت دخل السيرفر.
   - المطلوب: البوت يعرض **العدد الحقيقي** اللي العضو دخّله على السيرفر (الليفل تايم كله).
   - الطريق الطبيعي: حساب من ديسكورد نفسها — مجموع `uses` كل إنفايت مملوك للعضو ده وقت عرض `.i` (fetch جديد). ملحوظة: `recordJoin` بيستخدمه كمان كارت الترحيب للـ inviter — ما تكسرهوش.
   - لسه محتاج تأكيد من المستخدم على التفسير ده قبل التنفيذ (أو تنفّذ بالتفسير ده وتلفت نظره).

2. **كارت الرانك / الليفل-أب — «شيل دي، خلي زي دا» (الصورتين المرفوعتين في الشات)**
   - المستخدم بعت صورتين وقال: «وشيل دي خلي زي دا، خلي الرانك يكون زي دا مع التغيير».
   - **الصورة الأولى:** بانر عريض غامق، أيقونة نجمة فوق شمال في مربع، أفاتار العضو على الشمال بحلقة خضرا (ولابس طاقية بابا نويل).
   - **الصورة التانية (المثال المطلوب):** إمبد كلاسيك بسيط: عنوان `Level up, Abohajar.!`، سطر `@Abohajar. reached level 2`، سطر `tier · Yellow`، سطر `Coins: +100` + إيموجي عملات، والأفاتار صغير فوق يمين.
   - الوضع الحالي: `src/systems/levelUp.js` بيبني كارت V2 من 3 أجزاء بفواصل (ترحيب + أفاتار يمين، tier/ريواردز، صورة البار + كابشن، صورة رول تحت، الاسم آخر سطر)؛ و `src/systems/rankCard.js` بيبني بانر GIF متحرك + بيلز Name/Level/Tier/%.
   - **الغموض اللي لازم سؤال واحد يحسمه:** هل التبسيط لإمبد زي الصورة التانية بيطبق على (أ) إعلان الليفل-أب بس، ولا (ب) كارت أمر `رانك` كمان، ولا (ج) الاتنين؟ وهل الصورة الأولى هي «الشكل الحالي اللي بيتمسح» ولا مرجع تاني؟ **ما تنفّذش الحتة دي من غير ما تسأل.**

3. **الـ AFK — «يعدّ الساعات»**
   - الوضع الحالي (`src/systems/afk.js`): مدة الـ AFK بتظهر بس في رسالة «Welcome back» بصيغة `xh ym zs` (بجمع الساعات لو عدّت ساعة، غير كده دقايق/ثواني). وإشعار المنشن بيظهر السبب + عدد مرات المنشن من غير مدة.
   - المطلوب (تفسير غالب): أثناء الـ AFK أو عند الإشعار يظهر العضو بقاله AFK قد إيه **بالساعات**. محتاج تأكيد: يظهر فين بالظبط (إشعار المنشن؟ كارت الترحيب بالرجوع؟ الاتنين؟) وبأي صيغة (ساعات صحيحة؟ تقريب؟ تضيف كسر؟).

4. **استثناء روم البادووردز `1578405381577773209`** — ✅ **اتعمل** في `9fd1eae` (في `config.badwordsExemptChannels` جنب الروم القديمة `1579220964586295336`). ناقصه بس الـ Restart على Orihost.

### ب) بنود قديمة لسه مفتوحة (من قبل آخر رسالتين)

5. **أزرار بانل الموسيقى**: اللون الافتراضي الطبيعي، و**أخضر** لما الزر يكون شغّال/مفعّل (`src/music/panel.js`). (سؤال أزرار التذاكر — تتلون أخضر عند التفعيل ولا لأ — ما اتأكدش لوحده.)
6. **نظام شريك اليوم** في الروم `1581981736726695987`: بوست افتتاح كل يوم («افتتاح يومي + أول واحد»)، أول لينك سيرفر يتبعت في اليوم هو شريك اليوم، البوت بيرد برقم الدور في الصف، والصف بيتبعت في نفس الروم، نفس اللينك ما بيتكررش في نفس اليوم، واللينك والصف كله في الروم ده. (وملحق بيه: تنبيه عند فتح تذكرة Partner.)
7. **لوج خروج الأعضاء**: أي عضو يطلع من السيرفر، البوت ينشر اسمه في الروم `1582111845676748921` (حدث `GuildMemberRemove` في `src/events/memberAndGuildEvents.js`).
8. **مراجعة الموبايل**: شكل الكروت والبانلات على الموبايل — المستخدم قال: «انت جرّب وظبّطه».
9. **إيموجيهات ناقصة**: ملف `MUSIC-EMOJI-PROMPTS.md` اتسلّم بدري والبرومبتات لسه منتظرة IDs الإيموجيهات اللي المستخدم هيولّدها.
10. **إعادة نشر البانلات** بعد أي Push: `.color` و `.games` و `.p` و `.panels` — الـ IDs المحفوظة القديمة (`1581951854869221397` / `1581951859495805029` / `1581951864398942299`) بتفشل بـ 10008. (بانل التذاكر بيتحدّث في مكانه من غير ما يتبعت جديد.)
11. سؤال توقيع «by fahd» اتساب من غير توضيح — البوت بيستخدم `فهد اسد السججون` زي ما هو.

### ج) جرد الإموجيهات (اتعمل في `cd0cc55`)

- الملف: `EMOJI-INVENTORY.md` في جذر الريبو — 125 مدخل إيموجي مخصص في `config.json` (114 مفتاح في `config.emojis`: 73 مستخدمة فعلاً في الكود، 41 مهيأة بس + بتاع التيكتس والرياكشن-رولز والألعاب ونجاح الأوامر).
- **المكسر/الناقص (5):** `barYellow` و `barGreen` و `barBlue` و `barPurple` — الـ IDs بتاعتهم مطابقة لـ IDs رولز في الكونفيج (مستحيل إيموجي ورول بنفس الرقم)، و `middleFinger` مكرر نفس ID بتاع `madeByGlory`. الكود مش بيقرا `barEmoji` أصلاً فمش بيكسر حاجة دلوقتي. برومبتات توليد جاهزة بالإنجليزي للأربعة + واحد للخمسة في قسم «إموجيهات ناقصة — برومبتات جاهزة» في نفس الملف.
- مفيش أي مفتاح بيستخدمه الكود وهو ناقص من الكونفيج، ومفيش IDs وهمية في الإنتاج.

---

## 4) IDs مهمة (مختصرة)

| الحاجة | القيمة |
|---|---|
| جيلد السيرفر | `1539363168579747840` |
| البوت | `1570678137702977567` |
| رول الإدارة/المشرفين | `1561045275643215992` |
| إيموجي نجاح الأوامر | `1580923175489896448` |
| إيموجي/روم الشريك | `1581981736726695987` |
| رول الشريك (تذكرة Partner) | `1579914535022628955` |
| روم voice247 | `1571189604155924542` |
| روم لوج الخروج | `1582111845676748921` |
| روم استثناء البادووردز الجديدة | `1578405381577773209` |
| روم الرانك (رانك/.top/.i) | `1579929924712669416` |
| كاتجوري VV (رومات TempVoice) | `1565806593726087300` |
| غرف الترحيب | `1560996836808855593` + `1567429021707538562` |

---

## 5) ملفات مفتاحية

- `src/systems/invites.js` — عدّادات الإنفايت (البند 1).
- `src/systems/levelUp.js` + `src/systems/rankCard.js` + `src/systems/levelMath.js` — كروت الليفل والرانك (البند 2).
- `src/systems/afk.js` — الـ AFK (البند 3)، مرجع للأسلوب.
- `src/systems/badwords.js` + `config.json` (`badwordsExemptChannels`) — البادووردز.
- `src/tickets/tickets.js` — التذاكر وبانل الـ Partner.
- `src/systems/tempVoice.js` — الرومات المؤقتة وقاعدة البانلين.
- `src/music/manager.js` + `src/music/panel.js` — الموسيقى (البند 5).
- `src/events/memberAndGuildEvents.js` — أحداث الدخول/الخروج والأصوات (البند 7).
- `src/events/messageCreate.js` — ترتيب المعالجة: badwords ← relay ← afk ← welcome back ← afk mentions ← rank ← commands ← XP.
- `config.json` — كل الإعدادات والـ IDs.
- `EMOJI-INVENTORY.md` + `MUSIC-EMOJI-PROMPTS.md` — الإموجيهات.

---

## 6) ملحوظات معروفة (noise في اللوجز — طبيعية)

- سبام إعادة اتصال Lavalink، و `[reactionRoles] missing Manage Roles`، و `log rooms setup failed: <#1581564564628185159> is not a category channel`، و `[voice] #voice247 denies Connect for @everyone` في الاختبارات — دي ضوضاء معروفة ومش أخطاء حقيقية.
- 3 ملفات تشخيص في الريبو ما اتدفعتش ومش تبع البوت: `scripts/tokentest.js`, `scripts/voicecheck.js`, `scripts/voiceudp.js` — سيبها زي ما هي.
- في الـ gitignore: `data/` و `.env`.
- مكونات Discord V2: Container=17، Section=9، TextDisplay=10، Button=2، ActionRow=1، MediaGallery=12، Separator=14؛ فلاج V2 هو `32768`.

---

## 7) أول خطوة بعد قراءة الملف ده

1. قول للمستخدم يعمل **Restart على Orihost** (عشان `9fd1eae`).
2. اسأل سؤال الرانك (بند 2) وبعده نفّذ بنود قسم (3-أ) بالترتيب: Invites ← Rank ← AFK hours.
3. بعد كل دفعة: `node scripts/check.js` + الاختبارين (40 + 53)، وبعدين commit و push، وقول «اعمل Restart على Orihost».

---

## 8) قائمة مراجعة — كل طلباتك بالحالة (اتضافت بعد مراجعة الملف مقابل الشات كله)

| # | طلبك | الحالة |
|---|---|---|
| 1 | الأوامر المعروفة من غير بريفكس؛ `.say` / `.say!` بالنقطة بس | ✅ تم |
| 2 | رسايل الأوامر ما بتتمسحش — إلا `.مسح` يمسح رسالته هو كمان بعد التأكيد (والتأكيد بيختفي بعد 5 ثواني) | ✅ تم (`93602f8`) |
| 3 | كل أمر ناجح = إمبد دهبي «✅ Mission completed successfully!» بأفاتار المستدعي + رياكشن `1580923175489896448`؛ الأخطاء نص عادي | ✅ تم |
| 4 | `رانك` و `.top` و `.i` في روم الرانك `1579929924712669416` بس | ✅ تم |
| 5 | `رول` / `شيل` بصفحات 25 للطالب بس | ✅ تم |
| 6 | كارت ترحيب في الرومَين | ✅ تم |
| 7 | كارت رانك: من غير أيقونة سيرفر/إيموجي بوست، تاج اسم أبيض فوق شمال، كابشن XP، رقم ليفل عادي، صورة أعلى رول | ✅ تم (وفيه طلب تعديل شكلي لسه — بند 2 في قسم 3-أ) |
| 8 | صور رولات في DB، افتراضي `fahd.png`، و `/lvl edit` للرول `1561045275643215992` بس | ✅ تم |
| 9 | TempVoice: كاتجوري VV بس، الاسم المميز، بانل لوبي + بانل روم، `Copyright © فهد اسد السججون` | ✅ تم |
| 10 | TempVoice: خروج المالك يمسح الروم + الانتظار + السجل؛ بانلين بس في الروم | ✅ تم (`cd0cc55`) |
| 11 | موسيقى: من غير سلاش، بانل واحد بيتعدّل مكانه، تحديث 5 ثواني، `Loading...` لحد ما يشتغل، فشل 90 ثانية، التوقيع والإيموجي `1580575004016246925` والكوبيرايت | ✅ تم |
| 12 | موسيقى: آخر مستمع يمشي → البوت يرجع voice247 (بعد 10 ثواني مهلة، حتى مع 24/7) | ✅ تم (`7d6a3e5`) |
| 13 | أزرار بانل الموسيقى: لون افتراضي، وأخضر لما تشتغل | ⏳ لسه (بند 5) |
| 14 | كارت الليفل-أب: من غير GIF، 3 أجزاء بفواصل (ترحيب \| الليفل/الريواردز \| البار والكابشن)، بار `bar.1-4.png`، الاسم تحت صورة الرول، كابشن XP يعدّ جوه الليفل (`0 / 156 … 0%`) | ✅ تم (`ccf34a2`) |
| 15 | «خلي الرانك زي الصورة مع التغيير» (إمبد بسيط زي مثال Abohajar) | ❓ محتاج تأكيدك: الليفل-أب بس ولا `رانك` كمان (بند 2) |
| 16 | AFK كامل: كارت دهبي + رياكشن، من نص الرسالة مش الأوامر، إشعار مجمع، يتشال برسالة أو نشاط صوتي | ✅ تم (`845d498`) |
| 17 | «خليه في AFK يعدّ الساعات» | ❓ محتاج تأكيدك: فين وبأي صيغة (بند 3) |
| 18 | تذكرة Partner (إيموجي `1581981736726695987` + رول `1579914535022628955`) وإشعار ليك عند الفتح | ✅ تم (`9fd1eae`) |
| 19 | نظام شريك اليوم في الروم `1581981736726695987`: افتتاح يومي، أول لينك هو الشريك، رد برقم الدور، الصف في نفس الروم، منع تكرار اللينك في اليوم، كله في الروم ده | ⏳ لسه (بند 6) |
| 20 | أي حد يطلع من السيرفر → اسمه ينزل في الروم `1582111845676748921` | ⏳ لسه (بند 7) |
| 21 | Invites: عدد حقيقي (الليفل تايم) مش من ساعة ما البوت دخل | ⏳ لسه + محتاج تأكيد التفسير (بند 1) |
| 22 | بادووردز مسموح في الروم `1578405381577773209` | ✅ تم (`9fd1eae`) |
| 23 | جرد كل إموجيهات البوت + برومبتات توليد للناقص بس (من غير تنفيذ) | ✅ تم (`EMOJI-INVENTORY.md`) |
| 24 | الإيموجيهات الناقصة من `MUSIC-EMOJI-PROMPTS.md` — منتظر IDs اللي هتولّدها | ⏳ عندك انت |
| 25 | شكل البوت مظبوط على PC والموبايل («انت جرّب وظبّطه») | ⏳ مراجعة الموبايل لسه (بند 8) |
| 26 | البوت يشتغل من GitHub على Orihost ويتحدّث عند Restart؛ المحلي واقف دايماً؛ تشغيل/إيقاف محلي بـ «شغّل» / «وقف البوت» بس؛ ممنوع لمس `.env` | ✅ شغال (قاعدة ثابتة) |
| 27 | كل الكلام/النصوص الحرفية اللي البوت بيطلعها (الأوامر، البانلات، الردود، الـ DMs، اللوجات) مكتوبة جوه برومبت إعادة البناء | ✅ تم (قسم 13 جوه البرومبت) |

---

## 9) برومبت إعادة البناء من الصفر (انسخ البلوك كله وابعه لأي AI)

> البلوك اللي تحت ده برومبت كامل وجاهز للنسخ. أي AI ياخده يبني البوت من أول وجديد بنفس مواصفاتك بالحرف — بما فيها البنود اللي لسه ما اتعملتش في النسخة الحالية (رقم 13 و19 و20 و21 و25 في قايمة المراجعة). الحاجتين اللي كانوا محتاجين تأكيدك اتحسموا فيه بقرارات واضحة تحت (الليفل-أب إمبد بسيط، وساعات الـ AFK تظهر في الإشعار والترحيب) — عدّلهم في البرومبت لو عايز غير كده. وقسم 13 جوه البرومبت فيه **كل نصوص البوت الحرفية** (من الكود الحالي) عشان النسخة الجديدة تطلّع نفس الكلام.

```text
ابنِ من الصفر بوت ديسكورد اسمه "Glory" بـ Node.js و discord.js (مكونات V2 حيث مطلوب)،
سيرفر واحد، والمواصفات دي دقيقة وحرفية — ما تخترعش أي ID من عندك، واستخدم القيم اللي هنا بالظبط.
ردّك ليا يكون بالعربية المصرية مختصر وواضح ومن غير إيموجي في كلامك.

== 0) البنية والهوستنج ==
- الريبو على GitHub، والهوستنج على Orihost (Pterodactyl، Node حديث، مفيش Java).
- نقطة الدخول MAIN_FILE=start.js: عند كل تشغيل يحدّث نفسه من GitHub (ينزّل زيب الريبو ويفكّه)
  مع الحفاظ دايماً على: .env و data/ و node_modules/. متغير GLORY_AUTO_UPDATE=0 يلغي التحديث.
- التوكن في .env بس، وممنوع لمسه أو رفعه لأي مكان. .env و data/ في .gitignore.
- قاعدة ثابتة: البوت المحلي واقف دايماً (الهوستنج هو اللي شغال)؛ ممنوع تشغيل الاتنين مع بعض؛
  والبوت المحلي ما يشتغل/يقف إلا لما أقول «شغّل» أو «وقف البوت».
- بعد كل دفعة شغل: شغّل فحص الصياغة + الاختبارات، اعمل commit و push، وقولّي أعمل Restart على Orihost.

== 1) سلوك عام للأوامر ==
- الأوامر المعروفة بتشتغل من غير بريفكس، ما عدا .say و .say! بالنقطة بس.
- رسايل أوامر البوت ما تتمسحش أبداً — باستثناء أمر .مسح: بيمسح رسالته هو كمان بعد ما تأكيد المسح يطلع
  (3 رسايل الهدف + رسالة الأمر)، والتأكيد نفسه بيتمسح تلقائياً بعد 5 ثواني.
- كل أمر ناجح رده إمبد دهبي كبير عنوانه «✅ Mission completed successfully!» فيه أفاتار المستدعي وفوتر،
  وبيعيش 5 دقايق (و5 ثواني بس في .مسح)، وبيتحط رياكشن نجاح بإيموجي 1580923175489896448 على رسالة الأمر.
- الأخطاء ومنع الصلاحيات والـ cooldown: نص قصير عادي بس، من غير إمبد ومن غير رياكشن نجاح.
- الشكل لازم يبقى مظبوط على الكمبيوتر والموبايل (متجاوب، ما يفيضش بره الشاشة).

== 2) الثوابت والـ IDs (استخدمها زي ما هي) ==
- Guild: 1539363168579747840 | البوت: 1570678137702977567
- رول الإدارة/المشرفين (المسؤول): 1561045275643215992 — أمر /lvl edit شغال على الرول ده بس.
- روم الرانك (رانك و .top و .i شغالة هنا بس، وفي أي روم تاني تتجاهل بصمت): 1579929924712669416
- روما الترحيب (كارت الترحيب ينزل في الاتنين): 1560996836808855593 و 1567429021707538562
- كاتجوري VV (رومات TempVoice هنا بس): 1565806593726087300
- روم الـ voice247 (كرسي البوت الدائم): 1571189604155924542
- إيموجي/روم الشريك: 1581981736726695987 | رول الشريك: 1579914535022628955
- روم لوج خروج الأعضاء: 1582111845676748921
- روما استثناء البادووردز: 1578405381577773209 و 1579220964586295336
- إيموجي نجاح الأوامر: 1580923175489896448 | إيموجي توقيع الموسيقى: 1580575004016246925
- إيموجي تذاكر: Support=1575883561393848462 ، Buy Bot=1570690002839539742 ، Partner=1581981736726695987

== 3) الليفلز وكارت الرانك وإعلان الليفل-أب ==
- نظام XP بالرسايل مع كولداون، ليفلات ورول ليفل وريواردز (عملات + رول دائم عند ليفل البيرماننت + رول MAX)،
  وتيرز بحالات (ألوان ورولات حالة للعرض بس، ما بتتوهبش).
- كابشن التقدم بيعدّ جوه الليفل الحالي بس: «156 / 312 XP to level 3 · 50%» — ممنوع «612 / 768 · 0%».
- البار من أصول جاهزة bar.1.png…bar.4.png حسب النسبة (config levelSystem.barBands)، ولو الصورة ناقصة الكابشن يفضل شغال.
- إعلان الليفل-أب: إمبد كلاسيك بسيط زي المرجع ده بالحرف:
  العنوان «Level up, {الاسم}.!»، سطر «@{الاسم} reached level {الرقم}»، سطر «tier · {اسم التير}»،
  سطر «Coins: +{العملات} {إيموجي العملات}» (وسطور الريواردز الإضافية لو اتوهبت فعلاً)،
  الأفاتار صغير فوق يمين، لون الإمبد من لون التير، منشن للعضو بس — من غير GIF ومن غير أجزاء زيادة ولا صورة رول تحت.
- كارت أمر «رانك»: بانر GIF (أفاتار بينط جوه البانر بحلقة بلون التير + تاج اسم أبيض فوق شمال من غير أيقونة سيرفر
  ومن غير إيموجي بوست)، بعدها بيلز Name و Level (الرقم عادي من غير زخرفة) و Tier(% من غير بوست)،
  سطر تقدم رفيع + كابشن XP اللي فوق، وقسم «Rewards you earned» (عملات الليفل التراكمية + رول الليفل الحالي بلونه)،
  وصورة أعلى رول للعضو (من DB الصور roleImages، والافتراضي fahd.png) داخل البانر.
- صور الرولات في DB (roleImages) قابلة للتعديل بأمر /lvl edit للمسؤول بس.

== 4) الترحيب والإنفايتات ==
- عند انضمام عضو: كارت ترحيب في رومَي الترحيب، فيه الأفاتار وعدد الأعضاء ومن دعاه (inviter).
- عدّاد الإنفايتات (.i من روم الرانك): الرقم الحقيقي الكلّي اللي العضو دخّله في السيرفر كله منذ إنشاء إنفايته —
  بيتحسب من Discord نفسها (مجموع uses كل إنفايت مملوك له) مش من ساعة ما البوت دخل السيرفر.
  (الانضمامات اللي حصلت قبل البوت لازم تتحسب؛ ما تبدأش من صفر عند أول تشغيل.)

== 5) الـ AFK ==
- التعيين: كلمة afk في أول الرسالة أو في نص رسالة عادية («انا afk شوية») — بس ممنوع تشتغل على نص أوامر.
  إعادة التعيين بتحدّث السبب بس وبتحتفظ بوقت البداية الأصلي.
- الرد عند التعيين: كارت دهبي (Mission completed) + رياكشن النجاح.
- إشعار المنشن: لو اتعمل منشن أو رد على عضو AFK، عدّاده يزيد ورسالته تتخزن في صف الانتظار (لحد 50)،
  ولو كذا عضو AFK في نفس الرسالة يطلع إشعار واحد مجمّع فيهم كلهم (من غير سبام).
- مدة الـ AFK محسوبة وبتظهر بالساعات في موضعين: إشعار المنشن («AFK منذ 2h 15m») ورسالة الترحيب بالرجوع.
  الصيغة: ≥ ساعة ← «2h 15m»، أقل من ساعة ← «25m».
- الإنهاء: أول رسالة من العضو أو أي نشاط صوتي (دخول/نقل/ميوت/دياف/ستريم) — بيبعت ترحيب بالرجوع مع الأفاتار
  والمدة والرسايل اللي فاتته (المرسِل والروم والوقت ونص مختصر) في الروم اللي اتعيّن فيها الـ AFK.

== 6) الموسيقى ==
- مفيش أي أمر سلاش للموسيقى. التحكم من بانل واحد لكل روم صوتي، يتبعت مرة ويتعدّل في مكانه للأبد، تحديث كل 5 ثواني.
- عند دخول أول شخص لروم صوتي: رسالة هيلب مرة واحدة + البانل (ما عدا رومات TempVoice — الهيلب ما بينزلش فيها؛ شوف قسم 7).
- البانل بيظهر: التحميل «⏳ Loading...» لحد ما التراك يشتغل فعلاً (مفيش «شغال» وهمي)،
  والفشل بيظهر 90 ثانية وبعدين يكمل على اللي بعده. وفيه: التراك الحالي والبوستون البار ووقت متبقي،
  الأغنية اللي بعدها، الصف، الفوليم، الفلاتر، المفضلة، الإعدادات (DJ role، فوليم افتراضي، vote-skip،
  فصل تلقائي، وضع 24/7، ثواني الخمول).
- التوقيع في البانل: «Made by فهد اسد السججون» + إيموجي 1580575004016246925 + «Copyright © فهد اسد السججون».
- المحرك engine: auto — Lavalink الأول، ولو مش متاح NativeAdapter: yt-dlp بايب OggOpus مباشر للصوت
  (بري-فليتش لأول نتيجة بحث مرة واحدة، قراءة من ملف بينمو حتة حتة، تجهيز التراك اللي بعده في الخلفية) —
  لازم الأغنية تبدأ بسرعة وتبقى مستقرة من غير تقطيع.
- أزرار البانل: لونها الافتراضي عادي، وبتتلون أخضر (Success) لما الحالة تكون مفعّلة فعلاً (زي Pause شغال/مش شغال،
  والفلاتر والمفضلة وحالة الـ 24/7).
- آخر مستمع يسيب الروم: بعد 10 ثواني مهلة البوت يرجع لكرسي الـ voice247 (حتى لو وضع 24/7 مفعّل والفصل التلقائي مقفول)،
  والصف بيتحفظ؛ لو حد دخل تاني جوه المهلة الحركة بتتلغي. (البوت عنده كرسي voice247 دائم self-mute/self-deaf وووتش دوج.)

== 7) TempVoice ==
- الدخول لروم الصانع (أو ضغطة CREATE VOICE من بانل اللوبي وانت جوه أي روم صوتي) بيخلق روم شخصية جديدة،
  دايماً جوه كاتجوري VV (1565806593726087300) بس، وباسم «੭୧-𝒈֟𝗹𑄝ִ𝗼𝗿𝘆๋».
- في شات الروم: بانل تحكم العميل (NAME/LIMIT/PRIVACY/WAITING/CHAT/TRUST/UNTRUST/INVITE/KICK/REGION/BLOCK/DELETE)
  مكتوب فيه «Copyright © فهد اسد السججون»، وبانل اللوبي في روم مخصص فيه زر CREATE VOICE بس.
- خروج المالك من رومه (ما عدا لما ينقل لغرفة الانتظار بتاعته) بيحذف كل حاجة: الروم + غرفة الانتظار + سجل الـ DB.
  والروم الفاضية بتتمسح برضو. (CLAIM متاحة لما المالك مش موجود فعلاً.)
- قاعدة البانلَين: شات أي روم مؤقت فيه بطاقتين بوت بس — بانل التحكم + بانل الموسيقى (لو موجود).
  أي بطاقة بوت تالتة (هيلب موسيقى أو تكرار) بتتمسح فوراً؛ وهيلب الموسيقى ما بينزلش أصلاً في الرومات المؤقتة.
- غرفة انتظار اختيارية: الغريب غير الموثّق بيتحط فيها لحد ما المالك يدعوه؛ والمحظور بيتطرد.

== 8) التذاكر ==
- بانل بسيلكت فيه 3 أنواع: Support و Buy Bot و Partner (الإيموجيهات والرولز في قسم 2)، يتبعت بـ .tct ويُحدّث في مكانه عند تغير الخيارات.
- فتح التذكرة: قناة خاصة بصاحبها ورول النوع (Support فريق الدعم بلفة التصعيد، Buy Bot رول الشراء، Partner رول الشريك)
  وبيتعمله بينج. تذكرة واحدة مفتوحة لكل عضو.
- Partner تحديداً: أول ما تتفتح، المالك يوصله إشعار فوري (DM، ولو مقفول بينزل في روم لوج التذاكر) فيه رقم التذكرة والروم والمتقدّم والوقت.
- تحكم: Close (بتأكيد) و Claim و Add/Remove (للسابورت) و Escalation و Rename و Transcript؛
  القفل = لوج في روم ticketLogs + DM للصاحب + حذف بعد 5 ثواني، ومسح تلقائي بعد 4 ساعات.
- أزرار التذاكر والبانلز عموماً: لون افتراضي، وتخضرّ لما الحالة تبقى مفعّلة (زي Claimed/Escalated).

== 9) فلتر البادووردز ==
- الرسالة اللي فيها كلمة محظورة بتتمسح + تحذير قصير لصاحبها + لوج (الكلمة، العضو، الروم، صاحب الرد لو الرسالة رد، الوقت، النص المحذوف).
- التطبيع قبل المطابقة: همزات، ة/ه، ى/ي، تطويل، تشكيل، وحروف كبيرة/صغيرة — والمطابقة بالاحتواء جوه الرسالة.
- بيطبق على الكل (حتى المشرفين والمالك) ما عدا روما الاستثناء في قسم 2، وفيه سويتش رئيسي on/off من غير مسح الكلمات المخزنة.

== 10) شريك اليوم + لوج الخروج ==
- في الروم 1581981736726695987: البوت بيفتح كل يوم بوست افتتاح يومي مرة واحدة.
  أول لينك سيرفر يتبعت في اليوم بيكون شريك اليوم؛ لما حد يبعت لينك، البوت يرد برقمه في صف اليوم،
  وصف اليوم بيتنشر ويتحدّث في نفس الروم. نفس اللينك ما يدخلش مرتين في نفس اليوم. كل حاجة في الروم دي بس.
- أي عضو يطلع من السيرفر: البوت ينشر اسمه في الروم 1582111845676748921 فوراً.

== 11) البانلات والإيموجيهات ==
- أوامر .color و .games و .p و .panels بتبعت البانل مرة واحدة في الروم الحالي وتفتكر (channelId+messageId) وتعدّل في مكانها بعد كده —
  عند إعادة الاستخدام ما تكررش البانل (تفشل بره بالـ 10008 لو اتمسح يدوياً فتخلي الإدارة تعيد النشر) — والفواصل بين البانلات في .panels بتتمسح القديمة قبل الجديدة.
- كل الإيموجيهات المخصصة متعرفة في config (emojis) بأسماء مفتاحية (ثقة من قسم 2 + مفاتيح البوت المعروفة).
  اعمل inventory كامل: كل مفتاح مستخدم فين وغرضه إيه وحالته. للناقص/المكسور: اكتب برومبتات توليد صور جاهزة بس (ما تنفّذش وما تخترعش IDs).
  ملحوظة: الـ IDs بتاعة barYellow/Green/Blue/Purple حالياً مطابقة لرولز ومفتاح middleFinger مكرر madeByGlory — دول لازم يتصلحو بإيموجيهات حقيقية مرفوعة.

== 12) هيكل الكود وطريقة الشغل ==
- هيكل مجزأ: src/commands و src/events و src/systems (levels, rankCard, levelUp, afk, badwords, invites,
  tempVoice, roleImages, shop…) و src/music (manager/panel/adapters/nativeAdapter/settings/search/filters/interactions)
  و src/tickets و src/voice و src/welcome و src/moderation و src/database (JSON store في data/) و src/utils.
- اختبارات: unit + integration بـ mocks كاملة (بدون اتصال حقيقي بديسكورد) و fake player للموسيقى؛
  أي نظام يتعدّل يزيد له اختبار. فحص صياغة لكل ملفات JS قبل أي push.
- الترتيب: 1) الهيكل والتحديث الذاتي، 2) الأوامر العامة وإمبد النجاح، 3) الليفلز والرانك والترحيب،
  4) الموسيقى، 5) TempVoice، 6) التذاكر، 7) AFK والبادووردز والإنفايتات وشريك اليوم ولوج الخروج،
  8) جرد الإموجيهات وبرومبتات الناقص، 9) مراجعة موبايل وPC.
- لو طلب غامض: اسألني سؤال واحد بخيارات واضحة قبل ما تنفّذ من عندك. ما تخمنش IDs ولا مواصفات.
- ابدأ بالمرحلة 1 وبعدها كمّل مرحلة مرحلة وقولّي نعمل Restart امتى.

== 13) كل نصوص البوت بالحرف (انسخها كما هي؛ {…} = متغيرات) ==

أ) عام وأخطاء:
- إمبد النجاح: اللون 0xf0b232 | العنوان «✅ Mission completed successfully!» | الوصف = نص النتيجة | الفوتر «Congrats {username}! · {command}» | الأفاتار thumbnail.
- أخطاء سريعة (بتتمسح بعد 5 ثواني): «You don't have permission!» | «Unknown command!» | «Please wait {n}s before using this command again.» | «Command failed: {error}» | «This menu belongs to someone else.» | «This panel belongs to someone else.»
- بانل قديم: «This panel is out of date — rejoin the voice channel to get a fresh one.» + سطر عربي «هذه اللوحة قديمة — ادخل الروم الصوتي تاني عشان توصلك لوحة جديدة.»

ب) أوامر عامة:
- help: العنوان «{sparkle} Commands» | أول سطر «Prefix: `{prefix}` · Use `{prefix}help <command>` for details» | تفاصيل أمر: حقول Usage و Category و Aliases.
- .say فارغ: «Write something to say.» | فشل: «Could not send: {error}»
- embed فارغ: «Usage: embed <title> | <message>»
- بوست: العنوان «{fire} Booster» أو «🚀 Booster» | الوصف سطران: «اتفضل <@&{role}>» أو «انت معاك رول البوستر أصلاً <@&{role}>» ثم «بقيت تلفل أسرع! الـ XP بتاعك بقى ×2»
- .top: العنوانان «💬 أفضل نقاط الكتابة» و «🎙️ أفضل نقاط الصوت» | كل حقل: الاسم «◆ #{n}» (و«🔷 #{n}» لصاحب الطلب) وقيمته «<@{user}>\nمستوى: {level} · خبرة: {points}» | قايمة فاضية: «—»
- .i: «You invited **{n}** member(s) to Glory.» | «No members have joined through your invite yet.» (نفس النص بنفس الصيغة، بس الـ n هو العدد الحقيقي الكلّي)

ج) كارت الترحيب (نفس النص في الرومَين):
«## ⌗ ωᥱℓᥴ𐐫꧑ᥱ ! 🌈»
«## Welcome {منشن} to GLORY!»
«### pls read the <#rules>»
«### talk with ppl here <#chat>»
«members · {عدد الأعضاء}»
«invite by {منشن الداعي}» ← سطر اختياري لو الداعي معروف

د) الليفل-أب والرانك:
- الليفل-أب البسيط: العنوان «Level up, {name}.!» | «@{name} reached level {n}» | «tier · {tier}» | «Coins: +{n} {إيموجي العملات}» (+ أسطر «Level Role: <@&..>» و«Bonus: <@&..>» و«MAX: <@&..>» لو اتوهبت فعلاً)
- كارت رانك: بيلز Name و Level (رقم عادي) و Tier و «{pct}%» | الكابشن «{current} / {next} XP to level {n} · {pct}%» | عنوان ريوردز «Rewards you earned» ثم «{coins} coins» ثم «@{roleName}»

هـ) AFK:
- تعيين: «**{name}** is AFK — {reason}» (من غير سبب: «**{name}** is AFK»)
- إشعار فردي: العنوان «{name} is AFK» | الوصف «{reason أو AFK} · mentioned {n} time(s) · AFK منذ {duration}»
- إشعار مجمع: العنوان «{n} members are AFK» | سطور «• **{name}** — {reason} · mentioned {n} time(s) · {duration}»
- ترحيب بالرجوع: العنوان «{bunny} Welcome back!» أو «Welcome back!» | الوصف «You were AFK for {duration}.» ثم قسم «**While you were away ({n} message(s)):**» وسطور «• **{from}** in <#..> <t:R> — {نص}» ولو أكتر «… and {n} more»
- صيغة المدة: ≥ ساعة «2h 15m» | أقل من ساعة «25m»

و) الموسيقى — التوقيع ثابت في البانل والهيلب:
«-# Made by فهد اسد السججون {إيموجي 1580575004016246925}»
«-# Copyright © فهد اسد السججون»
- البانل: عنوان «# 🎵 Glory Music» | الحالات: «⏳ **Loading...**» | «⚠️ **Couldn't load:** {title}» | «💤 **Idle**» | «⏸️ **Paused**» | «{إيموجي} **Now Playing**» (والعربي من القاموس تحت)
- سطور التراك: «**♪ {title}**» ثم المؤلف ثم «{شريط تقدم} {pos} / {dur}» أو «LIVE» | «👤 Requested by {user} · 🎧 {source}»
- سطور الحالة: «📋 Queue: **{n}** songs · 🔊 Volume: **{v}%**» | «🎛️ Filter: **{preset}** · 🔁 {Loop: Off|Loop: Track|Loop: Queue}»
- أزرار الصفوف: PLAY, PAUSE/RESUME, SKIP, STOP, LOOP/LOOP: TRACK/LOOP: QUEUE + QUEUE, VOLUME, FILTERS, LYRICS, SHUFFLE + PLAYLIST, FAVORITE, SETTINGS (قاعدة الألوان في قسم 6)
- Queue (ephemeral): «## 📋 Up next — {n} songs» | «Now playing: **{title}** — {author}» | سطور مرقمة «**{i}.** {title} — {author} · <@{user}>» | فوتر «-# Page {p}/{pages}» | أزرار «◀ Prev» و «Next ▶» | فاضي: «The queue is empty.»
- الإعدادات: «# ⚙️ Music Settings» | «🎧 DJ Role: {role|—} · 💬 Music channel: {channel|— (auto)}» | «🔊 Default volume: **{v}%** · 🗳️ Vote Skip: **ON/OFF** · 🚪 Auto disconnect: **ON/OFF** ({s}s) · 🏠 Empty room → voice247 in **10s**» | «♾️ 24/7 mode: **ON/OFF** · 🌐 Language: **English/العربية**»
  بلاس هولدرز: «Pick the DJ role (controls without owning the room)» | «Music text channel (blank = auto per room)» | «Toggle a setting…» | خيارات: Vote Skip / Auto Disconnect / 24/7 Mode ووصفهم «ON — click to turn off» أو «OFF — click to turn on» | «Language / اللغة» | «Remove DJ Role» ووصفه «Nobody gets DJ controls» | «Remove music text channel» ووصفه «Back to automatic per-room channels» | أزرار «DEFAULT VOLUME» و «IDLE TIME»
- مودالات موسيقى: «Glory Music — Search» حقل «Song name or link» بلاس هولدر «Song name, or a YouTube / Spotify / Apple Music link» | «Glory Music — Volume» حقل «Volume 0-100 (now {v})» بلاس هولدر «80» | «🎛️ **Filters**» بلاس هولدر «Choose a sound filter…» | «New playlist — Glory Music» حقل «Playlist name» بلاس هولدر «My Glory mix» | «Rename playlist — Glory Music» حقل «New playlist name» | بلاس هولدر «Rename or delete a playlist…» وخيارات «Rename: {name}» و «Delete: {name}» | «Music Settings — Volume» حقل «Default volume 0-100» | «Music Settings — Idle time» حقل «Seconds before leaving an empty room (0-3600)»
- تأكيدات لودينج: «⏳ Loading **{title}**…» | «⚠️ Could not load that track — it was skipped. Try another result.» | «⚠️ You are deafened in the voice channel — undeafen yourself to hear the music.» (سطر يضاف لو العضو deafened) | «I could not find anything for that. Try another song name or link.» | «Give the playlist a name.» | «Give a whole number between 0 and 100.» | «Give a whole number between 0 and 3600.» | «Idle time set to **{s}s**.»

- قاموس موسيقى EN (مفاتيح: نص):
title=Glory Music; statusPlaying=Now Playing; statusPaused=Paused; statusIdle=Idle; idleHint=Nothing is playing yet — press **PLAY** and search a song to start the party.; requestedBy=Requested by; source=Source; queueLabel=Queue; songs=songs; volumeLabel=Volume; filterLabel=Filter; loopOff=Loop: Off; loopTrack=Loop: Track; loopQueue=Loop: Queue; live=LIVE; noPermission=You cannot control the music here. Only the room owner, a DJ or an admin can.; joinVoiceFirst=Join a voice channel first, then press PLAY again.; joinPanelVoice=You have to be in the voice channel of this panel to do that.; nothingPlaying=Nothing is playing right now.; musicNotSetUp=Music is not set up yet — the owner still has to start the Lavalink server (see MUSIC.md).; noNode=No music server is connected right now. Please try again in a few seconds.; resultsFor=Results for "{query}" — pick one:; searchExpired=This search has expired. Press **PLAY** and search again.; notYourSearch=This search belongs to someone else. Press **PLAY** to start your own.; addedAt=Added to the queue at position {pos}: **{title}**.; nowPlayingConfirm=Now playing: **{title}**.; enqueuedCount=Added **{n}** song(s) to the queue.; voteCast=Vote registered: **{votes}/{needed}** — one more and we skip.; alreadyVoted=You already voted to skip ({votes}/{needed}).; skipped=Skipped.; pausedDone=Paused.; resumedDone=Resumed.; stoppedDone=Stopped. The queue was cleared.; filterSet=Filter set to **{filter}**.; volumeSet=Volume set to **{volume}%**.; loopSet=Loop mode: **{mode}**.; shuffled=Queue shuffled.; favAdded=Added **{title}** to your favorites.; favRemoved=Removed **{title}** from your favorites.; favEmpty=Your favorites list is empty. Play a song and press **FAVORITE**.; pickFavorites=Play your favorites:; lyricsTitle=Lyrics — {title}; lyricsUnavailable=Lyrics are not available for this track (the music server has no lyrics source).; queueEmpty=The queue is empty.; queueTitle=Up next; nowPlayingLine=Now playing; pageOf=Page {page}/{pages}; playlistPickPlay=Play a playlist; playlistPickAdd=Add the current song to…; playlistNewWithCurrent=Create a new playlist with this song; playlistNewEmpty=Create a new (empty) playlist; playlistManage=Manage playlists (rename / delete)…; playlistAdded=Added **{title}** to playlist **{name}**.; playlistCreated=Playlist **{name}** created.; playlistCreatedNoSong=Playlist **{name}** created. Add songs with the PLAYLIST button while a song plays.; playlistPlaying=Playing playlist **{name}** ({n} songs).; playlistDeleted=Playlist **{name}** deleted.; playlistRenamed=Playlist renamed to **{name}**.; noPlaylists=You have no playlists yet.; settingsOnlyAdmin=Only admins can open Music Settings.; settingsTitle=Music Settings; helpTitle=Welcome to Glory Music; helpIntro=Press **PLAY**, type a song name or paste a link (YouTube, YouTube Music, Spotify, Apple Music, SoundCloud), then pick a result.; helpControls=**Pause / Resume** pauses the song. **Skip** skips it (with Vote Skip on, members vote first). **Stop** clears everything.; helpQueue=**Queue** shows what is coming next, page by page.; helpFavPlaylist=**Favorite** saves the current song. **Playlist** saves songs into your own playlists and plays them back.; helpFilters=**Filters** changes the sound: Bass Boost, Nightcore, 8D, Vaporwave, Equalizer.; helpControl=Controls belong to the room owner, DJs and admins — everyone can listen, search and queue songs.; helpVolume=**Volume** sets how loud the music plays.
- قاموس موسيقى AR (نفس المفاتيح):
title=Glory Music; statusPlaying=شغال دلوقتي; statusPaused=موقوف مؤقتاً; statusIdle=جاهز; idleHint=لسه مفيش حاجة شغالة — دوس **PLAY** ودور على أغنية نبدأ الحفلة.; requestedBy=طلبها; source=المصدر; queueLabel=القائمة; songs=أغنية; volumeLabel=الصوت; filterLabel=الفلتر; loopOff=التكرار: مقفول; loopTrack=التكرار: نفس الأغنية; loopQueue=التكرار: القائمة كلها; live=مباشر; noPermission=مش هتقدر تتحكم في الموسيقى من هنا. صاحب الروم أو DJ أو أدمن بس.; joinVoiceFirst=ادخل أي روم صوتي الأول، وبعدين دوس PLAY تاني.; joinPanelVoice=لازم تكون في الروم الصوتي بتاع اللوحة دي عشان تعمل كده.; nothingPlaying=مفيش أغنية شغالة دلوقتي.; musicNotSetUp=الموسيقى لسه مش متظبطة — لسه صاحب السيرفر لازم يشغّل Lavalink (شوف MUSIC.md).; noNode=مفيش سيرفر موسيقى متصل دلوقتي. جرّب تاني بعد شوية.; resultsFor=نتائج "{query}" — اختار واحدة:; searchExpired=البحث ده خلصت مدته. دوس **PLAY** ودور تاني.; notYourSearch=البحث ده بتاع حد تاني. دوس **PLAY** وابحث بنفسك.; addedAt=اتضافت للقائمة في المركز {pos}: **{title}**.; nowPlayingConfirm=شغال دلوقتي: **{title}**.; enqueuedCount=اتضاف **{n}** أغنية للقائمة.; voteCast=صوتك اتسجل: **{votes}/{needed}** — واحد كمان وهنعمل skip.; alreadyVoted=انت صوتت قبل كده ({votes}/{needed}).; skipped=اتعمل تخطي.; pausedDone=اتوقف.; resumedDone=كمل.; stoppedDone=وقفنا ومسحنا القائمة.; filterSet=الفلتر بقى **{filter}**.; volumeSet=الصوت بقى **{volume}%**.; loopSet=التكرار: **{mode}**.; shuffled=القائمة اتخلطت.; favAdded=**{title}** اتضافت لمفضلتك.; favRemoved=**{title}** اتشالت من مفضلتك.; favEmpty=مفضلتك فاضية. شغّل أغنية ودوس **FAVORITE**.; pickFavorites=شغّل من مفضلتك:; lyricsTitle=الكلمات — {title}; lyricsUnavailable=الكلمات مش متاحة للأغنية دي (سيرفر الموسيقى معندوش مصدر كلمات).; queueEmpty=القائمة فاضية.; queueTitle=اللي جاي; nowPlayingLine=شغال دلوقتي; pageOf=صفحة {page}/{pages}; playlistPickPlay=شغّل بلاي ليست; playlistPickAdd=ضيف الأغنية الحالية إلى…; playlistNewWithCurrent=اعمل بلاي ليست جديدة بالأغنية دي; playlistNewEmpty=اعمل بلاي ليست جديدة (فاضية); playlistManage=إدارة البلاي ليست (تغيير اسم / حذف)…; playlistAdded=**{title}** اتضافت لبلاي ليست **{name}**.; playlistCreated=بلاي ليست **{name}** اتعملت.; playlistCreatedNoSong=بلاي ليست **{name}** اتعملت. ضيف أغاني من زرار PLAYLIST وهي شغالة.; playlistPlaying=بنفعّل بلاي ليست **{name}** ({n} أغنية).; playlistDeleted=بلاي ليست **{name}** اتمسحت.; playlistRenamed=اسم البلاي ليست بقى **{name}**.; noPlaylists=لسه معندكش أي بلاي ليست.; settingsOnlyAdmin=الأدمن بس اللي يفتح إعدادات الموسيقى.; settingsTitle=إعدادات الموسيقى; helpTitle=أهلاً بيك في Glory Music; helpIntro=دوس **PLAY** واكتب اسم أغنية أو حط لينك (YouTube / YouTube Music / Spotify / Apple Music / SoundCloud)، وبعدين اختار نتيجة.; helpControls=**Pause / Resume** بيوقف ويكمل. **Skip** بيعدي الأغنية (ولو Vote Skip شغال الأعضاء بيصوتوا الأول). **Stop** بيمسح كل حاجة.; helpQueue=**Queue** بيوريك اللي جاي بالترتيب، صفحة صفحة.; helpFavPlaylist=**Favorite** بيحفظ الأغنية الحالية في مفضلتك. **Playlist** بيحفظ أغاني في بلاي ليست خاصة بيك وتشغلها تاني.; helpFilters=**Filters** بيغير الصوت: Bass Boost وNightcore و8D وVaporwave وEqualizer.; helpControl=التحكم لصاحب الروم والـ DJ والأدمن — وكل الناس تقدر تسمع وتدور وتضيف أغاني.; helpVolume=**Volume** بيظبط مستوى الصوت.

ز) TempVoice:
- زر اللوبي: «CREATE VOICE»
- أزرار التحكم الـ18: NAME, LIMIT, PRIVACY, WAITING ROOM, CHAT, TRUSTED, UNTRUST, INVITE, KICK, REGION, BLOCK, UNBLOCK, CLAIM, TRANSFER, DELETE, TIME, EDIT, CLOSE
- عنوان المودالات: «{ACTION} — TempVoice» | بلاس هولدر المنطقة: «Choose a voice region»
- ردود ephemeral: «This panel is no longer available.» | «That control belongs to a room, not the lobby. Press **CREATE VOICE** first — your room and its panel will be made for you.» | «This temporary voice channel no longer exists.» | «Only the channel owner (or trusted members) can change the region.» | «Region set to **{v}**.» | «That region is not available for this channel.» | «You already own this channel.» | «The owner is still here — claim is only available when they have left.» | «You are now the owner of this channel.» | «Only the channel owner (or trusted members) can use these buttons.» | «Only the channel owner can do that.» | «Channel is now **private** (locked).» / «Channel is now **public**.» | «Text chat is now **locked** for everyone else.» / «Text chat is open again.» | «Waiting room is **off** — people join the channel directly.» | «Waiting room is **on**: <#..>. Untrusted members wait there until you INVITE them in.» | «Deleting this temporary voice channel…» | «Channel **closed**: everyone else was disconnected and the room is locked. Use PRIVACY to reopen.» | «Unknown TempVoice action.» | «Only the channel owner (or trusted members) can change these settings.» | «Use the CLAIM button.» | «Give the channel a name.» | «Channel renamed to **{name}**.» | «Nothing to change — fill name and/or limit.» | «Limit must be a number between 0 and 99.» | «Channel updated.» | «Limit must be a number between 0 and 99 (0 = no limit).» | «User limit removed.» / «User limit set to **{n}**.» | «Minutes must be 0 (off) up to 10080 (7 days).» | «Auto-delete timer is **off**.» / «This room will be deleted in **{n} minute(s)**.» | «I could not find that member. Give a user ID or @mention.» | «<@..> is now **trusted** in this channel.» | «<@..> is no longer trusted.» | «The waiting room is off — they can join the channel directly.» | «<@..> is not in the waiting room right now.» | «<@..> was brought in from the waiting room.» | «<@..> is not in this channel.» | «<@..> was disconnected.» | «<@..> is now **blocked** from this channel.» | «<@..> is no longer blocked.» | «<@..> must be in this channel to receive ownership.» | «<@..> is now the channel owner.» | «Something went wrong while applying that change.»
- إنشاء روم: «You already have a room: <#..>. Its buttons are posted in that channel's chat — press **DELETE** there if you want a fresh one.» | «Step 1 first: join any voice channel, then press **CREATE VOICE** again.» | «I could not create your voice room — check my Manage Channels permission and role position.» | «Done! Your room <#..> is ready and you have been moved into it — open its text chat to use the controls.»

ح) التذاكر:
- البانل: العنوان «Tickets» | الوصف «Choose a ticket type from the menu below.» | بلاس هولدر «Select a ticket type»
- رسالة الفتح: العنوان «{heart} Ticket #{num}» (الرقم 4 خانات) | الوصف «ياريت تكتب مشكلتك كامله و بدون منشن و في اقرب وقت هيكون معاك اداري» | الحقول: «ⓘ Requester» قيمته «<@{user}>» | «ⓘ Type» قيمته «مساعده / شراء بوت / شراكة» | «ⓘ Status» = Open | «ⓘ Created» = <t:F> | «ⓘ Support Team» = «<@&{role}>» | «ⓘ Claimed By» = Unclaimed أو <@..> | (+ «ⓘ Escalated» = Yes) | الفوتر «Use the buttons below to manage this ticket» | أول سطر بينج «<@{user}> <@&{pingRole}>»
- الأزرار: Close, Claim/Claimed, Add User, Remove User, Escalation, Rename, Transcript
- ردود: «Unknown ticket type.» | «You already have an open ticket: <#..>» | «I could not create the ticket channel. Please tell an admin.» | «Your ticket has been created: <#..>» | «This is not an open ticket.» | «This is not a ticket.» | «Only members with a support role can claim this ticket.» | «Already claimed by <@..>.» | «Member not found.» | «You cannot remove the ticket owner.» | «I could not remove that member (missing permissions).» | «Removed <@..> from the ticket.» | «Added <@..> to the ticket.» | «I could not add that member (missing permissions).» | «Escalation is only available for Support tickets.» | «This ticket is already escalated.» | «I could not add the escalation role (missing permissions).» | «<@&role> this ticket was escalated by <@user>.» | «Invalid channel name.» | «I could not rename the channel.» | «Renamed this ticket channel to **{name}**.» | «Ticket transcript:» | «I could not generate the transcript.»
- تأكيد القفل: العنوان «Close Ticket?» | الوصف «Are you sure you want to close this ticket?\n\nA transcript will be generated and the channel will be deleted after a short delay.\n\nThis action cannot be undone» | إلغاء: «Close cancelled.» | تم: «Ticket closed by <@user>.» (+ « This channel will be deleted in {n} seconds.») | انتهاء تلقائي: «This ticket has been open for {hours} hour(s) and will be deleted now.»
- لوج (عناوين): «Ticket Opened» و «Ticket Claimed» و «Ticket Member Added» و «Ticket Member Removed» و «Ticket Renamed» و «Ticket Escalated» و «Ticket Reopened» و «Ticket Closed» و «Ticket Deleted» — الحقول: Action, Ticket, Type, Owner, By, Claimed by, Opened, Time (+ Added/Removed/New Name حسب الحدث)
- DM الفتح لصاحب التذكرة: العنوان «Ticket #{num} Opened» (بإيموجي sparkleHearts، والفال باك «❗ Ticket #{num} Opened») | الوصف «Your ticket in **{server}** is now open — the support team will reply in the ticket channel.» | الحقول: «ⓘ Server» و «ⓘ Type» و «ⓘ Channel» و «ⓘ Opened» | الفوتر «You will be notified here when the ticket is closed»
- DM القفل: العنوان «Ticket #{num} Closed» (بإيموجي blackHeart، والفال باك «🔒 Ticket #{num} Closed») | الوصف «Your ticket in **{server}** has been closed.» | الحقول: «ⓘ Server» و «ⓘ Type» و «ⓘ Opened» و «ⓘ Closed» و «ⓘ Closed By» و «ⓘ Open For» | الفوتر «Thanks for reaching out»
- DM المالك عند فتح Partner: العنوان «🤝 تذكرة شراكة جديدة» | الوصف «اتفتحت تذكرة شراكة جديدة في السيرفر: <#..>\nالمتقدِّم: <@..>» | الحقول: «عدد التذكرة» و «الوقت» | الفوتر «Glory · Partner tickets»

ط) البادووردز:
- تحذير: «{caution} <@user> لا تستخدم ألفاظ غير لائقة»
- لوج: العنوان «🚫 Bad Word Deleted» | الحقول: Bad Word, Member, Channel, Replied To, Time, Deleted Message
- سلاش: «Give me at least one word.» | «Those words are already filtered.» | «Unknown system.» | «فلتر الباد وورد مطفى أصلاً.» | «تم إيقاف فلتر الباد وورد — الرسايل مش هتتمسح تاني لحد ما ترجع تشغّله بـ `/on badwords`.» | «فلتر الباد وورد شغّال أصلاً.»

ي) نصوص إدارية متفرقة (حرفية من الكود):
- «Role not found.» | «I could not find that role.» | «That is not a valid emoji.» | «That is not a valid emoji or ID.» | «No emoji or sticker with that ID was found.» | «That user is not in this server.» | «Member not found.» | «Something went wrong.»
- «Usage: `.tvpanel`, `.tvpanel hide`, or `.tvpanel show`.» | «Could not post the panel (check the panel channel + my permissions).»
- «Usage: welcome <on|off|first #channel|gif #channel>» | «Mention a channel.» | «Could not send the welcome (check the welcome channel).»
- «Give a prefix of 1-5 characters (no spaces, mentions or backticks).»
- «Unknown action. Try `games`, `games list`, `games add <role> <emoji>`, `games remove <role>` or `games emoji <role <emoji>`.»
- «Give a number between 1 and 100.» | «Give seconds between 0 and 21600.» | «The amount must be between 1 and 100.» | «The amount must be at least 1.» | «Nicknames are limited to 32 characters.» | «The maximum timeout is 28 days.» | «Give the banned user ID, mention or name.» | «No warnings found.» | «No such warning.»
- «I could not join that voice channel.» | «No test voice channels (`tst*`) found — nothing to delete.»
- شوب سلاش: «Shop panel sent.» | «That role is not in the shop.» | «I could not save that image; the item was not added.» | «I could not save that image; nothing was changed.» | «Give a new price, an image, or an image URL to change.» | «Give a new image (attachment or image_url) to change.» | «No snapshot yet — run `/rec save` first (snapshots also save automatically on startup and on role/channel changes).»

ك) نصوص تُبنى جديدة (مش موجودة في النسخة الحالية — التزم بالقالب ده حرفياً):
- افتتاح شريك اليوم: «🎉 افتتاح يومي جديد! أول لينك سيرفر النهارده هو شريك اليوم 🤝 ابعت لينك السيرفر بتاعك وانتظر دورك في الصف.»
- رد البوت على لينك: «تمام ✅ انت رقم **{n}** في صف شركاء النهارده.»
- بوست صف اليوم: عنوان «📋 صف شركاء اليوم» وسطور مرقمة (اسم العضو + اللينك)
- لوج الخروج: «🚪 **{displayName}** ({username}) خرج من السيرفر»
```

> ملحوظة: البرومبت مكتوب فوق بصيغة الأوامر المباشرة (ابنِ/استخدم/ما تخترعش) عشان أي AI يقراه.
> لو عايز تعدّل قرار (مثلاً الليفل-أب يبقى كارت V2 زي النسخة الحالية بدل الإمبد البسيط، أو ساعات الـ AFK في موضع واحد بس)
> غيّر الفقرة دي في البرومبت قبل النسخ.

