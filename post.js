require('dotenv').config();
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const FormData = require('form-data');

// ---------- CONFIG ----------
const {
  IG_USER_ID,
  ACCESS_TOKEN,
  FB_PAGE_ID,
  FB_PAGE_ACCESS_TOKEN,
  USE_CLOUDINARY,
  CLOUDINARY_CLOUD_NAME,
  CLOUDINARY_API_KEY,
  CLOUDINARY_API_SECRET,
  CONTENT_FOLDER = './content',
  CAPTION_FILE = './caption.txt',
  GOOGLE_DRIVE_FOLDER_ID,
  GOOGLE_API_KEY,
  GEMINI_API_KEY,
  KV_REST_API_URL,
  KV_REST_API_TOKEN,
} = process.env;

// Cloudinary configuration
let cloudinary;
if (USE_CLOUDINARY === 'true') {
  cloudinary = require('cloudinary').v2;
  cloudinary.config({
    cloud_name: CLOUDINARY_CLOUD_NAME,
    api_key: CLOUDINARY_API_KEY,
    api_secret: CLOUDINARY_API_SECRET,
  });
}

const GRAPH_BASE = `https://graph.instagram.com`;
const FB_GRAPH_BASE = `https://graph.facebook.com/v21.0`;

// ---------- VERCEL KV STORAGE HELPERS ----------
async function kvGet(key) {
  if (KV_REST_API_URL && KV_REST_API_TOKEN) {
    try {
      const res = await axios.get(`${KV_REST_API_URL}/get/${key}`, {
        headers: { Authorization: `Bearer ${KV_REST_API_TOKEN}` }
      });
      if (res.data.result) {
        return JSON.parse(res.data.result);
      }
    } catch (e) {
      console.error(`Vercel KV Get failed for key [${key}]:`, e.message);
    }
  }
  return null;
}

async function kvSet(key, value) {
  if (KV_REST_API_URL && KV_REST_API_TOKEN) {
    try {
      await axios.post(`${KV_REST_API_URL}/set/${key}`, JSON.stringify(value), {
        headers: { Authorization: `Bearer ${KV_REST_API_TOKEN}` }
      });
    } catch (e) {
      console.error(`Vercel KV Set failed for key [${key}]:`, e.message);
    }
  }
}

async function getActiveAccessToken() {
  const kvToken = await kvGet('instagram_access_token');
  return kvToken || ACCESS_TOKEN;
}

// ---------- CORE HELPERS ----------

// Instagram Token Auto-Renewal (checks if token is 50+ days old and refreshes it)
async function checkAndRefreshToken() {
  const activeToken = await getActiveAccessToken();
  let lastRefreshed = "";
  
  if (KV_REST_API_URL && KV_REST_API_TOKEN) {
    lastRefreshed = await kvGet('token_last_refreshed');
  } else {
    const metaPath = path.join(__dirname, 'token-meta.json');
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        lastRefreshed = meta.lastRefreshed;
      } catch (e) {}
    }
  }
  
  const now = new Date();
  let needsRefresh = false;
  if (!lastRefreshed) {
    needsRefresh = true;
  } else {
    const lastDate = new Date(lastRefreshed);
    const diffTime = Math.abs(now - lastDate);
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    if (diffDays >= 50) {
      needsRefresh = true;
    }
  }
  
  if (needsRefresh && activeToken) {
    console.log('Instagram long-lived token is older than 50 days or missing metadata. Attempting auto-renewal...');
    try {
      const res = await axios.get('https://graph.instagram.com/refresh_access_token', {
        params: {
          grant_type: 'ig_refresh_token',
          access_token: activeToken
        }
      });
      const newAccessToken = res.data.access_token;
      if (newAccessToken) {
        console.log('Successfully refreshed long-lived access token!');
        
        if (KV_REST_API_URL && KV_REST_API_TOKEN) {
          await kvSet('instagram_access_token', newAccessToken);
          await kvSet('token_last_refreshed', now.toISOString());
        } else {
          // Fallback to local files
          const envPath = path.join(__dirname, '.env');
          if (fs.existsSync(envPath)) {
            let envContent = fs.readFileSync(envPath, 'utf8');
            const regex = /^ACCESS_TOKEN=.*/m;
            if (regex.test(envContent)) {
              envContent = envContent.replace(regex, `ACCESS_TOKEN=${newAccessToken}`);
            } else {
              envContent += `\nACCESS_TOKEN=${newAccessToken}`;
            }
            fs.writeFileSync(envPath, envContent, 'utf8');
          }
          const metaPath = path.join(__dirname, 'token-meta.json');
          fs.writeFileSync(metaPath, JSON.stringify({ lastRefreshed: now.toISOString() }, null, 2), 'utf8');
        }
      }
    } catch (err) {
      console.error('Failed to auto-renew access token:', err.response?.data || err.message);
    }
  }
}

