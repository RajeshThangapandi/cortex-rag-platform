import crypto from "crypto";
import fs from "fs";
import path from "path";
import { env } from "../config/env";
import { AppError } from "../middleware/error.middleware";

export type SupportedFileType = "pdf" | "docx" | "txt" | "md" | "csv";

const ALLOWED_EXTENSIONS: Record<string, SupportedFileType> = {
  ".pdf": "pdf",
  ".docx": "docx",
  ".txt": "txt",
  ".md": "md",
  ".markdown": "md",
  ".csv": "csv",
};

export interface SavedFileResult {
  storedFilename: string;
  originalFilename: string;
  fileType: SupportedFileType;
  fileSize: number;
  storagePath: string;
}

export interface StorageProvider {
  saveFile(
    workspaceId: string,
    originalFilename: string,
    buffer: Buffer
  ): Promise<SavedFileResult>;
  deleteFile(storagePath: string): Promise<void>;
  resolveSafePath(storagePath: string): string;
}

class LocalDiskStorageService implements StorageProvider {
  private readonly baseDir: string;

  constructor(uploadDir: string) {
    this.baseDir = path.resolve(uploadDir);
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
  }

  public detectFileType(originalFilename: string): SupportedFileType {
    const ext = path.extname(originalFilename || "").toLowerCase();
    const mapped = ALLOWED_EXTENSIONS[ext];
    if (!mapped) {
      throw new AppError(
        `Unsupported file extension '${ext || "none"}'. Allowed formats: PDF, DOCX, TXT, MD, CSV.`,
        400,
        "UNSUPPORTED_FILE_TYPE"
      );
    }
    return mapped;
  }

  public sanitizeFilename(filename: string): string {
    const basename = path.basename(filename);
    return basename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
  }

  public resolveSafePath(targetPath: string): string {
    const resolved = path.resolve(targetPath);
    if (!resolved.startsWith(this.baseDir + path.sep) && resolved !== this.baseDir) {
      throw new AppError(
        "Path traversal detected: invalid file path.",
        400,
        "PATH_TRAVERSAL_BLOCKED"
      );
    }
    return resolved;
  }

  public async saveFile(
    workspaceId: string,
    originalFilename: string,
    buffer: Buffer
  ): Promise<SavedFileResult> {
    if (!buffer || buffer.length === 0) {
      throw new AppError("Uploaded file is empty.", 400, "EMPTY_FILE");
    }

    const maxBytes = env.MAX_FILE_SIZE_MB * 1024 * 1024;
    if (buffer.length > maxBytes) {
      throw new AppError(
        `File exceeds maximum size limit of ${env.MAX_FILE_SIZE_MB}MB.`,
        400,
        "FILE_TOO_LARGE"
      );
    }

    const fileType = this.detectFileType(originalFilename);
    const safeWorkspaceSegment = workspaceId.replace(/[^a-zA-Z0-9_-]/g, "");
    const workspaceDir = this.resolveSafePath(
      path.join(this.baseDir, safeWorkspaceSegment)
    );

    if (!fs.existsSync(workspaceDir)) {
      fs.mkdirSync(workspaceDir, { recursive: true });
    }

    const sanitized = this.sanitizeFilename(originalFilename);
    const storedFilename = `${crypto.randomUUID()}_${sanitized}`;
    const fullPath = this.resolveSafePath(
      path.join(workspaceDir, storedFilename)
    );

    await fs.promises.writeFile(fullPath, buffer);

    return {
      storedFilename,
      originalFilename: path.basename(originalFilename),
      fileType,
      fileSize: buffer.length,
      storagePath: fullPath,
    };
  }

  public async deleteFile(storagePath: string): Promise<void> {
    try {
      const safePath = this.resolveSafePath(storagePath);
      if (fs.existsSync(safePath)) {
        await fs.promises.unlink(safePath);
      }
    } catch (_err) {
      // Ignore missing file on cleanup
    }
  }
}

export const storageService = new LocalDiskStorageService(env.UPLOAD_DIR);
