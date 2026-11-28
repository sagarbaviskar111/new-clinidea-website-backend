const express = require('express');
const router = express.Router();
const multer = require('multer');
const { createDriveFolder, uploadToDrive, uploadFileToDrive, deleteDriveFile, findDriveFolder, getDriveFileStream } = require('../utils/googleDrive');
const { uploadToR2, deleteFromR2, getPresignedUrl, getFileStreamFromR2 } = require('../utils/cloudflareR2');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const archiver = require('archiver');

const db = require('../database');
const { uploadToYouTube, isYouTubeAvailable } = require('../utils/youtube');

// Disk storage for large file uploads to prevent memory issues and Network Errors
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const dir = path.join(__dirname, '..', 'uploads', 'temp');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    cb(null, dir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, 'lms-' + uniqueSuffix + path.extname(file.originalname));
  }
});
const upload = multer({ storage: storage, limits: { fileSize: 500 * 1024 * 1024 } }); // 500MB limit for videos

const BASE_DRIVE_FOLDER_ID = process.env.BASE_DRIVE_FOLDER_ID || '1CU5-fkzNx34OcrXYv0JLN4otc3k43WXm';

// --------------------------------------------------------
// ADMIN ROUTES
// --------------------------------------------------------

// Get all mentors
router.get('/admin/mentors', async (req, res) => {
  try {
    const mentors = await db.admin.findMany({
      where: { role: 'mentor' },
      select: { id: true, email: true, name: true, fullName: true }
    });
    res.json(mentors);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch mentors' });
  }
});

// Assign mentor to a module within a batch
router.post('/admin/batches/:batchId/mentors', async (req, res) => {
  try {
    const batchId = String(req.params.batchId);
    const { mentorId, moduleName } = req.body;
    
    if (!mentorId || !moduleName) return res.status(400).json({ error: 'mentorId and moduleName are required' });

    const batch = await db.batch.findUnique({ where: { id: batchId }, include: { course: true } });
    if (!batch) return res.status(404).json({ error: 'Batch not found' });
    
    // Google Drive integration removed as requested. Saving local placeholder folder ID.
    const moduleFolderId = "local_folder_" + Date.now();

    const batchMentor = await db.batchMentor.create({
      data: {
        batchId,
        mentorId: String(mentorId),
        moduleName,
        folderId: moduleFolderId
      }
    });

    res.json(batchMentor);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to assign mentor. ' + err.message });
  }
});

// Remove mentor assignment from a batch
router.delete('/admin/batch-mentors/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await db.batchMentor.delete({
      where: { id: String(id) }
    });
    res.json({ success: true, message: 'Mentor assignment removed successfully' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to remove mentor assignment: ' + err.message });
  }
});

// Initialize Google Drive folder for a batch
router.post('/admin/batches/:batchId/init-drive', async (req, res) => {
  try {
    const batchId = String(req.params.batchId);
    const batch = await db.batch.findUnique({ where: { id: batchId }, include: { course: true } });
    if (!batch) return res.status(404).json({ error: 'Batch not found' });
    if (batch.driveFolderId) return res.status(400).json({ error: 'Drive folder already exists' });

    // Storing local placeholder folder ID
    const folderId = "local_drive_folder_" + Date.now();

    const updatedBatch = await db.batch.update({
      where: { id: batchId },
      data: { driveFolderId: folderId }
    });

    res.json(updatedBatch);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to initialize folder: ' + err.message });
  }
});

// --------------------------------------------------------
// MENTOR ROUTES
// --------------------------------------------------------

// Middleware to authenticate Mentor
const authenticateMentor = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Access denied' });
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'super-secret-clinidea-key');
    req.admin = decoded;
    req.admin.adminId = decoded.adminId || decoded.id;
    // Assuming 'role' is in token, or we allow superadmins to act as mentors too
    if (decoded.role !== 'mentor' && decoded.role !== 'superadmin') {
      return res.status(403).json({ error: 'Only mentors can access this' });
    }
    next();
  } catch (err) {
    res.status(401).json({ error: 'Invalid token' });
  }
};

// Get batches assigned to this mentor
router.get('/mentor/batches', authenticateMentor, async (req, res) => {
  try {
    if (req.admin.role === 'superadmin') {
      const batches = await db.batch.findMany({
        include: { course: true, _count: { select: { lmsContents: true } } },
        orderBy: { createdAt: 'desc' }
      });
      res.json(batches);
    } else {
      const mappings = await db.batchMentor.findMany({
        where: { mentorId: req.admin.adminId },
        include: { batch: { include: { course: true } } }
      });
      const batches = mappings.map(m => ({
        ...m.batch,
        moduleName: m.moduleName,
        folderId: m.folderId
      }));
      res.json(batches);
    }
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch assigned batches' });
  }
});

