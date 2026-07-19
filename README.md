# IG/FB Daily Auto Poster

Automatically posts one photo/video (as Reel) daily to your Instagram Business account and optionally your Facebook Page, using the Meta Graph API.

## Setup (one-time, ~30-40 min)

### 1. Prerequisites
- Instagram account converted to **Business or Creator**
- Instagram linked to a **Facebook Page**
- Meta Developer App created (developers.facebook.com → Create App → type: Business)
- Your own Instagram account added as a **Tester** in App Roles, and accepted from the Instagram app (Settings → Apps and Websites → Tester Invites)
- A [Cloudinary](https://cloudinary.com) free account (Graph API requires publicly accessible media URLs — your local files won't work directly)

### 2. Get your credentials

**Access Token:**
1. Go to https://developers.facebook.com/tools/explorer
2. Select your app, add permissions: `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement`
3. Generate token, then exchange it for a long-lived token (60 days):
   ```
   GET https://graph.facebook.com/v21.0/oauth/access_token?grant_type=fb_exchange_token&client_id={app-id}&client_secret={app-secret}&fb_exchange_token={short-lived-token}
   ```

**IG User ID & Page ID:**
```
GET https://graph.facebook.com/v21.0/me/accounts?access_token={token}
```
This gives your Page ID. Then:
```
GET https://graph.facebook.com/v21.0/{page-id}?fields=instagram_business_account&access_token={token}
```
This gives your Instagram Business Account ID.

### 3. Install & configure

```bash
npm install
cp .env.example .env
```

Fill in `.env` with your `IG_USER_ID`, `FB_PAGE_ID`, `ACCESS_TOKEN`, and Cloudinary credentials.

### 4. Add your content

Put images/videos in the `content/` folder (create it if it doesn't exist). Name them so alphabetical order = posting order, e.g.:
```
content/
  01-monday.jpg
  02-tuesday.mp4
  03-wednesday.jpg
```
The script cycles through them one per day and loops back to the start.

Edit `caption.txt` — one caption per line, picked randomly each run.

### 5. Test it manually first

```bash
npm run post
```
Check your Instagram to confirm it posted correctly before relying on the cron job.

### 6. Run daily automatically

**Option A — keep a process running (simple, needs the machine always on):**
```bash
npm run start-cron
```
Runs in foreground; use `pm2` to keep it alive in background:
```bash
npm install -g pm2
pm2 start cron.js --name ig-poster
pm2 save
```

**Option B — server cron (recommended for production, e.g. a VPS):**
```bash
crontab -e
```
Add:
```
0 10 * * * cd /path/to/ig-auto-poster && node post.js >> post.log 2>&1
```
This runs daily at 10:00 AM server time — no need for `cron.js`/`node-cron` in this case.

**Option C — free cloud scheduler (no server needed):**
Deploy `post.js` as a serverless function (AWS Lambda, Vercel Cron, GitHub Actions scheduled workflow) and trigger it daily. GitHub Actions is easiest and free:
```yaml
# .github/workflows/daily-post.yml
on:
  schedule:
    - cron: '0 10 * * *'
jobs:
  post:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - run: npm install
      - run: node post.js
        env:
          IG_USER_ID: ${{ secrets.IG_USER_ID }}
          ACCESS_TOKEN: ${{ secrets.ACCESS_TOKEN }}
          # ...etc, add all secrets in repo Settings → Secrets
```

## Important notes

- **Token expiry**: Long-lived tokens expire in 60 days. For true "set and forget," get a **System User token** via Meta Business Suite (Business Settings → Users → System Users) — it doesn't expire.
- **Reels processing**: Video containers take time to process; the script polls status before publishing, so don't worry if a Reel post takes a minute longer than an image post.
- **Rate limits**: Graph API allows a generous number of posts/day for a single account — daily posting is well within limits.
