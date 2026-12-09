// ============================================
// EMAIL.JS - ResourceHub Email Service
// ============================================
//
// Supports two email providers:
//
// LOCAL:
//   EMAIL_PROVIDER=gmail
//   Uses Gmail + Nodemailer
//
// PRODUCTION / RENDER:
//   EMAIL_PROVIDER=resend
//   Uses Resend HTTPS API
//
// ============================================

const nodemailer = require('nodemailer');


// ============================================
// PROVIDER CLIENTS
// ============================================

let gmailTransporter = null;
let resendClient = null;


// ============================================
// GET EMAIL PROVIDER
// ============================================

function getEmailProvider() {
  if (process.env.EMAIL_PROVIDER) {
    return process.env.EMAIL_PROVIDER.toLowerCase().trim();
  }
  // Auto-detect provider if not explicitly specified
  if (process.env.BREVO_API_KEY) {
    return 'brevo';
  }
  if (process.env.RESEND_API_KEY) {
    return 'resend';
  }
  return 'gmail';
}

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

const brevoQuotaState = {
  date: '',
  totalSent: 0,
  essentialSent: 0,
  nonEssentialSent: 0
};

function getUtcDateKey() {
  return new Date().toISOString().slice(0, 10);
}

function getBrevoBudgetConfig() {
  const parsed = Number(process.env.BREVO_DAILY_BUDGET);
  const dailyBudget = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 300;
  const essentialReserve = Math.min(40, Math.max(1, Math.floor(dailyBudget * 0.2)));
  return { dailyBudget, essentialReserve };
}

function syncBrevoQuotaDay() {
  const today = getUtcDateKey();
  if (brevoQuotaState.date !== today) {
    brevoQuotaState.date = today;
    brevoQuotaState.totalSent = 0;
    brevoQuotaState.essentialSent = 0;
    brevoQuotaState.nonEssentialSent = 0;
  }
}

function getBrevoQuotaStatus() {
  syncBrevoQuotaDay();
  const { dailyBudget, essentialReserve } = getBrevoBudgetConfig();
  return {
    date: brevoQuotaState.date,
    dailyBudget,
    essentialReserve,
    totalSent: brevoQuotaState.totalSent,
    essentialSent: brevoQuotaState.essentialSent,
    nonEssentialSent: brevoQuotaState.nonEssentialSent,
    remainingTotal: Math.max(0, dailyBudget - brevoQuotaState.totalSent),
    remainingNonEssential: Math.max(0, dailyBudget - essentialReserve - brevoQuotaState.totalSent)
  };
}

function resetBrevoQuotaForTests() {
  brevoQuotaState.date = '';
  brevoQuotaState.totalSent = 0;
  brevoQuotaState.essentialSent = 0;
  brevoQuotaState.nonEssentialSent = 0;
}

function redactEmailSecrets(message) {
  let out = String(message || 'Email delivery failed');
  const apiKey = process.env.BREVO_API_KEY;
  if (apiKey && apiKey.length >= 6) {
    out = out.split(apiKey).join('[REDACTED]');
  }
  const resendKey = process.env.RESEND_API_KEY;
  if (resendKey && resendKey.length >= 6) {
    out = out.split(resendKey).join('[REDACTED]');
  }
  out = out.replace(/xkeysib-[A-Za-z0-9_-]+/g, '[REDACTED_BREVO_KEY]');
  out = out.replace(/re_[A-Za-z0-9_-]+/g, '[REDACTED_RESEND_KEY]');
  return out;
}

