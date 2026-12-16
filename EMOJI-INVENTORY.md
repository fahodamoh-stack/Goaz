# 📋 Glory — كشف إيموجيهات البوت الكامل (EMOJI-INVENTORY)

> **⚠️ حالة هذا الملف (16 ديسمبر 2026):** نظام الموسيقى اتشال كلياً من البوت، ومعاه **72 مفتاح إيموجي ميت** اتمسحوا من `config.json` (كل مفاتيح `music*` و `src*` و `filter*` و `log*` + `barYellow/Green/Blue/Purple` و `middleFinger` و `madeByGlory` و `gameRole1-3` وغيرها). الكونفيج دلوقتي فيه **42 مفتاح بس** وكلها مستخدمة فعلاً في الكود. الجداول تحت دي **تاريخية** (قبل التنضيف) — للمرجع بس، مش وصف للحالة الحالية. أسلوب البرومبتات كان مأخوذ من `MUSIC-EMOJI-PROMPTS.md` **اللي اتمسح**.

ده كشف كامل لكل **Custom Emoji** مخصص البوت بيستخدمه أو متحط ليه ID في `config.json` — 125 مدخل إيموجي (121 ID فريد) + 1 ستيكر، واتقسموا حسب مكان الاستخدام.
منهم **5 إيموجيهات ناقصة/معطلة** (الـ ID بتاعها مش صالح كإيموجي) — برومبتات جاهزة ليهم في آخر الملف.
أسلوب البرومبتات مأخوذ من `MUSIC-EMOJI-PROMPTS.md` (ملف موجود في نفس المجلد — **ممنوع تعديله**).

> **ملاحظة مهمة:** البوت بيطبع الإيموجي كـ `<:name:ID>` بعد ما يلاقيه في **Application Emojis** بتاعة البوت، أو في إيموجيهات السيرفر. يعني الـ IDs لازم تكون إيموجيهات مرفوعة فعلاً (ملف صورة ID)، مش رولز/تشانلز. موسيقى الوركر بوت بتدور على الإيموجي **بنفس الاسم** في السيرفر (`musicPlay` مثلاً) — راجع `MUSIC-WORKERS.md`.

---

## الملخص

| البند | العدد |
|---|---|
| مفاتيح داخل `config.emojis` | 114 (73 مستخدمة في الكود، 41 مُهيّأة بس) |
| إيموجيهات في أقسام تانية من الكونفيج (`commandSuccessEmoji` + `ticketOptions` + `reactionRoles` + `games`) | 11 |
| **إجمالي مداخل الإيموجي** | **125** (121 ID فريد — في 4 IDs مكررة) |
| ستيكر (`sticker.welcome`) — مش إيموجي | 1 |
| IDs مكتوبة بالكود مباشرة (hardcoded) | 2 (الاتنين مكررين لقيم موجودة في الكونفيج) |
| إيموجيهات ناقصة/معطلة (❌) | **5** |

---

## 1) جدول `config.emojis` (114 مفتاح — بالترتيب اللي في الملف)

