const dotenvPath = require('fs').existsSync(require('path').resolve(__dirname, '.env'))
  ? require('path').resolve(__dirname, '.env')
  : require('path').resolve(__dirname, '../.env');
require('dotenv').config({ path: dotenvPath });
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');

// Initialize express app
const app = express();
const PORT = process.env.PORT || 5000;

// Request Logger
app.use((req, res, next) => {
  console.log(`[REQUEST] ${req.method} ${req.url}`);
  res.on('finish', () => {
    console.log(`[RESPONSE] ${req.method} ${req.url} -> ${res.statusCode}`);
  });
  next();
});

// ==================== MIDDLEWARE SETUP ====================

// Database initialization (direct Mongoose connection)
const db = require('./database');
db.connect().catch(() => {});

// Security middleware
app.use(helmet({
  crossOriginResourcePolicy: false,
  contentSecurityPolicy: false
}));

// Compression
app.use(compression());

// CORS
// The production domains are hardcoded (not left to a single FRONTEND_URL env var)
// because that value has drifted to a stale dev URL on the VPS before — a wrong or
// missing env var would otherwise silently lock out the real site. FRONTEND_URL can
// still be set to add another origin (e.g. a staging domain) on top of these.
const allowedOrigins = [
  'https://clinidea.in',
  'https://www.clinidea.in',
  'http://localhost:5173',
  'http://localhost:3000',
  'http://localhost:3001',
  process.env.FRONTEND_URL
].filter(Boolean);
app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    // Allow any localhost/127.0.0.1 port in development (Vite auto-shifts ports when busy)
    if (process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  credentials: true,
  preflightContinue: false,
  optionsSuccessStatus: 204
}));

// Body parser
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Rate limiting
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 500,
  message: 'Too many requests from this IP, please try again later'
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  message: 'Too many login attempts, please try again later'
});

app.use('/api/', apiLimiter);

// ==================== STATIC FILES ====================

const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

app.use('/uploads', express.static(uploadDir));

// ==================== BASIC ROUTES ====================

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ==================== PUBLIC API ROUTES ====================

app.get('/api/events', async (req, res) => {
  try {
    const events = await db.event.findMany({
      orderBy: { createdAt: 'desc' },
      take: 10
    }).catch(() => []);
    res.json(events);
  } catch (error) {
    console.error('Events fetch error:', error.message);
    res.json([]);
  }
});

app.get('/api/courses', async (req, res) => {
  try {
    const courses = await db.course.findMany({
      orderBy: { createdAt: 'desc' }
    }).catch(() => []);
    res.json(courses);
  } catch (error) {
    console.error('Courses fetch error:', error.message);
    res.json([]);
  }
});

app.get('/api/placements', async (req, res) => {
  try {
    const placements = await db.placement.findMany({
      orderBy: { createdAt: 'desc' },
      take: 20
    }).catch(() => []);
    res.json(placements);
  } catch (error) {
    console.error('Placements fetch error:', error.message);
    res.json([]);
  }
});

app.get('/api/review-videos', async (req, res) => {
  try {
    const videos = await db.studentReviewVideo.findMany({
      orderBy: { createdAt: 'desc' }
    }).catch(() => []);
    res.json(videos);
  } catch (error) {
    console.error('Review videos fetch error:', error.message);
    res.json([]);
  }
});

app.get('/api/blogs', async (req, res) => {
  try {
    const blogs = await db.blog.findMany({
      where: { isPublished: { in: [true, 1] } },
      orderBy: { createdAt: 'desc' }
    }).catch(() => []);
    res.json(blogs);
  } catch (error) {
    console.error('Blogs fetch error:', error.message);
    res.json([]);
  }
});

app.get('/api/blogs/:slug', async (req, res) => {
  try {
    const blog = await db.blog.findFirst({
      where: { slug: req.params.slug, isPublished: { in: [true, 1] } }
    }).catch(() => null);
    if (!blog) return res.status(404).json({ error: 'Blog not found' });
    res.json(blog);
  } catch (error) {
    console.error('Blog fetch error:', error.message);
    res.status(500).json({ error: 'Failed to fetch blog' });
  }
});

app.get('/api/testimonials', async (req, res) => {
  try {
    const testimonials = await db.testimonial.findMany({
      orderBy: { createdAt: 'desc' },
      take: 20
    }).catch(() => []);
    res.json(testimonials);
  } catch (error) {
    console.error('Testimonials fetch error:', error.message);
    res.json([]);
  }
});

app.get(['/api/admissionsopen', '/api/admissionopen'], async (req, res) => {
  try {
    res.json({ isOpen: true, message: 'Admissions are currently open' });
  } catch (error) {
    console.error('Admissions status fetch error:', error.message);
    res.json({ isOpen: true });
  }
});

app.get('/api/eventbanner', async (req, res) => {
  try {
    const pageContent = await db.pageContent.findFirst({
      where: { type: 'eventbanner' }
    }).catch(() => null);
    res.json(pageContent || { type: 'eventbanner', content: {} });
  } catch (error) {
    console.error('Banner fetch error:', error.message);
    res.json({ type: 'eventbanner', content: {} });
  }
});

// The website asks for student photos here. There is no photo collection yet, and user
// accounts (names, emails) must never be returned from a public route.
app.get('/api/studentsimg', (req, res) => res.json([]));

