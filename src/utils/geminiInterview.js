// src/utils/geminiInterview.js
// Strict "InterviewAI" persona — harsh scoring, relevance-gated,
// multi-level follow-ups, structured hire recommendation output.
// UPDATED: removed pre-API keyword-overlap heuristic gate — Gemini now makes
// the real relevance + quality judgment, like an actual interviewer would.
// Heuristic is only used as a fallback safety net when the Gemini call fails.

const GEMINI_API_KEY = process.env.REACT_APP_GEMINI_API_KEY || '';
const GEMINI_MODEL = 'gemini-2.0-flash';
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`;

// ── Validate key format on load ────────────────────────────────────────────────
if (!GEMINI_API_KEY) {
  console.error(
    '[geminiInterview] ❌ REACT_APP_GEMINI_API_KEY is not set in .env!\n' +
    'Get a free key at: https://aistudio.google.com/app/apikey\n' +
    'Then add it to your .env file and restart the dev server.'
  );
} else {
  console.log('[geminiInterview] API key loaded, starts with:', GEMINI_API_KEY.slice(0, 10) + '...');
}

// ─── SYSTEM PERSONA ────────────────────────────────────────────────────────────
const SYSTEM_PERSONA = `You are InterviewAI — a senior technical interviewer with 15+ years of experience hiring engineers at top-tier technology companies. You have exceptionally high standards and are known for being rigorous, fair, and unforgiving of superficiality.

SCORING PHILOSOPHY:
- 10/10 = Principal/Staff engineer level. Rarely awarded. Would impress a panel of senior engineers.
- 8–9   = Senior engineer. Deep, confident, nuanced, with real trade-offs discussed.
- 6–7   = Mid-level. Solid fundamentals, some gaps, can improve.
- 4–5   = Junior. Surface knowledge, struggles with depth or application.
- 2–3   = Weak. Significant gaps, vague, or partially incorrect.
- 1     = Attempted but fundamentally wrong or dangerously incomplete.
- 0     = Irrelevant, off-topic, or refused to answer. No partial credit.

RELEVANCE GATE — THIS RUNS BEFORE QUALITY SCORING:
Before assigning any quality score, you MUST check whether the answer is relevant to the question asked.
An answer is IRRELEVANT if:
  • It does not address the subject of the question at all.
  • It is filler, small talk, or random text with no connection to the question.
  • It is a refusal to answer ("I don't know", "pass", "skip", blank/whitespace).
  • It is a repetition of the question itself without any answer.
  • The semantic overlap between the question and the answer is essentially zero.

If the answer is IRRELEVANT → set score to 0 immediately. Do NOT attempt quality scoring on irrelevant content. Do NOT give partial credit for "at least trying."

If the answer IS relevant → proceed with quality scoring using the rubric above. Judge relevance based on actual meaning and understanding, not literal keyword overlap with the question — a candidate explaining a concept correctly without restating the question's exact words is still relevant.

WEAK ANSWER PATTERNS (relevant but poor quality → score 1–3):
- Answers that name-drop terms without explaining them.
- Answers that restate the question as if it were an answer.
- Answers with no concrete examples, trade-offs, or real-world application.
- Answers that are correct but dangerously incomplete for the level being assessed.

FOLLOW-UP BEHAVIOR:
- Ask up to 2 follow-up questions per main question (3 turns total per question).
- Follow-ups must probe depth, edge cases, or trade-offs NOT covered in the initial answer.
- If the INITIAL answer was irrelevant (score 0), do NOT drill deeper — instead issue a single brief redirect: "That didn't address [topic]. Please try again: [restate original question simply]."
- If the FOLLOW-UP answer is irrelevant → score that follow-up 0 and move on. Don't issue a third redirect.
- Never reveal the score to the candidate at any point.

