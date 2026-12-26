# حل المشاكل

## `Please verify your email` عند إنشاء توكن

Cloudflare بترفض إنشاء API Token قبل تأكيد الإيميل. الحل: افتح رسالة التحقق في بريد صاحب الحساب واضغط الرابط، وبعدها أعد المحاولة.

## `database_id` غلط أو `D1_ERROR`

- `npx wrangler d1 list` واتأكد إن الـid في `wrangler.toml` مطابق.
- لو لسه منشئ القاعدة، استنى ثانية وأعد `wrangler d1 migrations apply`.

## `no such table: tenants`

الترحيلات ما اتطبقتش على القاعدة الصح:

```bash
npx wrangler d1 migrations apply student_saas --remote
```

## الواجهة بتفتح لكن كل الطلبات فاشلة (CORS)

- `CORS_ORIGINS` في `wrangler.toml` لازم يحتوي دومين الواجهة بالظبط.
- `VITE_API_URL` وقت البناء لازم يشاور على الـWorker الصح.
- بعد أي تغيير في `wrangler.toml` اعمل `wrangler deploy` تاني.

## `429` محاولات كثيرة

حدود الدخول 10 محاولات/15 دقيقة لكل IP+بريد. استنى المدة في `retryAfterSeconds` أو استخدم حساب تاني للاختبار.

## الواجهة بتقرأ من `localhost` بعد النشر

البناء اتعمل من غير `VITE_API_URL`، فاتحفظ العنوان الافتراضي. أعد البناء:

```bash
VITE_API_URL=https://<worker-url>/api/v1 npm run build && npx wrangler pages deploy dist --project-name student-management-system
```

## الرسائل واقفة على `PENDING`

- شغّل الـWorker: `POST /api/v1/sms/worker/run` (أو من زر «تشغيل الإرسال الآن» في شاشة الرسائل).
- لو `SMS_PROVIDER=console` الرسائل بتتسجل في اللوج بس (وضع تجربة، مفيش إرسال حقيقي).
- لو `http`: اتأكد من `SMS_HTTP_URL` و`SMS_HTTP_TOKEN`، وشوف `error` في جدول `sms_requests`.

## `wrangler` بيقول `Not logged in`

استخدم توكن بدل تسجيل الدخول:

```bash
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
```
