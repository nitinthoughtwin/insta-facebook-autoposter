const { run } = require('../post');

module.exports = async (req, res) => {
  // Allow Vercel Cron triggered requests, verifying the Authorization header
  const authHeader = req.headers.authorization;
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    console.log('Vercel Cron Triggered Daily Post Execution');
    await run();
    return res.status(200).json({ success: true, message: 'Daily post completed successfully.' });
  } catch (err) {
    console.error('Error during Vercel Cron posting:', err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
};
