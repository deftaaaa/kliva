// File uploads: songs (MP3/WAV, 40 MB) and images (JPG/PNG/WebP, 5 MB) for covers and artist photos.
import multer from "multer";
import path from "node:path";
import { mkdirSync, openSync, readSync, closeSync, unlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";

const IMG = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };
const isAudio = (f) => /^audio\/(mpeg|mp3|wav|x-wav|wave)$/.test(f.mimetype) && /\.(mp3|wav)$/i.test(f.originalname);

export function makeUpload(dir) {
  mkdirSync(dir, { recursive: true });
  return multer({
    storage: multer.diskStorage({
      destination: dir,
      filename: (_req, f, cb) => cb(null, randomBytes(12).toString("hex") + (IMG[f.mimetype] || (path.extname(f.originalname).toLowerCase() === ".wav" ? ".wav" : ".mp3"))),
    }),
    limits: { fileSize: 40 * 1024 * 1024, files: 2 },
    fileFilter: (_req, f, cb) => cb(null, f.fieldname === "audio" ? isAudio(f) : Boolean(IMG[f.mimetype])),
  });
}

// Checks an uploaded image really is one (by its first bytes) and is small enough. Deletes it if not.
export function checkImage(file) {
  if (!file) return "";
  const b = Buffer.alloc(12), fd = openSync(file.path, "r"); readSync(fd, b, 0, 12, 0); closeSync(fd);
  const ok = (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || b.subarray(0, 4).toString("hex") === "89504e47"
    || (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP");
  const err = !ok ? "That image isn't a JPG, PNG or WebP." : file.size > 5 * 1024 * 1024 ? "Images can be at most 5 MB." : "";
  if (err) try { unlinkSync(file.path); } catch {}
  return err;
}
