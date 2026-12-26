# النسخ الاحتياطي والاستعادة

D1 بيخزّن البيانات، والنسخة الاحتياطية مسؤولية صاحب الحساب.

## تصدير كامل (SQL)

```bash
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...

npx wrangler d1 export student_saas --remote --output backup-$(date +%F).sql
```

الملف ده فيه الجداول + البيانات. خزّنه بره الجهاز (Google Drive / أي تخزين آمن) — فيه بيانات أولياء أمور وأرقام تليفونات.

## نسخة يومية تلقائية

أبسط طريقة بدون سيرفر: GitHub Actions على مستودع خاص.

```yaml
name: d1-backup
on:
  schedule: [{ cron: '0 2 * * *' }]
jobs:
  backup:
    runs-on: ubuntu-latest
    steps:
      - run: npm i -g wrangler
      - run: npx wrangler d1 export student_saas --remote --output backup.sql
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
      - uses: actions/upload-artifact@v4
        with: { name: d1-backup, path: backup.sql, retention-days: 30 }
```

## الاستعادة

```bash
# قاعدة جديدة (تجربة أولًا)
npx wrangler d1 create student_saas_restore
npx wrangler d1 execute student_saas_restore --remote --file=backup-2026-12-26.sql
```

بعد ما تتأكد إن البيانات سليمة، بدّل `database_id` في `wrangler.toml` واعمل `wrangler deploy`.

!!! warning
    الاستعادة بتستبدل البيانات الحالية. جرّبها على قاعدة منفصلة الأول، وخد نسخة من الحالة الحالية قبل أي استعادة.
