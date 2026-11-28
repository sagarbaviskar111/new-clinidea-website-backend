const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const db = require('../database');
const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-clinidea-key';

// Student ID: name initials + registration-year (stands in for a batch code, since no
// batch is assigned until later by admin) + a random 4-digit number, retried on collision.
async function generateStudentId(fullName) {
  const initials = String(fullName || 'STU').replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 3).padEnd(3, 'X');
  const yearCode = String(new Date().getFullYear()).slice(-2);
  for (let attempt = 0; attempt < 10; attempt++) {
    const random = Math.floor(1000 + Math.random() * 9000);
    const candidate = `${initials}${yearCode}${random}`;
    const existing = await db.user.findFirst({ where: { studentId: candidate } });
    if (!existing) return candidate;
  }
  return `${initials}${yearCode}${Date.now().toString().slice(-4)}`;
}

// Admin login. Only accounts in the admin collection can sign in.
router.post('/login', async (req, res) => {
  try {
    const { email, identifier, password } = req.body;
    const loginId = (email || identifier || '').trim();

    if (!loginId || !password) {
      return res.status(400).json({ error: 'Email and password required' });
    }

    const user = await db.admin.findUnique({ where: { email: loginId.toLowerCase() } });
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    const role = user.role || 'admin';

    // Verify password
    const passwordMatch = await bcrypt.compare(password, user.password);
    if (!passwordMatch) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    // Generate JWT token
    const token = jwt.sign(
      { id: user.id, email: user.email, role },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.json({
      success: true,
      token,
      role,
      user: {
        id: user.id,
        email: user.email,
        name: user.fullName || user.name,
        role
      }
    });

  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Failed to login', message: error.message });
  }
});

// Get current user
router.get('/me', async (req, res) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
      return res.status(401).json({ error: 'Access token required' });
    }

    const user = jwt.verify(token, JWT_SECRET);
    res.json({ success: true, user });

  } catch (error) {
    console.error('Get user error:', error);
    res.status(401).json({ error: 'Invalid token' });
  }
});

module.exports = router;
module.exports.generateStudentId = generateStudentId;
