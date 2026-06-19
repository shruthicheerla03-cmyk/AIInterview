// src/pages/AIInterview.js
// Candidate-facing AI interview with:
//  - Registration (name + email) → Instructions → Interview
//  - Fullscreen lockdown on interview start
//  - TTS (AI speaks questions) + Replay Question button
//  - STT (Web Speech API) with real-time transcript, editable textarea
//  - Re-record button (clears answer and restarts recording)
//  - Camera-based emotion detection via face-api.js (saved to Firestore per question)
//  - Honest camera-permission disclosure (admin emotion data is disclosed)
//  - Score intentionally hidden from candidate
//  - Multi-level follow-ups (up to 3 turns per question)

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { collection, addDoc, doc, updateDoc, serverTimestamp, getDocs } from 'firebase/firestore';
import * as faceapi from 'face-api.js';
import { evaluateAnswer, evaluateFollowUp, computeOverallScore } from '../utils/geminiInterview';
import './AIInterview.css';

// ─── CONSTANTS ─────────────────────────────────────────────────────────────────
const MAX_FOLLOW_UPS = 2; // 1 initial + 2 follow-ups = 3 turns per question
const EMOTION_SAMPLE_INTERVAL_MS = 3000;
const FACE_API_MODEL_PATH = '/models'; // place face-api models in /public/models/
const GEMINI_KEY_VALID = (() => {
  const k = process.env.REACT_APP_GEMINI_API_KEY || '';
  return k.length > 10;
})();

// ─── STAGE ENUM ───────────────────────────────────────────────────────────────
const STAGE = {
  REGISTER: 'register',
  INSTRUCTIONS: 'instructions',
  CAMERA_CONSENT: 'camera_consent',
  INTERVIEW: 'interview',
  DONE: 'done',
};

// ─── HELPERS ──────────────────────────────────────────────────────────────────
function speak(text, onEnd) {
  window.speechSynthesis.cancel();
  const utt = new SpeechSynthesisUtterance(text);
  utt.rate = 0.95;
  utt.pitch = 1;
  utt.lang = 'en-US';
  if (onEnd) utt.onend = onEnd;
  window.speechSynthesis.speak(utt);
}

function stopSpeaking() {
  window.speechSynthesis.cancel();
}

