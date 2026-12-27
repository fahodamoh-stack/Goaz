# 777 Bot (Phase 1)

بوت ديسكورد عربي مستوحى من فكرة ألعاب الاقتصاد/الحيوانات (بدون أي براند/أصول OwO)، البريفكس الوحيد: `777`.

## المتطلبات

- Node.js 18+
- Discord Bot Token

## الإعداد

1. انسخ `.env.example` إلى `.env` وضع:
   - `TOKEN=`
   - `OWNER_ID=`
2. ثبّت الحزم:
   ```bash
   npm install
   ```
3. شغّل البوت:
   ```bash
   npm start
   ```

## مهم (Discord Developer Portal)

- فعّل **MESSAGE CONTENT INTENT** من صفحة البوت في Developer Portal.
- فعّل **SERVER MEMBERS INTENT** (مستخدم لبعض الأوامر).
- Invite link (بدّل CLIENT_ID):
  `https://discord.com/oauth2/authorize?client_id=CLIENT_ID&scope=bot&permissions=274878221376`

## رفع الإيموجي (Application Emojis)

الإيموجي مستخدمة كـ Application Emojis بالـ IDs الموجودة في `utils/emojis.js`.

- من Developer Portal > التطبيق > Emojis ارفع الإيموجي بنفس الأسماء/الـ IDs (أو عدّل الـ IDs في `utils/emojis.js`).
- لا تغيّر أسماء المفاتيح في الكود، فقط غيّر قيم الـ IDs لو احتجت.

## قواعد البريفكس

- البريفكس الوحيد هو `777` (يدعم `777hunt` و `777 hunt`).
- ممنوع أي بريفكس تاني أو mention prefix أو slash commands.
- أمر `777prefix` يعرض البريفكس فقط.

## الكولداون

- كولداون عام: 20 ثانية لكل مستخدم بين الأوامر (عام على كل الأوامر).
- ضغط الأزرار داخل الألعاب الجارية لا يتأثر بالكولداون العام.
- كولداون الأمر الخاص (مثل hunt) ممكن يكون أطول فقط.

## نظام إدارة الكوينز (Role)

الرول المسموح: `1561045275643215992` (وكمان OWNER_ID)

- `777addcoins @user <amount>`
- `777removecoins @user <amount>`
- `777setcoins @user <amount>`
  كل عملية بتتسجل في جدول `coin_logs` وبتظهر رسالة تأكيد.

## أوامر Phase 1

### اقتصاد

`777my` `777cowoncy` `777cash` `777give` `777daily` `777top` `777luck` `777pray` `777curse` `777wheel` `777shop` `777buy` `777vote` `777quest` `777checklist` + أوامر إدارة الكوينز.

### حيوانات

`777hunt` `777zoo` `777sell` `777sacrifice` `777zoodex` `777inv` `777lootbox open` `777crate open` `777team` `777battle` `777boss` `777autohunt` `777weapon` `777equip` `777rename` `777dismantle`

### Utility

`777prefix` `777ping`

## ملاحظات

- قاعدة البيانات SQLite في `data/777.db` (تتعمل تلقائياً).
- كل العمليات المالية Transactions ومفيش رصيد سالب.
- Phase 1 جاهز. اكتب `continue` عشان نبدأ Phase 2 (Gambling + Roulette روليت + Party Games).
