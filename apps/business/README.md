# apps/business — «PosPay Business»

الغلاف الأصلي (Capacitor) لتطبيق «PosPay Business»: iOS و Android، وبيغلّف بناء `apps/pos`
نفسه (ADR-0055). مفيش كود شاشات هنا — الشاشات في `apps/pos` عشان الـ PWA والتطبيق ما يختلفوش
(`CLAUDE.md` §7). اللي هنا: إعداد Capacitor، مشروعا Xcode و Gradle، وأوامر المزامنة.

## نسختين البناء (flavours)

نسختين البناء من نفس المصدر، كل واحدة تنصب جنب بعض على نفس الموبايل، ولكل واحدة id بتاعها
و API بتاعها (ADR-0055 قرار 4):

| نسخة البناء | `appId` | الـ API | `server.hostname` (أندرويد بس) |
| --- | --- | --- | --- |
| `staging` (الافتراضي) | `systems.pospay.business.staging` | `api.staging.pospay.systems` | `pos.staging.pospay.systems` |
| `production` | `systems.pospay.business` | `api.pospay.systems` | `pos.pospay.systems` |

الـ `appId` ما يتغيرش بعد أول رفع للمتجر. والـ `server.hostname` ده لأندرويد بس: iOS بيقرا
`server.hostname` كمان، بس لازم يفضل على `capacitor://localhost` عشان الـ secure context
(ADR-0055 قرار 3). وتغيير الـ hostname أو الـ scheme بعد أول إصدار = origin جديد، والـ
IndexedDB (ربط الجهاز وطابور المزامنة) بيضيع.

على iOS النسخة بتاخدها `xcodebuild` من سطر `-xcconfig`: `-xcconfig ios/staging.xcconfig` أو
`-xcconfig ios/production.xcconfig` (سير العمل بتاع M-1b بيبعته). والبناء من غير السطر ده
بيطلع نسخة `staging`، فالرفع على production من غيره بيت رفض من الـ bundle id بتاعه بدل ما
ينزل التطبيق الغلط.

## المزامنة

البناء الأول لازم يكون نسخة التطبيق الأصلي، لأن `webDir` بيشاور على `apps/pos/dist-native`،
والـ API origin بيتخبّط جوّه الحزمة، فكل نسخة ليها بناء خاص بيها:

```bash
VITE_API_URL=https://api.staging.pospay.systems FLAVOUR=staging pnpm --filter @pospay/pos build:native
VITE_API_URL=https://api.pospay.systems FLAVOUR=production pnpm --filter @pospay/pos build:native
```

بعدين مزامنة الأصول داخل المشروع الأصلي، وهي الطريقة المسموحة الوحيدة:

```bash
pnpm --filter @pospay/business sync:staging
pnpm --filter @pospay/business sync:production
```

كل أمر بيشغّل `cap sync` للمنصتين واحدة واحدة — أندرويد الأول وبعدين iOS — مع `FLAVOUR`
المناسب. و`cap sync` لوحده مش مسموح: هيسيب أندرويد من غير الـ hostname بتاعه. مفيش أمر
`build` هنا عن قصد: بناء لينكس ما يحتاجش Xcode ولا Android SDK.

الـ `dist-native` وأصول أندرويد بيحملوا نسخة واحدة في كل مرة، فزامن النسخة اللي هتبني
بعدها، وبعدين ابني نفس نسخة Gradle. وأمر `turbo` بيبني نسخة التطبيق الأصلي ويزامن في خطوة
واحدة، بس قائمة `env` فيه بتعمل hash للمتغيرات ومش بتحطّهم، فلازم `VITE_API_URL` و `FLAVOUR`
يبقوا في نفس السطر:

```bash
VITE_API_URL=https://api.staging.pospay.systems FLAVOUR=staging pnpm turbo run sync:staging --filter=@pospay/business
VITE_API_URL=https://api.pospay.systems FLAVOUR=production pnpm turbo run sync:production --filter=@pospay/business
```

## اختبار iOS على المحاكي (M-1c)

تست واحد (`testStartScreenAndEmployeeChoiceSurviveRestart`) بيتأكد من حاجتين: إن شاشة البداية بتفتح وفيها اختياري الكاونتر وحساب الموظفة، وإن اختيار
«حسابي كموظفة» بيفضل محفوظ بعد قفل التطبيق وفتحه تاني، فحقل لصق لينك المدير بيرجع يظهر من غير
شاشة البداية. مشروع الاختبار منفصل و`ios/ui-tests/make-project.rb` بيولّده على الـ runner، عشان
`App.xcodeproj` ما يتعدّلش.

لتشغيله: افتح Actions → Mobile → Run workflow، اختار الفرع، وعلّم على `spike`. الاختبار بيشتغل على
نسخة `staging` بس، ونتيجته بتنزل في الـ artifact اسمه `ios-spike-xcresult`.

