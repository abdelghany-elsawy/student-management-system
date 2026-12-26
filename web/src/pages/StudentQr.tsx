import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { api, errorMessage } from '../lib/api';

export function StudentQrPage() {
  const { id } = useParams();
  const [student, setStudent] = useState<any>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/students/' + id).then((response) => setStudent(response.data)).catch((caught) => setError(errorMessage(caught)));
  }, [id]);

  if (error) return <div className="alert error">{error}</div>;
  if (!student) return <p className="muted">جارٍ التحميل…</p>;

  const scanUrl = window.location.origin + '/scan/' + student.qrToken;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">كود حضور {student.fullName}</h1>
          <p className="page-sub">{student.classGroup?.name}</p>
        </div>
        <Link className="btn secondary" to="/students">رجوع للطلاب</Link>
      </div>
      <div className="card" style={{ maxWidth: 420, margin: '0 auto', textAlign: 'center' }}>
        <div style={{ background: '#fff', padding: 16, display: 'inline-block', borderRadius: 12 }}>
          <QRCodeSVG value={scanUrl} size={240} />
        </div>
        <h2 className="card-title" style={{ marginTop: 14 }}>{student.fullName}</h2>
        <p className="muted" style={{ marginTop: 0 }}>{student.classGroup?.name}</p>
        <p className="muted" style={{ wordBreak: 'break-all', fontSize: 12 }}>{scanUrl}</p>
        <button className="btn" onClick={() => window.print()}>طباعة الكود</button>
      </div>
    </>
  );
}

export function QrSheetPage() {
  const [students, setStudents] = useState<any[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/students', { params: { limit: 100 } })
      .then((response) => setStudents(response.data.items ?? []))
      .catch((caught) => setError(errorMessage(caught)));
  }, []);

  if (error) return <div className="alert error">{error}</div>;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">أكواد QR لكل الطلاب</h1>
          <p className="page-sub">{students.length} طالب — اطبعها وقصّها</p>
        </div>
        <div className="row">
          <Link className="btn secondary" to="/students">رجوع للطلاب</Link>
          <button className="btn" onClick={() => window.print()}>طباعة الكل</button>
        </div>
      </div>
      <div className="grid cols-4">
        {students.map((student: any) => (
          <div className="card" key={student.id} style={{ textAlign: 'center' }}>
            <div style={{ background: '#fff', padding: 10, display: 'inline-block', borderRadius: 10 }}>
              <QRCodeSVG value={window.location.origin + '/scan/' + student.qrToken} size={140} />
            </div>
            <div style={{ marginTop: 8, fontWeight: 600 }}>{student.fullName}</div>
            <div className="muted" style={{ fontSize: 12 }}>{student.classGroup?.name}</div>
          </div>
        ))}
      </div>
    </>
  );
}