function parseSenderConfig() {
  const rawFrom = String(process.env.EMAIL_FROM || '').trim();
  const fallbackName = String(process.env.EMAIL_FROM_NAME || 'ResourceHub').trim() || 'ResourceHub';
  if (!rawFrom) {
    return { name: fallbackName, email: '' };
  }
  const angleMatch = rawFrom.match(/^(.+?)\s*<([^>]+)>$/);
  if (angleMatch) {
    const parsedName = angleMatch[1].replace(/^["']|["']$/g, '').trim();
    const parsedEmail = angleMatch[2].trim();
    return {
      name: String(process.env.EMAIL_FROM_NAME || parsedName || fallbackName).trim(),
      email: parsedEmail
    };
  }
  return {
    name: fallbackName,
    email: rawFrom
  };
}

async function sendViaBrevo({
  to,
  subject,
  text,
  html,
  category = 'transactional',
  isEssential = false
}) {
  const apiKey = String(process.env.BREVO_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('BREVO_API_KEY is missing. Configure BREVO_API_KEY in backend .env.');
  }

  const sender = parseSenderConfig();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!sender.email || !emailRegex.test(sender.email)) {
    throw new Error('EMAIL_FROM must be configured with a valid verified Brevo sender email address.');
  }

  const cleanTo = String(to || '').trim();
  if (!cleanTo || !emailRegex.test(cleanTo)) {
    throw new Error(`Invalid recipient email address: "${cleanTo}"`);
  }

  syncBrevoQuotaDay();
  const { dailyBudget, essentialReserve } = getBrevoBudgetConfig();
  if (!isEssential && brevoQuotaState.totalSent >= Math.max(0, dailyBudget - essentialReserve)) {
    throw new Error(
      `Brevo daily non-essential email budget reached (${brevoQuotaState.totalSent}/${dailyBudget}; remaining capacity reserved for authentication emails).`
    );
  }
  if (brevoQuotaState.totalSent >= dailyBudget) {
    throw new Error(`Brevo daily email budget (${dailyBudget}) reached.`);
  }

  const timeoutMs = Number(process.env.BREVO_TIMEOUT_MS) > 0 ? Number(process.env.BREVO_TIMEOUT_MS) : 12000;
  const cleanTag = String(category || 'transactional').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'transactional';
  const payload = {
    sender: {
      name: sender.name || 'ResourceHub',
      email: sender.email
    },
    to: [{ email: cleanTo }],
    subject: String(subject || 'ResourceHub Notification').slice(0, 200),
    htmlContent: html,
    textContent: text,
    tags: [cleanTag]
  };

  let lastError = null;
  const maxAttempts = 2; // At most 1 retry on 5xx only; never retry timeouts or 4xx

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(BREVO_ENDPOINT, {
        method: 'POST',
        headers: {
          'accept': 'application/json',
          'content-type': 'application/json',
          'api-key': apiKey
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      clearTimeout(timer);

      const rawText = await response.text();
      let data = {};
      if (rawText) {
        try {
          data = JSON.parse(rawText);
        } catch {
          data = { message: rawText };
        }
      }

      if (response.ok) {
        brevoQuotaState.totalSent += 1;
        if (isEssential) {
          brevoQuotaState.essentialSent += 1;
        } else {
          brevoQuotaState.nonEssentialSent += 1;
        }
        const messageId = data.messageId || (Array.isArray(data.messageIds) ? data.messageIds[0] : null) || null;
        return {
          provider: 'brevo',
          status: 'accepted',
          messageId
        };
      }

      const safeApiMsg = redactEmailSecrets(data.message || data.error || `HTTP ${response.status}`);
      if (response.status === 401 || response.status === 403) {
        const isIpBlock = /unrecognised ip|authorised_ips|authorized_ips/i.test(safeApiMsg);
        const err = new Error(
          isIpBlock
            ? `Brevo rejected request (${response.status}): IP address is not authorized in Brevo Security settings.`
            : `Brevo authentication/authorization failed (${response.status}): ${safeApiMsg}`
        );
        err.statusCode = response.status;
        err.code = isIpBlock ? 'BREVO_IP_RESTRICTED' : 'BREVO_AUTH_FAILED';
        throw err;
      }

      if (response.status === 429) {
        const err = new Error(`Brevo API rate limit exceeded (429): ${safeApiMsg}`);
        err.statusCode = 429;
        err.code = 'BREVO_RATE_LIMITED';
        throw err;
      }

      if (response.status >= 500 && response.status < 600 && attempt < maxAttempts) {
        lastError = new Error(`Brevo temporary server error (${response.status}): ${safeApiMsg}`);
        lastError.statusCode = response.status;
        await new Promise((r) => setTimeout(r, process.env.NODE_ENV === 'test' ? 5 : 300));
        continue;
      }

      const err = new Error(`Brevo API error (${response.status}): ${safeApiMsg}`);
      err.statusCode = response.status;
      err.code = 'BREVO_API_ERROR';
      throw err;
    } catch (error) {
      clearTimeout(timer);
      if (error.name === 'AbortError') {
        const timeoutErr = new Error(`Brevo email request timed out after ${timeoutMs}ms (no fallback attempted to avoid duplicate delivery).`);
        timeoutErr.code = 'BREVO_TIMEOUT';
        throw timeoutErr;
      }
      if (error.statusCode && error.statusCode >= 500 && attempt < maxAttempts) {
        lastError = error;
        continue;
      }
      error.message = redactEmailSecrets(error.message);
      throw error;
    }
  }

  throw lastError || new Error('Brevo email delivery failed.');
}


// ============================================
// GMAIL TRANSPORTER
// ============================================

function getGmailTransporter() {
  if (!process.env.EMAIL_USER) {
    throw new Error('EMAIL_USER is not configured.');
  }

  if (!process.env.EMAIL_APP_PASSWORD) {
    throw new Error('EMAIL_APP_PASSWORD is not configured.');
  }

  if (!gmailTransporter) {
    gmailTransporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_APP_PASSWORD,
      },
      // Timeout settings to prevent hangs on network or credential issues
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
  }

  return gmailTransporter;
}


// ============================================
// RESEND CLIENT
// ============================================

function getResendClient() {

  if (!process.env.RESEND_API_KEY) {

    throw new Error(
      'RESEND_API_KEY is not configured.'
    );

  }


  if (!resendClient) {

    const {
      Resend
    } = require('resend');


    resendClient =
      new Resend(
        process.env.RESEND_API_KEY
      );

  }


  return resendClient;

}


// ============================================
// VERIFY EMAIL CONFIGURATION
// ============================================

async function verifyEmailConfiguration() {

  const provider =
    getEmailProvider();


  // ==========================================
  // BREVO
  // ==========================================

  if (provider === 'brevo') {
    if (!process.env.BREVO_API_KEY) {
      console.warn('⚠️ BREVO_API_KEY is missing.');
      return false;
    }
    const sender = parseSenderConfig();
    if (!sender.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender.email)) {
      console.warn('⚠️ EMAIL_FROM must be set to a verified Brevo sender email.');
      return false;
    }
    console.log(`✓ Brevo email service configured (sender: ${sender.email})`);
    return true;
  }


  // ==========================================
  // GMAIL
  // ==========================================

  if (provider === 'gmail') {

    if (
      !process.env.EMAIL_USER ||
      !process.env.EMAIL_APP_PASSWORD
    ) {

      console.warn(
        '⚠️ Gmail email configuration is missing.'
      );

      return false;

    }


    try {

      await getGmailTransporter().verify();

      console.log(
        '✓ Gmail email service initialized successfully'
      );

      return true;

    }
    catch (error) {

      console.error(
        '✕ Gmail email service verification failed:',
        error.message
      );

      return false;

    }

  }


  // ==========================================
  // RESEND
  // ==========================================

  if (provider === 'resend') {

    if (!process.env.RESEND_API_KEY) {

      console.warn(
        '⚠️ RESEND_API_KEY is missing.'
      );

      return false;

    }


    if (!process.env.EMAIL_FROM) {
      console.warn(
        '⚠️ EMAIL_FROM is not explicitly set; defaulting to "ResourceHub <onboarding@resend.dev>".'
      );
    }

    try {
      getResendClient();
      console.log(
        '✓ Resend email service initialized successfully'
      );
      return true;
    }
    catch (error) {
      console.error(
        '✕ Resend email service initialization failed:',
        error.message
      );
      return false;
    }
  }


  // ==========================================
  // INVALID PROVIDER
  // ==========================================

  console.error(
    `✕ Unsupported EMAIL_PROVIDER: ${provider}`
  );

  console.error(
    'Supported providers: gmail, resend'
  );

  return false;

}


