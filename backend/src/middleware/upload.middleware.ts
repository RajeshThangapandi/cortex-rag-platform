import path from "path";
import multer from "multer";
import { env } from "../config/env";
import { AppError } from "./error.middleware";

const ALLOWED_EXTS = new Set([".pdf", ".docx", ".txt", ".md", ".markdown", ".csv"]);

export const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: env.MAX_FILE_SIZE_MB * 1024 * 1024,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (!ALLOWED_EXTS.has(ext)) {
      cb(
        new AppError(
          `Unsupported file format '${ext}'. Please upload PDF, DOCX, TXT, Markdown, or CSV.`,
          400,
          "UNSUPPORTED_FILE_TYPE"
        )
      );
      return;
    }
    cb(null, true);
  },
});
