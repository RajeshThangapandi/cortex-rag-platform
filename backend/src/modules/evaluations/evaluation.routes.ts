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

export const evaluationRouter = Router();

const runEvaluationSchema = z.object({
  suiteName: z
    .string()
    .min(2)
    .max(200)
    .optional()
    .default("Nexus AI Core Benchmark (12 Cases)"),
  useLlmJudge: z.boolean().optional().default(false),
});

evaluationRouter.use(authenticateJWT);
evaluationRouter.use(verifyWorkspaceOwnership);

evaluationRouter.get(
  "/dataset",
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await aiClient.getEvaluationDataset();
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

evaluationRouter.get(
  "/telemetry",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const telemetry = await aiClient.getObservabilityTelemetry(
        req.workspaceId!
      );
      res.json(telemetry);
    } catch (err) {
      next(err);
    }
  }
);

evaluationRouter.get(
  "/runs",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const result = await query(
        `SELECT id, workspace_id, user_id, suite_name, total_cases, passed_cases,
                average_score, metrics_summary, results, status, latency_ms, created_at
         FROM evaluation_runs
         WHERE workspace_id = $1 AND user_id = $2
         ORDER BY created_at DESC
         LIMIT 30`,
        [workspaceId, userId]
      );

      res.json({ runs: result.rows });
    } catch (err) {
      next(err);
    }
  }
);

evaluationRouter.get(
  "/runs/:id",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const runId = String(req.params.id);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const result = await query(
        `SELECT id, workspace_id, user_id, suite_name, total_cases, passed_cases,
                average_score, metrics_summary, results, status, latency_ms, created_at
         FROM evaluation_runs
         WHERE id = $1 AND workspace_id = $2 AND user_id = $3`,
        [runId, workspaceId, userId]
      );

      if ((result.rowCount ?? 0) === 0) {
        throw new AppError(
          "Evaluation run not found.",
          404,
          "EVALUATION_RUN_NOT_FOUND"
        );
      }

      res.json({ run: result.rows[0] });
    } catch (err) {
      next(err);
    }
  }
);

evaluationRouter.post(
  "/run",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = runEvaluationSchema.parse(req.body || {});
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;
      const runId = crypto.randomUUID();

      const evalRes = await aiClient.runEvaluationSuite({
        run_id: runId,
        user_id: userId,
        workspace_id: workspaceId,
        suite_name: parsed.suiteName,
        use_llm_judge: parsed.useLlmJudge,
      });

      const checkRun = await query(
        "SELECT id FROM evaluation_runs WHERE id = $1",
        [evalRes.run_id]
      );

      let runRow;
      if ((checkRun.rowCount ?? 0) === 0) {
        const inserted = await query(
          `INSERT INTO evaluation_runs (
             id, workspace_id, user_id, suite_name, total_cases, passed_cases,
             average_score, metrics_summary, results, status, latency_ms
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11)
           RETURNING id, workspace_id, user_id, suite_name, total_cases, passed_cases,
                     average_score, metrics_summary, results, status, latency_ms, created_at`,
          [
            evalRes.run_id,
            workspaceId,
            userId,
            evalRes.suite_name,
            evalRes.total_cases,
            evalRes.passed_cases,
            evalRes.average_score,
            JSON.stringify(evalRes.metrics_summary || {}),
            JSON.stringify(evalRes.results || []),
            evalRes.status,
            evalRes.latency_ms,
          ]
        );
        runRow = inserted.rows[0];
      } else {
        const existing = await query(
          `SELECT id, workspace_id, user_id, suite_name, total_cases, passed_cases,
                  average_score, metrics_summary, results, status, latency_ms, created_at
           FROM evaluation_runs WHERE id = $1`,
          [evalRes.run_id]
        );
        runRow = existing.rows[0];
      }

      res.status(201).json({
        run: runRow,
        disclaimer: evalRes.disclaimer,
        passRate: evalRes.pass_rate,
        traceId: evalRes.trace_id,
      });
    } catch (err) {
      next(err);
    }
  }
);