// ============================================
// HTML ESCAPING HELPER
// ============================================
// Reusable HTML escaping helper. Escapes &, <, >, ", and '.
// Prevents HTML injection / XSS in rendered email clients.
// ============================================

function escapeHtml(str) {
  if (str === null || str === undefined) {
    return '';
  }
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}


// ============================================
// BUILD EMAIL CONTENT
// ============================================

function buildEmailContent({

  name,
  email,
  role,
  temporaryPassword,
  loginUrl

}) {


  // ==========================================
  // ROLE NAMES
  // ==========================================

  const roleNames = {

    student:
      'Student',

    faculty:
      'Faculty',

    lab_manager:
      'Lab Manager',

    admin:
      'Administrator'

  };


  const roleName =
    roleNames[role] || role;


  // ==========================================
  // PLAIN TEXT EMAIL
  // ==========================================
  // Unescaped plain text preserves natural readability
  // and original layout without HTML entity encoding.

  const text = `

Hello ${name},

Your ResourceHub account has been created successfully.

----------------------------------------
ACCOUNT DETAILS
----------------------------------------

Name:
${name}

Email:
${email}

Role:
${roleName}

Temporary Password:
${temporaryPassword}

----------------------------------------
LOGIN
----------------------------------------

Login here:
${loginUrl}

----------------------------------------
IMPORTANT
----------------------------------------

This is a temporary password.

You must change your password after
your first login.

Please keep these credentials secure.

If you did not expect this account,
please contact your administrator.

Regards,
ResourceHub Administration

  `.trim();


  // ==========================================
  // HTML EMAIL
  // ==========================================
  // User-controlled values are safely HTML-escaped.
  // loginUrl is preserved directly without alteration or double-escaping.

  const safeName = escapeHtml(name);
  const safeEmail = escapeHtml(email);
  const safeRoleName = escapeHtml(roleName);
  const safeTemporaryPassword = escapeHtml(temporaryPassword);

  const html = `

<!DOCTYPE html>

<html>

<head>

  <meta charset="UTF-8">

  <title>ResourceHub Account</title>

</head>

<body
  style="
    margin:0;
    padding:0;
    background:#f1f5f9;
    font-family:Arial,Helvetica,sans-serif;
  "
>

  <div
    style="
      max-width:600px;
      margin:40px auto;
      background:#ffffff;
      border-radius:12px;
      overflow:hidden;
      box-shadow:0 4px 20px rgba(0,0,0,0.08);
    "
  >

    <!-- HEADER -->

    <div
      style="
        background:#4f46e5;
        padding:30px;
        color:#ffffff;
      "
    >

      <h1
        style="
          margin:0;
          font-size:28px;
        "
      >
        ResourceHub
      </h1>

      <p
        style="
          margin:8px 0 0;
          opacity:0.9;
        "
      >
        Library &amp; Lab Booking System
      </p>

    </div>


    <!-- CONTENT -->

    <div
      style="
        padding:30px;
        color:#334155;
      "
    >

      <h2>
        Your account has been created
      </h2>


      <p>
        Hello <strong>${safeName}</strong>,
      </p>


      <p>
        An administrator has created your
        ResourceHub account.
      </p>


      <!-- ACCOUNT DETAILS -->

      <div
        style="
          margin:25px 0;
          padding:20px;
          background:#f8fafc;
          border-radius:10px;
          border:1px solid #e2e8f0;
        "
      >

        <p>
          <strong>Name:</strong>
          ${safeName}
        </p>

        <p>
          <strong>Email:</strong>
          ${safeEmail}
        </p>

        <p>
          <strong>Role:</strong>
          ${safeRoleName}
        </p>

      </div>


      <!-- PASSWORD -->

      <div
        style="
          margin:25px 0;
          padding:20px;
          background:#fef3c7;
          border:1px solid #f59e0b;
          border-radius:10px;
        "
      >

        <p
          style="
            margin-top:0;
            font-weight:bold;
            color:#92400e;
          "
        >
          Temporary Password
        </p>


        <div
          style="
            padding:14px;
            background:#ffffff;
            border-radius:8px;
            font-family:monospace;
            font-size:20px;
            font-weight:bold;
            color:#111827;
            text-align:center;
            letter-spacing:1px;
          "
        >
          ${safeTemporaryPassword}
        </div>


        <p
          style="
            margin-bottom:0;
            font-size:13px;
            color:#92400e;
          "
        >
          You will be required to change this
          password after your first login.
        </p>

      </div>


      <!-- LOGIN BUTTON -->

      <div
        style="
          text-align:center;
          margin:30px 0;
        "
      >

        <a
          href="${loginUrl}"
          style="
            display:inline-block;
            padding:14px 28px;
            background:#4f46e5;
            color:#ffffff;
            text-decoration:none;
            border-radius:8px;
            font-weight:bold;
          "
        >
          Login to ResourceHub
        </a>

      </div>


      <p
        style="
          font-size:13px;
          color:#64748b;
        "
      >
        If you did not expect this account,
        please contact your administrator.
      </p>

    </div>


    <!-- FOOTER -->

    <div
      style="
        padding:20px 30px;
        background:#f8fafc;
        border-top:1px solid #e2e8f0;
        font-size:12px;
        color:#64748b;
        text-align:center;
      "
    >

      ResourceHub Administration

    </div>

  </div>

</body>

</html>

  `.trim();


  return {
    text,
    html
  };

}


