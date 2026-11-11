#!/bin/bash
# ==============================================================================
# Independent ReyanTech SMS Gateway - Automated VPS Deployment Script
# Target: /var/www/sync-service/backend-api/sms-gateway/
# ==============================================================================

set -e

SMS_GATEWAY_DIR="/var/www/sync-service/backend-api/sms-gateway"

echo "=================================================="
echo "Starting ReyanTech SMS Gateway Deployment..."
echo "=================================================="

# 1. Create target directories
echo "[1/6] Creating directories..."
mkdir -p "$SMS_GATEWAY_DIR/logs"
cd "$SMS_GATEWAY_DIR"

# 2. Check for .env file
if [ ! -f ".env" ]; then
    if [ -f ".env.example" ]; then
        echo "[2/6] Creating .env from .env.example..."
        cp .env.example .env
        echo "⚠️ Please edit .env with your live ReyanTech API credentials and database password!"
    else
        echo "❌ Error: .env.example not found!"
        exit 1
    fi
else
    echo "[2/6] Existing .env found. Skipping creation."
fi

# 3. Install Node.js dependencies
echo "[3/6] Installing Node.js production dependencies..."
npm install --production

# 4. Run MySQL Database Migration
echo "[4/6] Running database migration (MIGRATION_SMS_GATEWAY.sql)..."
read -p "Enter MySQL database user [root]: " DB_USER
DB_USER=${DB_USER:-root}
read -p "Enter MySQL database name [rt_scale]: " DB_NAME
DB_NAME=${DB_NAME:-rt_scale}

mysql -u "$DB_USER" -p "$DB_NAME" < MIGRATION_SMS_GATEWAY.sql
echo "✅ Database migration completed successfully."

# 5. Configure PM2 Processes
echo "[5/6] Setting up PM2 processes..."
if command -v pm2 &> /dev/null; then
    pm2 delete sms-gateway sms-worker 2>/dev/null || true
    pm2 start ecosystem.config.js
    pm2 save
    echo "✅ PM2 processes 'sms-gateway' and 'sms-worker' started."
else
    echo "⚠️ PM2 is not installed globally. Installing PM2..."
    npm install -g pm2
    pm2 start ecosystem.config.js
    pm2 save
    pm2 startup
    echo "✅ PM2 installed and started successfully."
fi

echo "=================================================="
echo "🎉 SMS Gateway deployment completed successfully!"
echo "=================================================="
echo "Check status with: pm2 status"
echo "Check logs with:   pm2 logs sms-gateway"
echo "=================================================="