| # | المفتاح | الاستخدام (الملف + الغرض) | الـ ID | الحالة |
|---|---|---|---|---|
| 1 | `welcome` | — غير مستخدم في الكود | `1579914733744824340` | ✅ |
| 2 | `forumPostThanks` | `src/systems/forum.js:78` — عنوان إمبد الشكر على بوست المنتدى (مع fallback على `sparkleHearts`) | `1579914677754929222` | ✅ |
| 3 | `coins` | `src/systems/forum.js:80` سطر مكافأة 5000 كوينز + `src/systems/levelUp.js:44` سطر `Coins: +N` | `1570692209244635186` | ✅ |
| 4 | `xp` | — غير مستخدم في الكود | `1570692211018965092` | ✅ |
| 5 | `status` | — غير مستخدم (الكود بيستخدم `statusIcon`) | `1570692207449473144` | ✅ |
| 6 | `voice` | `src/systems/tempVoice.js:196` — زرار **CREATE VOICE** في لوحة التمب فايس العامة | `1570692205553782814` | ✅ |
| 7 | `rankTitle` | — غير مستخدم في الكود | `1579914578043863161` | ✅ |
| 8 | `statusIcon` | `src/systems/forum.js:81` + `src/systems/levelUp.js:52` — حقل **Status** في إمبد الستاتس/الليفل أب | `1579914554044059729` | ✅ |
| 9 | `barYellow` | `levelSystem.statusTiers[0].barEmoji` (مفتاح الكونفيج) — **مش مذكور في أي كود**، والـ ID = ID رول الستاتس الأصفر | `1579916337663451216` | ❌ |
| 10 | `barGreen` | زي فوق — والـ ID = ID رول الستاتس الأخضر | `1579916266112811029` | ❌ |
| 11 | `barBlue` | زي فوق — والـ ID = ID رول الستاتس الأزرق | `1579916011975610399` | ❌ |
| 12 | `barPurple` | زي فوق — والـ ID = ID رول `roles.status100DisplayOnly` + رول الستاتس البنفسجي (مثبت في `tests/run-tests.js:50` كـ "dual-use ID") | `1579916413336813598` | ❌ |
| 13 | `shopRoles` | `src/systems/shop.js:168` — عنوان إمبد الـ Shop | `1579914742577762404` | ✅ |
| 14 | `caution` | `src/systems/badwords.js:171` تنبيه الألفاظ + `src/systems/rules.js:133-134` تنبيه القوانين + `src/moderation/dmEmbeds.js:68` عنوان DM التحذير | `1579914731689345105` | ✅ |
| 15 | `pinkHeart` | `src/tickets/tickets.js:160` — عنوان إمبد التذكرة | `1579914717143769138` | ✅ |
| 16 | `booster` | — غير مستخدم في الكود | `1579914714903744533` | ✅ |
| 17 | `moderator` | `src/tickets/tickets.js:161` — حقل **Support Team** في التذكرة | `1579914486893248603` | ✅ |
| 18 | `member` | `src/tickets/tickets.js:162` حقل **Requester** + `src/systems/rankCard.js:384` زرار الاسم في كارت الرانك | `1579914478303318116` | ✅ |
| 19 | `verified` | `src/moderation/dmEmbeds.js:98,101` — عناوين DM إزالة التحذير/مسح التحذيرات | `1579914512268529715` | ✅ |
| 20 | `sparkleHearts` | `src/commands/general.js:37` عنوان `.help` + `src/systems/forum.js:79` fallback الشكر + `src/systems/stats.js:49` عنوان إحصائيات اليوم + `src/systems/rankCard.js:108` صورة البريق المرسومة على كارت الرانك + `src/moderation/dmEmbeds.js:143` عنوان فتح التذكرة | `1579914471885906000` | ✅ |
| 21 | `ghostBunny` | `src/systems/afk.js:236` — تنبيه إن العضو AFK وقت الرسالة | `1579914604811653191` | ✅ |
| 22 | `bunnyHappy` | `src/systems/afk.js:146` — كارت تفعيل AFK | `1579914531902201907` | ✅ |
| 23 | `heartBubble` | `src/moderation/dmEmbeds.js:104,107` — عناوين DM إزالة التايم آوت/فك البان | `1579914573014769866` | ✅ |
| 24 | `moonPink` | `src/moderation/dmEmbeds.js:75` — عنوان DM التايم آوت | `1579914614676787313` | ✅ |
| 25 | `angryCat` | `src/moderation/dmEmbeds.js:83` — عنوان DM البان | `1579914710340603904` | ✅ |
| 26 | `blackHeart` | `src/moderation/dmEmbeds.js:154` — عنوان DM إغلاق التذكرة | `1579914606632112228` | ✅ |
| 27 | `fireFlames` | `src/commands/general.js:166` عنوان `.bost` + `src/slash/index.js:444` عنوان `/bost` + `src/moderation/dmEmbeds.js:71` عنوان DM الطرد | `1579914480702193866` | ✅ |
| 28 | `thumbsDown` | `src/moderation/dmEmbeds.js:90` — عنوان DM السوفت بان | `1579914503179731086` | ✅ |
| 29 | `userGroup` | `src/systems/rules.js:63` — هيدر قسم **السلوك والاحترام** في القوانين | `1580575015898980373` | ✅ |
| 30 | `unlockKeyhole` | — غير مستخدم في الكود | `1580575013545836685` | ✅ |
| 31 | `unlock` | — غير مستخدم في الكود | `1580575011746615296` | ✅ |
| 32 | `rankingStar` | — غير مستخدم في الكود | `1580575010005852300` | ✅ |
| 33 | `moneyBill` | — غير مستخدم في الكود | `1580575008269410374` | ✅ |
| 34 | `money` | — غير مستخدم في الكود | `1580575006243553301` | ✅ |
| 35 | `middleFinger` | — غير مستخدم، **وبيشارك نفس الـ ID بتاع `madeByGlory`** (أياً منهم غلط) | `1580575004016246925` | ❌ |
| 36 | `microphone` | — غير مستخدم في الكود | `1580575001600598066` | ✅ |
| 37 | `marker` | `src/systems/rules.js:65` هيدر قسم **التعامل مع الإدارة** + `rules.js:135` سطر تعديل القوانين + `.games emoji` كمثال في الاختبارات | `1580574998958051388` | ✅ |
| 38 | `landMine` | — غير مستخدم في الكود | `1580574997015953528` | ✅ |
| 39 | `icon5` | — غير مستخدم في الكود | `1570692212847546419` | ✅ |
| 40 | `icon` | — غير مستخدم في الكود | `1570692203897036852` | ✅ |
| 41 | `eraser` | — غير مستخدم في الكود | `1580574991848579184` | ✅ |
| 42 | `dollarSign` | — غير مستخدم في الكود | `1580574988807708672` | ✅ |
| 43 | `database` | — غير مستخدم في الكود | `1580574986672935064` | ✅ |
| 44 | `comments` | — غير مستخدم في الكود | `1580574984890359825` | ✅ |
| 45 | `comment` | `src/systems/rules.js:64` — هيدر قسم **الدردشة والنشر** في القوانين | `1580574982541418616` | ✅ |
| 46 | `check` | `src/systems/rules.js:115` عنوان إمبد القوانين + `src/music/panel.js:250` أيقونة **ON** في قائمة إعدادات الموسيقى | `1580574980650041384` | ✅ |
| 47 | `caretRight` | `src/music/panel.js:231` زرار **Next ▶** في الطابور (صفحة تالية) | `1580574959858622494` | ✅ |
| 48 | `caretLeft` | `src/music/panel.js:229` زرار **◀ Prev** في الطابور (صفحة سابقة) | `1580574956989714475` | ✅ |
| 49 | `gameRole1` | المفتاح مش مستخدم، بس **نفس الـ ID** مكتوب كمان في `games.roles[0].emojiId` واللي بيتعمله use في لوحة الألعاب (`src/systems/gamesPanel.js:19`) | `1580708558012420176` | ✅ |
| 50 | `gameRole2` | زي فوق — `games.roles[1].emojiId` | `1580708959223025796` | ✅ |
| 51 | `gameRole3` | زي فوق — `games.roles[2].emojiId` | `1580708365829410927` | ✅ |
| 52 | `voteSkip` | — غير مستخدم (زرار Vote Skip بيستخدم إعداد موسيقى `toggle:voteSkip` مش إيموجي) | `1581576500392763392` | ✅ |
| 53 | `tvWaiting` | `src/systems/tempVoice.js:42` زرار **WAITING ROOM** في لوحة الغرفة | `1581576497238384761` | ✅ |
| 54 | `tvUntrust` | `tempVoice.js:45` زرار **UNTRUST** | `1581576491399909486` | ✅ |
| 55 | `tvRegion` | `tempVoice.js:48` زرار **REGION** | `1581576488615153725` | ✅ |
| 56 | `tvName` | `tempVoice.js:39` زرار **NAME** | `1581576486085853254` | ✅ |
| 57 | `tvKick` | `tempVoice.js:47` زرار **KICK** | `1581576483598766090` | ✅ |
| 58 | `tvChat` | `tempVoice.js:43` زرار **CHAT** | `1581576481040236544` | ✅ |
| 59 | `srcYouTubeMusic` | `src/music/search.js:52` → `src/music/panel.js:139` سطر المصدر + `interactions.js:418` أيقونة خيار في الطابور | `1581576478204895294` | ✅ |
| 60 | `srcYouTube` | `search.js:53` → نفس الاستخدام | `1581576475319209984` | ✅ |
| 61 | `srcSpotify` | `search.js:55` → نفس الاستخدام | `1581576473104482374` | ✅ |
| 62 | `srcSoundCloud` | `search.js:54` → نفس الاستخدام | `1581576470856339497` | ✅ |
| 63 | `srcAppleMusic` | `search.js:56` → نفس الاستخدام | `1581576468469649428` | ✅ |
| 64 | `spamAlert` | — غير مستخدم في الكود | `1581576465940480021` | ✅ |
| 65 | `shieldProtect` | — غير مستخدم في الكود | `1581576463113785354` | ✅ |
| 66 | `settingsGear` | `src/music/panel.js:193` زرار **SETTINGS** في لوحة الموسيقى | `1581576460349472818` | ✅ |
| 67 | `pictureIcon` | — غير مستخدم (لوحة الصور بتستخدم `picturePill`) | `1581576457774309428` | ✅ |
| 68 | `nowPlaying` | `src/music/panel.js:118` — سطر الحالة **Now Playing** فوق الطابور | `1581576455479889970` | ✅ |
| 69 | `musicVolume` | `panel.js:185` زرار **VOLUME** + `panel.js:313` زرار **DEFAULT VOLUME** | `1581576452363653281` | ✅ |
| 70 | `musicStop` | `panel.js:180` زرار **STOP** | `1581576449209667584` | ✅ |
| 71 | `musicSkip` | `panel.js:179` زرار **SKIP** | `1581576446340767804` | ✅ |
| 72 | `musicShuffle` | `panel.js:188` زرار **SHUFFLE** | `1581576444033761402` | ✅ |
| 73 | `musicResume` | `panel.js:157` زرار **RESUME** | `1581576441697542205` | ✅ |
| 74 | `musicQueue` | `panel.js:184` زرار **QUEUE** | `1581576439055126712` | ✅ |
| 75 | `musicPlaylist` | `panel.js:191` زرار **PLAYLIST** + `interactions.js:304,341` أيقونة خيار القوائم | `1581576435842285669` | ✅ |
| 76 | `musicPlay` | `panel.js:177` زرار **PLAY** + `interactions.js:314` أيقونة خيار التشغيل | `1581576433078112337` | ✅ |
| 77 | `musicPause` | `panel.js:158` زرار **PAUSE** + `panel.js:314` زرار **IDLE TIME** | `1581576430335041667` | ✅ |
| 78 | `musicLyrics` | `panel.js:187` زرار **LYRICS** | `1581576427604676638` | ✅ |
| 79 | `musicLoop` | `panel.js:163` زرار **LOOP** | `1581576424819531846` | ✅ |
| 80 | `musicFilters` | `panel.js:186` زرار **FILTERS** | `1581576420671361044` | ✅ |
| 81 | `musicFavorite` | `panel.js:171` زرار **FAVORITE** + `interactions.js:272,322` أيقونة خيار المفضلة | `1581576418419146815` | ✅ |
| 82 | `logVoice` | — غير مستخدم (سجلات الفويس بتتبعت بلا إيموجي) | `1581576416024076339` | ✅ |
| 83 | `logTicket` | — غير مستخدم في الكود | `1581576413318750218` | ✅ |
| 84 | `logLeave` | — غير مستخدم في الكود | `1581576410890248292` | ✅ |
| 85 | `logJoin` | — غير مستخدم في الكود | `1581576408088453261` | ✅ |
| 86 | `logEdit` | — غير مستخدم في الكود | `1581576405043388486` | ✅ |
| 87 | `logDelete` | — غير مستخدم في الكود | `1581576401952186438` | ✅ |
| 88 | `logChannel` | — غير مستخدم في الكود | `1581576398919704697` | ✅ |
| 89 | `logBoost` | — غير مستخدم في الكود | `1581576396050792660` | ✅ |
| 90 | `linkBlocked` | — غير مستخدم في الكود | `1581576393572098108` | ✅ |
| 91 | `heartFilled` | — غير مستخدم في الكود | `1581576391080812594` | ✅ |
| 92 | `madeByGlory` | `src/music/panel.js:60` — توقيع **Made by فهد اسد السججون** أسفل كل لوحات/هيلب الموسيقى (مع نفس الـ ID كـ fallback مكتوب في الكود) | `1580575004016246925` | ✅ |
| 93 | `filterVaporwave` | `src/music/filters.js:40` — خيار الفلتر **Vaporwave** في قائمة الفلاتر | `1581576388857569330` | ✅ |
| 94 | `filterReset` | `filters.js:10` خيار **Reset** + `panel.js:250` أيقونة **OFF** في إعدادات الموسيقى | `1581576386454233118` | ✅ |
| 95 | `filterNightcore` | `filters.js:30` — خيار **Nightcore** | `1581576384097296384` | ✅ |
| 96 | `filterEqualizer` | `filters.js:48` — خيار **Equalizer** | `1581576381723181108` | ✅ |
| 97 | `filterBass` | `filters.js:15` — خيار **Bass Boost** | `1581576379403603970` | ✅ |
| 98 | `filter8d` | `filters.js:35` — خيار **8D Audio** | `1581576375792439296` | ✅ |
| 99 | `dashboardGear` | — غير مستخدم في الكود | `1581576370834772071` | ✅ |
| 100 | `tvTrusted` | `tempVoice.js:44` زرار **TRUSTED** | `1581566526652153907` | ✅ |
| 101 | `tvLimit` | `tempVoice.js:40` زرار **LIMIT** | `1581566524685291672` | ✅ |
| 102 | `tvPrivacy` | `tempVoice.js:41` زرار **PRIVACY** | `1581566522805985301` | ✅ |
| 103 | `tvTime` | `tempVoice.js:54` زرار **TIME** | `1581566520851697694` | ✅ |
| 104 | `tvBlock` | `tempVoice.js:49` زرار **BLOCK** | `1581566518787833856` | ✅ |
| 105 | `tvUnblock` | `tempVoice.js:50` زرار **UNBLOCK** | `1581566516577697963` | ✅ |
| 106 | `tvInvite` | `tempVoice.js:46` زرار **INVITE** | `1581566514530746490` | ✅ |
| 107 | `tvTransfer` | `tempVoice.js:52` زرار **TRANSFER** | `1581566512597307452` | ✅ |
| 108 | `tvDelete` | `tempVoice.js:53` زرار **DELETE** | `1581566510638305341` | ✅ |
| 109 | `tvEdit` | `tempVoice.js:55` زرار **EDIT** | `1581566508759257138` | ✅ |
| 110 | `tvClaim` | `tempVoice.js:51` زرار **CLAIM** | `1581566506301653112` | ✅ |
| 111 | `tvClose` | `tempVoice.js:56` زرار **CLOSE** (مثبت في الاختبارات كمان) | `1581566503558320199` | ✅ |
| 112 | `picturePill` | `src/systems/picturePanel.js:24` — زرار/إموجي لوحة الصور (+ نفس الـ ID كـ `DEFAULT_EMOJI_ID` في `picturePanel.js:8`) | `1579914660453552238` | ✅ |
| 113 | `srcVimeo` | `src/music/search.js:58` → سطر المصدر في لوحة الموسيقى | `1581569897492783104` | ✅ |
| 114 | `srcDeezer` | `src/music/search.js:57` → سطر المصدر في لوحة الموسيقى | `1581569890802864222` | ✅ |

