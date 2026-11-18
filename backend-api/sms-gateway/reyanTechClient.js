/**
 * ReyanTech SMS API Client - Sequential ccode-prefixed references (e.g. D00100001)
 */
const axios = require('axios');
require('dotenv').config();

class ReyanTechClient {
  constructor() {
    this.apiUrl = process.env.REYANTECH_API_URL || 'https://reyantech.co.ke/api/send-sms.php';
    this.balanceUrl = process.env.REYANTECH_BALANCE_URL || 'https://reyantech.co.ke/api/get-balance.php';
    this.defaultToken = process.env.REYANTECH_API_TOKEN || '';
    this.defaultApiKey = process.env.REYANTECH_API_KEY || '';
    this.defaultClientId = process.env.REYANTECH_CLIENT_ID || '';
    this.defaultSenderId = process.env.REYANTECH_DEFAULT_SENDER_ID || 'CHURE DAIRY';
  }

  /**
   * Generates sequential unique reference using ccode and RowID (e.g., D00100001)
   */
  generateReference(ccode, rowId) {
    const sanitizedCcode = (ccode || 'GEN').trim().toUpperCase();
    const paddedId = String(rowId || Date.now()).padStart(5, '0');
    return `${sanitizedCcode}${paddedId}`.substring(0, 120);
  }

  /**
   * Parses numeric balance integer from API response structure
   */
  extractNumericBalance(responseData) {
    if (responseData === null || responseData === undefined) return 0;
    if (typeof responseData === 'number') return Math.floor(responseData);
    if (typeof responseData === 'string') {
      try {
        const parsed = JSON.parse(responseData);
        return this.extractNumericBalance(parsed);
      } catch (e) {
        const directParsed = parseFloat(responseData);
        if (!isNaN(directParsed)) return Math.floor(directParsed);
        const match = responseData.match(/(?:balance|credit|credits|units|available|sms|count)\s*[:=]?\s*([0-9]+\.[0-9]+|[0-9]+)/i);
        if (match && match[1]) {
          const matchedNum = parseFloat(match[1]);
          if (!isNaN(matchedNum)) return Math.floor(matchedNum);
        }
        const numMatch = responseData.match(/([0-9]+\.[0-9]+|[0-9]+)/);
        if (numMatch && numMatch[1]) {
          const fallbackNum = parseFloat(numMatch[1]);
          if (!isNaN(fallbackNum)) return Math.floor(fallbackNum);
        }
      }
    }
    if (typeof responseData === 'object') {
      const val = responseData.balance ?? responseData.credit ?? responseData.credits ?? responseData.sms_balance ?? responseData.available ?? responseData.units ?? responseData.sms ?? responseData.count ?? responseData.balance_units ?? (responseData.data ? (responseData.data.balance ?? responseData.data.credit ?? responseData.data.credits ?? responseData.data.sms_balance ?? responseData.data.available ?? responseData.data.units ?? responseData.data.sms) : (responseData.result ? (responseData.result.balance ?? responseData.result.credit ?? responseData.result.credits) : null));
      if (val !== null && val !== undefined) {
        const parsed = parseFloat(val);
        return isNaN(parsed) ? 0 : Math.floor(parsed);
      }
      for (const v of Object.values(responseData)) {
        if (typeof v === 'number') return Math.floor(v);
        if (typeof v === 'string') {
          const p = parseFloat(v);
          if (!isNaN(p)) return Math.floor(p);
        }
      }
    }
    return 0;
  }

  /**
   * Formats exact error code and relevant error message from API response.
   * Extracts specific error message strings and truncates HTML or lengthy responses.
   */
  formatApiError(httpStatus, errorData) {
    const codeStr = httpStatus ? `HTTP ${httpStatus}` : 'API Error';
    if (!errorData) {
      return `${codeStr} - Unknown Error`;
    }

    let messageStr = '';

    if (typeof errorData === 'object') {
      messageStr = errorData.error || errorData.message || errorData.msg || errorData.reason || errorData.description || JSON.stringify(errorData);
    } else if (typeof errorData === 'string') {
      messageStr = errorData;
    } else {
      messageStr = String(errorData);
    }

    if (typeof messageStr === 'string' && messageStr.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(messageStr);
        messageStr = parsed.error || parsed.message || parsed.msg || parsed.reason || parsed.description || messageStr;
      } catch (e) {
        // Leave as is if JSON parsing fails
      }
    }

    if (typeof messageStr === 'string' && (messageStr.includes('<html') || messageStr.includes('<head') || messageStr.includes('<body') || messageStr.includes('<!DOCTYPE'))) {
      if (this.isWafBlockHtml(messageStr)) {
        messageStr = 'WAF Firewall Block (cPGuard Captcha Security Check)';
      } else {
        const titleMatch = messageStr.match(/<title[^>]*>(.*?)<\/title>/i) || messageStr.match(/<h1[^>]*>(.*?)<\/h1>/i);
        if (titleMatch && titleMatch[1]) {
          messageStr = titleMatch[1].replace(/<[^>]+>/g, '').trim();
        } else {
          messageStr = messageStr.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        }
      }
    }

    if (typeof messageStr === 'string' && messageStr.length > 120) {
      messageStr = messageStr.substring(0, 117) + '...';
    }

