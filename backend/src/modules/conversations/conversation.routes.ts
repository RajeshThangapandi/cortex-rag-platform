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

export const conversationRouter = Router();

const createConversationSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  model: z.string().min(1).max(100).optional(),
  mode: z.enum(["chat", "rag", "agent"]).optional(),
});

const sendMessageSchema = z.object({
  content: z.string().min(1, "Message content cannot be empty").max(32000),
  model: z.string().optional(),
  temperature: z.number().min(0).max(1.5).optional(),
});

conversationRouter.use(authenticateJWT);
conversationRouter.use(verifyWorkspaceOwnership);

conversationRouter.get(
  "/",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await query(
        `SELECT id, workspace_id, user_id, title, model, mode, created_at, updated_at
         FROM conversations
         WHERE workspace_id = $1 AND user_id = $2
         ORDER BY updated_at DESC`,
        [req.workspaceId!, req.user!.userId]
      );
      res.json({ conversations: result.rows });
    } catch (err) {
      next(err);
    }
  }
);

conversationRouter.post(
  "/",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = createConversationSchema.parse(req.body || {});
      const id = crypto.randomUUID();
      const title = parsed.title || "New Conversation";
      const model = parsed.model || process.env.OPENAI_CHAT_MODEL || "gpt-4o-mini";
      const mode = parsed.mode || "chat";

      const result = await query(
        `INSERT INTO conversations (id, workspace_id, user_id, title, model, mode)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, workspace_id, user_id, title, model, mode, created_at, updated_at`,
        [id, req.workspaceId!, req.user!.userId, title, model, mode]
      );

      res.status(201).json({ conversation: result.rows[0] });
    } catch (err) {
      next(err);
    }
  }
);

conversationRouter.get(
  "/:id",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const convId = String(req.params.id);
      const convRes = await query(
        `SELECT id, workspace_id, user_id, title, model, mode, created_at, updated_at
         FROM conversations
         WHERE id = $1 AND workspace_id = $2 AND user_id = $3`,
        [convId, req.workspaceId!, req.user!.userId]
      );

      if ((convRes.rowCount ?? 0) === 0) {
        throw new AppError("Conversation not found.", 404, "CONVERSATION_NOT_FOUND");
      }

      const msgRes = await query(
        `SELECT id, conversation_id, role, content, citations, tool_calls, token_usage, latency_ms, created_at
         FROM messages
         WHERE conversation_id = $1
         ORDER BY created_at ASC`,
        [convId]
      );

      res.json({
        conversation: convRes.rows[0],
        messages: msgRes.rows,
      });
    } catch (err) {
      next(err);
    }
  }
);

conversationRouter.delete(
  "/:id",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const convId = String(req.params.id);
      const deleted = await query(
        `DELETE FROM conversations
         WHERE id = $1 AND workspace_id = $2 AND user_id = $3
         RETURNING id`,
        [convId, req.workspaceId!, req.user!.userId]
      );

      if ((deleted.rowCount ?? 0) === 0) {
        throw new AppError("Conversation not found.", 404, "CONVERSATION_NOT_FOUND");
      }

      res.json({ deleted: true, id: convId });
    } catch (err) {
      next(err);
    }
  }
);

async function prepareConversationTurn(
  convId: string,
  workspaceId: string,
  userId: string,
  userContent: string
) {
  const convRes = await query<{
    id: string;
    title: string;
    model: string;
    mode: string;
  }>(
    `SELECT id, title, model, mode
     FROM conversations
     WHERE id = $1 AND workspace_id = $2 AND user_id = $3`,
    [convId, workspaceId, userId]
  );

  if ((convRes.rowCount ?? 0) === 0) {
    throw new AppError("Conversation not found.", 404, "CONVERSATION_NOT_FOUND");
  }

  const conversation = convRes.rows[0];
  const userMessageId = crypto.randomUUID();

  const userMsgRes = await query(
    `INSERT INTO messages (id, conversation_id, role, content)
     VALUES ($1, $2, 'user', $3)
     RETURNING id, conversation_id, role, content, citations, tool_calls, token_usage, latency_ms, created_at`,
    [userMessageId, convId, userContent]
  );

  if (conversation.title === "New Conversation") {
    const autoTitle =
      userContent.length > 52
        ? `${userContent.slice(0, 52).trim()}...`
        : userContent.trim();
    await query(
      `UPDATE conversations SET title = $1, updated_at = NOW() WHERE id = $2`,
      [autoTitle, convId]
    );
  } else {
    await query(`UPDATE conversations SET updated_at = NOW() WHERE id = $1`, [
      convId,
    ]);
  }

  const historyRes = await query<{ role: string; content: string }>(
    `SELECT role, content
     FROM messages
     WHERE conversation_id = $1
     ORDER BY created_at ASC
     LIMIT 24`,
    [convId]
  );

  const history: AIChatMessage[] = historyRes.rows
    .filter((m) => m.role === "user" || m.role === "assistant" || m.role === "system")
    .map((m) => ({
      role: m.role as "user" | "assistant" | "system",
      content: m.content,
    }));

  return {
    conversation,
    userMessage: userMsgRes.rows[0],
    history,
  };
}

