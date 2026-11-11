/**
 * PM2 Ecosystem Configuration for Independent sms-gateway
 */
module.exports = {
  apps: [
    {
      name: 'sms-gateway',
      script: './server.js',
      instances: 1,
      exec_mode: 'fork',
      env: {
        NODE_ENV: 'production',
        PORT: 3001
      },
      max_memory_restart: '300M',
      error_file: './logs/sms-gateway-error.log',
      out_file: './logs/sms-gateway-out.log',
      merge_logs: true,
      time: true
    },
    {
      name: 'sms-worker',
      script: './worker.js',
      instances: 1,
      exec_mode: 'fork',
      env: {
        NODE_ENV: 'production',
        WORKER_INTERVAL_MS: 15000
      },
      max_memory_restart: '300M',
      error_file: './logs/sms-worker-error.log',
      out_file: './logs/sms-worker-out.log',
      merge_logs: true,
      time: true
    }
  ]
};
