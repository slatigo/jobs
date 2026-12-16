const express = require('express');
const router = express.Router();
const { User } = require('../models');
const {
  sendWelcomeEmail,
  sendPasswordResetEmail,
  sendVerificationCodeEmail
} = require('../utils/mail');
const crypto = require('crypto');
const passport = require('passport');
const { isAuthenticated } = require('../middleware/auth');
const { Op } = require('sequelize');
/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */
const ALLOWED_ROLES = ['applicant', 'employer'];   // never allow 'admin' from a form
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function safeUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    phone: user.phone || null
  };
}

/** Guard: redirect logged-in users away from login/register */
function redirectIfAuthed(req, res, next) {
  if (req.session.user) {
    return res.redirect(req.query.returnTo || '/');
  }
  next();
}

/* ================================================================== */
/* LOGIN — GET                                                         */
/* ================================================================== */
router.get('/login', redirectIfAuthed, (req, res) => {
  res.render('auth/login', {
    title: 'Login',
    returnTo: req.query.returnTo || '/',
    formData: {}
  });
});

/* ================================================================== */
/* LOGIN — POST                                                        */
/* ================================================================== */
router.post('/login', redirectIfAuthed, async (req, res) => {
  const { email, password, returnTo = '/' } = req.body;

  const fail = (msg) => {
    req.flash('error', msg);
    req.flash('formEmail', String(email || ''));
    return res.redirect(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
  };

  try {
    /* ---- Validation ---- */
    if (!email || !password) return fail('Email and password are required.');
    const normalized = normalizeEmail(email);
    if (!EMAIL_RE.test(normalized)) return fail('Please enter a valid email address.');

    /* ---- Lookup ---- */
    const user = await User.findOne({ where: { email: normalized } });
    if (!user) return fail('Invalid email or password.');   // don't reveal which

    const ok = await user.comparePassword(password);
    if (!ok) return fail('Invalid email or password.');

    /* ---- Session fixation protection ---- */
    req.session.regenerate((err) => {
      if (err) {
        console.error('[AUTH LOGIN] session regen:', err);
        return fail('Login failed. Please try again.');
      }
      req.session.user = safeUser(user);
      req.flash('success', `Welcome back, ${user.name}!`);
      const target = returnTo && returnTo.startsWith('/') ? returnTo : '/';
      res.redirect(target);
    });
  } catch (err) {
    console.error('[AUTH LOGIN]', err);
    return fail('Login failed. Please try again.');
  }
});

/* ================================================================== */
/* REGISTER — GET                                                      */
/* ================================================================== */
router.get('/register', redirectIfAuthed, (req, res) => {
  res.render('auth/register', {
    title: 'Register',
    returnTo: req.query.returnTo || '/',
    formData: {}
  });
});

/* ================================================================== */
/* REGISTER — POST                                                     */
/* ================================================================== */
router.post('/register', redirectIfAuthed, async (req, res) => {
  const {
    name,
    email,
    password,
    passwordConfirm,
    phone,
    returnTo = '/'
  } = req.body;

  /* ---- Stash form values to repopulate on error ---- */
  const stashForm = () => {
    req.flash('formName',  (name  || '').trim());
    req.flash('formEmail', (email || '').trim());
    req.flash('formPhone', (phone || '').trim());
  };

  const fail = (msg) => {
    stashForm();
    req.flash('error', msg);
    return res.redirect(`/auth/register?returnTo=${encodeURIComponent(returnTo)}`);
  };

  try {
    /* ---- Validation ---- */
    if (!name || !name.trim()) return fail('Full name is required.');
    if (name.trim().length < 3) return fail('Name must be at least 3 characters.');

    if (!email || !email.trim()) return fail('Email is required.');
    const normalized = normalizeEmail(email);
    if (!EMAIL_RE.test(normalized)) return fail('Please enter a valid email address.');

    if (!password) return fail('Password is required.');
    if (password.length < 6) return fail('Password must be at least 6 characters.');
    if (passwordConfirm !== undefined && password !== passwordConfirm) {
      return fail('Passwords do not match.');
    }

    /* ---- Uniqueness check ---- */
    const existing = await User.findOne({ where: { email: normalized } });
    if (existing) return fail('An account with that email already exists.');

    /* ---- Generate 6-digit email verification code before creating account ---- */
    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = crypto.createHash('sha256').update(code).digest('hex');

    await sendVerificationCodeEmail({
      to: normalized,
      name: name.trim(),
      code
    });

    req.session.pendingRegistration = {
      name: name.trim(),
      email: normalized,
      password,
      phone: phone ? phone.trim() : null,
      returnTo: returnTo && returnTo.startsWith('/') ? returnTo : '/',
      codeHash,
      expiresAt: Date.now() + 15 * 60 * 1000,
      attempts: 0,
      lastSentAt: Date.now()
    };

    req.flash('success', `We sent a 6-digit verification code to ${normalized}. Enter it below to complete your account creation.`);
    return req.session.save(() => res.redirect('/auth/verify-email'));
  } catch (err) {
    console.error('[AUTH REGISTER]', err);
    const msg = /mail|smtp|envelope|recipient|ECONN|ETIMEDOUT/i.test(String(err.message || ''))
      ? 'Could not send the verification code to that email address. Please check your email and try again.'
      : err.name === 'SequelizeUniqueConstraintError'
        ? 'That email is already registered.'
        : err.name === 'SequelizeValidationError'
          ? 'Please check the information you entered.'
          : 'Registration failed. Please try again.';
    stashForm();
    req.flash('error', msg);
    res.redirect(`/auth/register?returnTo=${encodeURIComponent(returnTo)}`);
  }
});

/* ================================================================== */
/* VERIFY EMAIL — GET /auth/verify-email                               */
/* ================================================================== */
router.get('/verify-email', redirectIfAuthed, (req, res) => {
  const pending = req.session.pendingRegistration;
  if (!pending || !pending.email) {
    req.flash('error', 'Please fill in your registration details first.');
    return res.redirect('/auth/register');
  }

  res.render('auth/verify-email', {
    title: 'Verify Your Email',
    email: pending.email,
    returnTo: pending.returnTo || '/'
  });
});

/* ================================================================== */
/* VERIFY EMAIL — POST /auth/verify-email                              */
/* ================================================================== */
router.post('/verify-email', redirectIfAuthed, async (req, res) => {
  const pending = req.session.pendingRegistration;
  if (!pending || !pending.email) {
    req.flash('error', 'Your registration session has expired. Please register again.');
    return res.redirect('/auth/register');
  }

  try {
    const rawCode = String(req.body.code || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(rawCode)) {
      req.flash('error', 'Please enter the 6-digit verification code sent to your email.');
      return res.redirect('/auth/verify-email');
    }

    if (Date.now() > Number(pending.expiresAt || 0)) {
      req.flash('error', 'That verification code has expired. Click "Resend Code" to get a new one.');
      return res.redirect('/auth/verify-email');
    }

    if (Number(pending.attempts || 0) >= 5) {
      req.flash('error', 'Too many incorrect attempts. Click "Resend Code" to request a fresh code.');
      return res.redirect('/auth/verify-email');
    }

    const submittedHash = crypto.createHash('sha256').update(rawCode).digest('hex');
    if (submittedHash !== pending.codeHash) {
      pending.attempts = Number(pending.attempts || 0) + 1;
      req.flash('error', 'Incorrect verification code. Please check your email and try again.');
      return req.session.save(() => res.redirect('/auth/verify-email'));
    }

    /* ---- Double-check uniqueness before creating account ---- */
    const existing = await User.findOne({ where: { email: pending.email } });
    if (existing) {
      delete req.session.pendingRegistration;
      req.flash('error', 'An account with that email already exists. Please log in.');
      return res.redirect(`/auth/login?returnTo=${encodeURIComponent(pending.returnTo || '/')}`);
    }

    /* ---- Create verified account ---- */
    const user = await User.create({
      name: pending.name,
      email: pending.email,
      password: pending.password,       // model hook hashes it
      role: 'applicant',
      phone: pending.phone || null
    });

    const target = pending.returnTo && pending.returnTo.startsWith('/') ? pending.returnTo : '/';
    delete req.session.pendingRegistration;

    sendWelcomeEmail({
      to: user.email,
      name: user.name,
      role: user.role
    }).catch((err) => {
      console.error('[WELCOME EMAIL]', err.message);
    });

    req.session.regenerate((err) => {
      if (err) {
        console.error('[AUTH VERIFY] session regen:', err);
        req.flash('success', 'Email verified and account created! Please log in.');
        return res.redirect(`/auth/login?returnTo=${encodeURIComponent(target)}`);
      }
      req.session.user = safeUser(user);
      req.flash('success', `Email verified! Welcome, ${user.name}.`);
      res.redirect(target);
    });
  } catch (err) {
    console.error('[AUTH VERIFY EMAIL]', err);
    req.flash('error', 'Could not verify your account. Please try again.');
    res.redirect('/auth/verify-email');
  }
});

/* ================================================================== */
/* VERIFY EMAIL RESEND — POST /auth/verify-email/resend                */
/* ================================================================== */
router.post('/verify-email/resend', redirectIfAuthed, async (req, res) => {
  const pending = req.session.pendingRegistration;
  if (!pending || !pending.email) {
    req.flash('error', 'Your registration session has expired. Please register again.');
    return res.redirect('/auth/register');
  }

  try {
    const elapsedSec = Math.floor((Date.now() - Number(pending.lastSentAt || 0)) / 1000);
    if (elapsedSec < 45) {
      req.flash('error', `Please wait ${45 - elapsedSec} seconds before requesting a new code.`);
      return res.redirect('/auth/verify-email');
    }

    const code = String(crypto.randomInt(100000, 1000000));
    await sendVerificationCodeEmail({
      to: pending.email,
      name: pending.name,
      code
    });

    pending.codeHash = crypto.createHash('sha256').update(code).digest('hex');
    pending.expiresAt = Date.now() + 15 * 60 * 1000;
    pending.attempts = 0;
    pending.lastSentAt = Date.now();

    req.flash('success', `A new 6-digit verification code has been sent to ${pending.email}.`);
    return req.session.save(() => res.redirect('/auth/verify-email'));
  } catch (err) {
    console.error('[AUTH VERIFY RESEND]', err);
    req.flash('error', 'Could not resend verification code. Please try again.');
    res.redirect('/auth/verify-email');
  }
});

/* ================================================================== */
/* LOGOUT — GET                                                        */
/* ================================================================== */
router.get('/logout', (req, res) => {
  const nextUrl = req.query.returnTo && String(req.query.returnTo).startsWith('/')
    ? String(req.query.returnTo)
    : '/';

  if (!req.session) return res.redirect(nextUrl);

  req.session.destroy((err) => {
    if (err) console.error('[AUTH LOGOUT]', err);
    res.clearCookie('connect.sid', { path: '/' });
    res.redirect(nextUrl);
  });
});
/* ================================================================== */
/* FORGOT PASSWORD — GET                                               */
/* ================================================================== */
router.get('/forgot-password', (req, res) => {
  if (req.session.user) return res.redirect('/');
  res.render('auth/forgot-password', { title: 'Forgot Password' });
});

/* ================================================================== */
/* FORGOT PASSWORD — POST                                              */
/* ================================================================== */
router.post('/forgot-password', async (req, res) => {
  const { email } = req.body;
  const GENERIC_OK = 'If an account exists with that email, a reset link has been sent.';

  try {
    if (!email || !email.trim()) {
      req.flash('error', 'Please enter your email address.');
      return res.redirect('/auth/forgot-password');
    }

    const normalized = normalizeEmail(email);
    const user = await User.findOne({ where: { email: normalized } });

    // Always respond the same way — never reveal whether the email exists
    if (!user) {
      req.flash('success', GENERIC_OK);
      return res.redirect('/auth/login');
    }

    /* ---- Generate token (raw + hashed) ---- */
    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

    user.passwordResetToken = hashedToken;
    user.passwordResetExpires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
    await user.save();

    /* ---- Build reset URL ---- */
    const baseUrl = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
    const resetUrl = `${baseUrl}/auth/reset-password/${rawToken}`;

    /* ---- Send email (fire-and-forget) ---- */
    sendPasswordResetEmail({
      to: user.email,
      name: user.name,
      resetUrl
    }).catch((err) => console.error('[RESET EMAIL]', err.message));

    req.flash('success', GENERIC_OK);
    res.redirect('/auth/login');
  } catch (err) {
    console.error('[FORGOT PASSWORD]', err);
    req.flash('error', 'Something went wrong. Please try again.');
    res.redirect('/auth/forgot-password');
  }
});

/* ================================================================== */
/* RESET PASSWORD — GET                                                */
/* ================================================================== */
router.get('/reset-password/:token', async (req, res) => {
  try {
    const hashedToken = crypto.createHash('sha256').update(req.params.token).digest('hex');

    const user = await User.findOne({
      where: {
        passwordResetToken: hashedToken,
        passwordResetExpires: { [Op.gt]: new Date() }
      }
    });

    if (!user) {
      req.flash('error', 'This password reset link is invalid or has expired.');
      return res.redirect('/auth/forgot-password');
    }

    res.render('auth/reset-password', {
      title: 'Reset Password',
      token: req.params.token
    });
  } catch (err) {
    console.error('[RESET PASSWORD GET]', err);
    req.flash('error', 'Something went wrong.');
    res.redirect('/auth/login');
  }
});

/* ================================================================== */
/* RESET PASSWORD — POST                                               */
/* ================================================================== */
router.post('/reset-password/:token', async (req, res) => {
  const { password, passwordConfirm } = req.body;

  try {
    /* ---- Validate new password ---- */
    if (!password || password.length < 6) {
      req.flash('error', 'Password must be at least 6 characters.');
      return res.redirect(`/auth/reset-password/${req.params.token}`);
    }
    if (password !== passwordConfirm) {
      req.flash('error', 'Passwords do not match.');
      return res.redirect(`/auth/reset-password/${req.params.token}`);
    }

    /* ---- Look up the user by hashed token ---- */
    const hashedToken = crypto.createHash('sha256').update(req.params.token).digest('hex');

    const user = await User.findOne({
      where: {
        passwordResetToken: hashedToken,
        passwordResetExpires: { [Op.gt]: new Date() }
      }
    });

    if (!user) {
      req.flash('error', 'This password reset link is invalid or has expired.');
      return res.redirect('/auth/forgot-password');
    }

    /* ---- Update password + clear token ---- */
    user.password = password;              // beforeSave hook hashes it
    user.passwordResetToken = null;
    user.passwordResetExpires = null;
    await user.save();

    req.flash('success', 'Your password has been reset. Please log in.');
    res.redirect('/auth/login');
  } catch (err) {
    console.error('[RESET PASSWORD POST]', err);
    req.flash('error', 'Something went wrong. Please try again.');
    res.redirect(`/auth/reset-password/${req.params.token}`);
  }
});

/* ================================================================== */
/* GOOGLE OAUTH — GET /auth/google                                     */
/* ================================================================== */
function requireGoogle(req, res, next) {
  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) return next();
  req.flash('error', 'Google sign-in is not configured on this local server. Use email and password.');
  return res.redirect('/auth/login');
}