conversationRouter.post(
  "/:id/messages",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = sendMessageSchema.parse(req.body);
      const convId = String(req.params.id);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const { conversation, userMessage, history } =
        await prepareConversationTurn(
          convId,
          workspaceId,
          userId,
          parsed.content
        );

      const aiResponse = await aiClient.createChatCompletion({
        conversation_id: convId,
        user_id: userId,
        workspace_id: workspaceId,
        messages: history,
        model: parsed.model || conversation.model,
        temperature: parsed.temperature,
      });

      const assistantMsgId = crypto.randomUUID();
      const assistantMsgRes = await query(
        `INSERT INTO messages (id, conversation_id, role, content, token_usage, latency_ms)
         VALUES ($1, $2, 'assistant', $3, $4::jsonb, $5)
         RETURNING id, conversation_id, role, content, citations, tool_calls, token_usage, latency_ms, created_at`,
        [
          assistantMsgId,
          convId,
          aiResponse.content,
          JSON.stringify(aiResponse.token_usage),
          aiResponse.latency_ms,
        ]
      );

      res.status(201).json({
        userMessage,
        assistantMessage: assistantMsgRes.rows[0],
        traceId: aiResponse.trace_id,
      });
    } catch (err) {
      next(err);
    }
  }
);

conversationRouter.post(
  "/:id/messages/stream",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = sendMessageSchema.parse(req.body);
      const convId = String(req.params.id);
      const workspaceId = req.workspaceId!;
      const userId = req.user!.userId;

      const { conversation, userMessage, history } =
        await prepareConversationTurn(
          convId,
          workspaceId,
          userId,
          parsed.content
        );

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders();

      res.write(
        `data: ${JSON.stringify({
          type: "user_message",
          userMessage,
        })}\n\n`
      );

      const upstream = await aiClient.openChatStream({
        conversation_id: convId,
        user_id: userId,
        workspace_id: workspaceId,
        messages: history,
        model: parsed.model || conversation.model,
        temperature: parsed.temperature,
      });

      const reader = upstream.body!.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let accumulatedText = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() || "";

        for (const rawEvent of events) {
          const line = rawEvent.trim();
          if (!line.startsWith("data: ")) continue;
          const jsonStr = line.slice("data: ".length);

          try {
            const eventObj = JSON.parse(jsonStr);
            if (eventObj.type === "token") {
              accumulatedText += eventObj.content || "";
              res.write(`data: ${JSON.stringify(eventObj)}\n\n`);
            } else if (eventObj.type === "done") {
              const finalContent = eventObj.content || accumulatedText;
              const assistantMsgId = crypto.randomUUID();
              const assistantMsgRes = await query(
                `INSERT INTO messages (id, conversation_id, role, content, token_usage, latency_ms)
                 VALUES ($1, $2, 'assistant', $3, $4::jsonb, $5)
                 RETURNING id, conversation_id, role, content, citations, tool_calls, token_usage, latency_ms, created_at`,
                [
                  assistantMsgId,
                  convId,
                  finalContent,
                  JSON.stringify(eventObj.token_usage || {}),
                  eventObj.latency_ms || 0,
                ]
              );

              res.write(
                `data: ${JSON.stringify({
                  ...eventObj,
                  assistantMessage: assistantMsgRes.rows[0],
                })}\n\n`
              );
            } else if (eventObj.type === "error") {
              res.write(`data: ${JSON.stringify(eventObj)}\n\n`);
            }
          } catch (_parseErr) {
            // Ignore malformed partial chunk
          }
        }
      }

      res.end();
    } catch (err) {
      if (!res.headersSent) {
        next(err);
      } else {
        res.write(
          `data: ${JSON.stringify({
            type: "error",
            message: err instanceof Error ? err.message : "Streaming error",
          })}\n\n`
        );
        res.end();
      }
    }
  }
);
