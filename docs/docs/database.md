# قاعدة البيانات (D1)

D1 قاعدة SQLite. كل المعرّفات `TEXT` (UUID)، والتواريخ الزمنية `INTEGER` (مللي ثانية UTC)، والتواريخ المدنية `TEXT` بصيغة `YYYY-MM-DD` بتوقيت الحساب.

## الجداول (22)

| المجموعة | الجداول |
|---|---|
| الحساب | `tenants`, `tenant_settings`, `users`, `super_admins` |
| الطلاب | `class_groups`, `class_group_days`, `guardians`, `guardian_phones`, `students`, `student_notes` |
| الفلوس | `payment_records`, `billing_records` |
| الحضور | `attendance_sessions`, `attendance_records` |
| الرسائل | `sms_requests`, `sms_attempts`, `sms_type_settings` |
| التقييمات | `assessment_categories`, `assessments`, `assessment_results` |
| النظام | `audit_logs`, `rate_limits` |

## قواعد مهمة

- `attendance_sessions` عليها قيد فريد `(class_group_id, session_date)` — جلسة واحدة لكل مجموعة في اليوم.
- `attendance_records` عليها قيد فريد `(session_id, student_id)` — Upsert بدل تكرار.
- `sms_requests` عليها قيد فريد `(attendance_record_id, message_type)` — يمنع تكرار رسالة الغياب.
- `billing_records` عليها قيد فريد `(tenant_id, period_start)` — فاتورة واحدة لكل دورة.
- `assessment_results` عليها قيد فريد `(assessment_id, category_id, student_id)`.
- الحذف متسلسل (`ON DELETE CASCADE`) من الحساب لحد أصغر سجل.

## الفهارس

فهارس على `tenant_id` + الأعمدة اللي بتتفلتر بيها كل قائمة (`archived_at`, `period_start`, `session_date`, `status`)، عشان القوائم تفضل سريعة مع نمو البيانات.

## الترحيلات

كل تغيير في الشكل = ملف جديد في `worker/migrations/` بالترتيب (`0002_...sql`). التطبيق:

```bash
npm run db:migrate:local     # محلي
npm run db:migrate:remote    # على حساب Cloudflare
```
