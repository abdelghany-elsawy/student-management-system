import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';

export function StudentsPage() {
  const [students, setStudents] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [groups, setGroups] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ fullName: '', classGroupId: '', guardianName: '', guardianPhone: '' });

  const load = async () => {
    setLoading(true);
    try {
      const response = await api.get('/students', { params: { search: search || undefined, page: 1, limit: 100 } });
      setStudents(response.data.items ?? []);
      setTotal(response.data.total ?? 0);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    api.get('/class-groups').then((response) => setGroups(response.data.items ?? [])).catch(() => undefined);
  }, []);

  useEffect(() => {
    void load();
  }, []);

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    try {
      await api.post('/students', {
        fullName: form.fullName,
        classGroupId: form.classGroupId,
        guardian: {
          fullName: form.guardianName,
          phones: form.guardianPhone ? [{ phoneNumber: form.guardianPhone, isPrimary: true }] : [],
        },
      });
      setShowForm(false);
      setForm({ fullName: '', classGroupId: '', guardianName: '', guardianPhone: '' });
      await load();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  const grouped = groups
    .map((group) => ({ group, list: students.filter((student) => student.classGroup?.id === group.id) }))
    .filter((entry) => entry.list.length > 0 || !search);

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">الطلاب</h1>
          <p className="page-sub">{total} طالب في {groups.length} مجموعة</p>
        </div>
        <div className="row">
          <Link className="btn secondary" to="/qr-sheet">أكواد QR للطلاب</Link>
          <button className="btn" onClick={() => setShowForm(true)}>+ طالب جديد</button>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="card">
        <div className="row">
          <input
            aria-label="ابحث بالاسم أو رقم ولي الأمر"
            placeholder="ابحث بالاسم أو رقم ولي الأمر"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && load()}
          />
          <button className="btn secondary" onClick={() => load()}>بحث</button>
        </div>
      </div>

      {loading && <p className="muted">جارٍ تحميل الطلاب…</p>}
      {!loading && students.length === 0 && <div className="card"><p className="muted">مفيش طلاب مسجلين لسه.</p></div>}

      {!loading && grouped.map(({ group, list }) => (
        <div className="card" key={group.id} style={{ marginTop: 14 }}>
          <div className="row" style={{ marginBottom: 10 }}>
            <h2 className="card-title" style={{ margin: 0 }}>{group.name}</h2>
            <span className="badge blue">{list.length} طالب</span>
            <div className="spacer" />
            <Link className="btn small secondary" to={'/attendance'}>حضور المجموعة</Link>
          </div>
          {list.length === 0 ? (
            <p className="muted">مفيش طلاب في المجموعة دي.</p>
          ) : (
            <table className="table">
              <thead>
                <tr><th>الطالب</th><th>ولي الأمر</th><th>الهاتف</th><th></th></tr>
              </thead>
              <tbody>
                {list.map((student: any) => (
                  <tr key={student.id}>
                    <td><Link to={'/students/' + student.id}>{student.fullName}</Link></td>
                    <td>{student.guardian?.fullName ?? '—'}</td>
                    <td dir="ltr" style={{ textAlign: 'right' }}>{student.guardian?.phone ?? '—'}</td>
                    <td>
                      <Link className="btn small secondary" to={'/students/' + student.id}>تفاصيل</Link>{' '}
                      <Link className="btn small ghost" to={'/students/' + student.id + '/qr'}>QR</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}

      {showForm && (
        <div className="modal-backdrop" onClick={() => setShowForm(false)}>
          <form className="modal" onClick={(event) => event.stopPropagation()} onSubmit={create}>
            <h2 className="card-title">طالب جديد</h2>
            <div className="field">
              <label htmlFor="f-students-1">اسم الطالب</label>
              <input id="f-students-1" value={form.fullName} onChange={(event) => setForm({ ...form, fullName: event.target.value })} required />
            </div>
            <div className="field">
              <label htmlFor="f-students-2">المجموعة</label>
              <select id="f-students-2" value={form.classGroupId} onChange={(event) => setForm({ ...form, classGroupId: event.target.value })} required>
                <option value="">اختر المجموعة</option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>{group.name}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="f-students-3">اسم ولي الأمر</label>
              <input id="f-students-3" value={form.guardianName} onChange={(event) => setForm({ ...form, guardianName: event.target.value })} required />
            </div>
            <div className="field">
              <label htmlFor="f-students-4">رقم ولي الأمر</label>
              <input id="f-students-4" dir="ltr" value={form.guardianPhone} onChange={(event) => setForm({ ...form, guardianPhone: event.target.value })} placeholder="01xxxxxxxxx" />
            </div>
            <div className="row">
              <button className="btn">حفظ</button>
              <button type="button" className="btn ghost" onClick={() => setShowForm(false)}>إلغاء</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
