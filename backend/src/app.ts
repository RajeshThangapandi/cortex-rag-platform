import express, { Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { env } from "./config/env";
import { errorHandler } from "./middleware/error.middleware";
import { authRouter } from "./modules/auth/auth.routes";
import { workspaceRouter } from "./modules/workspaces/workspace.routes";
import { conversationRouter } from "./modules/conversations/conversation.routes";
import { documentRouter } from "./modules/documents/document.routes";
import { taskRouter } from "./modules/tasks/task.routes";
import { agentRouter } from "./modules/agents/agent.routes";
import { workflowRouter } from "./modules/workflows/workflow.routes";
import { csvRouter } from "./modules/csv/csv.routes";
import { evaluationRouter } from "./modules/evaluations/evaluation.routes";
import { aiClient } from "./services/ai-client.service";

export const app = express();

app.use(helmet());
app.use(
  cors({
    origin: env.CORS_ORIGIN === "*" ? true : env.CORS_ORIGIN.split(","),
    credentials: true,
  })
);
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));

const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.NODE_ENV === "test" ? 10000 : 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: "Too many requests from this IP, please try again later.",
    code: "RATE_LIMIT_EXCEEDED",
  },
});

app.use("/api/", apiRateLimiter);

app.get(["/health", "/api/v1/health"], async (_req: Request, res: Response) => {
  const aiHealth = await aiClient.checkHealth();
  res.json({
    status: "ok",
    service: "nexus-ai-node-backend",
    aiService: aiHealth,
    timestamp: new Date().toISOString(),
  });
});

app.use("/api/v1/auth", authRouter);
app.use("/api/v1/workspaces", workspaceRouter);
app.use("/api/v1/conversations", conversationRouter);
app.use("/api/v1/documents", documentRouter);
app.use("/api/v1/tasks", taskRouter);
app.use("/api/v1/agents", agentRouter);
app.use("/api/v1/workflows", workflowRouter);
app.use("/api/v1/csv", csvRouter);
app.use("/api/v1/evaluations", evaluationRouter);

app.use((_req: Request, res: Response) => {
  res.status(404).json({
    error: "API route not found",
    code: "NOT_FOUND",
  });
});

app.use(errorHandler);
