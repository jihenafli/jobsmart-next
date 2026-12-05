// ============================================
// ROUTES — JobSmart AI OS v4 (NO PAYWALL)
// ============================================

const express  = require('express');
const multer   = require('multer');
const jwt      = require('jsonwebtoken');
const mongoose = require('mongoose');
const { extractText, ExtractError, MIME, MAX_SIZE_BYTES } = require('../services/fileExtract');
const cvStore = require('../services/cvStore');
const cvPolicy = require('../services/cvPolicy');

const User = require('../models/User');
const { CV, Application } = require('../models/models');

const ResumeAgent    = require('../agents/ResumeAgent');
const HunterAgent    = require('../agents/HunterAgent');
const ApplyAgent     = require('../agents/ApplyAgent');
const EmailAgent     = require('../agents/EmailAgent');
const CoachAgent     = require('../agents/CoachAgent');
const InterviewAgent = require('../agents/InterviewAgent');
const { verifyEmail, isDisposableDomain } = require('../agents/emailVerify');


// ============================================
// AUTH MIDDLEWARE
// ============================================

const auth = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Non authentifié' });
    const { userId } = jwt.verify(token, process.env.JWT_SECRET);
    req.user = await User.findById(userId).select('-password');
    if (!req.user) return res.status(401).json({ error: 'Introuvable' });
    next();
  } catch {
    res.status(401).json({ error: 'Token invalide' });
  }
};


// ============================================
// HELPERS
// ============================================

const sign = id =>
  jwt.sign({ userId: id }, process.env.JWT_SECRET, { expiresIn: '30d' });

const fmt = u => ({
  id:      u._id,
  name:    u.name,
  email:   u.email,
  country: u.country,
  level:   u.level,
  domain:  u.domain,
});


// ============================================
// MULTER CONFIG
// ============================================

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SIZE_BYTES },
  fileFilter: (req, file, cb) => {
    const ext = String(file.originalname || '').toLowerCase();
    const okExt = ext.endsWith('.pdf') || ext.endsWith('.docx');
    const okMime = [MIME.PDF, MIME.DOCX, MIME.OCTET].includes(file.mimetype);
    if (okExt && okMime) return cb(null, true);
    return cb(new ExtractError('UNSUPPORTED_TYPE', 'Format non supporté (PDF ou DOCX uniquement)'));
  }
});


// Run CV state changes in a transaction when the deployment supports it.
// This prevents concurrent activations from leaving multiple active CVs.
async function runInCVTransaction(work) {
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(work);
  } finally {
    await session.endSession();
  }
}

// ============================================
// ROUTERS
// ============================================

const authRouter = express.Router();
const cvRouter   = express.Router();
const jobsRouter = express.Router();
const appRouter  = express.Router();
const payRouter  = express.Router();


// ============================================
// AUTH
// ============================================

