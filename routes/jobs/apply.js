const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { Job, Application, ApplicationDraft, Department, sequelize } = require('../../models');
const { isAuthenticated } = require('../../middleware/auth');
const { isClosed, closedReason } = require('../../utils/jobStatus');
const { isInternalJob, isMubsStaffEmail } = require('../../utils/staffEmail');
const { logStatusChange } = require('../../utils/logStatusChange');
const { upload } = require('../../middleware/upload');
const { sendApplicationReceivedEmail } = require('../../utils/mail');
const { format: formatEAT } = require('../../utils/appTime');

/* ------------------------------------------------------------------ */
/* Helper: safely delete a resume file under public/uploads/resumes    */
/* ------------------------------------------------------------------ */
function resolveAttachmentPath(attachmentUrl) {
  if (!attachmentUrl) return null;
  const filename = path.basename(String(attachmentUrl));
  if (!filename || /[\\/]/.test(filename) || filename.includes('..')) return null;
  return path.join(__dirname, '..', '..', 'public', 'uploads', 'resumes', filename);
}

function deleteResumeFile(attachmentUrl) {
  const filePath = resolveAttachmentPath(attachmentUrl);
  if (!filePath) return;
  if (fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
    } catch (err) {
      console.error('[RESUME FILE DELETE ERROR]', err);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Helper: optional multipart upload wrapper                           */
/* ------------------------------------------------------------------ */
function optionalAttachmentUpload(req, res, next) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!ct.includes('multipart/form-data')) {
    return next();
  }
  upload.single('attachment')(req, res, (err) => {
    if (err) {
      let message = 'Upload failed. Please try again.';
      if (err.code === 'LIMIT_FILE_SIZE') {
        message = 'Attachment must be 10 MB or smaller.';
      } else if (err.message && /file type|mime|extension/i.test(err.message)) {
        message = 'Only PDF, DOC, or DOCX files are allowed.';
      }
      return res.status(400).json({ ok: false, message, field: 'attachment' });
    }
    next();
  });
}

function serializeDraft(draft) {
  if (!draft) return null;
  const filename = draft.attachmentUrl ? path.basename(draft.attachmentUrl) : null;
  return {
    id: draft.id,
    fullName: draft.fullName || '',
    email: draft.email || '',
    phone: draft.phone || '',
    coverLetter: draft.coverLetter || '',
    attachmentUrl: draft.attachmentUrl || null,
    attachmentPreviewUrl: filename ? `/files/resumes/${encodeURIComponent(filename)}` : null,
    attachmentName: draft.attachmentName || null,
    attachmentMime: draft.attachmentMime || null,
    attachmentSize: draft.attachmentSize || null,
    updatedAt: draft.updatedAt,
    updatedAtLabel: draft.updatedAt ? formatEAT(draft.updatedAt) : ''
  };
}