router.get(
  '/google',
  requireGoogle,
  (req, res, next) => {
    if (req.query.returnTo && String(req.query.returnTo).startsWith('/')) {
      req.session.oauthReturnTo = String(req.query.returnTo);
    }
    next();
  },
  passport.authenticate('google', {
    scope: ['profile', 'email'],
    prompt: 'select_account'    // always ask which account
  })
);

/* ================================================================== */
/* GOOGLE OAUTH — GET /auth/google/callback                            */
/* ================================================================== */
router.get(
  '/google/callback',
  requireGoogle,
  passport.authenticate('google', {
    failureRedirect: '/auth/login',
    failureFlash: 'Google sign-in failed. Please try again.'
  }),
  (req, res) => {
    /* Passport put the user on req.user — bridge into our session */
    const u = req.user;
    const target = req.session.oauthReturnTo && String(req.session.oauthReturnTo).startsWith('/')
      ? String(req.session.oauthReturnTo)
      : '/';

    req.session.regenerate((err) => {
      if (err) {
        console.error('[GOOGLE] session regen:', err);
        req.flash('error', 'Login failed. Please try again.');
        return res.redirect('/auth/login');
      }
      req.session.user = safeUser(u);
      req.flash('success', `Welcome, ${u.name}!`);
      res.redirect(target);
    });
  }
);

