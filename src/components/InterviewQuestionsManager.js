// src/components/InterviewQuestionsManager.js
import React, { useState, useEffect } from 'react';
import { collection, addDoc, getDocs, deleteDoc, doc, updateDoc, onSnapshot } from 'firebase/firestore';

function InterviewQuestionsManager({ db }) {
  const [questions, setQuestions] = useState([]);
  const [text, setText] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState('');
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'interviewQuestions'), snap => {
      const qs = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
      setQuestions(qs);
    });
    return unsub;
  }, [db]);

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    setLoading(true);
    try {
      await addDoc(collection(db, 'interviewQuestions'), {
        text: text.trim(),
        order: questions.length,
        createdAt: new Date()
      });
      setText('');
      setMsg('✅ Question added!');
    } catch (err) {
      setMsg('❌ Error: ' + err.message);
    }
    setLoading(false);
    setTimeout(() => setMsg(''), 3000);
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Delete this question?')) return;
    try {
      await deleteDoc(doc(db, 'interviewQuestions', id));
    } catch (err) {
      setMsg('❌ Error deleting: ' + err.message);
    }
  };

  const handleUpdate = async (id) => {
    if (!editText.trim()) return;
    try {
      await updateDoc(doc(db, 'interviewQuestions', id), { text: editText.trim() });
      setEditingId(null);
      setMsg('✅ Updated!');
    } catch (err) {
      setMsg('❌ Error updating: ' + err.message);
    }
    setTimeout(() => setMsg(''), 3000);
  };

  const moveQuestion = async (index, direction) => {
    const newArr = [...questions];
    const swapIndex = index + direction;
    if (swapIndex < 0 || swapIndex >= newArr.length) return;
    [newArr[index], newArr[swapIndex]] = [newArr[swapIndex], newArr[index]];
    // Update order field in Firestore
    await Promise.all(newArr.map((q, i) => updateDoc(doc(db, 'interviewQuestions', q.id), { order: i })));
  };

  return (
    <div>
      <div style={s.header}>
        <h2 style={s.title}>🎤 AI Interview Questions</h2>
        <p style={s.subtitle}>These questions will be asked to students during the AI interview round, in order.</p>
      </div>

      {msg && (
        <div style={{ ...s.msg, backgroundColor: msg.startsWith('✅') ? '#eafaf1' : '#fdecea', color: msg.startsWith('✅') ? '#27ae60' : '#e74c3c' }}>
          {msg}
        </div>
      )}

      {/* Add form */}
      <form onSubmit={handleAdd} style={s.addForm}>
        <textarea
          style={s.textarea}
          placeholder="Enter interview question (e.g. Tell me about a challenging project you worked on...)"
          value={text}
          onChange={e => setText(e.target.value)}
          rows={3}
          required
        />
        <button style={s.addBtn} type="submit" disabled={loading}>
          {loading ? '⏳ Adding...' : '➕ Add Question'}
        </button>
      </form>

      {/* Questions list */}
      <div style={s.list}>
        {questions.length === 0 ? (
          <div style={s.empty}>No interview questions yet. Add some above.</div>
        ) : questions.map((q, i) => (
          <div key={q.id} style={s.qCard}>
            <div style={s.qNum}>{i + 1}</div>
            <div style={s.qBody}>
              {editingId === q.id ? (
                <>
                  <textarea
                    style={{ ...s.textarea, marginBottom: '8px' }}
                    value={editText}
                    onChange={e => setEditText(e.target.value)}
                    rows={2}
                  />
                  <div style={s.btnRow}>
                    <button style={s.saveBtn} onClick={() => handleUpdate(q.id)}>💾 Save</button>
                    <button style={s.cancelBtn} onClick={() => setEditingId(null)}>✕ Cancel</button>
                  </div>
                </>
              ) : (
                <p style={s.qText}>{q.text}</p>
              )}
            </div>
            <div style={s.actions}>
              <button style={s.arrowBtn} onClick={() => moveQuestion(i, -1)} disabled={i === 0} title="Move up">▲</button>
              <button style={s.arrowBtn} onClick={() => moveQuestion(i, 1)} disabled={i === questions.length - 1} title="Move down">▼</button>
              <button style={s.editBtn} onClick={() => { setEditingId(q.id); setEditText(q.text); }}>✏️</button>
              <button style={s.deleteBtn} onClick={() => handleDelete(q.id)}>🗑</button>
            </div>
          </div>
        ))}
      </div>

      {questions.length > 0 && (
        <div style={s.infoBox}>
          📋 <strong>{questions.length} question{questions.length !== 1 ? 's' : ''}</strong> in the interview bank.
          Students will answer all of them in order during their AI interview session.
        </div>
      )}
    </div>
  );
}

const s = {
  header: { marginBottom: '20px' },
  title: { fontSize: '22px', color: '#1e293b', margin: '0 0 6px 0' },
  subtitle: { color: '#64748b', fontSize: '14px', margin: 0 },
  msg: { padding: '10px 16px', borderRadius: '8px', marginBottom: '16px', fontSize: '14px', fontWeight: 'bold' },
  addForm: { display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '24px', backgroundColor: '#f8fafc', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0' },
  textarea: { width: '100%', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '14px', resize: 'vertical', boxSizing: 'border-box', fontFamily: 'inherit' },
  addBtn: { padding: '10px 20px', backgroundColor: '#27ae60', color: 'white', border: 'none', borderRadius: '8px', fontSize: '14px', fontWeight: 'bold', cursor: 'pointer', alignSelf: 'flex-start' },
  list: { display: 'flex', flexDirection: 'column', gap: '10px' },
  empty: { textAlign: 'center', color: '#94a3b8', padding: '40px', fontStyle: 'italic' },
  qCard: { display: 'flex', alignItems: 'flex-start', gap: '14px', backgroundColor: 'white', padding: '16px', borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: '0 1px 4px rgba(0,0,0,0.04)' },
  qNum: { minWidth: '32px', height: '32px', borderRadius: '50%', backgroundColor: '#0062ff', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 'bold', fontSize: '14px', flexShrink: 0 },
  qBody: { flex: 1 },
  qText: { margin: 0, color: '#334155', fontSize: '14px', lineHeight: '1.6' },
  btnRow: { display: 'flex', gap: '8px' },
  actions: { display: 'flex', gap: '6px', flexDirection: 'column', alignItems: 'center' },
  arrowBtn: { background: '#f1f5f9', border: 'none', borderRadius: '6px', padding: '4px 8px', cursor: 'pointer', fontSize: '11px', color: '#475569' },
  editBtn: { backgroundColor: '#3498db', color: 'white', border: 'none', padding: '5px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px' },
  deleteBtn: { backgroundColor: '#e74c3c', color: 'white', border: 'none', padding: '5px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px' },
  saveBtn: { padding: '6px 12px', backgroundColor: '#27ae60', color: 'white', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '13px' },
  cancelBtn: { padding: '6px 12px', backgroundColor: '#95a5a6', color: 'white', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '13px' },
  infoBox: { marginTop: '16px', backgroundColor: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '8px', padding: '12px 16px', fontSize: '13px', color: '#1d4ed8' }
};

export default InterviewQuestionsManager;
