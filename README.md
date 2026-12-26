# منصة إدارة الطلاب — نسخة Cloudflare

نسخة مملوكة من منصة إدارة الطلاب تعمل بالكامل على حساب Cloudflare: **Pages** للواجهة، **Workers** للـAPI، **D1** للبيانات.

- التوثيق الكامل: `docs/` (MkDocs عربي RTL) — ابدأ من `docs/docs/index.md`.
- الـAPI: `worker/` (Hono + D1 + WebCrypto).
- الواجهة: `web/` (React + Vite، عربي RTL).

## تشغيل سريع

```bash
cd worker && npm install && npm run db:migrate:local && npm run seed:local && npm run dev
cd web && npm install && npm run dev
```

حساب تجريبي بعد `seed:local`: `demo@student-saas.local` / `Demo@12345`.

## اختبارات

```bash
cd worker && npm test    # 9 اختبارات على D1 حقيقي (miniflare)
```

## النشر

`docs/docs/deployment.md` — خطوة بخطوة على حساب العميل، بدون أي خطة مدفوعة.
