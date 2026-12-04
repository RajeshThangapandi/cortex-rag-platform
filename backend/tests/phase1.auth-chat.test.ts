import request from "supertest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { aiClient } from "../src/services/ai-client.service";
import { setupInMemoryPostgres } from "./test-db-helper";

describe("Phase 1: Auth, Workspaces & Streaming AI Chat", () => {
  let userAToken = "";
  let userAWorkspaceId = "";
  let userBToken = "";
  let conversationId = "";

  beforeAll(() => {
    setupInMemoryPostgres();
  });

  it("registers User A and provisions a default workspace", async () => {
    const res = await request(app).post("/api/v1/auth/register").send({
      email: "alice@nexus.ai",
      password: "Password123!",
      fullName: "Alice Engineer",
      workspaceName: "Alice AI Lab",
    });

    expect(res.status).toBe(201);
    expect(res.body.token).toBeDefined();
    expect(res.body.user.email).toBe("alice@nexus.ai");
    expect(res.body.activeWorkspace.name).toBe("Alice AI Lab");

    userAToken = res.body.token;
    userAWorkspaceId = res.body.activeWorkspace.id;
  });

  it("rejects duplicate email registration with 409", async () => {
    const res = await request(app).post("/api/v1/auth/register").send({
      email: "alice@nexus.ai",
      password: "Password123!",
      fullName: "Alice Duplicate",
    });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe("EMAIL_ALREADY_EXISTS");
  });

  it("logs in User A and rejects wrong password", async () => {
    const okRes = await request(app).post("/api/v1/auth/login").send({
      email: "alice@nexus.ai",
      password: "Password123!",
    });
    expect(okRes.status).toBe(200);
    expect(okRes.body.token).toBeDefined();

    const badRes = await request(app).post("/api/v1/auth/login").send({
      email: "alice@nexus.ai",
      password: "WrongPassword",
    });
    expect(badRes.status).toBe(401);
  });

  it("enforces workspace isolation between User A and User B", async () => {
    const resB = await request(app).post("/api/v1/auth/register").send({
      email: "bob@nexus.ai",
      password: "Password123!",
      fullName: "Bob Analyst",
    });
    expect(resB.status).toBe(201);
    userBToken = resB.body.token;

    const forbiddenOverview = await request(app)
      .get(`/api/v1/workspaces/${userAWorkspaceId}/overview`)
      .set("Authorization", `Bearer ${userBToken}`);

    expect(forbiddenOverview.status).toBe(403);
    expect(forbiddenOverview.body.code).toBe("FORBIDDEN_WORKSPACE");
  });

  it("creates a conversation and persists non-streaming and streaming chat turns", async () => {
    const createRes = await request(app)
      .post("/api/v1/conversations")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ mode: "chat" });

    expect(createRes.status).toBe(201);
    conversationId = createRes.body.conversation.id;
    expect(createRes.body.conversation.title).toBe("New Conversation");

    vi.spyOn(aiClient, "createChatCompletion").mockResolvedValueOnce({
      content: "pgvector enables vector similarity search inside PostgreSQL.",
      model: "gpt-4o-mini",
      token_usage: {
        prompt_tokens: 18,
        completion_tokens: 12,
        total_tokens: 30,
      },
      latency_ms: 210,
      trace_id: "trace-unit-1",
    });

    const msgRes = await request(app)
      .post(`/api/v1/conversations/${conversationId}/messages`)
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ content: "What does pgvector do in Nexus AI?" });

    expect(msgRes.status).toBe(201);
    expect(msgRes.body.userMessage.content).toBe(
      "What does pgvector do in Nexus AI?"
    );
    expect(msgRes.body.assistantMessage.content).toContain("pgvector");
    expect(msgRes.body.assistantMessage.token_usage.total_tokens).toBe(30);

    // Verify conversation auto-title and message history persistence
    const historyRes = await request(app)
      .get(`/api/v1/conversations/${conversationId}`)
      .set("Authorization", `Bearer ${userAToken}`);

    expect(historyRes.status).toBe(200);
    expect(historyRes.body.conversation.title).toBe(
      "What does pgvector do in Nexus AI?"
    );
    expect(historyRes.body.messages.length).toBe(2);

    // Verify User B cannot read User A's conversation
    const bobReadRes = await request(app)
      .get(`/api/v1/conversations/${conversationId}`)
      .set("Authorization", `Bearer ${userBToken}`);
    expect(bobReadRes.status).toBe(404);
  });

  it("streams SSE tokens and persists the completed assistant message", async () => {
    const encoder = new TextEncoder();
    const ssePayloads = [
      `data: ${JSON.stringify({ type: "token", content: "Hello " })}\n\n`,
      `data: ${JSON.stringify({ type: "token", content: "World!" })}\n\n`,
      `data: ${JSON.stringify({
        type: "done",
        content: "Hello World!",
        model: "gpt-4o-mini",
        token_usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        latency_ms: 145,
        trace_id: "trace-stream-1",
      })}\n\n`,
    ];

    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of ssePayloads) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      },
    });

    vi.spyOn(aiClient, "openChatStream").mockResolvedValueOnce(
      new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      })
    );

    const streamRes = await request(app)
      .post(`/api/v1/conversations/${conversationId}/messages/stream`)
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ content: "Stream a greeting" });

    expect(streamRes.status).toBe(200);
    expect(streamRes.text).toContain('"type":"token"');
    expect(streamRes.text).toContain('"type":"done"');
    expect(streamRes.text).toContain("Hello World!");

    const historyRes = await request(app)
      .get(`/api/v1/conversations/${conversationId}`)
      .set("Authorization", `Bearer ${userAToken}`);

    expect(historyRes.body.messages.length).toBe(4);
    expect(historyRes.body.messages[3].content).toBe("Hello World!");
  });
});
