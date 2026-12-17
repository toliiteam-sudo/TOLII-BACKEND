const nodemailer = require('nodemailer');
const { env } = require('../../config/env');

let mockMailer = null;

function setMockMailer(fn) {
  mockMailer = fn;
}

function buildOtpHtml(otp) {
  return `
    <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
      <h2 style="color: #063E9E; margin-top: 0;">TOLII Verification Code</h2>
      <p style="color: #334155; font-size: 15px;">Use the verification code below to sign in to your TOLII account. This code expires in 5 minutes.</p>
      <div style="background: #EFF6FF; border-radius: 8px; padding: 16px; text-align: center; margin: 20px 0;">
        <span style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #063E9E;">${otp}</span>
      </div>
      <p style="color: #64748b; font-size: 13px;">If you didn't request this code, you can safely ignore this email.</p>
    </div>
  `;
}

async function sendViaSmtp(toEmail, subject, html) {
  if (!env.SMTP_USER) return false;
  let auth;
  if (env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET && env.GMAIL_REFRESH_TOKEN) {
    auth = {
      type: 'OAuth2',
      user: env.SMTP_USER,
      clientId: env.GMAIL_CLIENT_ID,
      clientSecret: env.GMAIL_CLIENT_SECRET,
      refreshToken: env.GMAIL_REFRESH_TOKEN,
    };
  } else if (env.SMTP_PASS) {
    auth = {
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    };
  } else {
    return false;
  }

  const transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth,
  });

  await transporter.sendMail({
    from: `"${env.OTP_FROM_NAME}" <${env.SMTP_USER || env.OTP_FROM_EMAIL}>`,
    to: toEmail,
    subject,
    html,
  });
  return true;
}

async function sendViaBrevo(toEmail, subject, html) {
  if (!env.BREVO_API_KEY) return false;
  const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': env.BREVO_API_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sender: { name: env.OTP_FROM_NAME, email: env.OTP_FROM_EMAIL },
      to: [{ email: toEmail }],
      subject,
      htmlContent: html,
    }),
  });
  if (!resp.ok) {
    throw new Error(`Brevo HTTP ${resp.status}`);
  }
  return true;
}

async function sendViaResend(toEmail, subject, html) {
  if (!env.RESEND_API_KEY) return false;
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: `${env.OTP_FROM_NAME} <${env.OTP_FROM_EMAIL}>`,
      to: [toEmail],
      subject,
      html,
    }),
  });
  if (!resp.ok) {
    throw new Error(`Resend HTTP ${resp.status}`);
  }
  return true;
}

async function sendViaMailjet(toEmail, subject, html) {
  if (!env.MAILJET_API_KEY || !env.MAILJET_SECRET_KEY) return false;
  const basic = Buffer.from(`${env.MAILJET_API_KEY}:${env.MAILJET_SECRET_KEY}`).toString('base64');
  const resp = await fetch('https://api.mailjet.com/v3.1/send', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      Messages: [
        {
          From: { Email: env.OTP_FROM_EMAIL, Name: env.OTP_FROM_NAME },
          To: [{ Email: toEmail }],
          Subject: subject,
          HTMLPart: html,
        },
      ],
    }),
  });
  if (!resp.ok) {
    throw new Error(`Mailjet HTTP ${resp.status}`);
  }
  return true;
}

async function sendOtpEmail(toEmail, otp) {
  if (mockMailer) {
    await mockMailer(toEmail, otp);
    return { provider: 'mock' };
  }

  const subject = `${otp} is your TOLII login code`;
  const html = buildOtpHtml(otp);
  const providers = [
    { name: 'smtp', fn: () => sendViaSmtp(toEmail, subject, html) },
    { name: 'brevo', fn: () => sendViaBrevo(toEmail, subject, html) },
    { name: 'resend', fn: () => sendViaResend(toEmail, subject, html) },
    { name: 'mailjet', fn: () => sendViaMailjet(toEmail, subject, html) },
  ];

  const errors = [];
  for (const p of providers) {
    try {
      const sent = await p.fn();
      if (sent) return { provider: p.name };
    } catch (err) {
      errors.push(`${p.name}: ${err.message}`);
    }
  }

  if (env.NODE_ENV !== 'production') {
    console.info(`[DEV OTP] Email to ${toEmail}: ${otp}`);
    return { provider: 'console_dev' };
  }

  throw new Error(`All email providers failed: ${errors.join('; ') || 'none configured'}`);
}

module.exports = {
  sendOtpEmail,
  setMockMailer,
};
