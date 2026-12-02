import crypto from "crypto";
import { Router, Request, Response, NextFunction } from "express";
import { z } from "zod";
import { query } from "../../config/db";
import {
  authenticateJWT,
  verifyWorkspaceOwnership,
} from "../../middleware/auth.middleware";
import { AppError } from "../../middleware/error.middleware";
import { AIChatMessage, aiClient } from "../../services/ai-client.service";

export const agentRouter = Router();

const executeAgentSchema = z.object({
  goal: z.string().min(2, "Agent goal is required").max(8000),
  conversationId: z.string().uuid().optional(),
  maxIterations: z.number().int().min(1).max(10).optional(),
  requireHumanApproval: z.boolean().optional(),
  approvedToolCalls: z.boolean().optional(),
});

agentRouter.use(authenticateJWT);
agentRouter.use(verifyWorkspaceOwnership);

agentRouter.get(
  "/tools",
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const tools = await aiClient.listAgentTools();
      res.json({ tools });
    } catch (err) {
      next(err);
    }
  }
);

agentRouter.get(
  "/executions",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const result = await query(
        `SELECT id, workspace_id, user_id, conversation_id, goal, status,
                steps, tools_used, final_output, token_usage, total_latency_ms,
                trace_id, error_message, created_at, completed_at
         FROM agent_executions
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

agentRouter.get(
  "/executions/:id",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const execId = String(req.params.id);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const result = await query(
        `SELECT id, workspace_id, user_id, conversation_id, goal, status,
                steps, tools_used, final_output, token_usage, total_latency_ms,
                trace_id, error_message, created_at, completed_at
         FROM agent_executions
         WHERE id = $1 AND workspace_id = $2 AND user_id = $3`,
        [execId, workspaceId, userId]
      );

      if ((result.rowCount ?? 0) === 0) {
        throw new AppError(
          "Agent execution not found.",
          404,
          "AGENT_EXECUTION_NOT_FOUND"
        );
      }

      res.json({ execution: result.rows[0] });
    } catch (err) {
      next(err);
    }
  }
);

agentRouter.post(
  "/execute",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = executeAgentSchema.parse(req.body);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;
      const executionId = crypto.randomUUID();

      // Load current workspace tasks and documents context
      const [tasksRes, docsRes] = await Promise.all([
        query<{
          id: string;
          title: string;
          description: string;
          status: string;
          priority: string;
          created_by_agent: boolean;
        }>(
          `SELECT id, title, description, status, priority, created_by_agent
           FROM tasks
           WHERE workspace_id = $1 AND user_id = $2
           ORDER BY created_at DESC LIMIT 30`,
          [workspaceId, userId]
        ),
        query<{
          id: string;
          original_filename: string;
          file_type: string;
          storage_path: string;
          status: string;
          chunk_count: number;
        }>(
          `SELECT id, original_filename, file_type, storage_path, status, chunk_count
           FROM documents
           WHERE workspace_id = $1 AND user_id = $2
           ORDER BY created_at DESC LIMIT 30`,
          [workspaceId, userId]
        ),
      ]);

      let conversationHistory: AIChatMessage[] = [];
      if (parsed.conversationId) {
        const convCheck = await query(
          `SELECT id FROM conversations
           WHERE id = $1 AND workspace_id = $2 AND user_id = $3`,
          [parsed.conversationId, workspaceId, userId]
        );
        if ((convCheck.rowCount ?? 0) === 0) {
          throw new AppError(
            "Conversation not found.",
            404,
            "CONVERSATION_NOT_FOUND"
          );
        }
        const historyRes = await query<{ role: string; content: string }>(
          `SELECT role, content
           FROM messages
           WHERE conversation_id = $1
           ORDER BY created_at ASC LIMIT 12`,
          [parsed.conversationId]
        );
        conversationHistory = historyRes.rows
          .filter(
            (m) =>
              m.role === "user" || m.role === "assistant" || m.role === "system"
          )
          .map((m) => ({
            role: m.role as "user" | "assistant" | "system",
            content: m.content,
          }));
      }

      const aiResult = await aiClient.executeAgent({
        execution_id: executionId,
        user_id: userId,
        workspace_id: workspaceId,
        goal: parsed.goal,
        conversation_id: parsed.conversationId,
        conversation_history: conversationHistory,
        max_iterations: parsed.maxIterations,
        require_human_approval: parsed.requireHumanApproval || false,
        approved_tool_calls: parsed.approvedToolCalls || false,
        preloaded_tasks: tasksRes.rows,
        preloaded_documents: docsRes.rows,
      });

      // Ensure any agent-created tasks exist in Node DB pool
      const persistedTasks: unknown[] = [];
      if (Array.isArray(aiResult.created_tasks)) {
        for (const t of aiResult.created_tasks) {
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

      // Ensure agent_executions record is persisted in Node DB pool
      const checkExec = await query(
        "SELECT id FROM agent_executions WHERE id = $1",
        [aiResult.execution_id]
      );
      let executionRow;
      if ((checkExec.rowCount ?? 0) === 0) {
        const execInsert = await query(
          `INSERT INTO agent_executions (
             id, workspace_id, user_id, conversation_id, goal, status,
             steps, tools_used, final_output, token_usage, total_latency_ms,
             trace_id, completed_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10::jsonb, $11, $12, NOW())
           RETURNING id, workspace_id, user_id, conversation_id, goal, status,
                     steps, tools_used, final_output, token_usage, total_latency_ms,
                     trace_id, created_at, completed_at`,
          [
            aiResult.execution_id,
            workspaceId,
            userId,
            parsed.conversationId || null,
            parsed.goal,
            aiResult.status,
            JSON.stringify(aiResult.steps || []),
            JSON.stringify(aiResult.tools_used || []),
            aiResult.final_output,
            JSON.stringify(aiResult.token_usage || {}),
            aiResult.total_latency_ms,
            aiResult.trace_id,
          ]
        );
        executionRow = execInsert.rows[0];
      } else {
        const existingExec = await query(
          `SELECT id, workspace_id, user_id, conversation_id, goal, status,
                  steps, tools_used, final_output, token_usage, total_latency_ms,
                  trace_id, created_at, completed_at
           FROM agent_executions WHERE id = $1`,
          [aiResult.execution_id]
        );
        executionRow = existingExec.rows[0];
      }

      // Also persist into conversation messages if conversationId was provided
      if (parsed.conversationId) {
        await query(
          `INSERT INTO messages (id, conversation_id, role, content)
           VALUES ($1, $2, 'user', $3)`,
          [crypto.randomUUID(), parsed.conversationId, parsed.goal]
        );
        await query(
          `INSERT INTO messages (id, conversation_id, role, content, tool_calls, token_usage, latency_ms)
           VALUES ($1, $2, 'assistant', $3, $4::jsonb, $5::jsonb, $6)`,
          [
            crypto.randomUUID(),
            parsed.conversationId,
            aiResult.final_output,
            JSON.stringify(aiResult.steps || []),
            JSON.stringify(aiResult.token_usage || {}),
            aiResult.total_latency_ms,
          ]
        );
      }

      res.status(201).json({
        execution: executionRow,
        createdTasks: persistedTasks,
        pendingApproval: aiResult.pending_approval || null,
      });
    } catch (err) {
      next(err);
    }
  }
);