// Google Drive Integration: Get next unposted file from public folder
async function getNextGoogleDriveFile() {
  if (!GOOGLE_DRIVE_FOLDER_ID || !GOOGLE_API_KEY) {
    throw new Error('Google Drive config missing: please check GOOGLE_DRIVE_FOLDER_ID and GOOGLE_API_KEY');
  }

  console.log(`Fetching files from public Google Drive folder: ${GOOGLE_DRIVE_FOLDER_ID}`);
  const res = await axios.get('https://www.googleapis.com/drive/v3/files', {
    params: {
      q: `'${GOOGLE_DRIVE_FOLDER_ID}' in parents and trashed = false`,
      fields: 'files(id, name, mimeType)',
      key: GOOGLE_API_KEY
    }
  });

  const files = res.data.files || [];
  const mediaFiles = files
    .filter(f => /\.(jpg|jpeg|png|mp4|mov)$/i.test(f.name) || f.mimeType.startsWith('image/') || f.mimeType.startsWith('video/'))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (mediaFiles.length === 0) {
    throw new Error('No media files found in Google Drive folder.');
  }

  let postedIds = [];
  if (KV_REST_API_URL && KV_REST_API_TOKEN) {
    const kvPosted = await kvGet('posted_ids');
    if (Array.isArray(kvPosted)) {
      postedIds = kvPosted;
    }
  } else {
    const logPath = path.join(__dirname, 'posted-log.json');
    if (fs.existsSync(logPath)) {
      try {
        const logData = JSON.parse(fs.readFileSync(logPath, 'utf8'));
        postedIds = logData.postedIds || [];
      } catch (e) {}
    }
  }

  let fileToPost = mediaFiles.find(f => !postedIds.includes(f.id));
  if (!fileToPost) {
    console.log('All files from Google Drive posted. Resetting cycle...');
    postedIds = [];
    fileToPost = mediaFiles[0];
  }

  console.log(`Selected Google Drive file: ${fileToPost.name} (${fileToPost.id})`);
  
  const directUrl = `https://drive.google.com/uc?export=download&id=${fileToPost.id}`;
  const isVideo = /\.(mp4|mov)$/i.test(fileToPost.name) || fileToPost.mimeType.startsWith('video/');

  return {
    url: directUrl,
    isVideo,
    fileId: fileToPost.id,
    fileName: fileToPost.name,
    postedIds,
  };
}

// Fallback/Local Pick Today's File (alphabetical order = posting order)
function getTodaysLocalFile() {
  const files = fs.readdirSync(CONTENT_FOLDER)
    .filter(f => /\.(jpg|jpeg|png|mp4|mov)$/i.test(f))
    .sort();

  if (files.length === 0) {
    throw new Error(`No local media files found in ${CONTENT_FOLDER}`);
  }

  const stateFile = path.join(__dirname, '.last-posted.json');
  let lastIndex = -1;
  if (fs.existsSync(stateFile)) {
    lastIndex = JSON.parse(fs.readFileSync(stateFile)).lastIndex ?? -1;
  }

  const nextIndex = (lastIndex + 1) % files.length;
  fs.writeFileSync(stateFile, JSON.stringify({ lastIndex: nextIndex }));

  return path.join(CONTENT_FOLDER, files[nextIndex]);
}