// Get content for a specific batch (Mentor view)
router.get('/mentor/batches/:batchId/content', authenticateMentor, async (req, res) => {
  try {
    const contents = await db.lMSContent.findMany({
      where: { batchId: String(req.params.batchId) },
      orderBy: { createdAt: 'desc' }
    });
    res.json(contents);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch content' });
  }
});

// Upload content to Google Drive and map to batch
router.post('/mentor/batches/:batchId/content', authenticateMentor, upload.single('file'), async (req, res) => {
  try {
    const batchId = String(req.params.batchId);
    const { title, description, folderType } = req.body; // folderType: 'Presentations' or 'Additional Study Material'
    const file = req.file;

    if (!file) return res.status(400).json({ error: 'No file uploaded' });

    const batchMentor = await db.batchMentor.findFirst({
      where: { batchId, mentorId: req.admin.adminId }
    });
    
    if (!batchMentor && req.admin.role !== 'superadmin') {
      return res.status(403).json({ error: 'You are not assigned to this batch' });
    }

    let targetFolderId = null;
    let moduleName = 'General';

    const batch = await db.batch.findUnique({ where: { id: batchId } });
    if (!batch) return res.status(404).json({ error: 'Batch not found' });
    
    if (batchMentor) {
      moduleName = batchMentor.moduleName;
    }

    // Handle Duplicate Naming for UI display
    let finalTitle = title;
    let counter = 1;
    while (await db.lMSContent.findFirst({ where: { batchId, title: finalTitle } })) {
      finalTitle = `${title} (${counter})`;
      counter++;
    }

    const ext = path.extname(file.originalname);
    let driveResult = null;
    let localFileUrl = null;

    if (file.mimetype.includes('video') && isYouTubeAvailable()) {
      try {
        console.log(`Uploading video "${finalTitle}" to YouTube...`);
        const ytResult = await uploadToYouTube(file.path, finalTitle, description);
        driveResult = {
          fileId: ytResult.videoId,
          webViewLink: ytResult.videoUrl
        };
      } finally {
        if (file && fs.existsSync(file.path)) {
          fs.unlinkSync(file.path);
        }
      }
    } else if (batch.storageType === 'local') {
      try {
        const destDir = path.join(__dirname, '..', 'uploads', 'lms');
        if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
        
        const uniqueFileName = `${Date.now()}-${Math.round(Math.random() * 1E9)}${ext}`;
        const destPath = path.join(destDir, uniqueFileName);
        
        fs.renameSync(file.path, destPath);
        localFileUrl = `/uploads/lms/${uniqueFileName}`;
      } catch (err) {
        if (file && fs.existsSync(file.path)) fs.unlinkSync(file.path);
        throw err;
      }
    } else if (batch.storageType === 'r2') {
      try {
        const uniqueFileName = `${Date.now()}-${Math.round(Math.random() * 1E9)}${ext}`;
        // Store inside a folder structure: courseName/batchName/moduleName/
        const safeBatchName = batch.batchName.replace(/[^a-zA-Z0-9-]/g, '_');
        const objectKey = `lms/${safeBatchName}/${moduleName.replace(/[^a-zA-Z0-9-]/g, '_')}/${uniqueFileName}`;
        
        await uploadToR2(file.path, objectKey, file.mimetype);
        const presignedUrl = await getPresignedUrl(objectKey);
        
        driveResult = {
          fileId: objectKey,
          webViewLink: presignedUrl // Note: this URL expires in 12 hours. We'll implement a proxy route for permanent access.
        };
      } finally {
        if (file && fs.existsSync(file.path)) fs.unlinkSync(file.path);
      }
    } else {
      // Local File Storage Fallback (Google Drive Integration Removed)
      try {
        const destDir = path.join(__dirname, '..', 'uploads', 'lms');
        if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
        
        const uniqueFileName = `${Date.now()}-${Math.round(Math.random() * 1E9)}${ext}`;
        const destPath = path.join(destDir, uniqueFileName);
        
        fs.renameSync(file.path, destPath);
        localFileUrl = `/uploads/lms/${uniqueFileName}`;
      } catch (err) {
        if (file && fs.existsSync(file.path)) fs.unlinkSync(file.path);
        throw err;
      }
    }

    // Determine content type
    let contentType = 'doc';
    if (file.mimetype.includes('video')) contentType = 'video';
    else if (file.mimetype.includes('pdf')) contentType = 'pdf';
    else if (file.mimetype.includes('presentation') || file.mimetype.includes('powerpoint')) contentType = 'ppt';

    // Save metadata to database
    const content = await db.lMSContent.create({
      data: {
        batchId,
        title: finalTitle,
        description,
        contentType,
        category: folderType || 'Additional Study Material',
        moduleName,
        driveFileId: driveResult ? driveResult.fileId : null,
        driveWebViewLink: driveResult ? driveResult.webViewLink : null,
        localFileUrl: localFileUrl
      }
    });

    res.status(201).json(content);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to upload content' });
  }
});

