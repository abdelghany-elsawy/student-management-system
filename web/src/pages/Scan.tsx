import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';

export function ScanPage() {
  const { token } = useParams();
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.post('/attendance/scan', { token })
      .then((response) => setResult(response.data))
      .catch((caught) => setError(errorMessage(caught)))
      .finally(() => setLoading(false));
  }, [token]);

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">تسجيل الحضور بالكود</h1>
          <p className="page-sub">مسح كود الطالب</p>
        </div>
        <Link className="btn secondary" to="/attendance">شاشة الحضور</Link>
      </div>

      {loading && <div className="card"><p className="muted">جارٍ تسجيل الحضور…</p></div>}

      {!loading && error && (
        <div className="card" style={{ textAlign: 'center' }}>
          <div style={{ fontSize: 42 }}>⚠️</div>
          <h2 className="card-title">مقدرناش نسجل الحضور</h2>
          <p className="alert error" style={{ display: 'inline-block' }}>{error}</p>
          <div><Link className="btn" to="/attendance">رجوع</Link></div>
        </div>
      )}

      {!loading && result && (
        <div className="card" style={{ textAlign: 'center' }}>
          <div style={{ fontSize: 48 }}>✅</div>
          <h2 className="card-title" style={{ fontSize: 26 }}>{result.student.fullName}</h2>
          <p className="muted">{result.group.name}</p>
          <p>
            <span className="badge green">حاضر</span>{' '}
            <span className="muted">{new Date(result.scannedAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })} — {result.date}</span>
          </p>
          {result.alreadyMarked && <p className="muted">الطالب كان مسجل حاضر بالفعل في الجلسة دي.</p>}
          <div className="row" style={{ justifyContent: 'center' }}>
            <Link className="btn" to={'/attendance/' + result.sessionId}>فتح الجلسة</Link>
            <Link className="btn secondary" to="/qr-sheet">مسح طالب تاني</Link>
          </div>
        </div>
      )}
    </>
  );
}