// ============================================
// SEND ACCOUNT CREATION EMAIL
// ============================================

async function sendAccountCreationEmail({
  name,
  email,
  role,
  temporaryPassword,
  loginUrl,
}) {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!email || !emailRegex.test(email)) {
    throw new Error(`Invalid recipient email address: "${email}"`);
  }

  const provider = getEmailProvider();

  const { text, html } = buildEmailContent({
    name,
    email,
    role,
    temporaryPassword,
    loginUrl,
  });

  // ==========================================
  // BREVO
  // ==========================================

  if (provider === 'brevo') {
    try {
      const result = await sendViaBrevo({
        to: email,
        subject: 'Your ResourceHub Account Has Been Created',
        text,
        html,
        category: 'account_onboarding',
        isEssential: true
      });
      console.log(
        `✓ Account creation email accepted by Brevo for ${email} (messageId: ${result.messageId || 'unknown'})`
      );
      return result;
    } catch (error) {
      const safeMsg = redactEmailSecrets(error.message);
      console.error(`✕ Brevo email failed for ${email}:`, safeMsg);
      error.message = safeMsg;
      throw error;
    }
  }

  // ==========================================
  // GMAIL
  // ==========================================

  if (provider === 'gmail') {
    const transporter = getGmailTransporter();

    const mailOptions = {
      from: {
        name: 'ResourceHub',
        address: process.env.EMAIL_USER,
      },
      to: email,
      subject: 'Your ResourceHub Account Has Been Created',
      text,
      html,
    };

    try {
      const result = await transporter.sendMail(mailOptions);

      console.log(
        `✓ Account creation email sent to ${email} using Gmail`
      );

      if (result.messageId) {
        console.log(`✓ Gmail message ID: ${result.messageId}`);
      }

      return result;
    } catch (error) {
      console.error(
        `✕ Gmail email failed for ${email}:`,
        error.message
      );
      throw error;
    }
  }

  // ==========================================
  // RESEND
  // ==========================================

  if (provider === 'resend') {
    const fromAddress =
      process.env.EMAIL_FROM || 'ResourceHub <onboarding@resend.dev>';

    const resend = getResendClient();

    try {
      const result = await resend.emails.send({
        from: fromAddress,
        to: [email],
        subject: 'Your ResourceHub Account Has Been Created',
        text,
        html,
      });

      if (result.error) {
        throw new Error(
          result.error.message || 'Resend failed to send the email.'
        );
      }

      console.log(
        `✓ Account creation email sent to ${email} using Resend`
      );

      console.log(
        `✓ Resend email ID: ${result.data?.id || 'unknown'}`
      );

      return result.data;
    } catch (error) {
      console.error(
        `✕ Resend email failed for ${email}:`,
        error.message
      );
      throw error;
    }
  }


  // ==========================================
  // INVALID PROVIDER
  // ==========================================

  throw new Error(
    `Unsupported EMAIL_PROVIDER: ${provider}. ` +
    `Use "brevo", "gmail", or "resend".`
  );

}