// Fallback/Local captions
function getLocalCaption() {
  if (fs.existsSync(CAPTION_FILE)) {
    const lines = fs.readFileSync(CAPTION_FILE, 'utf-8')
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean);
    if (lines.length > 0) {
      return lines[Math.floor(Math.random() * lines.length)];
    }
  }
  return 'Posted automatically 🚀';
}

// Gemini AI Caption Generation (Free Tier)
async function generateCaptionWithGemini(fileName) {
  if (!GEMINI_API_KEY) {
    console.log('GEMINI_API_KEY not set. Using local caption fallback.');
    return getLocalCaption();
  }

  console.log(`Generating caption with Gemini API for: ${fileName}`);
  const cleanName = fileName.replace(/\.[^/.]+$/, "").replace(/[_-]/g, " ");
  
  try {
    const res = await axios.post(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
      {
        contents: [{
          parts: [{
            text: `Generate a short, engaging, viral caption with relevant hashtags (including #viral, #reels, etc.) for a social media video/image. The file name or context of the post is: "${cleanName}". Keep it trendy, engaging, and ready to post. Output only the caption and hashtags. Do not include any intro, outro, or conversational filler.`
          }]
        }]
      }
    );
    const text = res.data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (text) {
      return text.trim();
    }
  } catch (err) {
    console.error('Gemini API error, falling back to local caption:', err.response?.data || err.message);
  }
  return getLocalCaption();
}

// Cloudinary Uploader
async function uploadToCloudinary(filePath) {
  const isVideo = /\.(mp4|mov)$/i.test(filePath);
  const result = await cloudinary.uploader.upload(filePath, {
    resource_type: isVideo ? 'video' : 'image',
    folder: 'ig-auto-poster',
  });
  return { url: result.secure_url, isVideo };
}

// Catbox Moe anonymous fallback uploader
async function uploadToTempHost(filePath) {
  const isVideo = /\.(mp4|mov)$/i.test(filePath);
  const form = new FormData();
  form.append('reqtype', 'fileupload');
  form.append('fileToUpload', fs.createReadStream(filePath));

  const res = await axios.post('https://catbox.moe/user/api.php', form, {
    headers: form.getHeaders(),
    timeout: 30000,
  });

  const url = res.data.trim();
  return { url, isVideo };
}

async function uploadMedia(filePath) {
  if (USE_CLOUDINARY === 'true') {
    return uploadToCloudinary(filePath);
  }
  return uploadToTempHost(filePath);
}

// Instagram Graph API posting
async function postToInstagram(mediaUrl, caption, isVideo) {
  const mediaType = isVideo ? 'REELS' : undefined;

  const containerParams = {
    caption,
    access_token: process.env.ACCESS_TOKEN,
    ...(isVideo
      ? { media_type: mediaType, video_url: mediaUrl }
      : { image_url: mediaUrl }),
  };

  const createRes = await axios.post(
    `${GRAPH_BASE}/${IG_USER_ID}/media`,
    null,
    { params: containerParams }
  );
  const creationId = createRes.data.id;

  await waitForContainerReady(creationId);
  return await publishWithRetry(creationId);
}