// Public Lead submit route
app.post('/api/leads', async (req, res) => {
  try {
    const { name, phone, email, course_interest, message } = req.body;
    if (!name || !phone || !email || !course_interest) {
      return res.status(400).json({ error: "Missing required fields" });
    }
    const existingLead = await db.lead.findFirst({
      where: {
        $or: [
          { email: email },
          { phone: phone }
        ]
      }
    }).catch(() => null);

    if (existingLead) {
      return res.status(409).json({ error: "An enquiry with this email or phone number already exists." });
    }

    const newLead = await db.lead.create({
      data: {
        name,
        phone,
        email,
        courseInterest: course_interest,
        message
      }
    });

    try {
      const emailService = require('./utils/emailService');
      await emailService.sendEnquiryThankYou(newLead);
    } catch (err) {
      console.error("Email send failed:", err.message);
    }

    res.status(201).json({ success: true, lead: newLead });
  } catch (error) {
    console.error("Error creating lead:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Public event registration (webinars, demo sessions). Quiz events use the quiz routes.
app.post('/api/events/register', async (req, res) => {
  try {
    const text = (value) => (typeof value === 'string' ? value.trim() : '');
    const eventId = text(req.body.event_id);
    const name = text(req.body.name);
    const phone = text(req.body.phone);
    const email = text(req.body.email).toLowerCase();

    if (!name) return res.status(400).json({ error: 'Name is required' });
    if (phone.replace(/\D/g, '').length < 8) return res.status(400).json({ error: 'A valid phone number is required' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'A valid email address is required' });

    const event = require('mongoose').isValidObjectId(eventId)
      ? await db.event.findUnique({ where: { id: eventId } })
      : null;
    if (!event) return res.status(404).json({ error: 'Event not found' });
    if (event.eventType === 'quiz') return res.status(400).json({ error: 'Please use "Take Quiz" for this event.' });

    const existing = await db.eventRegistration.findFirst({
      where: { eventId, $or: [{ email }, { phone }] }
    });
    if (existing) return res.status(409).json({ error: 'You are already registered for this event.' });

    const registration = await db.eventRegistration.create({ data: { eventId, name, phone, email } });

    // Also show the person in admin Leads. A failure here must not undo the registration.
    await db.lead.create({
      data: {
        name, phone, email,
        courseInterest: event.title,
        source: 'event',
        status: 'New',
        message: `Registered for event: ${event.title}`
      }
    }).catch((error) => console.error('Event lead creation failed:', error.message));

    if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
      require('./utils/emailService').sendEventConfirmation(registration, event)
        .catch((error) => console.error('Event confirmation email failed:', error.message));
    }

    res.status(201).json({ success: true, registration });
  } catch (error) {
    console.error('Event registration error:', error.message);
    res.status(500).json({ error: 'Failed to register for the event' });
  }
});

// ==================== PROTECTED ROUTES ====================

// Import and use modular routes (if they exist)
try {
  app.use('/api/auth', require('./routes/auth') || express.Router());
} catch (e) {
  console.log('Auth routes not found, skipping');
}

try {
  app.use('/api', require('./routes/portalCore') || express.Router());
} catch (e) {
  console.log('Portal core routes not found, skipping');
}

try {
  app.use('/api/admin/student-management', require('./routes/studentManagement') || express.Router());
} catch (e) {
  console.log('Student management routes not found, skipping');
}

try {
  app.use('/api/admin/admins', require('./routes/adminUsers') || express.Router());
} catch (e) {
  console.log('Admin users routes not found, skipping');
}

try {
  app.use('/api/admin', require('./routes/adminLegacy') || express.Router());
} catch (e) {
  console.log('Legacy admin routes not found, skipping');
}

try {
  // LMS routes are defined with their public portal prefixes (e.g. /student,
  // /mentor and /admin), so mounting at /api keeps their URLs consistent with
  // the frontend rather than producing /api/lms/student/... paths.
  app.use('/api', require('./routes/lms') || express.Router());
} catch (e) {
  console.log('LMS routes not found, skipping');
}

try {
  // The quiz router names its full paths (/public/events/..., /admin/events/...),
  // which is what the frontend calls, so it is mounted at /api.
  app.use('/api', require('./routes/quiz') || express.Router());
} catch (e) {
  console.log('Quiz routes not found, skipping');
}

try {
  app.use('/api/hr', require('./routes/hrCampaigns') || express.Router());
} catch (e) {
  console.log('HR campaigns routes not found, skipping');
}

// ==================== ERROR HANDLING ====================

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('Global error handler:', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
    ...(process.env.NODE_ENV === 'development' && { stack: err.stack })
  });
});

// ==================== SERVER START ====================

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`
╔════════════════════════════════════════╗
║   Clinidea Backend Server              ║
╠════════════════════════════════════════╣
║   Port: ${PORT.toString().padEnd(34)}║
║   Environment: ${(process.env.NODE_ENV || 'development').padEnd(26)}║
║   URL: http://localhost:${PORT.toString().padEnd(24)}║
╚════════════════════════════════════════╝
  `);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM signal received: closing HTTP server');
  server.close(() => {
    console.log('HTTP server closed');
    process.exit(0);
  });
});

module.exports = app;
