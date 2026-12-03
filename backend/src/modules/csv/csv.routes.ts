import crypto from "crypto";
import path from "path";
import { Router, Request, Response, NextFunction } from "express";
import { z } from "zod";
import { query } from "../../config/db";
import {
  authenticateJWT,
  verifyWorkspaceOwnership,
} from "../../middleware/auth.middleware";
import { AppError } from "../../middleware/error.middleware";
import { uploadMiddleware } from "../../middleware/upload.middleware";
import { aiClient } from "../../services/ai-client.service";
import { storageService } from "../../services/storage.service";

export const csvRouter = Router();

const csvQuerySchema = z.object({
  question: z.string().min(2, "Question is required").max(4000),
});

csvRouter.use(authenticateJWT);
csvRouter.use(verifyWorkspaceOwnership);

csvRouter.get(
  "/datasets",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const result = await query(
        `SELECT id, workspace_id, user_id, filename, original_filename,
                file_type, file_size, status, doc_metadata, created_at, updated_at
         FROM documents
         WHERE workspace_id = $1 AND user_id = $2 AND file_type = 'csv'
         ORDER BY created_at DESC`,
        [workspaceId, userId]
      );

      res.json({ datasets: result.rows });
    } catch (err) {
      next(err);
    }
  }
);

csvRouter.post(
  "/upload",
  uploadMiddleware.single("file"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.file) {
        throw new AppError("CSV file is required.", 400, "FILE_REQUIRED");
      }

      const ext = path.extname(req.file.originalname || "").toLowerCase();
      if (ext !== ".csv") {
        throw new AppError(
          "Only .csv files are accepted by the CSV Analyst endpoint.",
          400,
          "INVALID_CSV_FILE"
        );
      }

      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const saved = await storageService.saveFile(
        workspaceId,
        req.file.originalname,
        req.file.buffer
      );

      const docId = crypto.randomUUID();
      const profile = await aiClient.profileCSV({
        document_id: docId,
        user_id: userId,
        workspace_id: workspaceId,
        file_path: saved.storagePath,
        original_filename: saved.originalFilename,
      });

      const metadataSummary = {
        row_count: profile.row_count,
        column_count: profile.column_count,
        missing_percentage: profile.missing_percentage,
        columns: profile.columns.map((c: any) => c.name),
      };

      const insertRes = await query(
        `INSERT INTO documents (
           id, workspace_id, user_id, filename, original_filename,
           file_type, file_size, storage_path, status, chunk_count, doc_metadata
         )
         VALUES ($1, $2, $3, $4, $5, 'csv', $6, $7, 'ready', $8, $9::jsonb)
         RETURNING id, workspace_id, user_id, filename, original_filename,
                   file_type, file_size, status, chunk_count, doc_metadata, created_at`,
        [
          docId,
          workspaceId,
          userId,
          saved.storedFilename,
          saved.originalFilename,
          saved.fileSize,
          saved.storagePath,
          profile.row_count,
          JSON.stringify(metadataSummary),
        ]
      );

      res.status(201).json({
        dataset: insertRes.rows[0],
        profile,
      });
    } catch (err) {
      next(err);
    }
  }
);

csvRouter.get(
  "/:documentId/profile",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const docId = String(req.params.documentId);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const docRes = await query<{
        id: string;
        original_filename: string;
        file_type: string;
        storage_path: string;
      }>(
        `SELECT id, original_filename, file_type, storage_path
         FROM documents
         WHERE id = $1 AND workspace_id = $2 AND user_id = $3 AND file_type = 'csv'`,
        [docId, workspaceId, userId]
      );

      if ((docRes.rowCount ?? 0) === 0) {
        throw new AppError("CSV dataset not found.", 404, "CSV_NOT_FOUND");
      }

      const doc = docRes.rows[0];
      const profile = await aiClient.profileCSV({
        document_id: doc.id,
        user_id: userId,
        workspace_id: workspaceId,
        file_path: doc.storage_path,
        original_filename: doc.original_filename,
      });

      res.json({ profile });
    } catch (err) {
      next(err);
    }
  }
);

csvRouter.post(
  "/:documentId/query",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const docId = String(req.params.documentId);
      const parsed = csvQuerySchema.parse(req.body);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const docRes = await query<{
        id: string;
        original_filename: string;
        file_type: string;
        storage_path: string;
      }>(
        `SELECT id, original_filename, file_type, storage_path
         FROM documents
         WHERE id = $1 AND workspace_id = $2 AND user_id = $3 AND file_type = 'csv'`,
        [docId, workspaceId, userId]
      );

      if ((docRes.rowCount ?? 0) === 0) {
        throw new AppError("CSV dataset not found.", 404, "CSV_NOT_FOUND");
      }

      const doc = docRes.rows[0];
      const result = await aiClient.queryCSV({
        document_id: doc.id,
        user_id: userId,
        workspace_id: workspaceId,
        file_path: doc.storage_path,
        original_filename: doc.original_filename,
        question: parsed.question,
      });

      res.json({
        documentId: result.document_id,
        filename: result.filename,
        question: result.question,
        answer: result.answer,
        supportingStatistics: result.supporting_statistics,
        chart: result.chart || null,
        model: result.model,
        tokenUsage: result.token_usage,
        latencyMs: result.latency_ms,
        traceId: result.trace_id,
      });
    } catch (err) {
      next(err);
    }
  }
);