/* ================================================================== */
/* CHANGE PASSWORD — GET (logged-in only)                              */
/* ================================================================== */
router.get('/change-password', isAuthenticated, (req, res) => {
  res.render('auth/change-password', { title: 'Change Password' });
});

/* ================================================================== */
/* CHANGE PASSWORD — POST                                              */
/* ================================================================== */
router.post('/change-password', isAuthenticated, async (req, res) => {
  const { currentPassword, password, passwordConfirm } = req.body;

  const fail = (msg) => {
    req.flash('error', msg);
    return res.redirect('/auth/change-password');
  };

  try {
    if (!currentPassword) return fail('Please enter your current password.');
    if (!password || password.length < 6) return fail('New password must be at least 6 characters.');
    if (password !== passwordConfirm) return fail('New passwords do not match.');
    if (password === currentPassword) return fail('New password must be different from the current one.');

    const user = await User.findByPk(req.session.user.id);
    if (!user) {
      // session references a user that no longer exists
      req.session.destroy(() => {});
      return res.redirect('/auth/login');
    }

    const ok = await user.comparePassword(currentPassword);
    if (!ok) return fail('Current password is incorrect.');

    user.password = password;   // model hook hashes
    await user.save();

    req.flash('success', 'Password updated successfully.');
    res.redirect('/auth/change-password');
  } catch (err) {
    console.error('[CHANGE PASSWORD]', err);
    req.flash('error', 'Something went wrong. Please try again.');
    res.redirect('/auth/change-password');
  }
});
module.exports = router;