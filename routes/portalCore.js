const express = require('express');
const jwt = require('jsonwebtoken');
const db = require('../database');

const router = express.Router();
const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-clinidea-key';

function authenticate(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Access token required' });
  try {
    req.auth = jwt.verify(token, JWT_SECRET);
    next();
  } catch (_) {
    res.status(403).json({ error: 'Invalid or expired token' });
  }
}

function authenticateAdmin(req, res, next) {
  authenticate(req, res, () => {
    if (!['admin', 'superadmin'].includes(req.auth.role)) return res.status(403).json({ error: 'Admin access required' });
    next();
  });
}

router.get('/admin/dashboard', authenticateAdmin, async (_req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const [totalLeads, leadsToday, recentLeads, totalStudents, totalMentors, activeBatches] = await Promise.all([
      db.lead.count(),
      db.lead.count({ where: { createdAt: { gte: today } } }),
      db.lead.findMany({ orderBy: { createdAt: 'desc' }, take: 5 }),
      db.user.count(),
      db.admin.count({ where: { role: 'mentor' } }),
      db.batch.count()
    ]);
    res.json({ totalLeads, leadsToday, recentLeads, totalStudents, totalMentors, activeBatches });
  } catch (error) {
    console.error('Dashboard API error:', error.message);
    res.status(500).json({ error: 'Failed to load dashboard' });
  }
});

module.exports = router;
