import { useEffect, useState } from 'react';
import { api, errorMessage, formatDate } from '../lib/api';

export function AssessmentsPage() {
  const [groups, setGroups] = useState<any[]>([]);
  const [classGroupId, setClassGroupId] = useState('');
  const [categories, setCategories] = useState<any[]>([]);
  const [assessments, setAssessments] = useState<any[]>([]);
  const [selected, setSelected] = useState<any>(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [form, setForm] = useState({ name: '', maxScore: '10' });
  const [scores, setScores] = useState<Record<string, string>>({});

  useEffect(() => {
    api.get('/class-groups').then((response) => {
      setGroups(response.data.items ?? []);
      if (response.data.items?.[0]) setClassGroupId(response.data.items[0].id);
    }).catch((caught) => setError(errorMessage(caught)));
  }, []);

  const loadGroupData = async () => {
    if (!classGroupId) return;
    try {
      const [categoriesResponse, assessmentsResponse] = await Promise.all([
        api.get('/assessment-categories', { params: { classGroupId } }),
        api.get('/assessments', { params: { classGroupId } }),
      ]);
      setCategories(categoriesResponse.data.items ?? []);
      setAssessments(assessmentsResponse.data.items ?? []);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  useEffect(() => { void loadGroupData(); }, [classGroupId]);

  const createCategory = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    try {
      await api.post('/assessment-categories', { classGroupId, name: form.name, maxScore: Number(form.maxScore) });
      setForm({ name: '', maxScore: '10' });
      await loadGroupData();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  const createAssessment = async () => {
    const name = window.prompt('اسم التقييم (مثال: اختبار ديسمبر)');
    if (!name) return;
    setError('');
    try {
      await api.post('/assessments', { classGroupId, name });
      await loadGroupData();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  const openResults = async (assessment: any) => {
    setError('');
    setInfo('');
    try {
      const response = await api.get('/assessments/' + assessment.id);
      setSelected(response.data);
      const initial: Record<string, string> = {};
      for (const result of response.data.results ?? []) {
        initial[result.studentId + ':' + result.categoryId] = String(result.score);
      }
      setScores(initial);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  const saveResults = async () => {
    setError('');
    setInfo('');
    try {
      const payload = Object.entries(scores)
        .filter(([, value]) => value !== '')
        .map(([key, value]) => {
          const [studentId, categoryId] = key.split(':');
          return { studentId, categoryId, score: Number(value) };
        });
      if (!payload.length) {
        setError('مفيش درجات تتسجل');
        return;
      }
      await api.post('/assessments/' + selected.id + '/results', { results: payload });
      setInfo('تم حفظ الدرجات');
      await openResults(selected);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">التقييمات</h1>
          <p className="page-sub">كل مجموعة ليها فئاتها وتقييماتها</p>
        </div>
        <select aria-label="المجموعة" value={classGroupId} onChange={(event) => setClassGroupId(event.target.value)} style={{ maxWidth: 240 }}>
          {groups.map((group) => (
            <option key={group.id} value={group.id}>{group.name}</option>
          ))}
        </select>
      </div>

      {error && <div className="alert error">{error}</div>}
      {info && <div className="alert success">{info}</div>}

      <div className="grid cols-2">
        <div className="card">
          <h2 className="card-title">فئات التقييم</h2>
          <form className="row" onSubmit={createCategory} style={{ marginBottom: 12 }}>
            <input aria-label="اسم الفئة" placeholder="اسم الفئة" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required />
            <input aria-label="الدرجة من" type="number" placeholder="الدرجة" value={form.maxScore} onChange={(event) => setForm({ ...form, maxScore: event.target.value })} style={{ maxWidth: 100 }} required />
            <button className="btn small">إضافة</button>
          </form>
          <div className="stack">
            {categories.map((category) => (
              <div key={category.id} className="row">
                <span style={{ flex: 1, fontWeight: 700 }}>{category.name}</span>
                <span className="badge blue">من {category.maxScore}</span>
              </div>
            ))}
            {categories.length === 0 && <p className="muted">مفيش فئات بعد.</p>}
          </div>
        </div>

        <div className="card">
          <div className="row" style={{ marginBottom: 12 }}>
            <h2 className="card-title" style={{ margin: 0 }}>التقييمات</h2>
            <div className="spacer" />
            <button className="btn small" onClick={createAssessment} disabled={!categories.length}>+ تقييم جديد</button>
          </div>
          <div className="stack">
            {assessments.map((assessment) => (
              <div key={assessment.id} className="row">
                <span style={{ flex: 1 }}>{assessment.name} <span className="muted">{formatDate(assessment.assessedOn)}</span></span>
                <button className="btn small secondary" onClick={() => openResults(assessment)}>الدرجات</button>
              </div>
            ))}
            {assessments.length === 0 && <p className="muted">مفيش تقييمات بعد.</p>}
          </div>
        </div>
      </div>

      {selected && (
        <div className="card">
          <div className="row">
            <h2 className="card-title" style={{ margin: 0 }}>درجات: {selected.name}</h2>
            <div className="spacer" />
            <button className="btn" onClick={saveResults}>حفظ الدرجات</button>
          </div>
          <table className="table">
            <thead>
              <tr>
                <th>الطالب</th>
                {(selected.categories ?? []).map((category: any) => (
                  <th key={category.id}>{category.name} <span className="muted">/{category.maxScore}</span></th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(selected.students ?? []).map((student: any) => (
                <tr key={student.id}>
                  <td>{student.fullName}</td>
                  {(selected.categories ?? []).map((category: any) => (
                    <td key={category.id} style={{ maxWidth: 100 }}>
                      <input
                        type="number"
                        min={0}
                        max={category.maxScore}
                        value={scores[student.id + ':' + category.id] ?? ''}
                        onChange={(event) => setScores({ ...scores, [student.id + ':' + category.id]: event.target.value })}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {(selected.students ?? []).length === 0 && <p className="muted">مفيش طلاب في المجموعة.</p>}
        </div>
      )}
    </>
  );
}
