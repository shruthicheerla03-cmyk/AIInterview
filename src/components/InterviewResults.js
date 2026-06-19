// src/components/InterviewResults.js
import React, { useState, useEffect } from 'react';
import { collection, onSnapshot, orderBy, query } from 'firebase/firestore';

// ─── HELPERS ──────────────────────────────────────────────────────────────────

function scoreColor(score) {
  if (score === null || score === undefined) return '#64748b'; // gray — unknown
  if (score >= 8) return '#22c55e';
  if (score >= 6) return '#84cc16';
  if (score >= 4) return '#f59e0b';
  if (score >= 2) return '#f97316';
  return '#ef4444';
}

function scoreLabel(score) {
  if (score === null || score === undefined) return 'Needs Review';
  if (score >= 8) return 'Excellent';
  if (score >= 6) return 'Good';
  if (score >= 4) return 'Average';
  if (score >= 2) return 'Weak';
  return 'Poor';
}

function recommendationColor(rec) {
  if (!rec) return '#64748b';
  if (rec.includes('Strong Hire')) return '#16a34a';
  if (rec.includes('Hire')) return '#22c55e';
  if (rec.includes('Lean Hire')) return '#84cc16';
  if (rec.includes('Lean Reject')) return '#f59e0b';
  if (rec.includes('Reject')) return '#ef4444';
  if (rec.includes('Manual Review')) return '#a855f7';
  return '#64748b';
}

function formatScore(score) {
  if (score === null || score === undefined) return '—';
  return `${score}/10`;
}

function formatDate(ts) {
  if (!ts) return '—';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleString();
}

// Summarize emotion snapshots into a sorted list for display
function topEmotions(emotionMap, topN = 4) {
  if (!emotionMap) return [];
  return Object.entries(emotionMap)
    .sort(([, a], [, b]) => b - a)
    .slice(0, topN)
    .map(([emotion, value]) => ({ emotion, value }));
}

// ─── COMPONENT ────────────────────────────────────────────────────────────────

