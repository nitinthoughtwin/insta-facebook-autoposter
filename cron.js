const cron = require('node-cron');
const { exec } = require('child_process');

// Runs every day at 10:00 AM IST (server time — adjust if server is in different TZ)
// Cron format: minute hour day month weekday
const SCHEDULE = process.env.CRON_SCHEDULE || '0 10 * * *';

console.log(`Cron scheduler started. Will post daily at schedule: ${SCHEDULE}`);

cron.schedule(SCHEDULE, () => {
  console.log(`[${new Date().toISOString()}] Triggering scheduled post...`);
  exec('node post.js', (error, stdout, stderr) => {
    if (stdout) console.log(stdout);
    if (stderr) console.error(stderr);
    if (error) console.error('Cron job error:', error.message);
  });
});
