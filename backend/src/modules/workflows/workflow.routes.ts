import crypto from "crypto";
import { Router, Request, Response, NextFunction } from "express";
import { z } from "zod";
import { query } from "../../config/db";
import {
  authenticateJWT,
  verifyWorkspaceOwnership,
} from "../../middleware/auth.middleware";
import { AppError } from "../../middleware/error.middleware";
import { aiClient } from "../../services/ai-client.service";

export const workflowRouter = Router();

const executeWorkflowSchema = z
  .object({
    documentId: z.string().uuid().optional(),
    rawText: z.string().min(10).max(50000).optional(),
    title: z.string().min(2).max(200).optional(),
    workflowName: z
      .string()
      .min(2)
      .max(200)
      .optional()
      .default("Document Intelligence & Action Pipeline"),
    autoCreateTasks: z.boolean().optional().default(true),
  })
  .refine((data) => Boolean(data.documentId || data.rawText), {
    message: "Either 'documentId' or 'rawText' is required to run a workflow.",
  });

workflowRouter.use(authenticateJWT);
workflowRouter.use(verifyWorkspaceOwnership);

workflowRouter.get(
  "/executions",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const result = await query(
        `SELECT id, workspace_id, user_id, document_id, workflow_name, status,
                current_step, step_results, structured_output, retry_count,
                latency_ms, trace_id, error_message, created_at, completed_at
         FROM workflow_executions
         WHERE workspace_id = $1 AND user_id = $2
         ORDER BY created_at DESC
         LIMIT 50`,
        [workspaceId, userId]
      );

      res.json({ executions: result.rows });
    } catch (err) {
      next(err);
    }
  }
);

workflowRouter.get(
  "/executions/:id",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const execId = String(req.params.id);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const result = await query(
        `SELECT id, workspace_id, user_id, document_id, workflow_name, status,
                current_step, step_results, structured_output, retry_count,
                latency_ms, trace_id, error_message, created_at, completed_at
         FROM workflow_executions
         WHERE id = $1 AND workspace_id = $2 AND user_id = $3`,
        [execId, workspaceId, userId]
      );

      if ((result.rowCount ?? 0) === 0) {
        throw new AppError(
          "Workflow execution not found.",
          404,
          "WORKFLOW_EXECUTION_NOT_FOUND"
        );
      }

      res.json({ execution: result.rows[0] });
    } catch (err) {
      next(err);
    }
  }
);

workflowRouter.post(
  "/execute",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = executeWorkflowSchema.parse(req.body);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;
      const executionId = crypto.randomUUID();

      let filePath: string | undefined;
      let originalFilename = parsed.title || "inline_document.txt";
      let fileType = "txt";

      if (parsed.documentId) {
        const docRes = await query<{
          id: string;
          original_filename: string;
          file_type: string;
          storage_path: string;
        }>(
          `SELECT id, original_filename, file_type, storage_path
           FROM documents
           WHERE id = $1 AND workspace_id = $2 AND user_id = $3`,
          [parsed.documentId, workspaceId, userId]
        );

        if ((docRes.rowCount ?? 0) === 0) {
          throw new AppError(
            "Target document not found in this workspace.",
            404,
            "DOCUMENT_NOT_FOUND"
          );
        }

        const doc = docRes.rows[0];
        filePath = doc.storage_path;
        originalFilename = doc.original_filename;
        fileType = doc.file_type;
      }

      const wfResult = await aiClient.executeWorkflow({
        execution_id: executionId,
        user_id: userId,
        workspace_id: workspaceId,
        workflow_name: parsed.workflowName,
        document_id: parsed.documentId,
        file_path: filePath,
        original_filename: originalFilename,
        file_type: fileType,
        raw_text: parsed.rawText,
        auto_create_tasks: parsed.autoCreateTasks,
      });

      // Synchronize auto-created tasks into Node DB pool
      const persistedTasks: unknown[] = [];
      if (Array.isArray(wfResult.created_tasks)) {
        for (const t of wfResult.created_tasks) {
          const checkTask = await query(
            "SELECT id FROM tasks WHERE id = $1",
            [t.id]
          );
          if ((checkTask.rowCount ?? 0) === 0) {
            const insertedTask = await query(
              `INSERT INTO tasks (
                 id, workspace_id, user_id, title, description, status, priority, created_by_agent
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
               RETURNING id, workspace_id, user_id, title, description, status, priority, created_by_agent, created_at`,
              [
                t.id || crypto.randomUUID(),
                workspaceId,
                userId,
                t.title,
                t.description || "",
                t.status || "todo",
                t.priority || "medium",
              ]
            );
            persistedTasks.push(insertedTask.rows[0]);
          } else {
            persistedTasks.push(t);
          }
        }
      }

      // Persist workflow execution record in Node DB pool
      const checkWf = await query(
        "SELECT id FROM workflow_executions WHERE id = $1",
        [wfResult.execution_id]
      );
      let executionRow;
      if ((checkWf.rowCount ?? 0) === 0) {
        const insertedWf = await query(
          `INSERT INTO workflow_executions (
             id, workspace_id, user_id, document_id, workflow_name, status,
             current_step, step_results, structured_output, retry_count,
             latency_ms, trace_id, error_message, completed_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12, $13, NOW())
           RETURNING id, workspace_id, user_id, document_id, workflow_name, status,
                     current_step, step_results, structured_output, retry_count,
                     latency_ms, trace_id, error_message, created_at, completed_at`,
          [
            wfResult.execution_id,
            workspaceId,
            userId,
            parsed.documentId || null,
            wfResult.workflow_name,
            wfResult.status,
            wfResult.current_step,
            JSON.stringify(wfResult.step_results || {}),
            JSON.stringify(wfResult.structured_output || {}),
            wfResult.retry_count || 0,
            wfResult.latency_ms || 0,
            wfResult.trace_id,
            wfResult.error_message || null,
          ]
        );
        executionRow = insertedWf.rows[0];
      } else {
        const existingWf = await query(
          `SELECT id, workspace_id, user_id, document_id, workflow_name, status,
                  current_step, step_results, structured_output, retry_count,
                  latency_ms, trace_id, error_message, created_at, completed_at
           FROM workflow_executions WHERE id = $1`,
          [wfResult.execution_id]
        );
        executionRow = existingWf.rows[0];
      }

      res.status(201).json({
        execution: executionRow,
        createdTasks: persistedTasks,
      });
    } catch (err) {
      next(err);
    }
  }
);