async function publishWithRetry(creationId, maxTries = 3, delayMs = 5000) {
  for (let i = 0; i < maxTries; i++) {
    try {
      const publishRes = await axios.post(
        `${GRAPH_BASE}/${IG_USER_ID}/media_publish`,
        null,
        { params: { creation_id: creationId, access_token: process.env.ACCESS_TOKEN } }
      );
      return publishRes.data;
    } catch (err) {
      const subcode = err.response?.data?.error?.error_subcode;
      const isNotReadyYet = subcode === 2207027;
      if (isNotReadyYet && i < maxTries - 1) {
        console.log(`Media not ready yet, retrying in ${delayMs / 1000}s... (attempt ${i + 1}/${maxTries})`);
        await new Promise(r => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }
}

async function waitForContainerReady(creationId, maxTries = 15, delayMs = 3000) {
  for (let i = 0; i < maxTries; i++) {
    const res = await axios.get(`${GRAPH_BASE}/${creationId}`, {
      params: { fields: 'status_code', access_token: process.env.ACCESS_TOKEN },
    });
    const status = res.data.status_code;
    if (status === 'FINISHED') return;
    if (status === 'ERROR') {
      throw new Error('Media container processing failed');
    }
    await new Promise(r => setTimeout(r, delayMs));
  }
}

// Facebook Page posting
async function postToFacebookPage(mediaUrl, caption, isVideo) {
  if (!FB_PAGE_ID || !FB_PAGE_ACCESS_TOKEN) {
    console.log('Skipping Facebook post — FB_PAGE_ID or FB_PAGE_ACCESS_TOKEN not set.');
    return null;
  }

  const endpoint = isVideo ? 'videos' : 'photos';
  const params = isVideo
    ? { file_url: mediaUrl, description: caption, access_token: FB_PAGE_ACCESS_TOKEN }
    : { url: mediaUrl, caption, access_token: FB_PAGE_ACCESS_TOKEN };

  const res = await axios.post(`${FB_GRAPH_BASE}/${FB_PAGE_ID}/${endpoint}`, null, { params });
  return res.data;
}

// ---------- MAIN ----------
async function run() {
  try {
    console.log(`[${new Date().toISOString()}] Starting daily post job...`);

    // Step 1: Resolve active access token and run renewal checks
    const activeToken = await getActiveAccessToken();
    process.env.ACCESS_TOKEN = activeToken;
    await checkAndRefreshToken();

    // Step 2: Get media URL (Google Drive direct URL or upload local file)
    let url;
    let isVideo;
    let fileId = null;
    let fileName;
    let postedIds = [];

    if (GOOGLE_DRIVE_FOLDER_ID) {
      const driveInfo = await getNextGoogleDriveFile();
      url = driveInfo.url;
      isVideo = driveInfo.isVideo;
      fileId = driveInfo.fileId;
      fileName = driveInfo.fileName;
      postedIds = driveInfo.postedIds;
      console.log('Using direct Google Drive URL:', url);
    } else {
      const filePath = getTodaysLocalFile();
      fileName = path.basename(filePath);
      console.log('Google Drive not configured, using local file:', filePath);
      
      const uploadResult = await uploadMedia(filePath);
      url = uploadResult.url;
      isVideo = uploadResult.isVideo;
      console.log('Uploaded local file, public URL:', url);
    }

    // Step 3: Generate caption (Gemini API)
    const caption = await generateCaptionWithGemini(fileName);
    console.log('Generated Caption:', caption);

    // Step 4: Post to Instagram
    if (process.env.SKIP_INSTAGRAM !== 'true') {
      const igResult = await postToInstagram(url, caption, isVideo);
      console.log('Instagram post success:', igResult);
    } else {
      console.log('Skipping Instagram (SKIP_INSTAGRAM=true)');
    }

    // Step 5: Post to Facebook
    if (process.env.SKIP_FACEBOOK !== 'true') {
      const fbResult = await postToFacebookPage(url, caption, isVideo);
      if (fbResult) console.log('Facebook post success:', fbResult);
    } else {
      console.log('Skipping Facebook (SKIP_FACEBOOK=true)');
    }

    // Step 6: Update Log if Google Drive file was used
    if (fileId) {
      postedIds.push(fileId);
      if (KV_REST_API_URL && KV_REST_API_TOKEN) {
        await kvSet('posted_ids', postedIds);
      } else {
        const logPath = path.join(__dirname, 'posted-log.json');
        fs.writeFileSync(logPath, JSON.stringify({ postedIds }, null, 2), 'utf8');
      }
      console.log(`Marked file ${fileId} as posted in log.`);
    }

    console.log('✅ Daily post completed successfully.');
  } catch (err) {
    const errorDetails = err.response?.data || err;
    console.error('❌ Error during posting:', errorDetails);
    process.exit(1);
  }
}

// Only run automatically if executed directly
if (require.main === module) {
  run();
}

module.exports = {
  run,
  checkAndRefreshToken,
  getNextGoogleDriveFile,
  generateCaptionWithGemini
};