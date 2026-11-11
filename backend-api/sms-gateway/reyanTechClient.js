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
      const parsed = parseFloat(responseData);
      return isNaN(parsed) ? 0 : Math.floor(parsed);
    }
    if (typeof responseData === 'object') {
      const val = responseData.balance ?? responseData.credit ?? responseData.credits ?? responseData.sms_balance ?? (responseData.data ? (responseData.data.balance ?? responseData.data.credit ?? responseData.data.credits) : null);
      if (val !== null && val !== undefined) {
        const parsed = parseFloat(val);
        return isNaN(parsed) ? 0 : Math.floor(parsed);
      }
    }
    return 0;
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

  async sendSms({ sender_id, reference, mobile, message, ApiKey, ClientID, token }) {
    const payload = {
      sender_id: sender_id || this.defaultSenderId,
      reference: reference,
      mobile: mobile,
      message: message,
      ApiKey: ApiKey || this.defaultApiKey,
      ClientID: ClientID || this.defaultClientId
    };

    const headers = {
      'Content-Type': 'application/json'
    };

    const authToken = token || this.defaultToken;
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }

    try {
      console.log(`[ReyanTech] Sending SMS to ${mobile} (Ref: ${reference}, Sender: ${payload.sender_id})...`);
      const response = await axios.post(this.apiUrl, payload, {
        headers,
        timeout: 15000
      });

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

    const headers = {
      'Content-Type': 'application/json'
    };

    const authToken = token || this.defaultToken;
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }

    try {
      console.log(`[ReyanTech] Fetching balance for sender_id: ${payload.sender_id} (Client ID: ${payload.ClientID})...`);
      const response = await axios.post(this.balanceUrl, payload, {
        headers,
        timeout: 10000
      });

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