---

## 2) إيموجيهات في أقسام تانية من `config.json` (11)

| المفتاح/المسار | الاستخدام (الملف + الغرض) | الـ ID | الحالة |
|---|---|---|---|
| `commandSuccessEmoji` | `src/utils/reply.js:50` — الرياكشن اللي بيتحط على رسالة الأمر بعد نجاحه | `1580923175489896448` | ✅ |
| `ticketOptions.support.emoji` | `src/tickets/tickets.js:65` — أيقونة خيار **Support** في قائمة لوحة التذاكر | `1575883561393848462` | ✅ |
| `ticketOptions.buyBot.emoji` | `src/tickets/tickets.js:66` — أيقونة خيار **Buy Bot** في قائمة لوحة التذاكر | `1570690002839539742` | ✅ |
| `reactionRoles["1563110033372356754"]` | `src/reactionRoles/reactionRoles.js:49-59` + `panelView.js:75-81` — رياكشن + زرار رول الألوان | `1570689989384347689` | ✅ |
| `reactionRoles["1563118956426960979"]` | زي فوق | `1570689977195433994` | ✅ |
| `reactionRoles["1563110031870795860"]` | زي فوق | `1570689981142274169` | ✅ |
| `reactionRoles["1563110027781472266"]` | زي فوق | `1570689991066132560` | ✅ |
| `reactionRoles["1563119991644098664"]` | زي فوق | `1570692858208460860` | ✅ |
| `games.roles[0].emojiId` (رول `1563602392958898236`) | `src/systems/gamesPanel.js:19` → زرار لوحة الألعاب (نفس الـ ID في `emojis.gameRole1`) | `1580708558012420176` | ✅ |
| `games.roles[1].emojiId` (رول `1580706760900091984`) | زي فوق (نفس الـ ID في `emojis.gameRole2`) | `1580708959223025796` | ✅ |
| `games.roles[2].emojiId` (رول `1580706703614279901`) | زي فوق (نفس الـ ID في `emojis.gameRole3`) | `1580708365829410927` | ✅ |

