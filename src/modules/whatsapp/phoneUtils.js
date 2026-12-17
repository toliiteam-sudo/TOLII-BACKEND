const { AppError } = require('../../middleware/errorHandler');

/**
 * Normalizes a phone number into canonical digits (e.g. '917984551150'),
 * E.164 format ('+917984551150'), and WhatsApp JID ('917984551150@s.whatsapp.net').
 */
function normalizeWhatsAppPhone(rawPhone) {
  let digits = String(rawPhone || '').replace(/\D/g, '');
  if (digits.length === 10) {
    digits = `91${digits}`;
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = `91${digits.slice(1)}`;
  }

  if (digits.length < 10 || digits.length > 15) {
    throw new AppError(400, 'INVALID_PHONE', 'Please enter a valid mobile number with country code');
  }
  if (digits.length === 12 && digits.startsWith('91') && !/^[6-9]/.test(digits.slice(2))) {
    throw new AppError(400, 'INVALID_PHONE', 'Please enter a valid 10-digit Indian mobile number');
  }

  return {
    digits,
    e164: `+${digits}`,
    jid: `${digits}@s.whatsapp.net`,
  };
}

module.exports = { normalizeWhatsAppPhone };