/* ================================================================== */
/* POST /:id/apply/draft — auto-save or manually save draft            */
/* ================================================================== */
router.post(
  '/:id/apply/draft',
  isAuthenticated,
  optionalAttachmentUpload,
  async (req, res) => {
    let oldFileToDelete = null;
    try {
      const job = await Job.findByPk(req.params.id);
      if (!job) {
        if (req.file) deleteResumeFile(req.file.filename);
        return res.status(404).json({ ok: false, message: 'Job not found.' });
      }

      if (isClosed(job)) {
        if (req.file) deleteResumeFile(req.file.filename);
        const reason = closedReason(job);
        return res.status(400).json({
          ok: false,
          message: reason === 'deadline-passed'
            ? 'The application deadline for this job has passed.'
            : 'This job is no longer accepting applications.'
        });
      }

      if (isInternalJob(job) && !isMubsStaffEmail(req.session.user.email)) {
        if (req.file) deleteResumeFile(req.file.filename);
        return res.status(403).json({
          ok: false,
          message: 'This job is advertised internally for MUBS staff only. Please sign in with your MUBS staff email (@mubs.ac.ug) to apply.'
        });
      }

      const alreadySubmitted = await Application.findOne({
        where: { jobId: job.id, userId: req.session.user.id }
      });
      if (alreadySubmitted) {
        if (req.file) deleteResumeFile(req.file.filename);
        return res.status(400).json({
          ok: false,
          message: 'You have already submitted an application for this job.'
        });
      }

      const body = req.body || {};
      const fullName = body.fullName !== undefined ? String(body.fullName).trim().slice(0, 120) : undefined;
      const email = body.email !== undefined ? String(body.email).trim().slice(0, 160) : undefined;
      const phone = body.phone !== undefined ? String(body.phone).trim().slice(0, 30) : undefined;
      const coverLetter = body.coverLetter !== undefined ? String(body.coverLetter).trim() : undefined;
      const removeAttachment = body.removeAttachment === '1' || body.removeAttachment === true || body.removeAttachment === 'true';

      let draft = await ApplicationDraft.findOne({
        where: { jobId: job.id, userId: req.session.user.id }
      });

      if (!draft) {
        draft = await ApplicationDraft.create({
          jobId: job.id,
          userId: req.session.user.id,
          fullName: fullName || null,
          email: email || null,
          phone: phone || null,
          coverLetter: coverLetter || null,
          attachmentUrl: req.file ? `/uploads/resumes/${req.file.filename}` : null,
          attachmentName: req.file ? req.file.originalname : null,
          attachmentMime: req.file ? req.file.mimetype : null,
          attachmentSize: req.file ? req.file.size : null
        });
      } else {
        if (fullName !== undefined) draft.fullName = fullName || null;
        if (email !== undefined) draft.email = email || null;
        if (phone !== undefined) draft.phone = phone || null;
        if (coverLetter !== undefined) draft.coverLetter = coverLetter || null;

        if (req.file) {
          if (draft.attachmentUrl && draft.attachmentUrl !== `/uploads/resumes/${req.file.filename}`) {
            oldFileToDelete = draft.attachmentUrl;
          }
          draft.attachmentUrl = `/uploads/resumes/${req.file.filename}`;
          draft.attachmentName = req.file.originalname;
          draft.attachmentMime = req.file.mimetype;
          draft.attachmentSize = req.file.size;
        } else if (removeAttachment && draft.attachmentUrl) {
          oldFileToDelete = draft.attachmentUrl;
          draft.attachmentUrl = null;
          draft.attachmentName = null;
          draft.attachmentMime = null;
          draft.attachmentSize = null;
        }

        draft.changed('updatedAt', true);
        await draft.save();
      }

      if (oldFileToDelete) {
        deleteResumeFile(oldFileToDelete);
      }

      return res.json({
        ok: true,
        message: 'Draft saved! You can return anytime before the deadline to continue and submit.',
        draft: serializeDraft(draft)
      });
    } catch (err) {
      if (req.file) deleteResumeFile(req.file.filename);
      console.error('[JOBS APPLY DRAFT]', err);
      return res.status(500).json({ ok: false, message: 'Could not save draft. Please try again.' });
    }
  }
);

/* ================================================================== */
/* POST /:id/apply/draft/discard — discard saved draft & its file      */
/* ================================================================== */
router.post('/:id/apply/draft/discard', isAuthenticated, async (req, res) => {
  try {
    const draft = await ApplicationDraft.findOne({
      where: { jobId: req.params.id, userId: req.session.user.id }
    });
    if (!draft) {
      return res.json({ ok: true, message: 'No saved draft found.' });
    }
    const oldUrl = draft.attachmentUrl;
    await draft.destroy();
    if (oldUrl) deleteResumeFile(oldUrl);

    return res.json({ ok: true, message: 'Draft discarded.' });
  } catch (err) {
    console.error('[JOBS APPLY DRAFT DISCARD]', err);
    return res.status(500).json({ ok: false, message: 'Could not discard draft.' });
  }
});

