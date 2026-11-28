const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

// Images go to Cloudflare R2 when the R2 settings are present (production).
// Otherwise they go under packages/api/uploads, which is excluded from Git (local development and tests).
const UPLOAD_ROOT = process.env.UPLOAD_DIR || path.join(__dirname, "..", "uploads");

const R2_BUCKET = process.env.R2_BUCKET;
const useR2 = Boolean(
  process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && R2_BUCKET
);

// The SDK is loaded only when R2 is used, so local development does not need it
let r2Client = null;
function r2() {
  if (!r2Client) {
    const { S3Client } = require("@aws-sdk/client-s3");
    r2Client = new S3Client({
      region: "auto",
      endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
      },
    });
  }
  return r2Client;
}

function objectName(productId, key, size) {
  return `products/${productId}/${key}-${size}.webp`;
}

function productDir(productId) {
  return path.join(UPLOAD_ROOT, "products", String(productId));
}

function filePathFor(productId, key, size) {
  return path.join(productDir(productId), `${key}-${size}.webp`);
}

// Saves the large and thumbnail versions and returns the key that identifies them
async function saveImage(productId, large, thumb) {
  const key = crypto.randomUUID();
  if (useR2) {
    const { PutObjectCommand } = require("@aws-sdk/client-s3");
    for (const [size, body] of [["large", large], ["thumb", thumb]]) {
      await r2().send(new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: objectName(productId, key, size),
        Body: body,
        ContentType: "image/webp",
      }));
    }
    return key;
  }
  await fs.mkdir(productDir(productId), { recursive: true });
  await fs.writeFile(filePathFor(productId, key, "large"), large);
  await fs.writeFile(filePathFor(productId, key, "thumb"), thumb);
  return key;
}

async function deleteImage(productId, key) {
  if (useR2) {
    const { DeleteObjectCommand } = require("@aws-sdk/client-s3");
    for (const size of ["large", "thumb"]) {
      await r2().send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: objectName(productId, key, size) }));
    }
    return;
  }
  await fs.rm(filePathFor(productId, key, "large"), { force: true });
  await fs.rm(filePathFor(productId, key, "thumb"), { force: true });
}

// Returns the image bytes, or null if the image is not there
async function readImage(productId, key, size) {
  if (useR2) {
    const { GetObjectCommand } = require("@aws-sdk/client-s3");
    try {
      const out = await r2().send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: objectName(productId, key, size) }));
      return Buffer.from(await out.Body.transformToByteArray());
    } catch (err) {
      if (err.name === "NoSuchKey") return null;
      throw err;
    }
  }
  try {
    return await fs.readFile(filePathFor(productId, key, size));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

module.exports = { saveImage, deleteImage, readImage };