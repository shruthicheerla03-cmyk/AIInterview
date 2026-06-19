import React, { useState, useEffect } from 'react';
import { db, auth } from '../firebase/config';
import { collection, query, where, getDocs, doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { useNavigate } from 'react-router-dom';
import { signOut } from 'firebase/auth';
import Dialog from '../components/Dialog';
import UserProfile from '../components/UserProfile';
import './StudentDashboard.css';
import InstructionsFlow from '../components/InstructionsFlow';

function StudentDashboard() {
  const navigate = useNavigate();
  const [showHome, setShowHome] = useState(true);
  const [agreed, setAgreed] = useState(false);
  const [showCodeInput, setShowCodeInput] = useState(false);
  const [examCode, setExamCode] = useState('');
  const [error, setError] = useState('');
  const [attempts, setAttempts] = useState(0);
  const [loading, setLoading] = useState(false);
  const [matchedExam, setMatchedExam] = useState(null);
  const [countdown, setCountdown] = useState(null);
  const [screenStream, setScreenStream] = useState(null);
  const [screenShareError, setScreenShareError] = useState('');
  const [dialogConfig, setDialogConfig] = useState({ 
    isOpen: false, 
    title: '', 
    message: '', 
    type: 'confirm', 
    onConfirm: () => {},
    onCancel: null
  });

  const showDialog = (title, message, onConfirm, type = 'confirm', hasCancel = true) => {
    setDialogConfig({
      isOpen: true,
      title,
      message,
      type,
      onConfirm: () => {
        onConfirm();
        setDialogConfig(prev => ({ ...prev, isOpen: false }));
      },
      onCancel: hasCancel ? () => setDialogConfig(prev => ({ ...prev, isOpen: false })) : null
    });
  };

  const MAX_ATTEMPTS = 3;

  // Cleanup screen stream on unmount
  useEffect(() => {
    return () => {
      if (screenStream) {
        screenStream.getTracks().forEach(track => track.stop());
      }
    };
  }, [screenStream]);

  // Countdown timer once exam is found
  useEffect(() => {
    if (!matchedExam) return;
    const tick = () => {
      const now = new Date();
      let start;
      
      if (matchedExam.startTime?.toDate) {
        start = matchedExam.startTime.toDate();
      } else if (matchedExam.startTime?.seconds) {
        start = new Date(matchedExam.startTime.seconds * 1000);
      } else {
        start = new Date(matchedExam.startTime);
      }
      
      if (isNaN(start.getTime())) {
        setCountdown(0);
        return;
      }
      
      const diff = Math.floor((start - now) / 1000);
      setCountdown(diff <= 0 ? 0 : diff);
    };
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [matchedExam]);

  const handleBeginTest = () => {
    if (!agreed) {
      setError('⚠️ Please check the box to confirm you have read the instructions.');
      return;
    }
    setError('');
    setShowCodeInput(true);
  };

  const handleSubmitCode = async () => {
    if (!examCode.trim()) { setError('Please enter an exam code.'); return; }
    if (attempts >= MAX_ATTEMPTS) { setError('❌ Too many incorrect attempts.'); return; }
    setLoading(true);
    setError('');
    try {
      const q = query(collection(db, 'exams'), where('examCode', '==', examCode.trim().toUpperCase()));
      const snapshot = await getDocs(q);
      if (snapshot.empty) {
        const newAttempts = attempts + 1;
        setAttempts(newAttempts);
        const remaining = MAX_ATTEMPTS - newAttempts;
        setError(remaining <= 0
          ? '❌ Too many incorrect attempts. Contact your admin.'
          : `❌ Invalid exam code. ${remaining} attempt(s) remaining.`);
      } else {
        const examDoc = snapshot.docs[0];
        const examData = examDoc.data();
        
        if (!examData.startTime) {
          setError('❌ Exam configuration error: Start time not set. Contact admin.');
          setLoading(false);
          return;
        }

        const userEmail = auth.currentUser?.email;
        const attemptDocId = `${userEmail}_${examData.examCode}`;
        const attemptRef = doc(db, 'examAttempts', attemptDocId);
        const attemptSnap = await getDoc(attemptRef);

        if (attemptSnap.exists() && attemptSnap.data().hasAttempted) {
          showDialog(
            '🚫 Attempt Not Allowed',
            'You have already attempted this exam.\n\nRe-attempt is not allowed. Please contact your administrator if you believe this is an error.',
            () => {},
            'warning',
            false
          );
          setLoading(false);
          return;
        }

        setMatchedExam({ id: examDoc.id, ...examData });
      }
    } catch (err) {
      setError('Something went wrong. Please try again.');
    }
    setLoading(false);
  };

  // ── HELPER: lock attempt & navigate ──
  const lockAndNavigate = async (stream) => {
    setScreenStream(stream);
    try { 
      await document.documentElement.requestFullscreen(); 
    } catch (e) {}
    
    sessionStorage.setItem('screenSharingActive', 'true');

    try {
      const userEmail = auth.currentUser?.email;
      const attemptDocId = `${userEmail}_${matchedExam.examCode}`;
      await setDoc(doc(db, 'examAttempts', attemptDocId), {
        userEmail,
        examCode: matchedExam.examCode,
        examId: matchedExam.id,
        examTitle: matchedExam.title || '',
        hasAttempted: true,
        timestamp: serverTimestamp(),
      });
    } catch (e) {
      console.error('Failed to record exam attempt:', e);
    }

    navigate(`/exam/${matchedExam.id}`, { 
      state: { screenStream: null }
    });
  };

  const handleStartNow = async () => {
    setScreenShareError('');
    
    try {
      // ✅ Request ENTIRE SCREEN only — no tabs, no windows
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          cursor: 'always',
          displaySurface: 'monitor', // 👈 hints browser to pre-select "Entire Screen"
        },
        audio: false,
      });

      const videoTrack = stream.getVideoTracks()[0];
      const settings = videoTrack.getSettings();
      
      // ✅ BLOCK if student picked a tab or window instead of entire screen
      if (settings.displaySurface && settings.displaySurface !== 'monitor') {
        // Stop the wrong stream immediately
        stream.getTracks().forEach(t => t.stop());

        setScreenShareError(
          '❌ You must share your ENTIRE SCREEN, not a tab or window. ' +
          'Click the button again → select the "Entire Screen" tab → click Share.'
        );
        return; // 🚫 Do NOT proceed
      }

      // ✅ Correct — entire screen selected
      videoTrack.onended = () => {
        showDialog(
          'Critical Proctoring Alert',
          'Screen sharing stopped! Your exam session is at risk.',
          () => handleLogout(),
          'warning',
          false
        );
      };

      await lockAndNavigate(stream);
      
    } catch (err) {
      console.error('Screen sharing error:', err);
      
      if (err.name === 'NotAllowedError') {
        setScreenShareError('❌ Screen sharing permission denied. Please click "Share" when prompted and select your entire screen.');
      } else if (err.name === 'NotSupportedError') {
        setScreenShareError('❌ Your browser does not support screen sharing. Please use Chrome or Edge (latest version).');
      } else if (err.name === 'AbortError') {
        setScreenShareError('⚠️ Screen sharing was cancelled. Click the button again and select "Entire Screen".');
      } else {
        setScreenShareError(`❌ Failed to start screen sharing: ${err.message || 'Unknown error'}. Please try again.`);
      }
    }
  };

  const formatCountdown = (secs) => {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    if (h > 0) return `${h}h ${String(m).padStart(2,'0')}m ${String(s).padStart(2,'0')}s`;
    if (m > 0) return `${String(m).padStart(2,'0')}m ${String(s).padStart(2,'0')}s`;
    return `${String(s).padStart(2,'0')}s`;
  };

  const handleLogout = async () => { 
    sessionStorage.removeItem('screenSharingActive');
    await signOut(auth); 
    navigate('/'); 
  };

  // Development mode: Skip screen sharing
  const handleSkipScreenSharing = async () => {
    showDialog(
      '⚠️ Testing Mode Override',
      'This is for TESTING ONLY.\n\nSkipping screen sharing violates exam integrity.\n\nContinue anyway?',
      async () => {
        try { 
          await document.documentElement.requestFullscreen(); 
        } catch (e) {}

        sessionStorage.setItem('screenSharingActive', 'testing');

        try {
          const userEmail = auth.currentUser?.email;
          const attemptDocId = `${userEmail}_${matchedExam.examCode}`;
          await setDoc(doc(db, 'examAttempts', attemptDocId), {
            userEmail,
            examCode: matchedExam.examCode,
            examId: matchedExam.id,
            examTitle: matchedExam.title || '',
            hasAttempted: true,
            timestamp: serverTimestamp(),
          });
        } catch (e) {
          console.error('Failed to record exam attempt:', e);
        }

        navigate(`/exam/${matchedExam.id}`, { state: { screenStream: null } });
      },
      'warning'
    );
  };

  // ── HOME LANDING ──
  if (showHome && !matchedExam) {
    return (
      <div className="student-dashboard-page">
        <div className="student-navbar">
          <span className="nav-title">🎓 Placement Exam System</span>
          <UserProfile />
        </div>
        <div className="home-container">
          <div className="home-hero">
            <div className="home-hero-badge">✦ Assessment Portal</div>
            <h1 className="home-hero-title">Welcome Back!</h1>
            <p className="home-hero-sub">Choose an activity below to get started</p>
          </div>
          <div className="activity-grid">
            {/* Placement Exam Card */}
            <div className="activity-card" onClick={() => setShowHome(false)}>
              <div className="activity-card-glow exam-glow" />
              <div className="activity-card-icon exam-icon">📝</div>
              <div className="activity-card-content">
                <h2 className="activity-card-title">Placement Exam</h2>
                <p className="activity-card-desc">
                  Take the proctored placement test with screen sharing, code challenges, and real-time monitoring.
                </p>
                <ul className="activity-feature-list">
                  <li>🖥️ Full screen proctoring</li>
                  <li>💻 Live code editor</li>
                  <li>⏱️ Timed assessment</li>
                </ul>
              </div>
              <button className="activity-card-btn exam-btn">
                Start Exam &nbsp;→
              </button>
            </div>

            {/* AI Interview Card */}
            <div className="activity-card" onClick={() => navigate('/ai-interview')}>
              <div className="activity-card-glow interview-glow" />
              <div className="activity-card-icon interview-icon">🤖</div>
              <div className="activity-card-content">
                <h2 className="activity-card-title">AI Mock Interview</h2>
                <p className="activity-card-desc">
                  Practice with our Gemini-powered AI interviewer. Get real-time feedback and follow-up questions.
                </p>
                <ul className="activity-feature-list">
                  <li>🧠 Powered by Gemini AI</li>
                  <li>🎤 Voice & text answers</li>
                  <li>📷 Emotion analysis</li>
                </ul>
              </div>
              <button className="activity-card-btn interview-btn">
                Start Interview &nbsp;→
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ── COUNTDOWN / READY SCREEN ──
  if (matchedExam) {
    const examReady = countdown !== null && countdown <= 0;
    return (
      <div className="student-dashboard-page">
        <div className="student-navbar">
          <span className="nav-title">🎓 Placement Exam System</span>
          <UserProfile />
        </div>
        <div className="student-container">
          <div className="code-entry-card">
            <div className="exam-ready-icon">{examReady ? '✅' : '⏳'}</div>
            <h2 className="student-heading" style={{ color: examReady ? '#27ae60' : '#2c3e50' }}>
              {examReady ? 'Exam is Ready!' : 'Exam Starts In...'}
            </h2>
            <div className="exam-info-box">
              <p style={{ fontWeight: 'bold', color: '#2c3e50', fontSize: '18px', margin: '0 0 5px 0' }}>📋 {matchedExam.title}</p>
              <p style={{ color: '#666', margin: 0, fontSize: '14px' }}>🔑 Code: <strong>{matchedExam.examCode}</strong></p>
            </div>
            {!examReady ? (
              <div className="countdown-box">
                <p className="countdown-num">{countdown !== null ? formatCountdown(countdown) : '...'}</p>
                <p style={{ color: '#64748b', fontSize: '14px', margin: 0, fontWeight: '500' }}>Please wait. Do not close this window.</p>
              </div>
            ) : (
              <>
                <div style={{ backgroundColor: '#f0fdf4', border: '1px solid #86efac', borderRadius: '10px', padding: '10px', marginBottom: '8px', textAlign: 'center' }}>
                  <p style={{ margin: 0, color: '#27ae60', fontWeight: 'bold', fontSize: '14px' }}>
                    🚀 The exam is now open! Click below to begin.
                  </p>
                </div>

                {/* ✅ Clear instruction box */}
                <div style={{ backgroundColor: '#fff7ed', border: '1px solid #fed7aa', borderRadius: '10px', padding: '12px', marginBottom: '12px' }}>
                  <p style={{ margin: '0 0 6px 0', fontSize: '13px', color: '#9a3412', fontWeight: '700' }}>
                    📺 Screen Sharing Instructions:
                  </p>
                  <ol style={{ margin: 0, paddingLeft: '18px', fontSize: '12px', color: '#7c2d12', lineHeight: '1.7' }}>
                    <li>Click <strong>"Share Entire Screen & Start Exam"</strong></li>
                    <li>In the popup, click the <strong>"Entire Screen"</strong> tab</li>
                    <li>Select your screen preview and click <strong>"Share"</strong></li>
                    <li>Do <strong>NOT</strong> select "Chrome Tab" or "Window"</li>
                  </ol>
                </div>

                {screenShareError && (
                  <div style={{
                    backgroundColor: '#fef2f2',
                    border: '1px solid #fecaca',
                    borderRadius: '10px',
                    padding: '12px',
                    marginBottom: '12px',
                    fontSize: '13px',
                    color: '#dc2626',
                    fontWeight: '600',
                    lineHeight: '1.5',
                  }}>
                    {screenShareError}
                  </div>
                )}

                <button className="action-btn success" onClick={handleStartNow}>
                  🖥️ Share Entire Screen &amp; Start Exam
                </button>

                <div style={{ textAlign: 'center', marginTop: '15px' }}>
                  <button 
                    style={{
                      padding: '8px 16px',
                      backgroundColor: 'transparent',
                      color: '#94a3b8',
                      border: '1px dashed #cbd5e1',
                      borderRadius: '8px',
                      fontSize: '12px',
                      cursor: 'pointer',
                    }}
                    onClick={handleSkipScreenSharing}
                  >
                    ⚠️ Skip Screen Sharing (Testing Only)
                  </button>
                  <p style={{ fontSize: '11px', color: '#94a3b8', margin: '6px 0 0 0' }}>
                    For development/testing use only.
                  </p>
                </div>
              </>
            )}
          </div>
        </div>

        <Dialog
          isOpen={dialogConfig.isOpen}
          title={dialogConfig.title}
          message={dialogConfig.message}
          type={dialogConfig.type}
          onConfirm={dialogConfig.onConfirm}
          onCancel={dialogConfig.onCancel}
        />
      </div>
    );
  }

  return (
    <div className="student-dashboard-page">
      <div className="student-navbar">
        <span className="nav-title">🎓 Placement Exam System</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <button
            onClick={() => setShowHome(true)}
            style={{
              background: 'transparent',
              border: '1px solid rgba(255,255,255,0.25)',
              color: 'rgba(255,255,255,0.75)',
              padding: '7px 16px',
              borderRadius: '8px',
              fontSize: '13px',
              cursor: 'pointer',
              fontWeight: '500',
            }}
          >
            ← Home
          </button>
          <UserProfile />
        </div>
      </div>
      <div className="student-container">
        {!showCodeInput ? (
          <InstructionsFlow onComplete={() => { setAgreed(true); setError(''); setShowCodeInput(true); }} />
        ) : (
          <div className="code-entry-card">
            <div style={{ textAlign: 'center', fontSize: '64px', marginBottom: '20px' }}>🔐</div>
            <h2 className="student-heading" style={{ marginBottom: '10px' }}>Enter Exam Code</h2>
            <p style={{ textAlign: 'center', color: '#64748b', marginBottom: '30px', fontSize: '15px', fontWeight: '500' }}>
              Enter the exam code provided by your administrator.
            </p>
            <div className="code-input-wrapper">
              <input type="text" placeholder="e.g. PLACE2024" value={examCode}
                onChange={e => { setExamCode(e.target.value.toUpperCase()); setError(''); }}
                className="code-input"
                onKeyDown={e => e.key === 'Enter' && handleSubmitCode()}
                disabled={attempts >= MAX_ATTEMPTS} maxLength={20} />
            </div>
            {error && <div className="error-message"><span>❌</span> {error}</div>}
            <div className="attempt-row">
              {[1,2,3].map(i => (
                <div key={i} className="attempt-dot" style={{ backgroundColor: attempts >= i ? '#e74c3c' : '#e2e8f0' }}></div>
              ))}
              <span className="attempt-text">
                {attempts > 0 ? `${attempts} of ${MAX_ATTEMPTS} attempts used` : `${MAX_ATTEMPTS} attempts allowed`}
              </span>
            </div>
            <button 
              className="action-btn success"
              disabled={loading || attempts >= MAX_ATTEMPTS}
              onClick={handleSubmitCode}
            >
              {loading ? '⏳ Verifying...' : 'Verify Code ✅'}
            </button>
            <button className="back-btn" onClick={() => { setShowCodeInput(false); setError(''); setExamCode(''); }}>
              ← Back to Instructions
            </button>
          </div>
        )}
      </div>

      <Dialog
        isOpen={dialogConfig.isOpen}
        title={dialogConfig.title}
        message={dialogConfig.message}
        type={dialogConfig.type}
        onConfirm={dialogConfig.onConfirm}
        onCancel={dialogConfig.onCancel}
      />
    </div>
  );
}

export default StudentDashboard;