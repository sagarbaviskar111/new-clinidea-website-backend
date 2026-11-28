const express = require('express');
const jwt = require('jsonwebtoken');

const router = express.Router();
const db = require('../database');
const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-clinidea-key';

// Middleware for Admin
const authenticateAdmin = (req, res, next) => {
  const token = req.headers.authorization?.split(" ")[1];
  if (!token) return res.status(401).json({ error: "Unauthorized" });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (!['admin', 'superadmin', 'counselor', 'mentor', 'lead_manager'].includes(decoded.role)) throw new Error();
    req.adminId = decoded.id;
    next();
  } catch (err) {
    return res.status(401).json({ error: "Invalid token" });
  }
};

// -------------------------
// ADMIN ROUTES
// -------------------------

router.get('/admin/events/:eventId/questions', authenticateAdmin, async (req, res) => {
  try {
    const questions = await db.quizQuestion.findMany({
      where: { eventId: String(req.params.eventId) }
    });
    res.json(questions);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch questions' });
  }
});

router.post('/admin/events/:eventId/questions', authenticateAdmin, async (req, res) => {
  try {
    const { questionText, optionsJson, correctOption, marks } = req.body;
    const question = await db.quizQuestion.create({
      data: {
        eventId: String(req.params.eventId),
        questionText,
        optionsJson: JSON.stringify(optionsJson),
        correctOption,
        marks: parseInt(marks) || 1
      }
    });
    res.status(201).json(question);
  } catch (err) {
    console.error("Error inserting question:", err);
    res.status(500).json({ error: 'Failed to add question' });
  }
});

router.delete('/admin/questions/:id', authenticateAdmin, async (req, res) => {
  try {
    await db.quizQuestion.delete({ where: { id: String(req.params.id) } });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete question' });
  }
});

router.get('/admin/events/:eventId/attempts', authenticateAdmin, async (req, res) => {
  try {
    const attempts = await db.quizAttempt.findMany({
      where: { eventId: String(req.params.eventId) },
      orderBy: { startTime: 'desc' }
    });
    res.json(attempts);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch attempts' });
  }
});

// -------------------------
// PUBLIC ROUTES
// -------------------------

router.post('/public/events/:eventId/start-quiz', async (req, res) => {
  try {
    const eventId = String(req.params.eventId);
    const { name, email, phone, qualification, location, courseInterest } = req.body;
    if (![name, email, phone].every((value) => typeof value === 'string' && value.trim())) {
      return res.status(400).json({ error: 'Name, email and phone are required' });
    }

    const event = await db.event.findUnique({
      where: { id: eventId },
      include: { questions: true }
    });

    if (!event || event.eventType !== 'quiz') {
      return res.status(404).json({ error: 'Quiz not found' });
    }

    const existing = await db.quizAttempt.findFirst({
      where: {
        eventId,
        $or: [{ email }, { phone }]
      }
    });

    if (existing) {
      if (existing.status === 'submitted') {
         return res.status(400).json({ error: 'You have already completed this quiz. Multiple attempts are not allowed.' });
      }
      return res.json({ attemptId: existing.id, status: existing.status });
    }

    const attempt = await db.quizAttempt.create({
      data: {
        eventId,
        name,
        email,
        phone,
        qualification,
        location,
        courseInterest,
        status: 'in_progress',
        startTime: new Date(),
        lastPausedAt: null
      }
    });

    res.json({ attemptId: attempt.id });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to start quiz' });
  }
});

router.get('/public/events/:eventId/quiz-session/:attemptId', async (req, res) => {
  try {
    const eventId = String(req.params.eventId);
    const attemptId = String(req.params.attemptId);

    const attempt = await db.quizAttempt.findUnique({ where: { id: attemptId } });
    if (!attempt || attempt.eventId !== eventId) return res.status(404).json({ error: 'Attempt not found' });
    if (attempt.status === 'submitted') {
      return res.json({ status: 'submitted', error: 'You have already completed this quiz.' });
    }

    const event = await db.event.findUnique({
      where: { id: eventId },
      include: { questions: { select: { id: true, questionText: true, optionsJson: true, marks: true } } } 
    });

    if (!event) return res.status(404).json({ error: 'Quiz not found' });

    if (attempt.status === 'in_progress' && attempt.lastPausedAt) {
      const pausedAt = new Date(attempt.lastPausedAt);
      const now = new Date();
      const diffMins = (now - pausedAt) / 1000 / 60;
      if (diffMins > 5) {
        await db.quizAttempt.update({
          where: { id: attemptId },
          data: { status: 'submitted', endTime: new Date(), score: 0 }
        });
        return res.json({ status: 'submitted', error: 'Quiz auto-submitted due to inactivity (over 5 mins).' });
      }
      // Back in time: clear the pause so a later reload is not judged by this old one.
      await db.quizAttempt.update({ where: { id: attemptId }, data: { lastPausedAt: null } });
    }

    res.json({
      attempt: { ...attempt, startTime: attempt.startTime || attempt.createdAt },
      durationMinutes: Number(event.durationMinutes) || 30,
      questions: event.questions 
    });

  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch session' });
  }
});

router.post('/public/events/:eventId/quiz-session/:attemptId/pause', async (req, res) => {
  try {
    const { responsesJson } = req.body;
    const current = await db.quizAttempt.findUnique({ where: { id: String(req.params.attemptId) } });
    if (!current || current.eventId !== String(req.params.eventId)) return res.status(404).json({ error: 'Attempt not found' });
    if (current.status === 'submitted') return res.status(400).json({ error: 'Quiz already submitted' });
    await db.quizAttempt.update({
      where: { id: String(req.params.attemptId) },
      data: {
        lastPausedAt: new Date(),
        ...(responsesJson && { responsesJson: JSON.stringify(responsesJson) })
      }
    });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to pause' });
  }
});

router.post('/public/events/:eventId/quiz-session/:attemptId/submit', async (req, res) => {
  try {
    const eventId = String(req.params.eventId);
    const attemptId = String(req.params.attemptId);
    const responses = req.body.responses || {}; // Object: { questionId: selectedOption }

    const current = await db.quizAttempt.findUnique({ where: { id: attemptId } });
    if (!current || current.eventId !== eventId) return res.status(404).json({ error: 'Attempt not found' });
    if (current.status === 'submitted') return res.status(400).json({ error: 'You have already submitted this quiz.' });

    const event = await db.event.findUnique({
      where: { id: eventId },
      include: { questions: true }
    });

    let score = 0;
    let totalMarks = 0;
    
    if (!event) return res.status(404).json({ error: 'Quiz not found' });

    event.questions.forEach(q => {
      totalMarks += q.marks;
      const selected = responses[q.id];
      if (selected && selected === q.correctOption) {
        score += q.marks;
      }
    });

    const attempt = await db.quizAttempt.update({
      where: { id: attemptId },
      data: {
        status: 'submitted',
        endTime: new Date(),
        score,
        responsesJson: JSON.stringify(responses)
      }
    });

    // Send Email via Centralized Service
    try {
      if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
        const emailService = require('../utils/emailService');
        await emailService.sendQuizResult(attempt, score, totalMarks, event.title);
      }
    } catch (e) {
      console.error("Failed to send quiz notifications", e);
    }

    res.json({ success: true, score, totalMarks });
  } catch (err) {
    res.status(500).json({ error: 'Failed to submit quiz' });
  }
});

module.exports = router;