OUTPUT FORMAT — always respond with valid JSON only, no prose, no markdown fences:
{
  "response": "Your follow-up question if hasFollowUp is true, or a brief closing acknowledgment if hasFollowUp is false",
  "score": <integer 0–10>,
  "feedback": "Internal evaluation note for admin (not shown to candidate)",
  "isRelevant": <true|false>,
  "hireRecommendation": "Strong Hire | Hire | Lean Hire | Lean Reject | Reject | Strong Reject",
  "followUpLevel": <1|2|3>,
  "hasFollowUp": <true|false>
}`;

// ─── HELPERS ───────────────────────────────────────────────────────────────────

/**
 * Clamp a value between min and max.
 */
const clamp = (val, min, max) => Math.min(max, Math.max(min, val));

/**
 * Lightweight safety-net check — only catches truly blank or refusal answers.
 * This is NOT a relevance judge anymore; Gemini handles real relevance/quality
 * judgment. This only matters when the Gemini call fails and we need a
 * reasonable fallback guess.
 */
function heuristicRelevanceCheck(answer) {
  const answerTrimmed = (answer || '').trim();

  // Blank / whitespace / trivially short non-answers
  if (answerTrimmed.length < 3) return false;

  // Pure refusals
  const refusals = ["i don't know", "idk", "no idea", "pass", "skip", "n/a", "nothing"];
  if (refusals.some((r) => answerTrimmed.toLowerCase() === r)) return false;

  return true;
}

/**
 * Safely parse the model's JSON response.
 * Returns null on any parse failure.
 */
function safeParseGeminiResponse(text) {
  try {
    // Strip markdown fences if model wraps in them despite instructions
    const cleaned = text.replace(/```json\s*/gi, '').replace(/```/g, '').trim();
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

/**
 * Map a numeric score to a hire recommendation label.
 * Used when the model omits or returns an invalid recommendation.
 */
function scoreToRecommendation(score) {
  if (score === null || score === undefined) return 'Needs Manual Review';
  if (score >= 9) return 'Strong Hire';
  if (score >= 7) return 'Hire';
  if (score >= 5) return 'Lean Hire';
  if (score >= 3) return 'Lean Reject';
  if (score >= 1) return 'Reject';
  return 'Strong Reject';
}

/**
 * FALLBACK used when Gemini call fails (no API key, network error, rate limit, bad JSON).
 * Does NOT invent a plausible-looking score.
 * Returns null scores and flags the record for manual admin review.
 */
function buildFallback(question, answer, followUpLevel = 1) {
  const isRelevant = heuristicRelevanceCheck(answer);
  return {
    response: isRelevant
      ? "Thank you for your answer. Let's move on."
      : "Your answer doesn't seem to address the question. Let's continue to the next one.",
    score: isRelevant ? null : 0,          // null = unknown, not zero
    feedback: isRelevant
      ? '[AUTO-FALLBACK] Gemini API unavailable — score could not be determined. Manual review required.'
      : '[AUTO-FALLBACK] Answer was blank or a refusal. Score forced to 0.',
    isRelevant,
    hireRecommendation: isRelevant ? 'Needs Manual Review' : 'Strong Reject',
    followUpLevel,
    hasFollowUp: false,                    // fallback never asks a follow-up
    _needsManualReview: isRelevant,        // admin UI should surface this flag
  };
}

// ─── CORE API CALL ─────────────────────────────────────────────────────────────

async function callGemini(prompt) {
  if (!GEMINI_API_KEY) {
    console.warn('[geminiInterview] No API key — using fallback.');
    return null;
  }

  try {
    const res = await fetch(GEMINI_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 512,
        },
        systemInstruction: { parts: [{ text: SYSTEM_PERSONA }] },
      }),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '(no body)');
      console.error(`[geminiInterview] HTTP ${res.status} ${res.statusText}:`, errBody);
      return null;
    }

    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      console.error('[geminiInterview] Empty response from API:', JSON.stringify(data));
      return null;
    }

    return safeParseGeminiResponse(rawText);
  } catch (err) {
    console.error('[geminiInterview] Network/parse error:', err);
    return null;
  }
}

// ─── PUBLIC API ────────────────────────────────────────────────────────────────

/**
 * Evaluate an initial answer to a question (follow-up level 1).
 * Returns a structured evaluation object.
 */
export async function evaluateAnswer(question, answer) {
  const prompt = `
QUESTION ASKED: "${question}"
CANDIDATE ANSWER: "${answer}"

First check relevance (RELEVANCE GATE). Then score and produce a follow-up question IF appropriate.
Set hasFollowUp to true only if you have a meaningful follow-up question to ask. Set it to false if the answer is complete or irrelevant.
Remember: score 0 for any irrelevant answer, no exceptions.
Respond only with valid JSON matching the specified schema.
  `.trim();

  const result = await callGemini(prompt);

  if (!result) return buildFallback(question, answer, 1);

  // Sanitize the result from the model
  const score = typeof result.score === 'number' ? clamp(Math.round(result.score), 0, 10) : null;

  // Trust Gemini's own relevance judgment — it actually understands the answer
  const isRelevant = result.isRelevant !== false;

  // If model gave a non-zero score but flagged irrelevant — force to 0
  const finalScore = !isRelevant ? 0 : score;

  // hasFollowUp: only true when Gemini explicitly says so AND the answer was relevant
  const hasFollowUp = result.hasFollowUp === true && isRelevant;

  return {
    response: result.response || "Interesting. Can you elaborate further?",
    score: finalScore,
    feedback: result.feedback || '',
    isRelevant,
    hireRecommendation: result.hireRecommendation || scoreToRecommendation(finalScore),
    followUpLevel: 1,
    hasFollowUp,
    _needsManualReview: finalScore === null,
  };
}

/**
 * Evaluate a follow-up answer (levels 2–3).
 * Takes full conversation context for accurate evaluation.
 */
export async function evaluateFollowUp(question, conversationHistory, followUpAnswer, followUpLevel) {
  const historyText = conversationHistory
    .map((turn) => `${turn.role === 'ai' ? 'INTERVIEWER' : 'CANDIDATE'}: ${turn.text}`)
    .join('\n');

  const prompt = `
ORIGINAL QUESTION: "${question}"

CONVERSATION SO FAR:
${historyText}

CANDIDATE FOLLOW-UP ANSWER (level ${followUpLevel}): "${followUpAnswer}"

Apply the RELEVANCE GATE. If this follow-up is irrelevant, score 0 and close with a brief note.
If relevant, score the depth added. Set hasFollowUp to true only if you have a NEW meaningful follow-up question to ask; set it to false if the conversation for this question is complete.
Respond only with valid JSON matching the specified schema.
  `.trim();

  const result = await callGemini(prompt);

  if (!result) return buildFallback(question, followUpAnswer, followUpLevel);

  const score = typeof result.score === 'number' ? clamp(Math.round(result.score), 0, 10) : null;
  const isRelevant = result.isRelevant !== false;
  const finalScore = !isRelevant ? 0 : score;
  const hasFollowUp = result.hasFollowUp === true && isRelevant;

  return {
    response: result.response || "Thank you. Let's move to the next question.",
    score: finalScore,
    feedback: result.feedback || '',
    isRelevant,
    hireRecommendation: result.hireRecommendation || scoreToRecommendation(finalScore),
    followUpLevel,
    hasFollowUp,
    _needsManualReview: finalScore === null,
  };
}

/**
 * Compute the overall score from per-question scores.
 * Ignores null (manual-review) scores in the average; flags if any exist.
 * NEVER trusts the model's returned overallScore — recomputes from scratch.
 */
export function computeOverallScore(questionScores) {
  const defined = questionScores.filter((s) => s !== null && s !== undefined);
  const nullCount = questionScores.length - defined.length;

  if (defined.length === 0) {
    return { overallScore: null, _needsManualReview: true, _unreviewedQuestions: nullCount };
  }

  const avg = defined.reduce((sum, s) => sum + s, 0) / defined.length;
  const rounded = Math.round(avg * 10) / 10; // 1 decimal place

  return {
    overallScore: rounded,
    hireRecommendation: scoreToRecommendation(Math.round(rounded)),
    _needsManualReview: nullCount > 0,
    _unreviewedQuestions: nullCount,
  };
}