// Edit content
router.put('/mentor/content/:contentId', authenticateMentor, async (req, res) => {
  try {
    const { title, moduleName } = req.body;
    const content = await db.lMSContent.update({
      where: { id: String(req.params.contentId) },
      data: { title, moduleName }
    });
    res.json(content);
  } catch (err) {
    res.status(500).json({ error: 'Failed to update content' });
  }
});

// Direct Delete Content (No approval required, deletes from Drive and Database instantly!)
router.delete('/mentor/content/:contentId', authenticateMentor, async (req, res) => {
  try {
    const contentId = String(req.params.contentId);
    const content = await db.lMSContent.findUnique({
      where: { id: contentId },
      include: { batch: true }
    });

    if (!content) {
      return res.status(404).json({ error: 'Content not found' });
    }

    // 1. Delete the file from Cloudflare R2 or Google Drive if it exists
    if (content.driveFileId) {
      try {
        if (content.batch.storageType === 'r2') {
          await deleteFromR2(content.driveFileId);
        } else {
          await deleteDriveFile(content.driveFileId);
        }
      } catch (remoteErr) {
        console.error("Failed to delete file from remote storage:", remoteErr);
      }
    }

    // 2. Delete the record from database
    await db.lMSContent.delete({
      where: { id: contentId }
    });

    res.json({ success: true, message: 'Content deleted completely from Google Drive and database' });
  } catch (err) {
    console.error("Direct delete error:", err);
    res.status(500).json({ error: 'Failed to delete content directly' });
  }
});

// --------------------------------------------------------
// ADMIN LMS MANAGEMENT
// --------------------------------------------------------