/* ================================================================== */
/* POST /:id/apply — submit application (new file or saved draft file) */
/* ================================================================== */
router.post(
  '/:id/apply',
  isAuthenticated,
  optionalAttachmentUpload,
  async (req, res) => {
    const t = await sequelize.transaction();
    let replacedDraftFile = null;
    try {
      const job = await Job.findByPk(req.params.id, {
        include: [{ model: Department, as: 'department' }],
        transaction: t
      });
      if (!job) {
        await t.rollback();
        if (req.file) deleteResumeFile(req.file.filename);
        return res.status(404).json({ ok: false, message: 'Job not found.' });
      }

      /* ---- Reject if job is closed ---- */
      if (isClosed(job)) {
        await t.rollback();
        if (req.file) deleteResumeFile(req.file.filename);
        const reason = closedReason(job);
        return res.status(400).json({
          ok: false,
          message: reason === 'deadline-passed'
            ? 'The application deadline for this job has passed.'
            : 'This job is no longer accepting applications.'
        });
      }

      /* ---- Internal vacancies: MUBS staff email (@mubs.ac.ug) only ---- */
      if (isInternalJob(job) && !isMubsStaffEmail(req.session.user.email)) {
        await t.rollback();
        if (req.file) deleteResumeFile(req.file.filename);
        return res.status(403).json({
          ok: false,
          message: 'This job is advertised internally for MUBS staff only. Please sign in with your MUBS staff email (@mubs.ac.ug) to apply.',
          field: 'email'
        });
      }

      /* ---- Prevent duplicate applications ---- */
      const existing = await Application.findOne({
        where: { jobId: job.id, userId: req.session.user.id },
        transaction: t
      });

      if (existing) {
        await t.rollback();
        if (req.file) deleteResumeFile(req.file.filename);
        return res.status(400).json({
          ok: false,
          message: 'You have already applied to this job.'
        });
      }

      /* ---- Check for an existing saved draft ---- */
      const existingDraft = await ApplicationDraft.findOne({
        where: { jobId: job.id, userId: req.session.user.id },
        transaction: t
      });

      /* ---- Validate required fields ---- */
      const { fullName, email, phone } = req.body;

      if (!fullName || !fullName.trim() || fullName.trim().length < 3) {
        await t.rollback();
        if (req.file) deleteResumeFile(req.file.filename);
        return res.status(400).json({ ok: false, message: 'Full name is required (at least 3 characters).', field: 'fullName' });
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        await t.rollback();
        if (req.file) deleteResumeFile(req.file.filename);
        return res.status(400).json({ ok: false, message: 'A valid email address is required.', field: 'email' });
      }
      if (isInternalJob(job) && !isMubsStaffEmail(email)) {
        await t.rollback();
        if (req.file) deleteResumeFile(req.file.filename);
        return res.status(400).json({
          ok: false,
          message: 'This job is advertised internally for MUBS staff only. Please use your MUBS staff email (@mubs.ac.ug) to apply.',
          field: 'email'
        });
      }
      if (!phone || !phone.trim()) {
        await t.rollback();
        if (req.file) deleteResumeFile(req.file.filename);
        return res.status(400).json({ ok: false, message: 'Phone number is required.', field: 'phone' });
      }

      /* ---- Resolve attachment: newly uploaded file OR saved draft file ---- */
      let attachmentUrl = null;
      let attachmentName = null;
      let attachmentMime = null;
      let attachmentSize = null;

      if (req.file) {
        attachmentUrl = `/uploads/resumes/${req.file.filename}`;
        attachmentName = req.file.originalname;
        attachmentMime = req.file.mimetype;
        attachmentSize = req.file.size;
        if (existingDraft && existingDraft.attachmentUrl && existingDraft.attachmentUrl !== attachmentUrl) {
          replacedDraftFile = existingDraft.attachmentUrl;
        }
      } else if (existingDraft && existingDraft.attachmentUrl) {
        const draftFilePath = resolveAttachmentPath(existingDraft.attachmentUrl);
        if (!draftFilePath || !fs.existsSync(draftFilePath)) {
          await t.rollback();
          return res.status(400).json({
            ok: false,
            message: 'Your previously saved file could not be found. Please attach your CV or resume again.',
            field: 'attachment'
          });
        }
        attachmentUrl = existingDraft.attachmentUrl;
        attachmentName = existingDraft.attachmentName;
        attachmentMime = existingDraft.attachmentMime;
        attachmentSize = existingDraft.attachmentSize;
      } else {
        await t.rollback();
        return res.status(400).json({ ok: false, message: 'Please attach your CV or resume.', field: 'attachment' });
      }

      /* ---- Create application ---- */
      const application = await Application.create(
        {
          jobId: job.id,
          userId: req.session.user.id,
          fullName: fullName.trim(),
          email: email.trim(),
          phone: phone.trim(),
          coverLetter: existingDraft ? existingDraft.coverLetter : null,
          attachmentUrl,
          attachmentName,
          attachmentMime,
          attachmentSize,
          status: 'pending'
        },
        { transaction: t }
      );

      /* ---- Initial history row ---- */
      await logStatusChange({
        applicationId: application.id,
        fromStatus: null,
        toStatus: 'pending',
        changedByUserId: req.session.user.id,
        source: 'submit',
        transaction: t
      });

      /* ---- Remove draft now that application is officially submitted ---- */
      if (existingDraft) {
        await existingDraft.destroy({ transaction: t });
      }

      await t.commit();

      if (replacedDraftFile) {
        deleteResumeFile(replacedDraftFile);
      }

      sendApplicationReceivedEmail({
        to: req.session.user.email,
        name: fullName.trim(),
        jobTitle: job.title,
        jobRef: job.jobRef || null,
        departmentName: job.department ? job.department.name : null,
        appliedAt: formatEAT(application.createdAt),
        jobUrl: `${process.env.APP_URL || 'http://localhost:3000'}/jobs/my-applications`
      }).catch((err) => {
        console.error('[APPLY EMAIL]', err.message);
      });

      return res.json({
        ok: true,
        message: 'Application submitted successfully! You can track its status under My Applications.',
        redirect: `/jobs/${job.id}`
      });
    } catch (err) {
      await t.rollback();
      if (req.file) deleteResumeFile(req.file.filename);
      console.error('[JOBS APPLY]', err);

      let message = 'Something went wrong. Please try again.';
      if (err.name === 'SequelizeUniqueConstraintError') {
        message = 'You have already applied to this job.';
      } else if (err.name === 'SequelizeValidationError') {
        message = 'Please check the information you entered.';
      }

      return res.status(500).json({ ok: false, message });
    }
  }
);