// ─── COMPONENT ────────────────────────────────────────────────────────────────
export default function AIInterview({ db }) {
  // Stage
  const [stage, setStage] = useState(STAGE.REGISTER);

  // Registration
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [regError, setRegError] = useState('');

  // Questions
  const [questions, setQuestions] = useState([]);
  const [qIndex, setQIndex] = useState(0);
  const [followUpLevel, setFollowUpLevel] = useState(1); // 1 = initial, 2/3 = follow-ups

  // Current turn
  const [currentPrompt, setCurrentPrompt] = useState(''); // what AI is currently showing/asking
  const [isTransitioning, setIsTransitioning] = useState(false); // true while speaking the "moving on" bridge phrase
  const [answer, setAnswer] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [submitError, setSubmitError] = useState('');

  // Conversation history per question (for multi-turn context)
  const [turnHistory, setTurnHistory] = useState([]); // [{role:'ai'|'user', text}]

  // Per-question results accumulator
  const allResultsRef = useRef([]);
  const currentQScoresRef = useRef([]); // scores across turns for current question

  // Emotion detection
  const videoRef = useRef(null);         // hidden video — fed to face-api
  const previewVideoRef = useRef(null);  // visible camera preview (separate ref!)
  const emotionIntervalRef = useRef(null);
  const currentQEmotionsRef = useRef([]); // emotion snapshots for current question
  const [cameraReady, setCameraReady] = useState(false);
  const [faceApiReady, setFaceApiReady] = useState(false);

  // Firestore doc ref so we can update the same doc progressively
  const resultDocIdRef = useRef(null);

  // Speech recognition
  const recognitionRef = useRef(null);

  // Fullscreen
  const containerRef = useRef(null);

  // ── Load face-api models ──────────────────────────────────────────────────
  useEffect(() => {
    async function loadModels() {
      try {
        await Promise.all([
          faceapi.nets.tinyFaceDetector.loadFromUri(FACE_API_MODEL_PATH),
          faceapi.nets.faceExpressionNet.loadFromUri(FACE_API_MODEL_PATH),
        ]);
        setFaceApiReady(true);
      } catch (e) {
        console.warn('[face-api] Could not load models:', e);
        // Non-fatal — interview continues without emotion detection
      }
    }
    loadModels();
  }, []);

  // ── Load questions from Firestore ─────────────────────────────────────────
  useEffect(() => {
    async function fetchQuestions() {
      try {
        const snap = await getDocs(collection(db, 'interviewQuestions'));
        const qs = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        setQuestions(qs);
      } catch (e) {
        console.error('[AIInterview] Failed to load questions:', e);
      }
    }
    fetchQuestions();
  }, [db]);

  // ── Fullscreen helpers ────────────────────────────────────────────────────
  const enterFullscreen = useCallback(() => {
    const el = containerRef.current || document.documentElement;
    if (el.requestFullscreen) el.requestFullscreen();
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
    else if (el.mozRequestFullScreen) el.mozRequestFullScreen();
  }, []);

  // Listen for fullscreen exit attempt — re-enter if still in interview
  useEffect(() => {
    function onFsChange() {
      const isFs = !!(
        document.fullscreenElement ||
        document.webkitFullscreenElement ||
        document.mozFullScreenElement
      );
      if (!isFs && stage === STAGE.INTERVIEW) {
        setTimeout(enterFullscreen, 300);
      }
    }
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, [stage, enterFullscreen]);

  // ── Camera / emotion detection ────────────────────────────────────────────
  const startCamera = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      // Assign stream to the hidden video that face-api reads from
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      // Also mirror stream to the visible preview element
      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = stream;
        await previewVideoRef.current.play();
      }
      setCameraReady(true);
    } catch (e) {
      console.warn('[AIInterview] Camera access denied:', e);
      // Non-fatal — interview continues without emotion data
    }
  }, []);

  const stopCamera = useCallback(() => {
    // Stop tracks on the hidden video stream
    const stream = videoRef.current?.srcObject;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (emotionIntervalRef.current) clearInterval(emotionIntervalRef.current);
  }, []);

  // Start emotion sampling — called via useEffect once both flags are true
  const startEmotionSampling = useCallback(() => {
    if (emotionIntervalRef.current) return; // already running
    emotionIntervalRef.current = setInterval(async () => {
      if (!videoRef.current) return;
      try {
        const det = await faceapi
          .detectSingleFace(videoRef.current, new faceapi.TinyFaceDetectorOptions())
          .withFaceExpressions();
        if (det?.expressions) {
          currentQEmotionsRef.current.push({
            timestamp: Date.now(),
            emotions: det.expressions,
          });
        }
      } catch {
        // Swallow — frame detection can fail transiently
      }
    }, EMOTION_SAMPLE_INTERVAL_MS);
  }, []);

  const stopEmotionSampling = useCallback(() => {
    if (emotionIntervalRef.current) {
      clearInterval(emotionIntervalRef.current);
      emotionIntervalRef.current = null;
    }
  }, []);

  // ── Auto-start emotion sampling when camera + face-api both become ready ──
  useEffect(() => {
    if (cameraReady && faceApiReady && stage === STAGE.INTERVIEW) {
      startEmotionSampling();
    }
  }, [cameraReady, faceApiReady, stage, startEmotionSampling]);

  // ── Speech recognition ────────────────────────────────────────────────────
  const startRecording = useCallback(() => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      alert('Your browser does not support speech recognition. Please type your answer.');
      return;
    }

    const rec = new SpeechRecognition();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';

    let finalTranscript = '';

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const t = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalTranscript += t + ' ';
        } else {
          interim = t;
        }
      }
      setAnswer(finalTranscript + interim);
    };

    rec.onerror = (e) => {
      console.error('[STT] Error:', e.error);
      setIsRecording(false);
    };

    rec.onend = () => setIsRecording(false);

    rec.start();
    recognitionRef.current = rec;
    setIsRecording(true);
  }, []);

  const stopRecording = useCallback(() => {
    recognitionRef.current?.stop();
    setIsRecording(false);
  }, []);

  const reRecord = useCallback(() => {
    stopRecording();
    setAnswer('');
    setTimeout(startRecording, 200);
  }, [stopRecording, startRecording]);

  // ── Cleanup on unmount ────────────────────────────────────────────────────
  useEffect(() => {
    return () => {
      stopCamera();
      stopSpeaking();
      recognitionRef.current?.stop();
    };
  }, [stopCamera]);

  // ─── STAGE TRANSITIONS ────────────────────────────────────────────────────

  function handleRegisterSubmit(e) {
    e.preventDefault();
    if (!name.trim() || !email.trim()) {
      setRegError('Please enter your name and email address.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setRegError('Please enter a valid email address.');
      return;
    }
    setRegError('');
    setStage(STAGE.INSTRUCTIONS);
  }

  function handleProceedToCamera() {
    setStage(STAGE.CAMERA_CONSENT);
  }

  async function handleCameraConsent(allow) {
    if (allow) await startCamera();
    startInterview();
  }

  function startInterview() {
    if (questions.length === 0) {
      alert('No interview questions are configured. Please contact the admin.');
      return;
    }
    setQIndex(0);
    setFollowUpLevel(1);
    setTurnHistory([]);
    allResultsRef.current = [];
    resultDocIdRef.current = null;
    currentQScoresRef.current = [];
    currentQEmotionsRef.current = [];
    setStage(STAGE.INTERVIEW);
    enterFullscreen();

    const firstQ = questions[0];
    const promptText = firstQ.text;
    setCurrentPrompt(promptText);
    setTurnHistory([{ role: 'ai', text: promptText }]);

    // Speak the first question after a short delay (fullscreen transition)
    // Emotion sampling will auto-start via useEffect when cameraReady+faceApiReady are true
    setTimeout(() => speak(promptText), 600);
  }

  // ── Replay question audio ─────────────────────────────────────────────────
  function handleReplay() {
    speak(currentPrompt);
  }

  // ── Submit answer ─────────────────────────────────────────────────────────
  async function handleSubmitAnswer() {
    if (!answer.trim()) {
      setSubmitError('Please provide an answer before submitting.');
      return;
    }
    setSubmitError('');
    stopRecording();
    stopSpeaking();
    setIsEvaluating(true);

    const currentQ = questions[qIndex];
    const answerText = answer.trim();

    // Append candidate's answer to turn history
    const updatedHistory = [...turnHistory, { role: 'user', text: answerText }];
    setTurnHistory(updatedHistory);

    let evalResult;
    if (followUpLevel === 1) {
      evalResult = await evaluateAnswer(currentQ.text, answerText);
    } else {
      evalResult = await evaluateFollowUp(
        currentQ.text,
        updatedHistory,
        answerText,
        followUpLevel
      );
    }

    // Accumulate score for this question
    currentQScoresRef.current.push(evalResult.score);

    const canFollowUp = followUpLevel < MAX_FOLLOW_UPS + 1 && evalResult.isRelevant;
    const isLastQuestion = qIndex >= questions.length - 1;

    if (canFollowUp && evalResult.hasFollowUp && evalResult.response && followUpLevel <= MAX_FOLLOW_UPS) {
      // AI has a follow-up question
      const aiFollowUp = evalResult.response;
      const newHistory = [...updatedHistory, { role: 'ai', text: aiFollowUp }];
      setTurnHistory(newHistory);
      setCurrentPrompt(aiFollowUp);
      setFollowUpLevel((lv) => lv + 1);
      setAnswer('');
      setIsEvaluating(false);
      speak(aiFollowUp);
    } else {
      // Done with this question — save result and advance
      const questionScores = currentQScoresRef.current;
      const avgScore =
        questionScores.filter((s) => s !== null).length > 0
          ? questionScores.filter((s) => s !== null).reduce((a, b) => a + b, 0) /
            questionScores.filter((s) => s !== null).length
          : null;

      const emotionSummary = summarizeEmotions(currentQEmotionsRef.current);

      allResultsRef.current.push({
        questionId: currentQ.id,
        question: currentQ.text,
        fullConversation: [...updatedHistory, { role: 'ai', text: evalResult.response }],
        answer: answerText,
        score: avgScore !== null ? Math.round(avgScore * 10) / 10 : null,
        feedback: evalResult.feedback,
        hireRecommendation: evalResult.hireRecommendation,
        emotions: emotionSummary,
        _needsManualReview: evalResult._needsManualReview,
      });

      // Reset emotion/score buffers for next question
      currentQScoresRef.current = [];
      currentQEmotionsRef.current = [];

      // ── Progressive save after every question ──────────────────────────────
      // Fire-and-forget so it doesn't block the UI
      saveResults().catch((e) => console.error('[AIInterview] Progressive save failed:', e));

      if (!isLastQuestion) {
        const nextIndex = qIndex + 1;
        const nextQ = questions[nextIndex];

        // Build the bridge phrase — speak it WITHOUT showing it as a slide
        const transition = evalResult.isRelevant
          ? evalResult.response || 'Good. Moving to the next question.'
          : 'Moving to the next question.';

        // Show a transitioning state so the question card is hidden/neutral
        setIsEvaluating(false);
        setIsTransitioning(true);
        setAnswer('');

        // Speak bridge phrase, then reveal + speak the next question
        speak(transition, () => {
          setIsTransitioning(false);
          setQIndex(nextIndex);
          setFollowUpLevel(1);
          const nextHistory = [{ role: 'ai', text: nextQ.text }];
          setTurnHistory(nextHistory);
          setCurrentPrompt(nextQ.text);
          setTimeout(() => speak(nextQ.text), 300);
        });
      } else {
        // All questions done — final save
        setIsEvaluating(false);
        stopEmotionSampling();
        stopCamera();
        await saveResults();
        exitFullscreen();
        setStage(STAGE.DONE);
      }
    }
  }

  // ── Save / update results in Firestore progressively ─────────────────────
  // Creates the doc on first call, then updates it on every subsequent call.
  // This ensures partial results are preserved even if the interview is abandoned.
  async function saveResults() {
    try {
      const allScores = allResultsRef.current.map((r) => r.score);
      const overall = computeOverallScore(allScores);

      const payload = {
        candidateName: name.trim(),
        candidateEmail: email.trim(),
        updatedAt: serverTimestamp(),
        overallScore: overall.overallScore,
        hireRecommendation: overall.hireRecommendation ?? 'Needs Manual Review',
        _needsManualReview: overall._needsManualReview ?? false,
        _unreviewedQuestions: overall._unreviewedQuestions ?? 0,
        totalQuestions: questions.length,
        answeredQuestions: allResultsRef.current.length,
        isComplete: allResultsRef.current.length >= questions.length,
        answers: allResultsRef.current.map((r) => ({
          questionId: r.questionId,
          question: r.question,
          answer: r.answer,
          score: r.score ?? null,
          feedback: r.feedback ?? '',
          emotions: r.emotions ?? null,
          hireRecommendation: r.hireRecommendation ?? '',
          _needsManualReview: r._needsManualReview ?? false,
        })),
      };

      if (!resultDocIdRef.current) {
        // First save — create the document and remember its ID
        const docRef = await addDoc(collection(db, 'interviewResults'), {
          ...payload,
          submittedAt: serverTimestamp(),
        });
        resultDocIdRef.current = docRef.id;
      } else {
        // Subsequent saves — update the existing document in-place
        const docRef = doc(db, 'interviewResults', resultDocIdRef.current);
        await updateDoc(docRef, payload);
      }
    } catch (e) {
      console.error('[AIInterview] Failed to save results:', e);
    }
  }

  // ── Emotion summarizer ────────────────────────────────────────────────────
  function summarizeEmotions(snapshots) {
    if (!snapshots || snapshots.length === 0) return null;
    const totals = {};
    snapshots.forEach(({ emotions }) => {
      Object.entries(emotions).forEach(([emotion, val]) => {
        totals[emotion] = (totals[emotion] || 0) + val;
      });
    });
    const count = snapshots.length;
    const averaged = {};
    Object.entries(totals).forEach(([k, v]) => {
      averaged[k] = Math.round((v / count) * 100) / 100;
    });
    return averaged;
  }

  // ── Exit fullscreen ───────────────────────────────────────────────────────
  function exitFullscreen() {
    if (document.exitFullscreen) document.exitFullscreen();
    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
  }

  // ─── RENDER ───────────────────────────────────────────────────────────────

  // ── Stage: Register ───────────────────────────────────────────────────────
  if (stage === STAGE.REGISTER) {
    return (
      <div className="ai-page">
        <div className="ai-bg-blob blob-1" />
        <div className="ai-bg-blob blob-2" />
        <div className="ai-bg-blob blob-3" />
        <div className="ai-card">
          <div className="ai-logo-wrapper">
            <div className="ai-logo">
              <span className="ai-logo-icon">🤖</span>
              <div className="ai-logo-ring" />
            </div>
          </div>
          <div style={{ textAlign: 'center', marginBottom: '6px' }}>
            <span className="ai-badge">✦ Powered by Gemini AI</span>
          </div>
          {!GEMINI_KEY_VALID && (
            <div style={{
              background: 'rgba(239,68,68,0.15)',
              border: '1px solid rgba(239,68,68,0.5)',
              borderRadius: '10px',
              padding: '12px 16px',
              marginBottom: '16px',
              fontSize: '13px',
              color: '#fca5a5',
              lineHeight: 1.6,
            }}>
              <strong>⚠️ Gemini API key missing or invalid.</strong><br />
              AI scoring will not work until you add a valid key to <code style={{background:'rgba(255,255,255,0.1)',padding:'1px 5px',borderRadius:'4px'}}>.env</code>.<br />
              Get a free key at{' '}
              <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer"
                style={{color:'#f87171',textDecoration:'underline'}}>aistudio.google.com</a>
              {' '}→ then set <code style={{background:'rgba(255,255,255,0.1)',padding:'1px 5px',borderRadius:'4px'}}>REACT_APP_GEMINI_API_KEY=AIzaSy…</code> and restart.
            </div>
          )}
          <h1 className="ai-heading">AI Interview Portal</h1>
          <p className="ai-subtext">Enter your details to begin your personalized interview session.</p>
          <form onSubmit={handleRegisterSubmit} className="ai-form">
            <div className="ai-field">
              <label className="ai-label">Full Name</label>
              <input
                className="ai-input"
                type="text"
                placeholder="Your full name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
              />
            </div>
            <div className="ai-field">
              <label className="ai-label">Email Address</label>
              <input
                className="ai-input"
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
              />
            </div>
            {regError && <p className="ai-error">⚠ {regError}</p>}
            <button className="ai-btn ai-btn-primary" type="submit">
              Continue &nbsp;→
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ── Stage: Instructions ───────────────────────────────────────────────────
  if (stage === STAGE.INSTRUCTIONS) {
    return (
      <div className="ai-page">
        <div className="ai-bg-blob blob-1" />
        <div className="ai-bg-blob blob-2" />
        <div className="ai-card ai-card-wide">
          <h2 className="ai-heading">Before You Begin</h2>
          <p className="ai-subtext">
            Hi <strong style={{ color: '#a5b4fc' }}>{name}</strong> — please read these instructions carefully.
          </p>
          <ul className="ai-instruction-list">
            <li className="ai-instruction-item">
              <span className="ai-instruction-icon">🎯</span>
              <span className="ai-instruction-text">
                You will answer <strong>{questions.length}</strong> questions in this interview session.
              </span>
            </li>
            <li className="ai-instruction-item">
              <span className="ai-instruction-icon">🔊</span>
              <span className="ai-instruction-text">
                The AI interviewer will <strong>read each question aloud</strong>. You can replay it at any time.
              </span>
            </li>
            <li className="ai-instruction-item">
              <span className="ai-instruction-icon">🎤</span>
              <span className="ai-instruction-text">
                <strong>Speak your answer</strong> — it will be transcribed automatically. You can also type or edit the text directly.
              </span>
            </li>
            <li className="ai-instruction-item">
              <span className="ai-instruction-icon">🔄</span>
              <span className="ai-instruction-text">
                Once you submit an answer you may receive a <strong>follow-up question</strong> before moving on.
              </span>
            </li>
            <li className="ai-instruction-item">
              <span className="ai-instruction-icon">🖥️</span>
              <span className="ai-instruction-text">
                The interview runs in <strong>full-screen mode</strong>. Exiting full-screen will trigger a re-entry prompt.
              </span>
            </li>
            <li className="ai-instruction-item">
              <span className="ai-instruction-icon">📷</span>
              <span className="ai-instruction-text">
                <strong>Camera & emotion data:</strong> We access your camera to detect facial expressions. This data is shared with the recruiter as part of your report. No video is saved — only aggregated emotion readings per question.
              </span>
            </li>
            <li className="ai-instruction-item">
              <span className="ai-instruction-icon">📶</span>
              <span className="ai-instruction-text">
                Ensure you are in a <strong>quiet, well-lit space</strong> with a stable internet connection.
              </span>
            </li>
          </ul>
          <button className="ai-btn ai-btn-primary" style={{ width: '100%' }} onClick={handleProceedToCamera}>
            I Understand — Continue &nbsp;→
          </button>
        </div>
      </div>
    );
  }

  // ── Stage: Camera consent ─────────────────────────────────────────────────
  if (stage === STAGE.CAMERA_CONSENT) {
    return (
      <div className="ai-page">
        <div className="ai-bg-blob blob-1" />
        <div className="ai-bg-blob blob-3" />
        <div className="ai-card">
          <div className="ai-camera-icon">📷</div>
          <h2 className="ai-heading">Camera Access</h2>
          <p className="ai-subtext">
            This interview uses your camera to detect facial expressions for the recruiter's report.
            No video recording is stored — only averaged emotion readings per question.
          </p>
          <p className="ai-subtext" style={{ fontSize: '13px' }}>
            Please allow camera access when prompted by your browser.
          </p>
          <div className="ai-btn-row">
            <button className="ai-btn ai-btn-success" style={{ flex: 1 }} onClick={() => handleCameraConsent(true)}>
              📷 Allow Camera & Start
            </button>
            <button className="ai-btn ai-btn-secondary" style={{ flex: 1 }} onClick={() => handleCameraConsent(false)}>
              Skip & Start
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Stage: Done ───────────────────────────────────────────────────────────
  if (stage === STAGE.DONE) {
    return (
      <div className="ai-page">
        <div className="ai-bg-blob blob-1" />
        <div className="ai-bg-blob blob-2" />
        <div className="ai-bg-blob blob-3" />
        <div className="ai-card">
          <div className="ai-done-icon">🎉</div>
          <h2 className="ai-heading">Interview Complete!</h2>
          <p className="ai-subtext">
            Thank you, <span className="ai-done-name">{name}</span>. Your responses have been submitted successfully.
          </p>
          <div className="ai-done-divider" />
          <div className="ai-done-info">
            <div className="ai-done-row">
              <span>📧</span>
              <span>Next steps will be sent to <strong>{email}</strong></span>
            </div>
            <div className="ai-done-row">
              <span>📋</span>
              <span>Answered <strong>{questions.length}</strong> question{questions.length !== 1 ? 's' : ''}</span>
            </div>
            <div className="ai-done-row">
              <span>🤖</span>
              <span>Evaluated by <strong>Gemini AI</strong></span>
            </div>
          </div>
          <p style={{ textAlign: 'center', fontSize: '13px', color: 'var(--ai-text-muted)', marginTop: '20px' }}>
            You may now close this window.
          </p>
        </div>
      </div>
    );
  }

  // ── Stage: Interview ──────────────────────────────────────────────────────
  const progressPct = ((qIndex + 1) / questions.length) * 100;

  return (
    <div ref={containerRef} className="ai-interview-page">
      {/* Hidden video for face-api emotion detection only — NEVER shown to user */}
      <video ref={videoRef} className="ai-hidden-video" muted playsInline autoPlay />

      {/* Header */}
      <div className="ai-header">
        <div className="ai-header-brand">
          <div className="ai-header-brand-dot" />
          AI Interviewer
        </div>
        <div className="ai-header-info">
          <span className="ai-progress-chip">
            Question {qIndex + 1} / {questions.length}
          </span>
          <span className="ai-candidate-chip">👤 {name}</span>
        </div>
      </div>

      {/* Progress bar */}
      <div className="ai-progress-bar-outer">
        <div className="ai-progress-bar-inner" style={{ width: `${progressPct}%` }} />
      </div>

      {/* Body */}
      <div className="ai-interview-body">

        {/* Question Card — hidden during transition bridge */}
        {isTransitioning ? (
          <div className="ai-question-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '90px' }}>
            <div className="ai-evaluating-overlay" style={{ position: 'static', background: 'none', border: 'none' }}>
              <div className="ai-spinner" />
              <p className="ai-evaluating-text" style={{ marginLeft: '12px' }}>Moving to next question…</p>
            </div>
          </div>
        ) : (
          <div className="ai-question-card">
            <div className="ai-question-meta">
              <span className="ai-question-tag">
                Question {qIndex + 1}
                {followUpLevel > 1 ? ` · Follow-up ${followUpLevel - 1}` : ''}
              </span>
              <button className="ai-replay-btn" onClick={handleReplay} title="Replay question audio">
                🔊 Replay
              </button>
            </div>
            <p className="ai-question-text">{currentPrompt}</p>
          </div>
        )}

        {/* Answer Card */}
        <div className="ai-answer-card">
          <div className="ai-answer-header">Your Answer</div>

          {isEvaluating ? (
            <div className="ai-evaluating-overlay">
              <div className="ai-spinner" />
              <p className="ai-evaluating-text">⚡ Evaluating your answer with Gemini AI…</p>
            </div>
          ) : (
            <>
              <textarea
                className="ai-textarea"
                placeholder="Your answer will appear here as you speak, or you can type directly…"
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                rows={5}
              />
              {submitError && <p className="ai-error">⚠ {submitError}</p>}

              {/* Recording badge */}
              {isRecording && (
                <div style={{ display: 'flex', alignItems: 'center' }}>
                  <span className="ai-recording-badge">
                    <span className="ai-recording-dot" />
                    Recording…
                  </span>
                </div>
              )}

              {/* Controls */}
              <div className="ai-control-row">
                {!isRecording ? (
                  <button
                    className="ai-btn ai-btn-primary"
                    onClick={startRecording}
                    style={{ padding: '11px 20px', marginTop: 0 }}
                  >
                    🎤 Start Speaking
                  </button>
                ) : (
                  <button
                    className="ai-btn ai-btn-danger"
                    onClick={stopRecording}
                    style={{ padding: '11px 20px', marginTop: 0 }}
                  >
                    ⏹ Stop Recording
                  </button>
                )}

                <button
                  className="ai-btn ai-btn-ghost"
                  onClick={reRecord}
                  title="Clear answer and record again"
                  style={{ padding: '11px 20px', marginTop: 0 }}
                >
                  🔄 Re-record
                </button>

                <button
                  className="ai-btn ai-btn-success ai-btn-submit"
                  onClick={handleSubmitAnswer}
                  disabled={!answer.trim()}
                  style={{ padding: '11px 24px', marginTop: 0 }}
                >
                  Submit Answer &nbsp;→
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Camera preview & indicator — uses its OWN ref so face-api hidden video is unaffected */}
      {cameraReady && (
        <div className="ai-camera-preview">
          <video ref={previewVideoRef} muted playsInline autoPlay style={{ width: '100%', height: '100%', objectFit: 'cover', transform: 'scaleX(-1)' }} />
          <div className="ai-camera-preview-label">🟢 Emotion tracking</div>
        </div>
      )}
    </div>
  );
}