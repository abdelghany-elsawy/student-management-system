# المعمارية

## المكوّنات

```text
المتصفح
  └── Cloudflare Pages  (ملفات React ثابتة)
        └── fetch → Cloudflare Worker  (Hono، /api/v1/*)
              ├── D1 (SQLite)  — بيانات كل الحسابات
              └── مزوّد الرسائل (HTTP) — اختياري
```

- **Pages**: بيستضيف ملفات الواجهة فقط. مفيش سيرفر Node.
- **Worker**: كل الـAPI في عملية واحدة خفيفة. كل طلب بيفتح اتصال D1 ويقفل.
- **D1**: قاعدة SQLite مُدارة. الاستعلامات بتتنفذ في نفس مركز البيانات اللي فيه البيانات.

## ليه Hono؟

Hono إطار صغير (حوالي 12 كيلوبايت) بيشتغل على Web Standards (`Request`/`Response`) وبيعطي routing وmiddleware بدون أي اعتماد على Node APIs. النتيجة: زمن بدء شبه صفر وcold start سريع.

## تدفّق الطلب

1. الواجهة بتبعت `Authorization: Bearer <JWT>`.
2. `authGuard` بيفك التوكن (HS256 على WebCrypto) ويتأكد من `kind` (مدرس أو إدارة).
3. كل استعلام مقيّد بـ`tenant_id` من التوكن — مفيش استعلام بيمرر tenant من الـURL.
4. مسارات الكتابة بتعدي `assertWritable` (حالة الاشتراك لازم تسمح).
5. التغييرات الحساسة بتتسجل في `audit_logs`.

## العزل بين الحسابات

- كل جدول فيه `tenant_id`.
- القراءة بسجل واحد: `WHERE id = ? AND tenant_id = ?` → لو مش موجود بيرجع **404** (مش 403) عشان ما نكشفش وجود السجل.
- الاختبار `isolates tenants` بيتأكد من ده آليًا.

## دورة حياة الاشتراك

الحالة بتتحسب عند القراءة من `tenants.created_at` + إعدادات الحساب:

```text
TRIAL (7 أيام) → GRACE (مهلة 5 أيام) → RESTRICTED (قراءة فقط) → ARCHIVED
```

الفاتورة المؤكدة (`billing_records.status = 'CONFIRMED'`) بتحوّل الحالة لـ`ACTIVE`. مفيش cron مطلوب لصحة البيانات.