**موصليات مش إيموجيهات (للمعلومة بس):**

| المسار | الاستخدام | الـ ID | الحالة |
|---|---|---|---|
| `sticker.welcome` | **ستيكر مش إيموجي** — بيتطابق في `src/utils/config.js:17` (validate) وبيتستخدم في اختبارات auto-emoji/`.say` | `749054660769218631` | ✅ |

---

## 3) IDs مكتوبة بالكود مباشرة (hardcoded)

| الملف | الغرض | الـ ID | ملاحظة |
|---|---|---|---|
| `src/music/panel.js:60` | fallback لو `config.emojis.madeByGlory` مش موجود | `1580575004016246925` | مطابق لـ `emojis.madeByGlory` ✅ |
| `src/systems/picturePanel.js:8` | `DEFAULT_EMOJI_ID` لو `config.emojis.picturePill` مش موجود | `1579914660453552238` | مطابق لـ `emojis.picturePill` ✅ |

> مفيش أي نص إيموجي مخصص من نوع `<:name:123456789012345678>` أو `<a:name:...>` في شجرة `src/` — كل الإيموجيهات بيتم الوصول ليها عن طريق ID من الكونفيج (اللي في `tests/` بس موجود كمدخلات تجربة).

---

## 4) ملاحظات على الـ IDs المشبوهة / المكررة