## أسرار الـ CI

الملف ده فيه **أسماء** المتغيرات بس. القيم كلها أسرار في environments بتاعت GitHub Actions
(ADR-0055 قرار 5) — `mobile-staging` و `mobile-production`، ومفيش مفتاح أو ملف توقيع
في المستودع (`CLAUDE.md` §8).

أي مفتاح أو ملف توقيع محتاجه على جهاز المبرمج (مثل ملف الـ service account بتاع Play، وGoogle
بيسمّيه باسم المشروع) بيتحفظ في `apps/business/.secrets/` بس، والمجلد ده git مش بيتابعه، لأن مفيش
ignore pattern يقدر يخمّن اسم الملف ده.

الأسماء دي **مقترحة**: sub-PR اللي بيكتب stage C (ADR-0055 قرار 6) هو اللي بيثبّتها. الاستثناء
الوحيد تثبّت بالفعل هو أسرار التوقيع الأربعة بتاعة `staging` (شوف القسم اللي بعده)، لأنها
اللي شغلانة التوقيع الموقّعة بتقراها دلوقتي.

| الاسم | القيمة |
| --- | --- |
| `IOS_APP_STORE_CONNECT_API_KEY_ID` | |
| `IOS_APP_STORE_CONNECT_API_KEY_ISSUER_ID` | |
| `IOS_APP_STORE_CONNECT_API_KEY_P8` | |
| `IOS_DISTRIBUTION_CERTIFICATE_P12_BASE64` | |
| `IOS_DISTRIBUTION_CERTIFICATE_PASSWORD` | |
| `IOS_PROVISIONING_PROFILE_STAGING` | |
| `IOS_PROVISIONING_PROFILE_PRODUCTION` | |
| `ANDROID_UPLOAD_KEYSTORE_BASE64` | |
| `ANDROID_UPLOAD_KEYSTORE_PASSWORD` | |
| `ANDROID_UPLOAD_KEY_ALIAS` | |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON_STAGING` | |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON_PRODUCTION` | |

## ربط التطبيق: ملفات الارتباط على الـPOS host (#1398، O-6)

لينك الموظفة (`https://<pos host>/personal?...`) بيفتح التطبيق بس لو الـhost قدّم ملف ارتباط
(`/.well-known/assetlinks.json` لأندرويد). الملف ده **إعداد عام مش سري**، وهو موجود في
`apps/pos/assetlinks/` — اقرأ `apps/pos/assetlinks/README.md` للتفاصيل.

### 1. البيئة `mobile-staging` (إعداد المالك في GitHub)

الاسم متطابق مع قرار ADR-0055 (5): `mobile-staging` هي بيئة **`main` بس** ومن غير reviewer.
خطوات الإعداد:

1. **Settings → Environments → New environment**، الاسم `mobile-staging`.
2. **Deployment branches → Selected branches**، ضيف `main` بس. (ده اللي بيمنع أي شغلانة على
   فرع تاني تفتح السر، حتى لو الـworkflow اتغيّر.) **الاسم لازم يكون `main` بالحرف** —
   أي نص تاني (زي `main branch`) مش بيطابق أي فرع، فالبيئة بترفض كل الفروع.
3. **مفيش required reviewer** على البيئة دي (قرار ADR-0055 5) — الحماية هي حصر الفروع.
4. **Environment secrets** — الأسماء الأربعة دي بالظبط، وقيمها من جهاز المالك:

| الاسم | القيمة |
| --- | --- |
| `ANDROID_STAGING_KEYSTORE_BASE64` | ملف الـkeystore كامل بترميز base64 |
| `ANDROID_STAGING_KEYSTORE_PASSWORD` | كلمة مرور الـkeystore |
| `ANDROID_STAGING_KEY_ALIAS` | الاسم العام المنشور `pospay-staging` بالظبط (الشغلانة بترفض أي قيمة تانية قبل ما تستخدمها) |
| `ANDROID_STAGING_KEY_PASSWORD` | كلمة مرور مفتاح التوقيع |

**مفيش وكيل بيعمل المفتاح ولا بيقراه ولا بيخزّنه.** المفتاح بيتعمل على جهاز المالك وبيتسلّم
كـsecret في البيئة، والشغلانة الموقّعة (اللي جواها `environment: mobile-staging`) هي
اللي بتستهلكه: بينزل في مجلد مؤقت على الـrunner بره المستودع، بصلاحيات 600، وبيتشال قبل
أي artifact. ما بينكتبش في log أبدًا.

