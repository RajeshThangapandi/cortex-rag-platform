import crypto from "crypto";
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

export const documentRouter = Router();

const ragQuerySchema = z
  .object({
    query: z.string().min(2).max(4000).optional(),
    question: z.string().min(2).max(4000).optional(),
    documentIds: z.array(z.string().uuid()).optional(),
    fileTypes: z.array(z.enum(["pdf", "docx", "txt", "md"])).optional(),
    topK: z.number().int().min(1).max(20).optional(),
    minSimilarity: z.number().min(0).max(1).optional(),
    conversationId: z.string().uuid().optional(),
  })
  .refine((data) => Boolean(data.query || data.question), {
    message: "Query must be at least 2 characters",
  })
  .transform((data) => ({
    ...data,
    query: (data.query || data.question) as string,
  }));

documentRouter.use(authenticateJWT);
documentRouter.use(verifyWorkspaceOwnership);

documentRouter.get(
  "/",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;
      const fileType = req.query.fileType as string | undefined;

      const params: unknown[] = [workspaceId, userId];
      let sql = `
        SELECT id, workspace_id, user_id, filename, original_filename, file_type,
               file_size, status, chunk_count, doc_metadata, error_message,
               created_at, updated_at
        FROM documents
        WHERE workspace_id = $1 AND user_id = $2
      `;

      if (fileType) {
        params.push(fileType.toLowerCase());
        sql += ` AND file_type = $3`;
      }

      sql += ` ORDER BY created_at DESC`;

      const result = await query(sql, params);
      res.json({ documents: result.rows });
    } catch (err) {
      next(err);
    }
  }
);