1. **4 إيموجيهات ID بتاعها = ID رولز** (`barYellow`, `barGreen`, `barBlue`, `barPurple`): في Discord كل سناوفلوكس ل对象 واحد بس، يعني مستحيل يكون إيموجي ورول بنفس الـ ID — أياً من الاتنين غلط. الاختبار `tests/run-tests.js:50` مثبّت التكرار ده باسم "dual-use ID". الكود الحالي **مش بيقرأ `barEmoji` أصلاً**، فالإموجيزي دي مش مؤثرة دلوقتي، بس الـ ID اللي فيها مش صالح كإيموجي.
2. **`middleFinger` و `madeByGlory` نفس الـ ID بالظبط** (`1580575004016246925`) — أياً منهم غلط، ومحتاج إيموجي خاص بيه.
3. **41 مفتاح مُهيّأ بس مش مستخدم في الكود**: `welcome`, `xp`, `status`, `rankTitle`, `booster`, `barYellow/Green/Blue/Purple`, `unlock`, `unlockKeyhole`, `rankingStar`, `money`, `moneyBill`, `dollarSign`, `microphone`, `middleFinger`, `landMine`, `eraser`, `database`, `comments`, `icon`, `icon5`, `logJoin/Leave/Edit/Delete/Channel/Boost/Voice/Ticket`, `spamAlert`, `shieldProtect`, `linkBlocked`, `heartFilled`, `pictureIcon`, `dashboardGear`, `voteSkip`, `gameRole1/2/3` (المفاتيح بس — الـ IDs مستخدمّة عبر `games.roles`). لو مش هتستخدمهم احذفهم من الكونفيج، وإلا سيبهم زي ما هم (مش ناقصهم حاجة).
4. **IDs وهمية (placeholders) في الاختبارات بس** — مش موجودة في الإنتاج: `555000000000000000x`, `555555555555555555`, `777777777777777777`, `1234567890123456789`, `700000000000000004` (رول). مفيش أي واحدة منهم في `config.json`.
5. **لوحة الألعاب في قاعدة البيانات** (`data/milan-db.json` → `gamesPanel.entries[0].emojiId`) متخزنة بـ `1580867643584552961` — دي إيموجي اتغيرت وقت التشغيل بأمر `.games emoji` ومش في الكونفيج (الكونفيج بيتسيد مرة واحدة بس).