**الحالة دلوقتي:** المدير تحقق من البيئة: قاعدة نشر واحدة رقمها `68715374`، اسمها `main`
ونوعها branch، وأسماء الأسرار الأربعة موجودة. القراءة الأولى للقاعدة (`main branch`) كانت
غلط واتصحّحت، وشرط تهيئة البيئة اتحقق. مفيش `HOLD` منفصل في الـworkflow: أول توقيع حقيقي
بيحصل بعد الدمج على `main` بس، وموافقة الدمج وتشغيل التوقيع بوابتين منفصلتين.

### 2. البصمة المعتمدة في الإعداد العام

الملف: **`apps/pos/assetlinks/staging.json`** → `sha256CertFingerprints`.

البصمة المعتمدة دلوقتي (قيمة عامة — البصمة بتبقى جوه كل APK متوقّع، فمفيش سر هنا):

```
76:64:91:01:7E:36:19:B9:C9:8D:35:02:78:88:80:DB:32:6D:13:C4:81:58:AE:BB:8A:08:A3:14:64:A1:FC:AA
```

- **من فين البصمة:** من الـCI — شغلانة `android staging (signed)` في workflow «Mobile staging
  signing» بتطبع سطر `signing certificate SHA-256: ...`، وده المصدر المعتمد — أو من جهاز المالك:
  `keytool -list -v -keystore <الملف> -alias <الاسم>`، سطر `SHA256:`. الشغلانة نفسها مش بتقرا
  نص keytool: بتصدّر الشهادة DER وبتحسب الـdigest عليها، فمفيش تحليل نصوص ولا اختلاف شكل
  بين إصدارات الـJDK.
- **شرط القبول (cert-match):** البصمة في الملف لازم **تطابق** شهادة البناء اللي اتثبّت على
  الجهاز. لو اختلفت، الرابط هيفتح صفحة الويب مش التطبيق. عشان كده الفحص في الـCI بيقارن
  بصمة الشهادة اللي وقّعت النسخة ببصمة المفتاح وبيفشل لو اختلفوا، وبي رفض يوقّع أصلاً
  لو قائمة البصمات المعتمدة فاضية.
- **الفرق بين تشغيلين** (زي `46083272276` و`46196685018`) = البصمة القديمة ما بتغطّي البناء
  الجديد. لازم نفس المفتاح يتوقّع كل مرة، والبصمة في الملف تتحدّث معاه.
- **`production.json`:** شهادة **Play App Signing** بس. ممنوع بصمة مفتاح debug أو أي مفتاح
  رفع مؤقت.

### 3. النشر محتاج موافقة

تعديل `deploy/pos-nginx.conf` (اللي بيقدّم ملف الارتباط) **محتاج موافقة وليد قبل أي نشر**،
والتوقيع على production (وAASA) بيستنى Team ID بتاع O-6 في M-2.

### 4. الفحص

`node scripts/staging/pos-assetlinks-image-smoke.mjs` بيبني **صورة الـPOS الحقيقية**
(`deploy/Dockerfile.pos` — نفس الصورة اللي CI بينشرها) فجواها بتبني نسخة الـPOS والـrenderer
الحقيقي بيشتغل، وبيسأل الحاوية نفس الأسئلة اللي Android وiOS بيسألوها: JSON من غير redirect
بالبصمة المعتمدة في `apps/pos/assetlinks/staging.json`، 404 لمستند Apple، 404 لـproduction، 404
لكل مسار تاني في `/.well-known/` (و`/.well-known` من غير شرطة كمان)، و`/` و`/personal` لسه
بيرجعوا لصفحة التطبيق. الفحص بيبني صورة الـPOS **الافتراضية** (من غير build arg لـAPI خاص بـstaging)، لأنه بيسأل nginx عن الـhost routing مش عن الـAPI origin المدمج في الـJS؛ وصورة staging بتتبني على `main` بس في CI. مسار الـDockerfile مطلق فبيشتغل من أي مجلد. الفحص ده بيشتغل في CI كـ`node --test`.

### 5. الانتقال من نسخة الـdebug إلى النسخة الموقّعة

النسخة الموقّعة على staging **مش بتتحدّث فوق** نسخة الـdebug المثبّتة على نفس الجهاز: الـ
application id واحد (`systems.pospay.business.staging`)، وأندرويد بي رفض التحديث اللي توقيعه
بشهادة مختلفة، فالجهاز بيفضل على النسخة القديمة أو بيدي خطأ في التثبيت.

الحل قرار من المختبِر نفسه، مش خطوة آلية:

- **الأفضل:** جهاز نضيف أو بروفايل Android جديد (من غير النسخة القديمة)، فمفيش بيانات
  بتضيع.
- **أو:** uninstall **يدوي** للنسخة القديمة قبل تثبيت النسخة الموقّعة. المسح ده بيمسح pairing
  الجهاز والـworkspace المت 연결 بيه — فالمختبِر لازم يعيد الاقتران بالكوود من غيره.