// ============================================
// EXPORT
// ============================================

/**
 * Sends a generic ResourceHub notification email using configured Gmail or Resend provider.
 * Sanitizes all user/dynamic fields with escapeHtml.
 */
async function sendNotificationEmail({ to, subject, title, message, actionUrl = '', actionLabel = 'Open ResourceHub', category = 'Notification', isEssential = false }) {
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(to).trim())) {
    throw new Error('Invalid recipient email address.');
  }

  const cleanTo = String(to).trim();
  const safeSubject = String(subject || title || 'ResourceHub Notification').slice(0, 200);
  const safeTitle = escapeHtml(title || 'ResourceHub Notification');
  const safeMessage = escapeHtml(message || '');
  const safeCategory = escapeHtml(category || 'Notification');
  const safeLabel = escapeHtml(actionLabel || 'Open ResourceHub');
  const loginBase = process.env.APP_LOGIN_URL || `http://localhost:${process.env.PORT || 5173}`;
  const fullActionUrl = actionUrl && actionUrl.startsWith('/') ? `${loginBase.replace(/\/+$/, '')}${actionUrl}` : (actionUrl || loginBase);

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;background:#f8fafc;color:#0f172a;">
      <div style="background:#ffffff;border-radius:16px;padding:28px;border:1px solid #e2e8f0;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#4f46e5;margin-bottom:8px;">ResourceHub • ${safeCategory}</div>
        <h2 style="margin:0 0 12px 0;font-size:20px;color:#0f172a;">${safeTitle}</h2>
        <p style="margin:0 0 20px 0;font-size:14px;line-height:1.6;color:#334155;">${safeMessage}</p>
        <a href="${escapeHtml(fullActionUrl)}" style="display:inline-block;padding:12px 20px;background:#4f46e5;color:#ffffff;text-decoration:none;border-radius:10px;font-size:13px;font-weight:700;">${safeLabel}</a>
      </div>
    </div>
  `;

  const text = `ResourceHub (${category})\n\n${title}\n\n${message}\n\n${actionLabel}: ${fullActionUrl}\n`;
  const provider = getEmailProvider();

  if (provider === 'brevo') {
    return sendViaBrevo({
      to: cleanTo,
      subject: safeSubject,
      text,
      html,
      category: category || 'notification',
      isEssential: Boolean(isEssential)
    });
  }

  if (provider === 'gmail') {
    const transporter = getGmailTransporter();
    const info = await transporter.sendMail({
      from: `"ResourceHub" <${process.env.EMAIL_USER}>`,
      to: cleanTo,
      subject: safeSubject,
      text,
      html
    });
    return { provider: 'gmail', messageId: info.messageId };
  }

  if (provider === 'resend') {
    const resend = getResendClient();
    const result = await resend.emails.send({
      from: process.env.EMAIL_FROM || 'ResourceHub <onboarding@resend.dev>',
      to: cleanTo,
      subject: safeSubject,
      text,
      html
    });
    if (result.error) {
      throw new Error(result.error.message || 'Resend email failed');
    }
    return { provider: 'resend', messageId: result.data?.id || null };
  }

  throw new Error(`Unsupported EMAIL_PROVIDER: ${provider}`);
}

module.exports = {

  escapeHtml,

  buildEmailContent,

  sendAccountCreationEmail,

  sendNotificationEmail,

  verifyEmailConfiguration,

  getEmailProvider,

  getBrevoQuotaStatus,

  resetBrevoQuotaForTests,

  redactEmailSecrets

};