---

## إموجيهات ناقصة — برومبتات جاهزة

دي الـ 5 إيموجيهات اللي الـ ID بتاعها ناقص/معطل ❌ — انسخ كل Prompt زي ما هو في أداة توليد الصور.
المطلوب لكل واحد: **PNG مربع 128×128 بخلفية شفافة (transparent)** — الإيموجي بيظهر صغير (~20-32px) فالأشكال لازم تكون سميكة وواضحة من بعيد.
بعد ما تولّد الصور وترفعها كـ Custom Emoji في السيرفر (أو Application Emojis)، ابعتلي الـ IDs وأنا أحدّثها في `config.json`.

### Style (مكتوب جوه كل Prompt)

`Flat modern Discord emoji style, bold thick shapes, luxury gold (#F0B232) accents on a dark charcoal (#1E1F22) core, glossy white highlights, very high contrast, centered with lots of empty transparent space around the symbol, no text, no letters, no numbers, no watermark, ultra clean edges, instantly readable at tiny 24px size, square 1:1, 128x128 transparent PNG background`

---

### `barYellow` — شريط الحالة الأصفر (Level 1–24)
```
A horizontal progress bar: a rounded dark charcoal (#1E1F22) track with the left two-thirds filled in bright yellow (#FFC817) with a thick glossy gold (#F0B232) outline and a small white sparkle at the fill edge, Flat modern Discord emoji style, bold thick shapes, luxury gold (#F0B232) accents on a dark charcoal (#1E1F22) core, glossy white highlights, very high contrast, centered with lots of empty transparent space around the symbol, no text, no letters, no numbers, no watermark, ultra clean edges, instantly readable at tiny 24px size, square 1:1, 128x128 transparent PNG background
```

