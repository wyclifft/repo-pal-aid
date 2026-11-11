/**
 * USSD Endpoint Handler for Africa's Talking integration.
 *
 * Route: POST /api/ussd
 */

const querystring = require('querystring');
const { handleUssdSession, maskPhoneNumber, getErrorText } = require('./ussdService');

const MAX_BODY_BYTES = 64 * 1024; // 64KB max request body limit

/**
 * Reads raw POST body and parses either application/x-www-form-urlencoded or application/json.
 */
function parseUssdBody(req) {
  return new Promise((resolve) => {
    let bodyStr = '';
    let tooLarge = false;

    req.on('data', (chunk) => {
      if (tooLarge) return;
      bodyStr += chunk.toString();
      if (bodyStr.length > MAX_BODY_BYTES) {
        tooLarge = true;
        bodyStr = '';
      }
    });

    req.on('end', () => {
      if (tooLarge || !bodyStr || !bodyStr.trim()) {
        return resolve({});
      }

      const contentType = (req.headers['content-type'] || '').toLowerCase();

      if (contentType.includes('application/json')) {
        try {
          return resolve(JSON.parse(bodyStr));
        } catch (e) {
          return resolve({});
        }
      }

      // Default: urlencoded
      try {
        const parsed = querystring.parse(bodyStr);
        if (parsed && (parsed.sessionId || parsed.phoneNumber || parsed.serviceCode || parsed.text !== undefined)) {
          return resolve(parsed);
        }
        // Fallback JSON parse
        return resolve(JSON.parse(bodyStr));
      } catch (e) {
        return resolve({});
      }
    });

    req.on('error', () => resolve({}));
  });
}

/**
 * Sends a plain text USSD response formatted for Africa's Talking.
 */
function sendUssdText(res, text, status = 200, corsHeaders = {}) {
  const body = String(text || '');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf-8'),
    ...corsHeaders
  });
  res.end(body);
}

/**
 * USSD Router match and execution.
 */
async function handleUssdRoutes({ pool, path, method, req, res, corsHeaders }) {
  if (path !== '/api/ussd') {
    return false;
  }

  if (method === 'OPTIONS') {
    res.writeHead(200, corsHeaders);
    res.end();
    return true;
  }

  if (method !== 'POST') {
    sendUssdText(res, 'END Invalid HTTP method.', 405, corsHeaders);
    return true;
  }

  try {
    const body = await parseUssdBody(req);

    const sessionId = String(body.sessionId || body.session_id || '').trim();
    const serviceCode = String(body.serviceCode || body.service_code || '').trim();
    const phoneNumber = String(body.phoneNumber || body.phone_number || body.phone || body.msisdn || '').trim();
    const text = String(body.text !== undefined ? body.text : (body.user_input !== undefined ? body.user_input : '')).trim();

    if (!sessionId || !phoneNumber) {
      sendUssdText(res, 'END Invalid request. Required USSD parameters missing.', 400, corsHeaders);
      return true;
    }

    console.log(`[USSD] Session=${sessionId} Phone=${maskPhoneNumber(phoneNumber)} Code=${serviceCode} Input="${text}"`);

    const responseText = await handleUssdSession({
      pool,
      sessionId,
      serviceCode,
      phoneNumber,
      text
    });

    sendUssdText(res, responseText, 200, corsHeaders);
    return true;
  } catch (err) {
    console.error('[USSD][ERROR] Failed to process USSD session:', err?.message || err);
    sendUssdText(res, getErrorText(), 200, corsHeaders);
    return true;
  }
}

module.exports = {
  handleUssdRoutes
};