export default function InterviewResults({ db }) {
  const [submissions, setSubmissions] = useState([]);
  const [expanded, setExpanded] = useState(null); // id of expanded card
  const [search, setSearch] = useState('');
  const [filterReview, setFilterReview] = useState(false);

  useEffect(() => {
    const q = query(collection(db, 'interviewResults'), orderBy('submittedAt', 'desc'));
    const unsub = onSnapshot(q, (snap) => {
      setSubmissions(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    });
    return unsub;
  }, [db]);

  const filtered = submissions.filter((s) => {
    const matchSearch =
      !search ||
      s.candidateName?.toLowerCase().includes(search.toLowerCase()) ||
      s.candidateEmail?.toLowerCase().includes(search.toLowerCase());
    const matchReview = !filterReview || s._needsManualReview;
    return matchSearch && matchReview;
  });

  return (
    <div style={styles.page}>
      <h2 style={styles.heading}>Interview Results</h2>

      {/* Filters */}
      <div style={styles.filterRow}>
        <input
          style={styles.searchInput}
          placeholder="Search by name or email…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <label style={styles.checkLabel}>
          <input
            type="checkbox"
            checked={filterReview}
            onChange={(e) => setFilterReview(e.target.checked)}
            style={{ marginRight: 6 }}
          />
          Show only "Needs Manual Review"
        </label>
      </div>

      {filtered.length === 0 && (
        <p style={styles.empty}>No results found.</p>
      )}

      {filtered.map((sub) => (
        <div key={sub.id} style={styles.card}>
          {/* Card header */}
          <div
            style={styles.cardHeader}
            onClick={() => setExpanded(expanded === sub.id ? null : sub.id)}
          >
            <div>
              <span style={styles.candidateName}>{sub.candidateName}</span>
              <span style={styles.candidateEmail}>{sub.candidateEmail}</span>
            </div>

            <div style={styles.metaRight}>
              {/* Manual review badge */}
              {sub._needsManualReview && (
                <span style={styles.reviewBadge}>⚠ Manual Review</span>
              )}

              {/* Overall score pill */}
              <div
                style={{
                  ...styles.scorePill,
                  background: scoreColor(sub.overallScore),
                }}
              >
                {formatScore(sub.overallScore)}
                <span style={styles.scoreLabel}>{scoreLabel(sub.overallScore)}</span>
              </div>

              {/* Hire recommendation */}
              <div
                style={{
                  ...styles.recPill,
                  borderColor: recommendationColor(sub.hireRecommendation),
                  color: recommendationColor(sub.hireRecommendation),
                }}
              >
                {sub.hireRecommendation || 'Pending'}
              </div>

              <span style={styles.date}>{formatDate(sub.submittedAt)}</span>
              <span style={styles.chevron}>{expanded === sub.id ? '▲' : '▼'}</span>
            </div>
          </div>

          {/* Expanded detail */}
          {expanded === sub.id && (
            <div style={styles.cardBody}>
              {sub._needsManualReview && (
                <div style={styles.reviewBanner}>
                  ⚠ One or more questions could not be scored automatically (API failure during
                  the session). Scores marked "—" require manual review.
                  {sub._unreviewedQuestions > 0 && (
                    <> ({sub._unreviewedQuestions} unscored question{sub._unreviewedQuestions > 1 ? 's' : ''})</>
                  )}
                </div>
              )}

              {(sub.answers || []).map((ans, i) => (
                <div key={i} style={styles.answerBlock}>
                  <div style={styles.answerHeader}>
                    <span style={styles.qNumber}>Q{i + 1}</span>
                    <span style={styles.qText}>{ans.question}</span>
                    <div
                      style={{
                        ...styles.qScore,
                        background: scoreColor(ans.score),
                      }}
                    >
                      {formatScore(ans.score)}
                      {ans._needsManualReview && (
                        <span style={styles.miniReview}> ⚠</span>
                      )}
                    </div>
                  </div>

                  {/* Candidate's text answer */}
                  <div style={styles.answerText}>
                    <strong>Answer:</strong>
                    <p style={styles.answerPara}>{ans.answer || <em style={{ color: '#64748b' }}>No answer recorded</em>}</p>
                  </div>

                  {/* AI feedback (internal) */}
                  {ans.feedback && (
                    <div style={styles.feedbackText}>
                      <strong>Evaluator note:</strong>
                      <p style={styles.answerPara}>{ans.feedback}</p>
                    </div>
                  )}

                  {/* Emotion detection */}
                  {ans.emotions && (
                    <div style={styles.emotionSection}>
                      <strong style={styles.emotionTitle}>Emotion Detection</strong>
                      <div style={styles.emotionBars}>
                        {topEmotions(ans.emotions).map(({ emotion, value }) => (
                          <div key={emotion} style={styles.emotionRow}>
                            <span style={styles.emotionName}>
                              {emotion.charAt(0).toUpperCase() + emotion.slice(1)}
                            </span>
                            <div style={styles.barOuter}>
                              <div
                                style={{
                                  ...styles.barInner,
                                  width: `${Math.round(value * 100)}%`,
                                  background: emotionBarColor(emotion),
                                }}
                              />
                            </div>
                            <span style={styles.emotionPct}>
                              {Math.round(value * 100)}%
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {/* Overall emotion summary */}
              {overallEmotionSummary(sub.answers) && (
                <div style={styles.overallEmotion}>
                  <strong>Dominant emotion across interview: </strong>
                  <span style={{ color: '#a78bfa' }}>{overallEmotionSummary(sub.answers)}</span>
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ─── EMOTION HELPERS ──────────────────────────────────────────────────────────

function emotionBarColor(emotion) {
  const map = {
    happy: '#22c55e',
    neutral: '#60a5fa',
    surprised: '#f59e0b',
    sad: '#818cf8',
    fearful: '#f97316',
    disgusted: '#a3e635',
    angry: '#ef4444',
  };
  return map[emotion] || '#94a3b8';
}

function overallEmotionSummary(answers) {
  if (!answers) return null;
  const totals = {};
  answers.forEach((ans) => {
    if (!ans.emotions) return;
    Object.entries(ans.emotions).forEach(([k, v]) => {
      totals[k] = (totals[k] || 0) + v;
    });
  });
  if (Object.keys(totals).length === 0) return null;
  const top = Object.entries(totals).sort(([, a], [, b]) => b - a)[0];
  return top ? top[0].charAt(0).toUpperCase() + top[0].slice(1) : null;
}

// ─── STYLES ───────────────────────────────────────────────────────────────────
const styles = {
  page: {
    padding: '24px 32px',
    fontFamily: "'Segoe UI', sans-serif",
    background: '#0f172a',
    minHeight: '100vh',
    color: '#e2e8f0',
  },
  heading: {
    fontSize: 24,
    fontWeight: 700,
    marginBottom: 20,
    color: '#f1f5f9',
  },
  filterRow: {
    display: 'flex',
    gap: 16,
    alignItems: 'center',
    marginBottom: 24,
    flexWrap: 'wrap',
  },
  searchInput: {
    padding: '10px 14px',
    borderRadius: 8,
    border: '1px solid #334155',
    background: '#1e293b',
    color: '#f1f5f9',
    fontSize: 14,
    flex: 1,
    minWidth: 200,
    outline: 'none',
  },
  checkLabel: {
    fontSize: 14,
    color: '#94a3b8',
    display: 'flex',
    alignItems: 'center',
    cursor: 'pointer',
  },
  empty: { color: '#64748b', fontSize: 14 },
  card: {
    background: '#1e293b',
    borderRadius: 12,
    marginBottom: 16,
    overflow: 'hidden',
    border: '1px solid #334155',
  },
  cardHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '16px 24px',
    cursor: 'pointer',
    flexWrap: 'wrap',
    gap: 12,
  },
  candidateName: {
    fontSize: 17,
    fontWeight: 700,
    color: '#f1f5f9',
    marginRight: 10,
  },
  candidateEmail: {
    fontSize: 14,
    color: '#64748b',
  },
  metaRight: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
  },
  reviewBadge: {
    background: '#4c1d95',
    color: '#c4b5fd',
    padding: '4px 10px',
    borderRadius: 6,
    fontSize: 12,
    fontWeight: 700,
  },
  scorePill: {
    padding: '6px 14px',
    borderRadius: 20,
    color: '#fff',
    fontWeight: 700,
    fontSize: 15,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
  },
  scoreLabel: {
    fontSize: 12,
    fontWeight: 400,
    opacity: 0.85,
  },
  recPill: {
    padding: '5px 12px',
    borderRadius: 20,
    border: '1.5px solid',
    fontSize: 13,
    fontWeight: 600,
  },
  date: {
    fontSize: 12,
    color: '#64748b',
  },
  chevron: {
    fontSize: 12,
    color: '#94a3b8',
  },
  cardBody: {
    padding: '0 24px 24px',
    borderTop: '1px solid #334155',
  },
  reviewBanner: {
    background: '#2d1b69',
    border: '1px solid #7c3aed',
    borderRadius: 8,
    padding: '10px 16px',
    margin: '16px 0',
    fontSize: 13,
    color: '#c4b5fd',
    lineHeight: 1.5,
  },
  answerBlock: {
    marginTop: 20,
    padding: 16,
    background: '#0f172a',
    borderRadius: 10,
    border: '1px solid #1e293b',
  },
  answerHeader: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 12,
    marginBottom: 10,
  },
  qNumber: {
    background: '#1e3a5f',
    color: '#60a5fa',
    padding: '2px 8px',
    borderRadius: 4,
    fontSize: 12,
    fontWeight: 700,
    flexShrink: 0,
    marginTop: 2,
  },
  qText: {
    flex: 1,
    fontSize: 15,
    fontWeight: 600,
    color: '#f1f5f9',
    lineHeight: 1.4,
  },
  qScore: {
    padding: '4px 12px',
    borderRadius: 12,
    color: '#fff',
    fontSize: 14,
    fontWeight: 700,
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
  },
  miniReview: {
    fontSize: 11,
  },
  answerText: {
    fontSize: 14,
    color: '#94a3b8',
    marginBottom: 8,
  },
  feedbackText: {
    fontSize: 13,
    color: '#94a3b8',
    marginBottom: 8,
    borderLeft: '3px solid #334155',
    paddingLeft: 10,
  },
  answerPara: {
    color: '#cbd5e1',
    lineHeight: 1.6,
    marginTop: 4,
  },
  emotionSection: {
    marginTop: 12,
  },
  emotionTitle: {
    fontSize: 13,
    color: '#94a3b8',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    display: 'block',
    marginBottom: 8,
  },
  emotionBars: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  emotionRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
  },
  emotionName: {
    width: 80,
    fontSize: 13,
    color: '#94a3b8',
  },
  barOuter: {
    flex: 1,
    height: 8,
    background: '#1e293b',
    borderRadius: 4,
    overflow: 'hidden',
  },
  barInner: {
    height: '100%',
    borderRadius: 4,
    transition: 'width 0.4s ease',
  },
  emotionPct: {
    width: 36,
    fontSize: 12,
    color: '#64748b',
    textAlign: 'right',
  },
  overallEmotion: {
    marginTop: 20,
    padding: '12px 16px',
    background: '#1e1b4b',
    borderRadius: 8,
    fontSize: 14,
    color: '#c4b5fd',
  },
};