### `barGreen` — شريط الحالة الأخضر (Level 25–49)
```
A horizontal progress bar: a rounded dark charcoal (#1E1F22) track with the left two-thirds filled in vivid green (#3EE939) with a thick glossy gold (#F0B232) outline and a small white sparkle at the fill edge, Flat modern Discord emoji style, bold thick shapes, luxury gold (#F0B232) accents on a dark charcoal (#1E1F22) core, glossy white highlights, very high contrast, centered with lots of empty transparent space around the symbol, no text, no letters, no numbers, no watermark, ultra clean edges, instantly readable at tiny 24px size, square 1:1, 128x128 transparent PNG background
```

### `barBlue` — شريط الحالة الأزرق (Level 50–74)
```
A horizontal progress bar: a rounded dark charcoal (#1E1F22) track with the left two-thirds filled in bright azure blue (#0B90FD) with a thick glossy gold (#F0B232) outline and a small white sparkle at the fill edge, Flat modern Discord emoji style, bold thick shapes, luxury gold (#F0B232) accents on a dark charcoal (#1E1F22) core, glossy white highlights, very high contrast, centered with lots of empty transparent space around the symbol, no text, no letters, no numbers, no watermark, ultra clean edges, instantly readable at tiny 24px size, square 1:1, 128x128 transparent PNG background
```