/* ================================================================== */
/* POST /:id/withdraw — Delete application, file, and log the action   */
/* ================================================================== */
router.post('/:id/withdraw', isAuthenticated, async (req, res) => {
  const t = await sequelize.transaction();
  try {
    const job = await Job.findByPk(req.params.id, { transaction: t });

    if (!job || isClosed(job)) {
      await t.rollback();
      return res.status(400).json({ ok: false, message: 'The deadline has passed. You can no longer withdraw.' });
    }

    const application = await Application.findOne({
      where: { jobId: req.params.id, userId: req.session.user.id },
      transaction: t
    });

    if (!application) {
      await t.rollback();
      return res.status(404).json({ ok: false, message: 'Application not found.' });
    }

    console.log(`[WITHDRAWAL] User ${req.session.user.email} (ID: ${req.session.user.id}) withdrew their application for Job: "${job.title}" (ID: ${job.id}). Deleted file: ${application.attachmentName}`);

    if (application.attachmentUrl) {
      deleteResumeFile(application.attachmentUrl);
    }

    await application.destroy({ transaction: t });

    await t.commit();

    return res.json({
      ok: true,
      message: 'Your application has been withdrawn and removed. You can now apply again.',
      redirect: `/jobs/${req.params.id}`
    });
  } catch (err) {
    await t.rollback();
    console.error('[WITHDRAW ERROR]', err);
    return res.status(500).json({ ok: false, message: 'Something went wrong while withdrawing. Please try again.' });
  }
});

module.exports = router;
