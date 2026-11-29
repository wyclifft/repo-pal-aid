# SMS Status Codes & Retryability Reference

This document details the status codes stored in `transactions.sms_status` and `MsgOut.MsgSent`, indicating which codes are automatically retried by the background SMS worker, which require administrative action, and how cooldowns function.

---

## Complete Status Code Reference Table

| Status Code | Status Name | Retryable by Worker? | Description & Resolution |
| :---: | :--- | :---: | :--- |
| **`0`** | **Pending / Retryable** | **YES (Automatic)** | Message is waiting in the queue or was re-queued after a temporary/transient failure (e.g. temporary network error, HTTP `429` rate limit, HTTP `500`/`502` server error, HTTP `402` Low Credit, or HTTP `403` WAF Firewall block). The worker automatically retries these. |
| **`1`** | **Successfully Sent** | **NO (Completed)** | Message was successfully delivered or accepted by the ReyanTech SMS provider API (HTTP `200` or `201`). |
| **`2`** | **Skipped (Filtered)** | **NO (Completed)** | Message was intentionally skipped based on society configuration (`sendPsms = 0` for milk collections or `sendDsms = 0` for store sales). |
| **`3`** | **Permanent Failure** | **NO (Manual Action)** | Non-retryable error (e.g. invalid recipient mobile number format, blacklisted phone number, or invalid request payload). |
| **`4`** | **Unregistered / Inactive Society** | **NO (Admin Action + SQL Reset)** | Society code (`ccode`) is missing from `MsgConfig`, has missing API credentials (`sender_id`, `ApiKey`, `ClientID`), or is set to inactive (`Active = 0`). **Not retried automatically.** |
| **`5`** | **In-Flight / Atomic Lock** | **N/A (Temporary)** | Temporarily set while the worker locks matching records for batching, waits for the 7-second stabilization buffer, and dispatches to the API. |

---

## Deep Dive: Status Code `4` (Unregistered / Inactive Society)

### Is Status `4` Retryable?
* **By the Automated Worker**: **NO.** The worker skips status `4` records to prevent continuous log spam for unconfigured or disabled societies.
* **How to Recover & Re-queue Status `4` Records**:
  1. Register or update the society in `MsgConfig` via API (`POST /api/sms/config`) or MySQL:
     ```sql
     INSERT INTO MsgConfig (ccode, sender_id, ApiKey, ClientID, token, Active)
     VALUES ('D004', 'SOCIETY SENDER', 'YOUR_API_KEY', 'YOUR_CLIENT_ID', 'YOUR_TOKEN', 1)
     ON DUPLICATE KEY UPDATE Active = 1, ApiKey = VALUES(ApiKey), ClientID = VALUES(ClientID);
     ```
  2. Re-queue the status `4` transactions back to `0` for processing:
     ```sql
     UPDATE transactions 
     SET sms_status = 0 
     WHERE ccode = 'D004' AND sms_status = 4;
     ```

---

## Dynamic Cooldown & Automatic Early-Lift Probing

When transient errors occur, the worker applies a temporary in-memory cooldown to avoid flooding the provider's API. During the cooldown:

1. **Low Credit / Zero Balance (HTTP 402)**:
   - **Cooldown**: 15 minutes.
   - **Probing**: Every 60 seconds during cooldown, the worker queries ReyanTech API (`get-balance.php`).
   - **Early Lift**: As soon as live balance `> 0` is confirmed, the cooldown is **immediately cancelled** and queued SMS messages send without waiting out the 15 minutes!

2. **WAF Firewall Block / Captcha (HTTP 403)**:
   - **Cooldown**: 10 minutes.
   - **Probing**: Every 60 seconds during cooldown, the worker queries ReyanTech API.
   - **Early Lift**: As soon as cPGuard unblocks the server IP and returns a valid JSON response instead of the Captcha HTML page, the cooldown is **immediately cancelled** and queued SMS messages send right away!