authRouter.post('/register', async (req, res) => {
  try {
    const { name, email, password, country, level, domain } = req.body;
    if (!name || !email || !password)
      return res.status(400).json({ error: 'Champs manquants' });
    if (await User.findOne({ email }))
      return res.status(400).json({ error: 'Email déjà utilisé' });
    const user = await User.create({
      name, email, password,
      country: country || 'TN',
      level:   level   || 'junior',
      domain:  domain  || ''
    });
    EmailAgent.sendWelcome({ to: email, name }).catch(console.error);
    res.status(201).json({ token: sign(user._id), user: fmt(user) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

authRouter.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email });
    if (!user || !(await user.comparePassword(password)))
      return res.status(401).json({ error: 'Email ou mot de passe incorrect' });
    res.json({ token: sign(user._id), user: fmt(user) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

authRouter.get('/me', auth, (req, res) => {
  res.json({ user: fmt(req.user) });
});

authRouter.get('/test', (req, res) => {
  res.json({ message: 'Auth route OK' });
});


// ============================================
// CV
// ============================================

cvRouter.post('/upload', auth, upload.single('cv'), async (req, res) => {
  try {
    if (!req.file)
      return res.status(400).json({ error: 'Aucun fichier' });
    let text;
    try {
      ({ text } = await extractText({
        buffer: req.file.buffer,
        mimetype: req.file.mimetype,
        originalname: req.file.originalname,
      }));
    } catch (e) {
      if (e instanceof ExtractError) return res.status(400).json({ error: e.message });
      throw e;
    }

    const fileType = cvPolicy.fileTypeOf(req.file.originalname);

    // Analysis must succeed BEFORE the CV becomes active.
    let analysis;
    try {
      analysis = await ResumeAgent.analyze(text);
    } catch (e) {
      // Record a failed version for history; never activates it.
      try {
        await CV.create({
          userId: req.user._id, originalName: req.file.originalname, rawText: text,
          fileType, fileSize: req.file.size, status: 'failed', active: false, uploadedAt: new Date(),
        });
      } catch { /* history is best-effort */ }
      return res.status(422).json({ error: 'Analyse du CV échouée', code: 'CV_ANALYSIS_FAILED' });
    }

    // Persist the original file in GridFS.
    let fileId;
    try {
      fileId = await cvStore.putFile({
        buffer: req.file.buffer,
        filename: req.file.originalname,
        contentType: req.file.mimetype,
        metadata: { userId: String(req.user._id) },
      });
    } catch (e) {
      return res.status(507).json({ error: 'Stockage indisponible', code: 'STORAGE_FAILED' });
    }

    // Activate the new version; previous versions are kept but deactivated.
    const cv = await runInCVTransaction(async (session) => {
      await CV.updateMany({ userId: req.user._id, active: true }, { active: false }, { session });
      return CV.create({
        userId:       req.user._id,
        originalName: req.file.originalname,
        rawText:      text,
        fileId,
        fileType,
        fileSize:     req.file.size,
        status:       'active',
        active:       true,
        uploadedAt:   new Date(),
        analysis,
      }, { session });
    });

    const io = req.app.get('io');
    if (io) io.to(req.user._id.toString()).emit('agent:done', {
      agent: 'Resume Agent', message: 'CV analysé'
    });
    const payload = cv && typeof cv.toObject === 'function' ? cv.toObject() : cv;
    res.json({ ...(payload || {}), cvId: cv._id, analysis, status: cv.status });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Active CV for the authenticated user (409 CV_REQUIRED when none).
async function activeCVOrFail(req, res) {
  const active = await CV.find({ userId: req.user._id, status: 'active', active: true })
    .sort({ uploadedAt: -1, createdAt: -1 });
  const cv = cvPolicy.pickActive(active);
  if (!cv) {
    res.status(409).json({ error: 'Aucun CV actif. Uploadez votre CV pour activer cette fonctionnalité.', code: 'CV_REQUIRED' });
    return null;
  }
  const duplicates = cvPolicy.duplicateActiveIds(active, cv);
  if (duplicates.length) {
    await CV.updateMany({ _id: { $in: duplicates } }, { active: false });
  }
  return cv;
}

cvRouter.get('/my', auth, async (req, res) => {
  try {
    const cv = await activeCVOrFail(req, res);
    if (!cv) return;
    res.json(cv);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// List all CV versions (metadata only, never file bytes).
cvRouter.get('/versions', auth, async (req, res) => {
  try {
    const versions = await CV.find({ userId: req.user._id })
      .select('originalName fileType fileSize status active uploadedAt createdAt')
      .sort({ uploadedAt: -1, createdAt: -1 });
    res.json(versions);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Download an owned CV's original file (never public).
cvRouter.get('/:id/download', auth, async (req, res) => {
  try {
    const cv = await CV.findOne({ _id: req.params.id, userId: req.user._id });
    if (!cv) return res.status(404).json({ error: 'CV introuvable' });
    if (!cv.fileId) return res.status(404).json({ error: 'Fichier indisponible' });
    const safe = String(cv.originalName || 'cv').replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Type', cv.fileType === 'pdf' ? MIME.PDF : MIME.DOCX);
    res.setHeader('Content-Disposition', `attachment; filename="${safe}"`);
    cvStore.openDownloadStream(cv.fileId).on('error', () => res.status(500).end()).pipe(res);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Set a successfully processed, owned CV as active.
cvRouter.post('/:id/activate', auth, async (req, res) => {
  try {
    const cv = await CV.findOne({ _id: req.params.id, userId: req.user._id });
    if (!cv) return res.status(404).json({ error: 'CV introuvable' });
    if (!cvPolicy.isUsable(cv)) return res.status(409).json({ error: 'CV non exploitable', code: 'CV_NOT_READY' });
    await runInCVTransaction(async (session) => {
      await CV.updateMany({ userId: req.user._id, active: true }, { active: false }, { session });
      await CV.findByIdAndUpdate(cv._id, { active: true }, { session });
    });
    cv.active = true;
    res.json({ cvId: cv._id, status: cv.status });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Delete an owned CV version (file + metadata). Never auto-deletes others.
cvRouter.delete('/:id', auth, async (req, res) => {
  try {
    const cv = await CV.findOne({ _id: req.params.id, userId: req.user._id });
    if (!cv) return res.status(404).json({ error: 'CV introuvable' });
    if (cv.fileId) {
      try {
        await cvStore.deleteFile(cv.fileId);
      } catch {
        return res.status(500).json({ error: 'Suppression du fichier impossible', code: 'STORAGE_DELETE_FAILED' });
      }
    }
    await cv.deleteOne();
    res.json({ deleted: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// Map multer/extraction errors to JSON responses (never leak HTML/stack).
cvRouter.use((err, req, res, next) => {
  if (err instanceof ExtractError) return res.status(400).json({ error: err.message });
  if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Fichier trop volumineux (max 20 Mo)' });
  next(err);
});

// ============================================
// JOB SEARCH
// ============================================

jobsRouter.post('/search', auth, async (req, res) => {
  try {
    const cv = await activeCVOrFail(req, res);
    if (!cv) return;

    const jobTitles = cv.analysis?.jobTitles?.slice(0, 3) || ['Développeur'];

    const io = req.app.get('io');
    if (io) io.to(req.user._id.toString()).emit('agent:start', {
      agent: 'Hunter Agent', message: `Recherche: ${jobTitles.join(', ')}`
    });

    const rawJobs = await HunterAgent.search(jobTitles, req.body.country || 'TN', cv.analysis);

    const scored = await Promise.all(
      rawJobs.map(async job => {
        const match = await HunterAgent.scoreMatch(cv.analysis, job);
        return { ...job, matchScore: match.score ?? 60, matchDetails: match };
      })
    );

    if (io) io.to(req.user._id.toString()).emit('agent:done', {
      agent: 'Hunter Agent', message: `${scored.length} offres trouvées`
    });

    res.json({ total: scored.length, jobs: scored });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// ============================================
// APPLICATIONS — accès illimité, sans paywall
// ============================================

appRouter.post('/generate', auth, async (req, res) => {
  try {
    const cv = await activeCVOrFail(req, res);
    if (!cv) return;
    const coverLetter = await ApplyAgent.generateLetter(cv.analysis, req.body.job);
    res.json({ coverLetter });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

appRouter.post('/send', auth, async (req, res) => {
  try {
    const { job, coverLetter, recipientEmail } = req.body;
    const user = req.user;

    let to = null;

    // companyEmail / companyEmailVerified come from the client in req.body.job
    // and must NEVER be trusted. Only an explicitly supplied recipientEmail is
    // accepted, after syntax + disposable-domain validation.
    if (recipientEmail) {
      const { syntaxValid } = verifyEmail(recipientEmail);
      if (!syntaxValid) {
        return res.status(400).json({ error: `Email invalide : "${recipientEmail}" — vérifiez l'adresse saisie` });
      }
      if (isDisposableDomain(recipientEmail)) {
        return res.status(400).json({ error: `Email non accepté : "${recipientEmail}" — domaine non autorisé` });
      }
      to = recipientEmail.trim();
    }

    if (!to) {
      return res.status(400).json({ error: 'Aucun destinataire valide fourni' });
    }

    const cv = await activeCVOrFail(req, res);
    if (!cv) return;
    const cvBuffer = cv.fileId ? await cvStore.readFile(cv.fileId) : (cv.pdfBuffer || null);

    if (to) {
      await EmailAgent.sendApplication({
        to,
        candidateName:  user.name,
        candidateEmail: user.email,
        jobTitle:       job.title,
        company:        job.company,
        coverLetter,
        cvBuffer,
        cvFileName: cv.originalName || `CV_${user.name.replace(/\s+/g, '_')}.pdf`,
      });
    }

    await Application.create({
      userId:      user._id,
      job,
      matchScore:  job?.matchScore,
      coverLetter,
      status:      'sent',
      emailSentAt: to ? new Date() : null,
    });

    const io = req.app.get('io');
    if (io) io.to(user._id.toString()).emit('agent:done', {
      agent:   'Email Agent',
      message: to ? `Candidature envoyée à ${job.company}` : 'Candidature enregistrée'
    });

    res.json({
      message:   to ? `Candidature envoyée à ${to}` : "Candidature enregistrée (pas d'email disponible)",
      emailSent: !!to,
    });
  } catch (e) {
    console.error('❌ Erreur /send:', e.message);
    res.status(500).json({ error: e.message });
  }
});

appRouter.get('/', auth, async (req, res) => {
  try {
    const apps = await Application.find({ userId: req.user._id })
      .sort({ createdAt: -1 }).limit(50);
    res.json(apps);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// ============================================
// COACH
// ============================================

appRouter.post('/coach', auth, async (req, res) => {
  try {
    const cv   = await activeCVOrFail(req, res);
    if (!cv) return;
    const apps = await Application.find({ userId: req.user._id });
    const plan     = await CoachAgent.generateCareerPlan(cv?.analysis || {}, req.body.targetRole);
    const insights = await CoachAgent.analyzeApplications(apps);
    res.json({ plan, insights });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// ============================================
// INTERVIEW
// ============================================

appRouter.post('/interview/questions', auth, async (req, res) => {
  try {
    const cv = await activeCVOrFail(req, res);
    if (!cv) return;
    const questions = await InterviewAgent.generateQuestions(
      cv?.analysis || {}, req.body.job, req.body.type
    );
    res.json(questions);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

appRouter.post('/interview/evaluate', auth, async (req, res) => {
  try {
    const { question, answer } = req.body;
    const cv = await activeCVOrFail(req, res);
    if (!cv) return;
    const evaluation = await InterviewAgent.evaluateAnswer(
      question, answer, cv?.analysis || {}
    );
    res.json(evaluation);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// ============================================
// PAYMENTS — désactivé
// ============================================

payRouter.post('/create-checkout', (req, res) => {
  res.status(410).json({ error: 'Paiements désactivés' });
});


// ============================================
// EXPORT
// ============================================

module.exports = { authRouter, cvRouter, jobsRouter, appRouter, payRouter };





// // ============================================
// // ROUTES — JobSmart AI OS v4 (NO PAYWALL)
// // ============================================

// const express  = require('express');
// const multer   = require('multer');
// const pdfParse = require('pdf-parse');
// const jwt      = require('jsonwebtoken');

// const User = require('../models/User');
// const { CV, Application } = require('../models/models');

// const ResumeAgent    = require('../agents/ResumeAgent');
// const HunterAgent    = require('../agents/HunterAgent');
// const ApplyAgent     = require('../agents/ApplyAgent');
// const EmailAgent     = require('../agents/EmailAgent');
// const CoachAgent     = require('../agents/CoachAgent');
// const InterviewAgent = require('../agents/InterviewAgent');


// // ============================================
// // AUTH MIDDLEWARE
// // ============================================

// const auth = async (req, res, next) => {
//   try {
//     const token = req.headers.authorization?.split(' ')[1];
//     if (!token) return res.status(401).json({ error: 'Non authentifié' });
//     const { userId } = jwt.verify(token, process.env.JWT_SECRET);
//     req.user = await User.findById(userId).select('-password');
//     if (!req.user) return res.status(401).json({ error: 'Introuvable' });
//     next();
//   } catch {
//     res.status(401).json({ error: 'Token invalide' });
//   }
// };


// // ============================================
// // HELPERS
// // ============================================

// const sign = id =>
//   jwt.sign({ userId: id }, process.env.JWT_SECRET, { expiresIn: '30d' });

// const fmt = u => ({
//   id:      u._id,
//   name:    u.name,
//   email:   u.email,
//   country: u.country,
//   level:   u.level,
//   domain:  u.domain,
// });


// // ============================================
// // MULTER CONFIG
// // ============================================

// const upload = multer({
//   storage: multer.memoryStorage(),
//   limits: { fileSize: 20 * 1024 * 1024 },
//   fileFilter: (req, file, cb) =>
//     file.mimetype === 'application/pdf'
//       ? cb(null, true)
//       : cb(new Error('PDF uniquement'))
// });


// // ============================================
// // ROUTERS
// // ============================================

// const authRouter = express.Router();
// const cvRouter   = express.Router();
// const jobsRouter = express.Router();
// const appRouter  = express.Router();
// const payRouter  = express.Router();


// // ============================================
// // AUTH
// // ============================================

// authRouter.post('/register', async (req, res) => {
//   try {
//     const { name, email, password, country, level, domain } = req.body;
//     if (!name || !email || !password)
//       return res.status(400).json({ error: 'Champs manquants' });
//     if (await User.findOne({ email }))
//       return res.status(400).json({ error: 'Email déjà utilisé' });
//     const user = await User.create({
//       name, email, password,
//       country: country || 'TN',
//       level:   level   || 'junior',
//       domain:  domain  || ''
//     });
//     EmailAgent.sendWelcome({ to: email, name }).catch(console.error);
//     res.status(201).json({ token: sign(user._id), user: fmt(user) });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });

// authRouter.post('/login', async (req, res) => {
//   try {
//     const { email, password } = req.body;
//     const user = await User.findOne({ email });
//     if (!user || !(await user.comparePassword(password)))
//       return res.status(401).json({ error: 'Email ou mot de passe incorrect' });
//     res.json({ token: sign(user._id), user: fmt(user) });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });

// authRouter.get('/me', auth, (req, res) => {
//   res.json({ user: fmt(req.user) });
// });

// authRouter.get('/test', (req, res) => {
//   res.json({ message: 'Auth route OK' });
// });


// // ============================================
// // CV
// // ============================================

// cvRouter.post('/upload', auth, upload.single('cv'), async (req, res) => {
//   try {
//     if (!req.file)
//       return res.status(400).json({ error: 'Aucun fichier' });
//     const { text } = await pdfParse(req.file.buffer);
//     if (!text || text.trim().length < 30)
//       return res.status(400).json({ error: 'CV illisible' });
//     const analysis = await ResumeAgent.analyze(text);
//     const cv = await CV.create({
//       userId:       req.user._id,
//       originalName: req.file.originalname,
//       rawText:      text,
//       pdfBuffer:    req.file.buffer,
//       analysis
//     });
//     const io = req.app.get('io');
//     if (io) io.to(req.user._id.toString()).emit('agent:done', {
//       agent: 'Resume Agent', message: 'CV analysé'
//     });
//     res.json({ cvId: cv._id, analysis });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });

// cvRouter.get('/my', auth, async (req, res) => {
//   try {
//     const cv = await CV.findOne({ userId: req.user._id }).sort({ createdAt: -1 });
//     if (!cv) return res.status(404).json({ error: 'Aucun CV' });
//     res.json(cv);
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });


// // ============================================
// // JOB SEARCH
// // ============================================

// jobsRouter.post('/search', auth, async (req, res) => {
//   try {
//     const cv = await CV.findOne({ userId: req.user._id }).sort({ createdAt: -1 });
//     if (!cv) return res.status(404).json({ error: "Upload ton CV d'abord" });

//     const jobTitles = cv.analysis?.jobTitles?.slice(0, 3) || ['Développeur'];

//     const io = req.app.get('io');
//     if (io) io.to(req.user._id.toString()).emit('agent:start', {
//       agent: 'Hunter Agent', message: `Recherche: ${jobTitles.join(', ')}`
//     });

//     const rawJobs = await HunterAgent.search(jobTitles, req.body.country || 'TN');

//     const scored = await Promise.all(
//       rawJobs.map(async job => {
//         const match = await HunterAgent.scoreMatch(cv.analysis, job);
//         return { ...job, matchScore: match.score || 60 };
//       })
//     );

//     if (io) io.to(req.user._id.toString()).emit('agent:done', {
//       agent: 'Hunter Agent', message: `${scored.length} offres trouvées`
//     });

//     res.json({ total: scored.length, jobs: scored });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });


// // ============================================
// // APPLICATIONS — accès illimité, sans paywall
// // ============================================

// appRouter.post('/generate', auth, async (req, res) => {
//   try {
//     const cv = await CV.findOne({ userId: req.user._id }).sort({ createdAt: -1 });
//     if (!cv) return res.status(404).json({ error: 'CV introuvable' });
//     const coverLetter = await ApplyAgent.generateLetter(cv.analysis, req.body.job);
//     res.json({ coverLetter });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });

// appRouter.post('/send', auth, async (req, res) => {
//   try {
//     const { job, coverLetter, recipientEmail } = req.body;
//     const user = req.user;

//     const to = recipientEmail || job?.companyEmail;

//     console.log('📧 to =', to);

//     const cv = await CV.findOne({ userId: user._id }).sort({ createdAt: -1 });

//     if (to) {
//       await EmailAgent.sendApplication({
//         to,
//         candidateName:  user.name,
//         candidateEmail: user.email,
//         jobTitle:       job.title,
//         company:        job.company,
//         coverLetter,
//         cvBuffer:   cv?.pdfBuffer || null,
//         cvFileName: cv?.originalName || `CV_${user.name.replace(/\s+/g, '_')}.pdf`,
//       });
//     }

//     await Application.create({
//       userId:      user._id,
//       job,
//       matchScore:  job?.matchScore,
//       coverLetter,
//       status:      'sent',
//       emailSentAt: to ? new Date() : null,
//     });

//     const io = req.app.get('io');
//     if (io) io.to(user._id.toString()).emit('agent:done', {
//       agent:   'Email Agent',
//       message: to ? `Candidature envoyée à ${job.company}` : 'Candidature enregistrée'
//     });

//     res.json({
//       message:   to ? `Candidature envoyée à ${to}` : "Candidature enregistrée (pas d'email disponible)",
//       emailSent: !!to,
//     });
//   } catch (e) {
//     console.error('❌ Erreur /send:', e.message);
//     res.status(500).json({ error: e.message });
//   }
// });

// appRouter.get('/', auth, async (req, res) => {
//   try {
//     const apps = await Application.find({ userId: req.user._id })
//       .sort({ createdAt: -1 }).limit(50);
//     res.json(apps);
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });


// // ============================================
// // COACH
// // ============================================

// appRouter.post('/coach', auth, async (req, res) => {
//   try {
//     const cv   = await CV.findOne({ userId: req.user._id }).sort({ createdAt: -1 });
//     const apps = await Application.find({ userId: req.user._id });
//     const plan     = await CoachAgent.generateCareerPlan(cv?.analysis || {}, req.body.targetRole);
//     const insights = await CoachAgent.analyzeApplications(apps);
//     res.json({ plan, insights });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });


// // ============================================
// // INTERVIEW
// // ============================================

// appRouter.post('/interview/questions', auth, async (req, res) => {
//   try {
//     const cv = await CV.findOne({ userId: req.user._id }).sort({ createdAt: -1 });
//     const questions = await InterviewAgent.generateQuestions(
//       cv?.analysis || {}, req.body.job, req.body.type
//     );
//     res.json(questions);
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });

// appRouter.post('/interview/evaluate', auth, async (req, res) => {
//   try {
//     const { question, answer } = req.body;
//     const cv = await CV.findOne({ userId: req.user._id }).sort({ createdAt: -1 });
//     const evaluation = await InterviewAgent.evaluateAnswer(
//       question, answer, cv?.analysis || {}
//     );
//     res.json(evaluation);
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });


// // ============================================
// // PAYMENTS — désactivé
// // ============================================

// payRouter.post('/create-checkout', (req, res) => {
//   res.status(410).json({ error: 'Paiements désactivés' });
// });


// // ============================================
// // EXPORT
// // ============================================

// module.exports = { authRouter, cvRouter, jobsRouter, appRouter, payRouter };


// // ============================================
// // ROUTES — JobSmart AI OS v4 (NO PAYWALL)
// // ============================================

// const express  = require('express');
// const multer   = require('multer');
// const pdfParse = require('pdf-parse');
// const jwt      = require('jsonwebtoken');

// const User = require('../models/User');
// const { CV, Application } = require('../models/models');

// const ResumeAgent    = require('../agents/ResumeAgent');
// const HunterAgent    = require('../agents/HunterAgent');
// const ApplyAgent     = require('../agents/ApplyAgent');
// const EmailAgent     = require('../agents/EmailAgent');
// const CoachAgent     = require('../agents/CoachAgent');
// const InterviewAgent = require('../agents/InterviewAgent');


// // ============================================
// // AUTH MIDDLEWARE
// // ============================================

// const auth = async (req, res, next) => {
//   try {
//     const token = req.headers.authorization?.split(' ')[1];
//     if (!token) return res.status(401).json({ error: 'Non authentifié' });
//     const { userId } = jwt.verify(token, process.env.JWT_SECRET);
//     req.user = await User.findById(userId).select('-password');
//     if (!req.user) return res.status(401).json({ error: 'Introuvable' });
//     next();
//   } catch {
//     res.status(401).json({ error: 'Token invalide' });
//   }
// };


// // ============================================
// // HELPERS
// // ============================================

// const sign = id =>
//   jwt.sign({ userId: id }, process.env.JWT_SECRET, { expiresIn: '30d' });

// const fmt = u => ({
//   id:      u._id,
//   name:    u.name,
//   email:   u.email,
//   country: u.country,
//   level:   u.level,
//   domain:  u.domain,
// });


// // ============================================
// // MULTER CONFIG
// // ============================================

// const upload = multer({
//   storage: multer.memoryStorage(),
//   limits: { fileSize: 20 * 1024 * 1024 },
//   fileFilter: (req, file, cb) =>
//     file.mimetype === 'application/pdf'
//       ? cb(null, true)
//       : cb(new Error('PDF uniquement'))
// });


// // ============================================
// // ROUTERS
// // ============================================

// const authRouter = express.Router();
// const cvRouter   = express.Router();
// const jobsRouter = express.Router();
// const appRouter  = express.Router();
// const payRouter  = express.Router();


// // ============================================
// // AUTH
// // ============================================

// authRouter.post('/register', async (req, res) => {
//   try {
//     const { name, email, password, country, level, domain } = req.body;
//     if (!name || !email || !password)
//       return res.status(400).json({ error: 'Champs manquants' });
//     if (await User.findOne({ email }))
//       return res.status(400).json({ error: 'Email déjà utilisé' });
//     const user = await User.create({
//       name, email, password,
//       country: country || 'TN',
//       level:   level   || 'junior',
//       domain:  domain  || ''
//     });
//     EmailAgent.sendWelcome({ to: email, name }).catch(console.error);
//     res.status(201).json({ token: sign(user._id), user: fmt(user) });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });

// authRouter.post('/login', async (req, res) => {
//   try {
//     const { email, password } = req.body;
//     const user = await User.findOne({ email });
//     if (!user || !(await user.comparePassword(password)))
//       return res.status(401).json({ error: 'Email ou mot de passe incorrect' });
//     res.json({ token: sign(user._id), user: fmt(user) });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });

// authRouter.get('/me', auth, (req, res) => {
//   res.json({ user: fmt(req.user) });
// });

// authRouter.get('/test', (req, res) => {
//   res.json({ message: 'Auth route OK' });
// });


// // ============================================
// // CV
// // ============================================

// cvRouter.post('/upload', auth, upload.single('cv'), async (req, res) => {
//   try {
//     if (!req.file)
//       return res.status(400).json({ error: 'Aucun fichier' });
//     const { text } = await pdfParse(req.file.buffer);
//     if (!text || text.trim().length < 30)
//       return res.status(400).json({ error: 'CV illisible' });
//     const analysis = await ResumeAgent.analyze(text);
//     const cv = await CV.create({
//       userId:       req.user._id,
//       originalName: req.file.originalname,
//       rawText:      text,
//       pdfBuffer:    req.file.buffer,
//       analysis
//     });
//     const io = req.app.get('io');
//     if (io) io.to(req.user._id.toString()).emit('agent:done', {
//       agent: 'Resume Agent', message: 'CV analysé'
//     });
//     res.json({ cvId: cv._id, analysis });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });

// cvRouter.get('/my', auth, async (req, res) => {
//   try {
//     const cv = await CV.findOne({ userId: req.user._id }).sort({ createdAt: -1 });
//     if (!cv) return res.status(404).json({ error: 'Aucun CV' });
//     res.json(cv);
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });


// // ============================================
// // JOB SEARCH
// // ============================================

// jobsRouter.post('/search', auth, async (req, res) => {
//   try {
//     const cv = await CV.findOne({ userId: req.user._id }).sort({ createdAt: -1 });
//     if (!cv) return res.status(404).json({ error: "Upload ton CV d'abord" });

//     const jobTitles = cv.analysis?.jobTitles?.slice(0, 3) || ['Développeur'];

//     const io = req.app.get('io');
//     if (io) io.to(req.user._id.toString()).emit('agent:start', {
//       agent: 'Hunter Agent', message: `Recherche: ${jobTitles.join(', ')}`
//     });

//     const rawJobs = await HunterAgent.search(jobTitles, req.body.country || 'TN');

//     const scored = await Promise.all(
//       rawJobs.map(async job => {
//         const match = await HunterAgent.scoreMatch(cv.analysis, job);
//         return { ...job, matchScore: match.score || 60 };
//       })
//     );

//     if (io) io.to(req.user._id.toString()).emit('agent:done', {
//       agent: 'Hunter Agent', message: `${scored.length} offres trouvées`
//     });

//     res.json({ total: scored.length, jobs: scored });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });


// // ============================================
// // APPLICATIONS — accès illimité, sans paywall
// // ============================================

// appRouter.post('/generate', auth, async (req, res) => {
//   try {
//     const cv = await CV.findOne({ userId: req.user._id }).sort({ createdAt: -1 });
//     if (!cv) return res.status(404).json({ error: 'CV introuvable' });
//     const coverLetter = await ApplyAgent.generateLetter(cv.analysis, req.body.job);
//     res.json({ coverLetter });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });

// appRouter.post('/send', auth, async (req, res) => {
//   try {
//     const { job, coverLetter, recipientEmail } = req.body;
//     const user = req.user;

//     const to = recipientEmail || job?.companyEmail;

//     console.log('📧 to =', to);

//     const cv = await CV.findOne({ userId: user._id }).sort({ createdAt: -1 });

//     if (to) {
//       await EmailAgent.sendApplication({
//         to,
//         candidateName:  user.name,
//         candidateEmail: user.email,
//         jobTitle:       job.title,
//         company:        job.company,
//         coverLetter,
//         cvBuffer:   cv?.pdfBuffer || null,
//         cvFileName: cv?.originalName || `CV_${user.name.replace(/\s+/g, '_')}.pdf`,
//       });
//     }

//     await Application.create({
//       userId:      user._id,
//       job,
//       matchScore:  job?.matchScore,
//       coverLetter,
//       status:      'sent',
//       emailSentAt: to ? new Date() : null,
//     });

//     const io = req.app.get('io');
//     if (io) io.to(user._id.toString()).emit('agent:done', {
//       agent:   'Email Agent',
//       message: to ? `Candidature envoyée à ${job.company}` : 'Candidature enregistrée'
//     });

//     res.json({
//       message:   to ? `Candidature envoyée à ${to}` : "Candidature enregistrée (pas d'email disponible)",
//       emailSent: !!to,
//     });
//   } catch (e) {
//     console.error('❌ Erreur /send:', e.message);
//     res.status(500).json({ error: e.message });
//   }
// });

// appRouter.get('/', auth, async (req, res) => {
//   try {
//     const apps = await Application.find({ userId: req.user._id })
//       .sort({ createdAt: -1 }).limit(50);
//     res.json(apps);
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });


// // ============================================
// // COACH
// // ============================================

// appRouter.post('/coach', auth, async (req, res) => {
//   try {
//     const cv   = await CV.findOne({ userId: req.user._id }).sort({ createdAt: -1 });
//     const apps = await Application.find({ userId: req.user._id });
//     const plan     = await CoachAgent.generateCareerPlan(cv?.analysis || {}, req.body.targetRole);
//     const insights = await CoachAgent.analyzeApplications(apps);
//     res.json({ plan, insights });
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });


// // ============================================
// // INTERVIEW
// // ============================================

// appRouter.post('/interview/questions', auth, async (req, res) => {
//   try {
//     const cv = await CV.findOne({ userId: req.user._id }).sort({ createdAt: -1 });
//     const questions = await InterviewAgent.generateQuestions(
//       cv?.analysis || {}, req.body.job, req.body.type
//     );
//     res.json(questions);
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });

// appRouter.post('/interview/evaluate', auth, async (req, res) => {
//   try {
//     const { question, answer } = req.body;
//     const cv = await CV.findOne({ userId: req.user._id }).sort({ createdAt: -1 });
//     const evaluation = await InterviewAgent.evaluateAnswer(
//       question, answer, cv?.analysis || {}
//     );
//     res.json(evaluation);
//   } catch (e) {
//     res.status(500).json({ error: e.message });
//   }
// });


// // ============================================
// // PAYMENTS — désactivé
// // ============================================

// payRouter.post('/create-checkout', (req, res) => {
//   res.status(410).json({ error: 'Paiements désactivés' });
// });


// // ============================================
// // EXPORT
// // ============================================

// module.exports = { authRouter, cvRouter, jobsRouter, appRouter, payRouter };