### `barPurple` — شريط الحالة البنفسجي (Level 75–100)
```
A horizontal progress bar: a rounded dark charcoal (#1E1F22) track filled almost completely with vivid purple (#AD24FD) with a thick glossy gold (#F0B232) outline and a small white sparkle at the fill edge, Flat modern Discord emoji style, bold thick shapes, luxury gold (#F0B232) accents on a dark charcoal (#1E1F22) core, glossy white highlights, very high contrast, centered with lots of empty transparent space around the symbol, no text, no letters, no numbers, no watermark, ultra clean edges, instantly readable at tiny 24px size, square 1:1, 128x128 transparent PNG background
```

### `middleFinger` — إشارة الوسطى (مفتاح محجوز، حاليًا مشارِك ID مع `madeByGlory`)
```
A stylized cartoon glove hand with the middle finger raised and the other three fingers folded down, bold rounded shapes, glossy gold (#F0B232) with white highlights and a dark charcoal (#1E1F22) wrist cuff, high contrast, Flat modern Discord emoji style, centered with lots of empty transparent space around the symbol, no text, no letters, no numbers, no watermark, ultra clean edges, instantly readable at tiny 24px size, square 1:1, 128x128 transparent PNG background
```

---

## خطوات بعد التوليد

1. ولّد كل صورة لوحدها (متعملش كولاج).
2. لو الأداة طلّعت خلفية سودا/بيضا بدل شفافة: عدّل الصورة بـ remove background (transparency) قبل الرفع.
3. ارفع كل صورة كـ Custom Emoji في السيرفر أو كـ Application Emoji (حجم لحد 256KB بيكفي) — **الأسماء لازم تبقى بنفس مفتاح الكونفيج** (`barYellow`, `barGreen`, `barBlue`, `barPurple`, `middleFinger`) عشان موسيقى الوركر بوت بيدور عليها بالاسم.
4. ابعتلي ID كل إيموجي باسم المفتاح بتاعه وأنا أركّبهم في `config.json` (هتلاقي `bar*` و `middleFinger` هما اللي هيتغيّروا).
5. متعملش تعديل على `MUSIC-EMOJI-PROMPTS.md` — ده ملف مستقل إمداده للموسيقى.
