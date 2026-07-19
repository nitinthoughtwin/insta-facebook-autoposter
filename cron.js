const cron = require('node-cron');
const { exec } = require('child_process');

// Parse POST_TIME from environment (format HH:MM), defaults to 10:00 AM
let schedule = '0 10 * * *';
const POST_TIME = process.env.POST_TIME;

if (POST_TIME && /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/.test(POST_TIME.trim())) {
  const [hour, minute] = POST_TIME.trim().split(':');
  schedule = `${parseInt(minute, 10)} ${parseInt(hour, 10)} * * *`;
} else if (process.env.CRON_SCHEDULE) {
  schedule = process.env.CRON_SCHEDULE;
}

console.log(`Cron scheduler started. Will post daily at schedule: ${schedule}`);

cron.schedule(schedule, () => {
  console.log(`[${new Date().toISOString()}] Triggering scheduled post...`);
  exec('node post.js', (error, stdout, stderr) => {
    if (stdout) console.log(stdout);
    if (stderr) console.error(stderr);
    if (error) console.error('Cron job error:', error.message);
  });
});
