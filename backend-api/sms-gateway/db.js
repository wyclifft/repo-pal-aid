/**
 * Independent MySQL Connection Pool for SMS Gateway
 */
const mysql = require('mysql2/promise');
require('dotenv').config();

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || '127.0.0.1',
  port: parseInt(process.env.MYSQL_PORT || '3306', 10),
  user: process.env.MYSQL_USER || 'root',
  password: process.env.MYSQL_PASSWORD || 'mirage',
  database: process.env.MYSQL_DATABASE || 'rt_scale',
  waitForConnections: true,
  connectionLimit: parseInt(process.env.MYSQL_CONNECTION_LIMIT || '5', 10),
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000
});

async function testConnection() {
  try {
    await pool.query('SELECT 1');
    console.log('[SMS Gateway DB] MySQL connection pool established successfully.');
  } catch (error) {
    console.error('[SMS Gateway DB] Failed to establish MySQL connection pool:', error.message);
  }
}

testConnection();

module.exports = pool;