مفيش أي سكربت بيعمل الـuninstall أو بيمسح بيانات الجهاز من غير قرار صريح من المختبِر.

## الأيقونات وشاشة الفتح (M-1e)

مصادر التصميم في `assets/brand/` (SVG): الأيقونات مصدرها الأول، وفيها حرف P بنقشة Souk Tiles على خلفية كريمي (نفس
رسمة فافيكون الويب: `souk-tile-p.png` نسخة من `android-chrome-512x512.png` في `apps/pos/public`، وكلّ SVG بيشاور
عليها بمسار نسبي)، ودايرة كحلي فيها «B» في الركن (APP-Q21)، وشريط بنفسجي مايل فيه «تجربة» على أيقونة نسخة التجربة
(APP-Q22)، و`splash.svg` لبلاطة شاشة الفتح. الأيقونات اتطابقت مع فافيكونات Souk Tiles في DS-3 A3 (#1081)، وهي
الحركة المعتمدة في PP-193.1 (`docs/owner-decisions.ar.md` §113، `ADR-0059`): كانت P
البرتقالي على خلفية برتقالي، ولون خلفية أيقونة أندرويد التكيّفية (`values/ic_launcher_background.xml`) بقى الكريمي
`#FBF9F5`. المصدر الوحيد للنقشة صورة 512 بكسل، فأيقونة iOS 1024 متكبّرة منها؛ لو اتوفّر مصدر vector للنقشة تتولّد
الأيقونات منه. لحد كده مفيش ولا مصدر vector ولا نسخة بدقة أعلى من `souk-tile-p.png`، فأيقونة iOS 1024 وبلاطة شاشة
الفتح بتفضل متكبّرة من صورة الـ 512 دي. صور أندرويد
(`android/app/src/main/res/mipmap-*` و`drawable*/splash.png`، وأيقونات التجربة في `android/app/src/staging/res/`)
وصور iOS (`AppIcon` و`AppIconStaging` و`Splash` جوّه `Assets.xcassets`) متولّدة من المصادر دي بـ Playwright (Chromium على
ويندوز بخط Segoe UI لحرف «B» وكلمة «تجربة»)، بسكربت عند المنسق مش جوّه الريبو، ومتسجّلة كملفات متولّدة: أي تعديل في الشكل
يبدأ من الـ SVG وبعدين الصور كلها تتولّد تاني. أندرويد بياخد أيقونة التجربة لوحده من
فولدر الـ flavour، وiOS بيختارها من `ASSETCATALOG_COMPILER_APPICON_NAME` في `ios/staging.xcconfig`.

### شاشة الفتح (#1103)

شاشة الفتح بقت بالنقشة بتاعة Souk Tiles P بدل لوجو PosPay البرتقالي، ودي الحركة اللي معتمدة في PP-193.1
(`docs/owner-decisions.ar.md` §113، `ADR-0059`، `DS-3 A3` #1081، #1103) — اعتماد نظام التصميم Souk Tiles أساس
لكل واجهة ويب وبرامج الموبايلات. والخلفيات لسه كريمي فاتح
`#FCFAF6` (APP-Q25 اختيار أبو سالم الملزم) والاسم «PosPay Business» بالكحلي تحتها (APP-Q11). بلاطة الشاشة مصدرها
`assets/brand/splash.svg`: مربّع بحواف دائرية (`rx="11.52"` من 64) على كريمي `#FBF9F5` بيتحبس فيه
`souk-tile-p.png` — يعني نفس رسم أيقونة التطبيق من غير دايرة «B» ومن غير شريط «تجربة»، لأن النسختين
بتشاركوا الشاشة نفسها والاسم مكتوب فوقها أصلًا.

قبل أندرويد 12 الشاشة صورة كاملة من `drawable*/splash.png` (كل ملف في مقاسه الأصلي: من `480x320` لحد
`1920x1280` في الوضعين الطولي والعرضي). من أندرويد 12 النظام هو اللي بيرسمها من `windowSplashScreen*` في
`values/styles.xml` و`values-v31/styles.xml`: `values/splash_background.xml` للون، و`drawable/splash_mark.xml`
للوجو — وهو `<inset>` بيشاور على `@drawable/splash_mark_tile` (الصورة في `drawable-xxxhdpi/`، 432 بكسل =
108 dp) بنسبة `26.85%` عشان البلاطة تقعد في نفس المنطقة الآمنة `29..79` من `108` اللي كان فيها اللوجو القديم،
وما تتقصّش في القصّ الدائري اللي النظام بيعمله — و`drawable-xxxhdpi/splash_branding.png` للاسم. صور iOS في
`Assets.xcassets/Splash.imageset` متولّدة بنفس الطريقة (2732×2732).

