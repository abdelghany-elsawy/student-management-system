# التشغيل المحلي

كل حاجة بتشتغل على جهازك بدون حساب Cloudflare وبدون إنترنت بعد التثبيت الأول.

## 1. المتطلبات

- Node.js 20 أو أحدث.
- npm 10.

## 2. الـAPI (Worker)

```bash
cd worker
npm install
npm run db:migrate:local     # ينشئ 22 جدول في D1 محلي
npm run seed:local           # بيانات تجريبية (اختياري)
npm run dev                  # http://localhost:8787
```

اختبار سريع:

```bash
curl http://localhost:8787/api/v1/health
# {"status":"ok","database":"up"}
```

## 3. الواجهة

```bash
cd web
npm install
npm run dev                  # http://localhost:5173
```

الواجهة بتقرأ عنوان الـAPI من `VITE_API_URL` (افتراضي `http://localhost:8787/api/v1`). للإنتاج:

```bash
VITE_API_URL=https://api.example.com/api/v1 npm run build
```

## 4. أول حساب

افتح `http://localhost:5173/register` وأنشئ حساب سنتر. الحساب بيبدأ بفترة تجربة 7 أيام.

## 5. الاختبارات

```bash
cd worker
npm test
```

الاختبارات بتشتغل على D1 حقيقي داخل miniflare، مش mocks.