    return `${codeStr} - ${messageStr}`;
  }

  /**
   * Calculates SMS segment count based on text length and encoding (GSM-7 vs Unicode)
   */
  calculateSmsCount(text) {
    if (!text) return 0;
    const len = text.length;
    // GSM-7 basic character set test (plus euro symbol)
    const isUnicode = /[^\u0000-\u007F\u20AC]/.test(text);
    if (isUnicode) {
      return len <= 70 ? 1 : Math.ceil(len / 67);
    }
    return len <= 160 ? 1 : Math.ceil(len / 153);
  }

  /**
   * Extracts SMS cost/charge/credits from ReyanTech API response or returns null if not provided
   */
  extractSmsCost(responseData) {
    if (responseData && typeof responseData === 'object') {
      const costVal = responseData.cost ?? responseData.sms_cost ?? responseData.charge ?? responseData.credits_deducted ?? responseData.total_cost ?? responseData.amount ?? responseData.price ?? (responseData.data ? (responseData.data.cost ?? responseData.data.sms_cost ?? responseData.data.charge ?? responseData.data.total_cost ?? responseData.data.amount ?? responseData.data.price) : null);
      if (costVal !== null && costVal !== undefined) {
        const parsed = parseFloat(costVal);
        if (!isNaN(parsed) && parsed >= 0) {
          return parseFloat(parsed.toFixed(2));
        }
      }
    }
    return null;
  }

  /**
   * Extracts SMS page/segment count from ReyanTech API response or falls back
   */
  extractSmsCount(responseData, fallbackMsgCount = 1) {
    if (responseData && typeof responseData === 'object') {
      const countVal = responseData.sms_count ?? responseData.pages ?? responseData.count ?? responseData.parts ?? responseData.segments ?? (responseData.data ? (responseData.data.sms_count ?? responseData.data.pages ?? responseData.data.count ?? responseData.data.parts ?? responseData.data.segments) : null);
      if (countVal !== null && countVal !== undefined) {
        const parsed = parseInt(countVal, 10);
        if (!isNaN(parsed) && parsed > 0) {
          return parsed;
        }
      }
    }
    return fallbackMsgCount;
  }

  getStandardHeaders(token) {
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Content-Type': 'application/json'
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
  }

  isWafBlockHtml(data) {
    if (typeof data === 'string') {
      return /Security Check|cPGuard|Verify you are human|Firewall Block|altcha/i.test(data);
    }
    return false;
  }

  async sendSms({ sender_id, reference, mobile, message, ApiKey, ClientID, token }) {
    const payload = {
      sender_id: sender_id || this.defaultSenderId,
      reference: reference,
      mobile: mobile,
      message: message,
      ApiKey: ApiKey || this.defaultApiKey,
      ClientID: ClientID || this.defaultClientId
    };

    const headers = this.getStandardHeaders(token || this.defaultToken);

    try {
      console.log(`[ReyanTech] Sending SMS via POST (JSON) to ${mobile} (Ref: ${reference}, Sender: ${payload.sender_id})...`);
      const response = await axios.post(this.apiUrl, payload, {
        headers,
        timeout: 15000
      });

      if (this.isWafBlockHtml(response.data)) {
        console.error(`[ReyanTech] Send SMS blocked by cPGuard WAF Firewall (Security Check HTML page).`);
        return {
          success: false,
          httpStatus: 403,
          error: 'WAF_FIREWALL_BLOCK: cPGuard Security Check Required. Server firewall blocked automated User-Agent.'
        };
      }

      return {
        success: true,
        httpStatus: response.status,
        data: response.data
      };
    } catch (error) {
      const httpStatus = error.response ? error.response.status : 500;
      let errorData = error.response ? error.response.data : error.message;
      if (typeof errorData !== 'string') {
        errorData = JSON.stringify(errorData);
      }
      console.error(`[ReyanTech] Send SMS Error HTTP ${httpStatus}:`, errorData);
      return {
        success: false,
        httpStatus,
        error: errorData
      };
    }
  }

  async getBalance({ sender_id, ApiKey, ClientID, token }) {
    const payload = {
      sender_id: sender_id || this.defaultSenderId,
      ApiKey: ApiKey || this.defaultApiKey,
      ClientID: ClientID || this.defaultClientId
    };

    const headers = this.getStandardHeaders(token || this.defaultToken);

    try {
      console.log(`[ReyanTech] Fetching balance via POST (JSON) for sender_id: ${payload.sender_id} (Client ID: ${payload.ClientID})...`);
      const response = await axios.post(this.balanceUrl, payload, {
        headers,
        timeout: 10000
      });

      if (this.isWafBlockHtml(response.data)) {
        console.error(`[ReyanTech] Balance check blocked by cPGuard WAF Firewall (Security Check HTML page).`);
        return {
          success: false,
          httpStatus: 403,
          error: 'WAF_FIREWALL_BLOCK: cPGuard Security Check Required. Server firewall blocked automated User-Agent.'
        };
      }

      return {
        success: true,
        httpStatus: response.status,
        data: response.data
      };
    } catch (error) {
      const httpStatus = error.response ? error.response.status : 500;
      let errorData = error.response ? error.response.data : error.message;
      if (typeof errorData !== 'string') {
        errorData = JSON.stringify(errorData);
      }
      console.error(`[ReyanTech] Get Balance Error HTTP ${httpStatus}:`, errorData);
      return {
        success: false,
        httpStatus,
        error: errorData
      };
    }
  }
}

module.exports = new ReyanTechClient();
