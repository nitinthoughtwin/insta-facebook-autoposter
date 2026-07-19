require('dotenv').config();
const { checkAndRefreshToken, getNextGoogleDriveFile, generateCaptionWithGemini } = require('./post');

async function testGemini() {
  console.log('--- Testing Gemini Caption Generation ---');
  if (!process.env.GEMINI_API_KEY) {
    console.log('Skipping: GEMINI_API_KEY not set.');
    return;
  }
  try {
    const caption = await generateCaptionWithGemini('how_to_code_in_javascript.mp4');
    console.log('Success! Generated caption:\n', caption);
  } catch (err) {
    console.error('Gemini Test Failed:', err);
  }
}

async function testDrive() {
  console.log('--- Testing Google Drive Fetch ---');
  if (!process.env.GOOGLE_DRIVE_FOLDER_ID || !process.env.GOOGLE_API_KEY) {
    console.log('Skipping: GOOGLE_DRIVE_FOLDER_ID or GOOGLE_API_KEY not set.');
    return;
  }
  try {
    const info = await getNextGoogleDriveFile();
    console.log('Success! Direct Public Link generated:', info.url);
    console.log('File ID:', info.fileId);
    console.log('File Name:', info.fileName);
    console.log('Is Video:', info.isVideo);
  } catch (err) {
    console.error('Google Drive Test Failed:', err);
  }
}

async function testToken() {
  console.log('--- Testing Token Auto-Renewal ---');
  try {
    await checkAndRefreshToken();
    console.log('Success! Token age/expiry check complete.');
  } catch (err) {
    console.error('Token Renewal Test Failed:', err);
  }
}

async function main() {
  await testToken();
  await testGemini();
  await testDrive();
}

main();
