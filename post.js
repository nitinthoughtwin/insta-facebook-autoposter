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
} = process.env;

// Cloudinary is optional — only loaded/configured if USE_CLOUDINARY=true.
// By default we use a no-signup temporary file host (0x0.st) so you can test
// today without creating any extra accounts.
let cloudinary;
if (USE_CLOUDINARY === 'true') {
  cloudinary = require('cloudinary').v2;
  cloudinary.config({
    cloud_name: CLOUDINARY_CLOUD_NAME,
    api_key: CLOUDINARY_API_KEY,
    api_secret: CLOUDINARY_API_SECRET,
  });
}

// Instagram Login (Business Login) flow uses graph.instagram.com directly —
// no Facebook Page linkage needed, unlike the older Facebook Login flow.
const GRAPH_BASE = `https://graph.instagram.com`;
// Facebook Page posting uses the regular Graph API (separate token/flow).
const FB_GRAPH_BASE = `https://graph.facebook.com/v21.0`;

// ---------- HELPERS ----------

// Pick today's file: content/monday-post.jpg or just next unused file in folder
function getTodaysFile() {
  const files = fs.readdirSync(CONTENT_FOLDER)
    .filter(f => /\.(jpg|jpeg|png|mp4|mov)$/i.test(f))
    .sort(); // alphabetical order = posting order

  if (files.length === 0) {
    throw new Error(`No media files found in ${CONTENT_FOLDER}`);
  }

  // track which file was posted last via a simple state file
  const stateFile = path.join(__dirname, '.last-posted.json');
  let lastIndex = -1;
  if (fs.existsSync(stateFile)) {
    lastIndex = JSON.parse(fs.readFileSync(stateFile)).lastIndex ?? -1;
  }

  const nextIndex = (lastIndex + 1) % files.length;
  fs.writeFileSync(stateFile, JSON.stringify({ lastIndex: nextIndex }));

  return path.join(CONTENT_FOLDER, files[nextIndex]);
}

function getCaption() {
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

async function uploadToCloudinary(filePath) {
  const isVideo = /\.(mp4|mov)$/i.test(filePath);
  const result = await cloudinary.uploader.upload(filePath, {
    resource_type: isVideo ? 'video' : 'image',
    folder: 'ig-auto-poster',
  });
  return { url: result.secure_url, isVideo };
}

// No-signup temporary/free public hosting (default for quick testing).
// catbox.moe accepts anonymous uploads with no API key required.
async function uploadToTempHost(filePath) {
  const isVideo = /\.(mp4|mov)$/i.test(filePath);
  const form = new FormData();
  form.append('reqtype', 'fileupload');
  form.append('fileToUpload', fs.createReadStream(filePath));

  const res = await axios.post('https://catbox.moe/user/api.php', form, {
    headers: form.getHeaders(),
    timeout: 30000, // 30s — fail fast instead of hanging indefinitely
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

async function postToInstagram(mediaUrl, caption, isVideo) {
  const mediaType = isVideo ? 'REELS' : undefined;

  // Step 1: create container
  const containerParams = {
    caption,
    access_token: ACCESS_TOKEN,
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

  // Wait until container is ready before publishing — this matters for
  // both images and videos, not just videos.
  await waitForContainerReady(creationId);

  // Step 3: publish (with retry in case of transient "media not ready" errors)
  return await publishWithRetry(creationId);
}

async function publishWithRetry(creationId, maxTries = 3, delayMs = 5000) {
  for (let i = 0; i < maxTries; i++) {
    try {
      const publishRes = await axios.post(
        `${GRAPH_BASE}/${IG_USER_ID}/media_publish`,
        null,
        { params: { creation_id: creationId, access_token: ACCESS_TOKEN } }
      );
      return publishRes.data;
    } catch (err) {
      const subcode = err.response?.data?.error?.error_subcode;
      const isNotReadyYet = subcode === 2207027; // "media not ready to be published"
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
      params: { fields: 'status_code', access_token: ACCESS_TOKEN },
    });
    const status = res.data.status_code;
    if (status === 'FINISHED') return;
    if (status === 'ERROR') {
      throw new Error('Media container processing failed');
    }
    // status might be IN_PROGRESS or PUBLISHED already for fast images
    await new Promise(r => setTimeout(r, delayMs));
  }
  // If we never saw FINISHED explicitly, proceed anyway after max wait —
  // the publish call itself will surface a clear error if truly not ready.
}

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

    const filePath = getTodaysFile();
    console.log('Selected file:', filePath);

    const caption = getCaption();
    console.log('Caption:', caption);

    const { url, isVideo } = await uploadMedia(filePath);
    console.log('Uploaded, public URL:', url);

    if (process.env.SKIP_INSTAGRAM !== 'true') {
      const igResult = await postToInstagram(url, caption, isVideo);
      console.log('Instagram post success:', igResult);
    } else {
      console.log('Skipping Instagram (SKIP_INSTAGRAM=true)');
    }

    if (process.env.SKIP_FACEBOOK !== 'true') {
      const fbResult = await postToFacebookPage(url, caption, isVideo);
      if (fbResult) console.log('Facebook post success:', fbResult);
    } else {
      console.log('Skipping Facebook (SKIP_FACEBOOK=true)');
    }

    console.log('✅ Daily post completed successfully.');
  } catch (err) {
    console.error('❌ Error during posting:', err.response?.data || err.message);
    process.exit(1);
  }
}

run();