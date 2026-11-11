# Independent ReyanTech SMS Gateway - VPS Deployment Guide & Linux Commands

## Overview
This guide provides exact Linux terminal commands to set up, configure, migrate, and deploy the independent ReyanTech SMS Gateway (`sms-gateway`) on your VPS (`/var/www/sync-service/backend-api/sms-gateway/`).

---

## Configuration Features (`MsgConfig`)

| Column | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `sendPsms` | `TINYINT` | `1` | `1` = Send Producer SMS (Produce collections: `transtype = 1`). `0` = Skip gracefully with log. |
| `sendDsms` | `TINYINT` | `1` | `1` = Send Non-Producer/Deduction SMS (`transtypes 2, 5, 6`). `0` = Skip gracefully with log. |
| `MsgBalance` | `INT` | `0` | Live SMS Balance dynamically fetched from ReyanTech API (never hardcoded). |

---

## Method A: One-Command Automated Deployment (Recommended)

SSH into your VPS and run the automated deployment script:

```bash
cd /var/www/sync-service/backend-api/sms-gateway
chmod +x deploy.sh
./deploy.sh
```

---

## Method B: Step-by-Step Manual Linux Commands

If you prefer to run the commands manually step by step on your VPS terminal:

### 1. Navigate to Project Directory & Create Logs Directory
```bash
cd /var/www/sync-service/backend-api/sms-gateway
mkdir -p logs
```

### 2. Create and Configure `.env` File
```bash
cp .env.example .env
nano .env
```
*(Fill in your live ReyanTech API Token, API Key, Client ID, and MySQL password, then save with `Ctrl+O`, `Enter`, `Ctrl+X`).*

### 3. Install Node.js Production Dependencies
```bash
npm install --production
```

### 4. Run MySQL Database Migration
```bash
mysql -u root -p rt_scale < MIGRATION_SMS_GATEWAY.sql
```
*(Enter your MySQL root password when prompted. This updates `MsgConfig` with `sendPsms`, `sendDsms`, `MsgBalance`, creates `MsgOut`, and adds `sms_status` to `transactions`).*

### 5. Start Services with PM2
```bash
# Start independent processes
pm2 start ecosystem.config.js

# Save PM2 process list so they restart on reboot
pm2 save

# Setup PM2 startup service (if not already configured)
pm2 startup
```

### 6. Verify Deployment & Status
```bash
# Check PM2 process status
pm2 status

# View live logs for API server
pm2 logs sms-gateway

# View live logs for background worker
pm2 logs sms-worker
```

---

## Live API Testing Commands (cURL)

### 1. Health Check
```bash
curl -X GET http://localhost:3001/health
```

### 2. Check & Sync ReyanTech SMS Balance
```bash
curl -X GET "http://localhost:3001/api/sms/balance?ccode=D001"
```

### 3. View / Update Society SMS Configuration (`MsgConfig`)
```bash
# View config for society D001
curl -X GET "http://localhost:3001/api/sms/config?ccode=D001"

# Enable Producer SMS (sendPsms=1) & Disable Non-Producer SMS (sendDsms=0)
curl -X POST http://localhost:3001/api/sms/config \
  -H "Content-Type: application/json" \
  -d '{
    "ccode": "D001",
    "sendPsms": 1,
    "sendDsms": 0
  }'
```

### 4. Send Single SMS (Queue)
```bash
curl -X POST http://localhost:3001/api/sms/send \
  -H "Content-Type: application/json" \
  -d '{
    "ccode": "D001",
    "mcode": "0026",
    "mobile": "0716809429",
    "message": "Your milk collection receipt has been processed successfully.",
    "sender_id": "CHURE DAIRY"
  }'
```
