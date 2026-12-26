# النشر على حساب العميل — خطوة بخطوة

الهدف: المنصة تشتغل على **حساب Cloudflare بتاع العميل**، بمفتاح واحد (API Token) بصلاحيات محددة، بدون أي خطة مدفوعة.

## 0. قبل ما تبدأ

محتاج من العميل:

1. **إيميل الحساب** (اللي هيتملك المنصة).
2. **Account ID** — بعد الدخول: Workers & Pages → الجزء الشمال، أو من رابط الداشبورد بعد `accounts/`.
3. **API Token** بالصلاحيات دي:

| النوع | المورد | الصلاحية |
|---|---|---|
| Account | Workers Scripts | Edit |
| Account | D1 | Edit |
| Account | Cloudflare Pages | Edit |
| Account | Account Settings | Read |

!!! warning "التوكن سر"
    التوكن بيتحفظ في مدير أسرار (Vault) أو في متغير بيئة على جهاز اللي بينشر — مش في الشات ولا في المستودع. لو اتكشف، يتلغي ويتعمل غيره.

## 1. إنشاء الحساب والتحقق

1. افتح `https://dash.cloudflare.com/sign-up`.
2. أدخل إيميل العميل وباسورد قوي (يتحفظ في مدير الأسرار).
3. **اضغط رابط التحقق في الإيميل** — Cloudflare بترفض إنشاء التوكنات قبل التحقق (`Please verify your email`).
4. سجّل الدخول، وخد **Account ID** من الداشبورد.

## 2. إنشاء التوكن

`My Profile → API Tokens → Create Token`:

- أسهل طريق: قالب **Edit Cloudflare Workers** (بيجيب Workers Scripts + Pages + Account Settings Read).
- **أضف سياسة**: Account → **D1 → Edit** (القالب مش بيضمّنها).
- احذف سياسة الـZone لو الحساب مالوش دومين (هتطلب «Choose a zone resource»).
- الاسم: `bunyan-deploy`.

## 3. تجهيز المشروع محليًا

```bash
git clone <repo> student-management-system
cd student-management-system/worker
npm install
```

## 4. إنشاء قاعدة D1 وربطها

```bash
export CLOUDFLARE_API_TOKEN=<التوكن>
export CLOUDFLARE_ACCOUNT_ID=<Account ID>

npx wrangler d1 create student_saas
```

الأمر بيطبع `database_id`. حطّه في `wrangler.toml` مكان `REPLACE_WITH_YOUR_D1_ID`.

## 5. تطبيق الجداول

```bash
npx wrangler d1 migrations apply student_saas --remote
```

لازم تشوف 22 جدول اتطبقوا.

## 6. الأسرار

```bash
npx wrangler secret put JWT_SECRET        # 32+ حرف عشوائي
npx wrangler secret put JWT_SUPER_SECRET  # قيمة مختلفة
```

توليد قيمة عشوائية: `openssl rand -hex 32`.

لو هتستخدم مزوّد رسائل حقيقي:

```bash
npx wrangler secret put SMS_HTTP_TOKEN
```

## 7. نشر الـAPI

```bash
npx wrangler deploy
```

هيطبع رابط زي `https://student-management-system.<account>.workers.dev`. جرّبه:

```bash
curl https://student-management-system.<account>.workers.dev/api/v1/health
```

## 8. بناء الواجهة ونشرها على Pages

```bash
cd ../web
npm install
VITE_API_URL=https://student-management-system.<account>.workers.dev/api/v1 npm run build
npx wrangler pages deploy dist --project-name student-management-system
```

أول مرة هيطلب إنشاء المشروع، وافق. الرابط النهائي:

```text
https://student-management-system-2z9.pages.dev
```

## 9. ربط دومين مخصص (اختياري)

Pages → المشروع → Custom domains → Set up a domain. لو الدومين على نفس حساب Cloudflare، الـDNS بيتظبط تلقائيًا. لو بره، أضف `CNAME` بيشاور على `student-management-system.pages.dev`.

بعد ربط الدومين حدّث `CORS_ORIGINS` في `wrangler.toml` لدومين الواجهة واعمل `wrangler deploy` تاني.

## 10. حساب إدارة المنصة

```bash
npx wrangler d1 execute student_saas --remote --command "INSERT INTO super_admins (id, email, password_hash, created_at) VALUES ('$(uuidgen | tr 'A-Z' 'a-z')', 'admin@example.com', '<hash>', $(date +%s)000)"
```

الهاش بيتولد بـPBKDF2 (نفس `passwords.ts`). أسهل طريقة: أنشئ مستخدم عادي من `/register` وانسخ `password_hash` من `users`، أو استخدم سكربت `worker/scripts/hash-password.mjs`.

## 11. التحقق بعد النشر

- [ ] `/api/v1/health` بيرجع `database: up`.
- [ ] تسجيل حساب جديد بيدخل على الداشبورد.
- [ ] إنشاء مجموعة + طالب + دفعة + جلسة حضور بيعملوا صح.
- [ ] الواجهة على Pages بتقرأ من الـAPI (مفيش أخطاء CORS في الكونسول).
- [ ] `wrangler tail` بيوريك الطلبات (للتشخيص).