documentRouter.post(
  "/upload",
  uploadMiddleware.single("file"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.file) {
        throw new AppError(
          "No file uploaded. Provide a 'file' field in multipart/form-data.",
          400,
          "FILE_REQUIRED"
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
      const initialStatus = saved.fileType === "csv" ? "ready" : "processing";
      const customCategory =
        typeof req.body?.category === "string" ? req.body.category.trim() : "general";

      const insertRes = await query(
        `INSERT INTO documents (
           id, workspace_id, user_id, filename, original_filename,
           file_type, file_size, storage_path, status, chunk_count, doc_metadata
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10::jsonb)
         RETURNING id, workspace_id, user_id, filename, original_filename,
                   file_type, file_size, storage_path, status, chunk_count,
                   doc_metadata, error_message, created_at, updated_at`,
        [
          docId,
          workspaceId,
          userId,
          saved.storedFilename,
          saved.originalFilename,
          saved.fileType,
          saved.fileSize,
          saved.storagePath,
          initialStatus,
          JSON.stringify({ category: customCategory }),
        ]
      );

      let documentRow = insertRes.rows[0];
      let ingestionSummary: Record<string, unknown> | null = null;

      if (saved.fileType !== "csv") {
        try {
          const ingestRes = await aiClient.ingestDocument({
            document_id: docId,
            user_id: userId,
            workspace_id: workspaceId,
            file_path: saved.storagePath,
            original_filename: saved.originalFilename,
            file_type: saved.fileType,
            doc_metadata: { category: customCategory },
          });

          const updatedRes = await query(
            `UPDATE documents
             SET status = 'ready',
                 chunk_count = $1,
                 doc_metadata = $2::jsonb,
                 error_message = NULL,
                 updated_at = NOW()
             WHERE id = $3 AND user_id = $4
             RETURNING id, workspace_id, user_id, filename, original_filename,
                       file_type, file_size, status, chunk_count, doc_metadata,
                       error_message, created_at, updated_at`,
            [
              ingestRes.chunk_count,
              JSON.stringify(ingestRes.doc_metadata || {}),
              docId,
              userId,
            ]
          );
          documentRow = updatedRes.rows[0];

          // Ensure chunks are present in the active Node database pool if not already persisted
          const existingChunks = await query<{ count: string }>(
            "SELECT COUNT(*)::text AS count FROM document_chunks WHERE document_id = $1",
            [docId]
          );
          if (
            Number(existingChunks.rows[0]?.count || 0) === 0 &&
            Array.isArray(ingestRes.chunks)
          ) {
            for (const ch of ingestRes.chunks) {
              await query(
                `INSERT INTO document_chunks (
                   id, document_id, workspace_id, user_id, chunk_index,
                   content, token_count, chunk_metadata
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
                [
                  ch.id || crypto.randomUUID(),
                  docId,
                  workspaceId,
                  userId,
                  ch.chunk_index,
                  ch.content,
                  ch.token_count,
                  JSON.stringify(ch.chunk_metadata || {}),
                ]
              );
            }
          }

          ingestionSummary = {
            chunkCount: ingestRes.chunk_count,
            totalTokens: ingestRes.total_tokens,
            latencyMs: ingestRes.latency_ms,
            traceId: ingestRes.trace_id,
          };
        } catch (ingestErr) {
          const errMessage =
            ingestErr instanceof Error ? ingestErr.message : "Ingestion failed";
          await query(
            `UPDATE documents
             SET status = 'failed', error_message = $1, updated_at = NOW()
             WHERE id = $2`,
            [errMessage, docId]
          );
          throw ingestErr;
        }
      }

      res.status(201).json({
        document: documentRow,
        ingestion: ingestionSummary,
      });
    } catch (err) {
      next(err);
    }
  }
);

documentRouter.get(
  "/:id",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const docId = String(req.params.id);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const docRes = await query(
        `SELECT id, workspace_id, user_id, filename, original_filename,
                file_type, file_size, status, chunk_count, doc_metadata,
                error_message, created_at, updated_at
         FROM documents
         WHERE id = $1 AND workspace_id = $2 AND user_id = $3`,
        [docId, workspaceId, userId]
      );

      if ((docRes.rowCount ?? 0) === 0) {
        throw new AppError("Document not found.", 404, "DOCUMENT_NOT_FOUND");
      }

      const chunksRes = await query(
        `SELECT id, document_id, chunk_index, content, token_count, chunk_metadata, created_at
         FROM document_chunks
         WHERE document_id = $1 AND workspace_id = $2 AND user_id = $3
         ORDER BY chunk_index ASC`,
        [docId, workspaceId, userId]
      );

      res.json({
        document: docRes.rows[0],
        chunks: chunksRes.rows,
      });
    } catch (err) {
      next(err);
    }
  }
);

documentRouter.delete(
  "/:id",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const docId = String(req.params.id);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const docRes = await query<{ id: string; storage_path: string }>(
        `DELETE FROM documents
         WHERE id = $1 AND workspace_id = $2 AND user_id = $3
         RETURNING id, storage_path`,
        [docId, workspaceId, userId]
      );

      if ((docRes.rowCount ?? 0) === 0) {
        throw new AppError("Document not found.", 404, "DOCUMENT_NOT_FOUND");
      }

      await storageService.deleteFile(docRes.rows[0].storage_path);
      res.json({ deleted: true, id: docId });
    } catch (err) {
      next(err);
    }
  }
);

documentRouter.post(
  "/query",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = ragQuerySchema.parse(req.body);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      // Verify ownership of any explicitly filtered documentIds
      if (parsed.documentIds && parsed.documentIds.length > 0) {
        const placeholders = parsed.documentIds
          .map((_, idx) => `$${idx + 3}`)
          .join(", ");
        const ownedRes = await query<{ id: string }>(
          `SELECT id FROM documents
           WHERE workspace_id = $1 AND user_id = $2 AND id IN (${placeholders})`,
          [workspaceId, userId, ...parsed.documentIds]
        );
        if ((ownedRes.rowCount ?? 0) !== parsed.documentIds.length) {
          throw new AppError(
            "One or more specified documents do not exist or belong to another user.",
            403,
            "FORBIDDEN_DOCUMENT_FILTER"
          );
        }
      }

      const ragResult = await aiClient.queryKnowledgeBase({
        query: parsed.query,
        user_id: userId,
        workspace_id: workspaceId,
        document_ids: parsed.documentIds,
        file_types: parsed.fileTypes,
        top_k: parsed.topK || 5,
        min_similarity: parsed.minSimilarity,
      });

      // Optionally persist into a conversation if conversationId is supplied
      if (parsed.conversationId) {
        const convCheck = await query(
          `SELECT id FROM conversations
           WHERE id = $1 AND workspace_id = $2 AND user_id = $3`,
          [parsed.conversationId, workspaceId, userId]
        );
        if ((convCheck.rowCount ?? 0) > 0) {
          await query(
            `INSERT INTO messages (id, conversation_id, role, content)
             VALUES ($1, $2, 'user', $3)`,
            [crypto.randomUUID(), parsed.conversationId, parsed.query]
          );
          await query(
            `INSERT INTO messages (id, conversation_id, role, content, citations, token_usage, latency_ms)
             VALUES ($1, $2, 'assistant', $3, $4::jsonb, $5::jsonb, $6)`,
            [
              crypto.randomUUID(),
              parsed.conversationId,
              ragResult.answer,
              JSON.stringify(ragResult.citations || []),
              JSON.stringify(ragResult.token_usage || {}),
              ragResult.latency_ms,
            ]
          );
          await query(
            `UPDATE conversations SET updated_at = NOW() WHERE id = $1`,
            [parsed.conversationId]
          );
        }
      }

      res.json({
        answer: ragResult.answer,
        citations: ragResult.citations,
        retrievedChunkCount: ragResult.retrieved_chunk_count,
        hasSufficientContext: ragResult.has_sufficient_context,
        model: ragResult.model,
        tokenUsage: ragResult.token_usage,
        latencyMs: ragResult.latency_ms,
        traceId: ragResult.trace_id,
      });
    } catch (err) {
      next(err);
    }
  }
);
