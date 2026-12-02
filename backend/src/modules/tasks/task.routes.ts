import crypto from "crypto";
import { Router, Request, Response, NextFunction } from "express";
import { z } from "zod";
import { query } from "../../config/db";
import {
  authenticateJWT,
  verifyWorkspaceOwnership,
} from "../../middleware/auth.middleware";
import { AppError } from "../../middleware/error.middleware";

export const taskRouter = Router();

const createTaskSchema = z.object({
  title: z.string().min(1, "Task title is required").max(255).trim(),
  description: z.string().max(4000).optional(),
  status: z.enum(["todo", "in_progress", "completed", "cancelled"]).optional(),
  priority: z.enum(["low", "medium", "high"]).optional(),
  dueDate: z.string().datetime().optional().nullable(),
});

const updateTaskSchema = z.object({
  title: z.string().min(1).max(255).trim().optional(),
  description: z.string().max(4000).optional().nullable(),
  status: z.enum(["todo", "in_progress", "completed", "cancelled"]).optional(),
  priority: z.enum(["low", "medium", "high"]).optional(),
  dueDate: z.string().datetime().optional().nullable(),
});

taskRouter.use(authenticateJWT);
taskRouter.use(verifyWorkspaceOwnership);

taskRouter.get(
  "/",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;
      const statusFilter = req.query.status as string | undefined;

      const params: unknown[] = [workspaceId, userId];
      let sql = `
        SELECT id, workspace_id, user_id, title, description, status, priority,
               due_date, created_by_agent, created_at, updated_at
        FROM tasks
        WHERE workspace_id = $1 AND user_id = $2
      `;

      if (statusFilter) {
        params.push(statusFilter);
        sql += ` AND status = $3`;
      }

      sql += ` ORDER BY created_at DESC`;

      const result = await query(sql, params);
      res.json({ tasks: result.rows });
    } catch (err) {
      next(err);
    }
  }
);

taskRouter.post(
  "/",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = createTaskSchema.parse(req.body);
      const id = crypto.randomUUID();
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const result = await query(
        `INSERT INTO tasks (
           id, workspace_id, user_id, title, description, status, priority, due_date, created_by_agent
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE)
         RETURNING id, workspace_id, user_id, title, description, status, priority,
                   due_date, created_by_agent, created_at, updated_at`,
        [
          id,
          workspaceId,
          userId,
          parsed.title,
          parsed.description || "",
          parsed.status || "todo",
          parsed.priority || "medium",
          parsed.dueDate || null,
        ]
      );

      res.status(201).json({ task: result.rows[0] });
    } catch (err) {
      next(err);
    }
  }
);

taskRouter.patch(
  "/:id",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const taskId = String(req.params.id);
      const parsed = updateTaskSchema.parse(req.body);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const existing = await query(
        `SELECT id, title, description, status, priority, due_date
         FROM tasks
         WHERE id = $1 AND workspace_id = $2 AND user_id = $3`,
        [taskId, workspaceId, userId]
      );

      if ((existing.rowCount ?? 0) === 0) {
        throw new AppError("Task not found.", 404, "TASK_NOT_FOUND");
      }

      const row = existing.rows[0];
      const updated = await query(
        `UPDATE tasks
         SET title = $1,
             description = $2,
             status = $3,
             priority = $4,
             due_date = $5,
             updated_at = NOW()
         WHERE id = $6 AND workspace_id = $7 AND user_id = $8
         RETURNING id, workspace_id, user_id, title, description, status, priority,
                   due_date, created_by_agent, created_at, updated_at`,
        [
          parsed.title !== undefined ? parsed.title : row.title,
          parsed.description !== undefined ? parsed.description : row.description,
          parsed.status !== undefined ? parsed.status : row.status,
          parsed.priority !== undefined ? parsed.priority : row.priority,
          parsed.dueDate !== undefined ? parsed.dueDate : row.due_date,
          taskId,
          workspaceId,
          userId,
        ]
      );

      res.json({ task: updated.rows[0] });
    } catch (err) {
      next(err);
    }
  }
);

taskRouter.delete(
  "/:id",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const taskId = String(req.params.id);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const deleted = await query(
        `DELETE FROM tasks
         WHERE id = $1 AND workspace_id = $2 AND user_id = $3
         RETURNING id`,
        [taskId, workspaceId, userId]
      );

      if ((deleted.rowCount ?? 0) === 0) {
        throw new AppError("Task not found.", 404, "TASK_NOT_FOUND");
      }

      res.json({ deleted: true, id: taskId });
    } catch (err) {
      next(err);
    }
  }
);