router.get('/admin/lms/delete-requests', async (req, res) => {
  // Ideally protect with authenticateAdmin, but using same router for simplicity or ensure admin auth
  try {
    const requests = await db.contentDeleteRequest.findMany({
      where: { status: 'pending' },
      include: {
        content: true,
        mentor: { select: { email: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    res.json(requests);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch delete requests' });
  }
});

router.put('/admin/lms/delete-requests/:id/approve', async (req, res) => {
  try {
    const request = await db.contentDeleteRequest.findUnique({
      where: { id: String(req.params.id) },
      include: { content: { include: { batch: true } } }
    });
    
    if (!request || request.status !== 'pending') {
      return res.status(400).json({ error: 'Invalid or already processed request' });
    }

    // Delete from Drive or R2
    if (request.content.driveFileId) {
      try {
        if (request.content.batch.storageType === 'r2') {
          await deleteFromR2(request.content.driveFileId);
        } else {
          await deleteDriveFile(request.content.driveFileId);
        }
      } catch (remoteErr) {
        console.error("Failed to delete file from remote storage:", remoteErr);
      }
    }

    // Delete from DB
    await db.lMSContent.delete({ where: { id: request.content.id } });
    
    // Update request status
    const updated = await db.contentDeleteRequest.update({
      where: { id: request.id },
      data: { status: 'approved' }
    });

    res.json({ success: true, updated });
  } catch (err) {
    console.error("Delete approve error:", err);
    res.status(500).json({ error: 'Failed to approve delete request' });
  }
});

router.put('/admin/lms/delete-requests/:id/reject', async (req, res) => {
  try {
    const updated = await db.contentDeleteRequest.update({
      where: { id: String(req.params.id) },
      data: { status: 'rejected' }
    });
    res.json({ success: true, updated });
  } catch (err) {
    res.status(500).json({ error: 'Failed to reject delete request' });
  }
});

// --------------------------------------------------------
// LIVE CLASS & NOTIFICATION ROUTES
// --------------------------------------------------------

// Schedule a live session (or multiple if recurring)
router.post('/mentor/schedule-session', authenticateMentor, async (req, res) => {
  try {
    const { batchId, title, sessionTime, startDate, endDate, isRecurring, recurrenceType } = req.body;
    if (!batchId || !sessionTime || !startDate) return res.status(400).json({ error: 'Missing required fields' });

    let sessions = [];
    let currentDate = new Date(startDate);
    let lastDate = isRecurring && endDate ? new Date(endDate) : new Date(startDate);

    // Safety limit to avoid infinite loops (max 365 days)
    const MAX_DAYS = 365;
    let daysCount = 0;

    while (currentDate <= lastDate && daysCount < MAX_DAYS) {
      const dayOfWeek = currentDate.getDay(); // 0 = Sunday, 6 = Saturday
      
      // Skip weekends (Saturday and Sunday) only for recurring schedules
      if (!isRecurring || (dayOfWeek !== 0 && dayOfWeek !== 6)) {
        sessions.push({
          batchId: String(batchId),
          title: title || 'Live Class',
          sessionDate: new Date(currentDate),
          sessionTime,
          status: 'upcoming',
          mentorId: req.admin.adminId
        });
      }

      if (!isRecurring) break;
      
      if (recurrenceType === 'weekly') {
        currentDate.setDate(currentDate.getDate() + 7);
      } else { // default daily
        currentDate.setDate(currentDate.getDate() + 1);
      }
      daysCount++;
    }

    const createdSessions = await db.$transaction(
      sessions.map(s => db.classSession.create({ data: s }))
    );

    res.status(201).json({ message: 'Sessions scheduled successfully', count: createdSessions.length });
  } catch (err) {
    console.error('Schedule Error:', err);
    res.status(500).json({ error: 'Failed to schedule sessions' });
  }
});

// Go Live: Update session status and send notifications
router.post('/mentor/session/:id/live', authenticateMentor, async (req, res) => {
  try {
    const sessionId = String(req.params.id);
    const session = await db.classSession.update({
      where: { id: sessionId },
      data: { status: 'live' },
      include: { batch: { include: { enrollments: true } } }
    });

    // Notify all enrolled students
    if (session.batch && session.batch.enrollments) {
      const notifications = session.batch.enrollments.map(e => ({
        userId: e.userId,
        title: '🔴 Live Session Started',
        message: `Your class "${session.title}" has started. Join now!`
      }));

      if (notifications.length > 0) {
        await db.notification.createMany({ data: notifications });
      }
    }

    res.json(session);
  } catch (err) {
    console.error('Go Live Error:', err);
    res.status(500).json({ error: 'Failed to go live' });
  }
});


// Get Live Sessions for a specific batch (Mentor View)
router.get('/mentor/batches/:batchId/live-sessions', authenticateMentor, async (req, res) => {
  try {
    const batchId = String(req.params.batchId);
    const sessions = await db.classSession.findMany({
      where: { batchId },
      orderBy: { sessionDate: 'asc' }
    });
    res.json(sessions);
  } catch (err) {
    console.error("Mentor fetch live sessions error:", err);
    res.status(500).json({ error: 'Failed to fetch live sessions' });
  }
});

// Admin Download All Batch Content as ZIP
router.get('/admin/batches/:batchId/download-all', async (req, res) => {
  try {
    // Note: Authentication should be ideally enforced, 
    // assuming it's protected by Nginx or a global admin middleware for /api/admin
    const batchId = String(req.params.batchId);
    
    const batch = await db.batch.findUnique({
      where: { id: batchId }
    });
    
    if (!batch) {
      return res.status(404).json({ error: 'Batch not found' });
    }

    const contents = await db.lMSContent.findMany({
      where: { batchId }
    });

    if (contents.length === 0) {
      return res.status(404).json({ error: 'No content found for this batch' });
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${batch.batchName.replace(/[^a-zA-Z0-9_-]/g, '_')}_content.zip"`);

    const archive = archiver('zip', {
      zlib: { level: 5 } // Standard compression
    });

    archive.on('error', function(err) {
      console.error('Archiver error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to generate ZIP file' });
      }
    });

    archive.pipe(res);

    for (const content of contents) {
      let ext = content.title.includes('.') ? '' : '.ext'; // Rough fallback, though original filenames are usually better
      if (content.contentType === 'video') ext = '.mp4';
      else if (content.contentType === 'pdf') ext = '.pdf';
      else if (content.contentType === 'ppt') ext = '.pptx';
      else if (content.contentType === 'doc') ext = '.docx';
      
      const safeTitle = content.title.replace(/[^a-zA-Z0-9_\-\.\s]/g, '_');
      const filename = `${content.moduleName}/${content.category}/${safeTitle}${ext}`;

      if (content.localFileUrl) {
        const localPath = path.join(__dirname, '..', content.localFileUrl);
        if (fs.existsSync(localPath)) {
          archive.file(localPath, { name: filename });
        }
      } else if (content.driveFileId) {
        try {
          if (batch.storageType === 'r2') {
            const stream = await getFileStreamFromR2(content.driveFileId);
            archive.append(stream, { name: filename });
          } else {
            const stream = await getDriveFileStream(content.driveFileId);
            archive.append(stream, { name: filename });
          }
        } catch (streamErr) {
          console.error(`Failed to fetch remote file ${content.driveFileId}:`, streamErr.message);
        }
      }
    }

    await archive.finalize();
  } catch (err) {
    console.error('Download All Error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to process download request' });
    }
  }
});

module.exports = router;
