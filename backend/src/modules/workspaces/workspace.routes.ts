import crypto from "crypto";
import { Router, Request, Response, NextFunction } from "express";
import { z } from "zod";
import { query } from "../../config/db";
import {
  authenticateJWT,
  verifyWorkspaceOwnership,
} from "../../middleware/auth.middleware";
import { aiClient } from "../../services/ai-client.service";

export const workspaceRouter = Router();

const createWorkspaceSchema = z.object({
  name: z.string().min(2, "Workspace name is required").max(100).trim(),
  description: z.string().max(500).optional(),
});

workspaceRouter.use(authenticateJWT);

workspaceRouter.get(
  "/",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await query(
        `SELECT id, name, slug, owner_id, description, created_at, updated_at
         FROM workspaces
         WHERE owner_id = $1
         ORDER BY created_at ASC`,
        [req.user!.userId]
      );
      res.json({ workspaces: result.rows });
    } catch (err) {
      next(err);
    }
  }
);

workspaceRouter.post(
  "/",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = createWorkspaceSchema.parse(req.body);
      const id = crypto.randomUUID();
      const baseSlug = parsed.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "")
        .slice(0, 40);
      const slug = `${baseSlug || "workspace"}-${crypto
        .randomBytes(3)
        .toString("hex")}`;

      const result = await query(
        `INSERT INTO workspaces (id, name, slug, owner_id, description)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, slug, owner_id, description, created_at, updated_at`,
        [
          id,
          parsed.name,
          slug,
          req.user!.userId,
          parsed.description || "Custom AI workspace",
        ]
      );

      res.status(201).json({ workspace: result.rows[0] });
    } catch (err) {
      next(err);
    }
  }
);

workspaceRouter.get(
  "/:workspaceId/overview",
  verifyWorkspaceOwnership,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const [
        convCountRes,
        docCountRes,
        chunkCountRes,
        agentCountRes,
        workflowCountRes,
        taskCountRes,
        recentConvRes,
        recentDocRes,
        recentAgentRes,
        telemetry,
      ] = await Promise.all([
        query<{ count: string }>(
          "SELECT COUNT(*)::text AS count FROM conversations WHERE workspace_id = $1 AND user_id = $2",
          [workspaceId, userId]
        ),
        query<{ count: string }>(
          "SELECT COUNT(*)::text AS count FROM documents WHERE workspace_id = $1 AND user_id = $2",
          [workspaceId, userId]
        ),
        query<{ count: string }>(
          "SELECT COUNT(*)::text AS count FROM document_chunks WHERE workspace_id = $1 AND user_id = $2",
          [workspaceId, userId]
        ),
        query<{ count: string }>(
          "SELECT COUNT(*)::text AS count FROM agent_executions WHERE workspace_id = $1 AND user_id = $2",
          [workspaceId, userId]
        ),
        query<{ count: string }>(
          "SELECT COUNT(*)::text AS count FROM workflow_executions WHERE workspace_id = $1 AND user_id = $2",
          [workspaceId, userId]
        ),
        query<{ count: string }>(
          "SELECT COUNT(*)::text AS count FROM tasks WHERE workspace_id = $1 AND user_id = $2",
          [workspaceId, userId]
        ),
        query(
          `SELECT id, title, model, mode, updated_at
           FROM conversations
           WHERE workspace_id = $1 AND user_id = $2
           ORDER BY updated_at DESC LIMIT 5`,
          [workspaceId, userId]
        ),
        query(
          `SELECT id, original_filename, file_type, status, chunk_count, created_at
           FROM documents
           WHERE workspace_id = $1 AND user_id = $2
           ORDER BY created_at DESC LIMIT 5`,
          [workspaceId, userId]
        ),
        query(
          `SELECT id, goal, status, tools_used, total_latency_ms, created_at
           FROM agent_executions
           WHERE workspace_id = $1 AND user_id = $2
           ORDER BY created_at DESC LIMIT 5`,
          [workspaceId, userId]
        ),
        aiClient.getObservabilityTelemetry(workspaceId),
      ]);

      res.json({
        counts: {
          conversations: Number(convCountRes.rows[0]?.count || 0),
          documents: Number(docCountRes.rows[0]?.count || 0),
          chunks: Number(chunkCountRes.rows[0]?.count || 0),
          agentExecutions: Number(agentCountRes.rows[0]?.count || 0),
          workflowExecutions: Number(workflowCountRes.rows[0]?.count || 0),
          tasks: Number(taskCountRes.rows[0]?.count || 0),
        },
        recent: {
          conversations: recentConvRes.rows,
          documents: recentDocRes.rows,
          agentExecutions: recentAgentRes.rows,
        },
        telemetry,
      });
    } catch (err) {
      next(err);
    }
  }
);
