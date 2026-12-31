# نشر Glory على Pterodactyl / Deploying Glory on Pterodactyl

## بالمصري (Egyptian Arabic)

### ١. نسخة Node
- البوت محتاج **Node 22.13 أو أحدث** (مكتوب في `package.json` → `engines`). متجرّب و شغال على **22.24**.
- البوت بيستخدم `node:sqlite` المدمج، عشان كده مفيش `better-sqlite3` و لا أي بناء native.
- في الپانل: اختار egg بتاع Node 22 (صورة زي `ghcr.io/parkervcp/yolks:nodejs_22`). متستخدمش Node 20 أو أقل — البوت مش هيقوم.

### ٢. رفع الملفات
1. من **File Manager** في الپانل، ارفع ملف الـ zip في مجلد السيرفر (root بتاع السيرفر، مش subfolder).
2. فك الضغط (Unzip) في نفس المكان. لازم تشوف `index.js` و `package.json` على طول في الجذر.
3. لو الپانل بيقول "file too large"، ارفع الملف من تبويب **SFTP** بنفس الطريقة.

### ٣. تثبيت المكتبات
من **Console** (أو Terminal لو متاح) شغّل:

```
npm install --omit=dev
```

ممكن تاخد دقيقة أو دقيقتين أول مرة. لو ظهر `ERR!` عن الـ network، جرّب تاني — أغلب الحالات مشكلة مؤقتة في الشبكة.

### ٤. الإعدادات
1. غيّر اسم `.env.example` لـ `.env` و املأ:
   - `DISCORD_TOKEN` — توكن البوت.
   - `GLORY_LICENSE_PEPPER` — أي نص طويل عشوائي (غيّره قبل أول تشغيل).
   - باقي المتغيرات اختيارية، كل واحد مشروح جوه الملف.
2. افتح `config.json` وحدد:
   - `guildId` — آيدي سيرفرك.
   - الرولات و الشانلز (`roles`, `channels`) — لو ناقلة البوت على سيرفر جديد.
   - `licensing.ownerIds` — آيدي حسابك.

### ٥. التشغيل
- Start Command في الپانل: `node index.js` (أو `npm start`).
- البوت **مش محتاج بورت** للديسكورد. لو عايز تشغّل لوحة الويب كمان، خصص بورت في الپانل و حدد `WEB_PORT` و `WEB_BASE_URL` و `WEB_HOST=0.0.0.0`.

### ٦. أول تشغيل
1. شوف الـ Console: لازم تلاقي سطر تسجيل دخول البوت و قائمة الأوامر.
2. في السيرفر اكتب `.help` — لازم يرد.
3. `/rec save` عشان تاخد أول صورة من الرولات و الشانلز.
4. `.panels` عشان ينشر اللوحات (تذاكر، شوب، ألوان...).
5. لو ظهر تحذير عن صلاحيات ناقصة، ادّي البوت رول فوق الرولات اللي بيديرها + صلاحية **View Audit Log** (مطلوبة للحماية من النيوك).

### ٧. اللي محتاج يتأكد منه بعد الرفع
- تسجيل دخول البوت و الأوامر — أكيد محتاج توكن حقيقي.
- الصوت (الموسيقى) محتاج ffmpeg على السيرفر؛ الـ egg بيجيبه غالبًا.
- لوحة الويب محتاجة `DISCORD_CLIENT_ID` و `DISCORD_CLIENT_SECRET` و Redirect URL مطابق.

---

## English

### 1. Node version
- Requires **Node 22.13 or newer** (see `engines` in `package.json`); verified on **22.24**.
- The bot uses the built-in `node:sqlite`, so there is no `better-sqlite3` and no native build step.
- In Pterodactyl pick a Node 22 egg (image such as `ghcr.io/parkervcp/yolks:nodejs_22`). Node 20 or older will not boot.

### 2. Upload
1. File Manager → upload the zip into the server root (not a subfolder).
2. Unzip there. `index.js` and `package.json` must sit directly in the root.
3. If the upload is rejected for size, use the SFTP tab.

### 3. Install
```
npm install --omit=dev
```
Takes a minute or two on first run. A network `ERR!` is usually transient; retry.

### 4. Configure
1. Rename `.env.example` to `.env` and fill in:
   - `DISCORD_TOKEN` — the bot token.
   - `GLORY_LICENSE_PEPPER` — any long random string (change it before the first run).
   - Everything else is optional and commented in the file.
2. In `config.json` set `guildId`, the `roles`/`channels` ids for your server, and `licensing.ownerIds`.

### 5. Start
- Start command: `node index.js` (or `npm start`).
- No port is needed for Discord. For the optional web dashboard, allocate a port and set `WEB_PORT`, `WEB_BASE_URL`, `WEB_HOST=0.0.0.0`.

### 6. First run
1. Console shows the login line and the command list.
2. `.help` in the server answers.
3. `/rec save` takes the first roles/channels snapshot.
4. `.panels` publishes the panels.
5. If a permission warning appears, put the bot's role above the roles it manages and grant **View Audit Log** (anti-nuke needs it).

### 7. What still needs a real deployment to prove
- Bot login and command registration (needs a real token).
- Music/voice needs ffmpeg on the host (the egg usually ships it).
- The web dashboard needs OAuth credentials and a matching redirect URL.
