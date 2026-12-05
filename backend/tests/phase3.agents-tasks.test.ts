import request from "supertest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { aiClient } from "../src/services/ai-client.service";
import { setupInMemoryPostgres } from "./test-db-helper";

describe("Phase 3: Stateful LangGraph Agent & Workspace Tasks", () => {
  let userAToken = "";
  let userBToken = "";
  let manualTaskId = "";
  let executionId = "";

  beforeAll(async () => {
    setupInMemoryPostgres();

    const resA = await request(app).post("/api/v1/auth/register").send({
      email: "agent-user@nexus.ai",
      password: "Password123!",
      fullName: "Agent Operator",
    });
    userAToken = resA.body.token;

    const resB = await request(app).post("/api/v1/auth/register").send({
      email: "other-operator@nexus.ai",
      password: "Password123!",
      fullName: "Other Operator",
    });
    userBToken = resB.body.token;
  });

  it("creates, updates, lists, and isolates workspace tasks", async () => {
    const createRes = await request(app)
      .post("/api/v1/tasks")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({
        title: "Prepare Q4 board deck",
        description: "Include RAG latency benchmarks",
        priority: "high",
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.task.title).toBe("Prepare Q4 board deck");
    expect(createRes.body.task.created_by_agent).toBe(false);
    manualTaskId = createRes.body.task.id;

    // Update status to in_progress
    const patchRes = await request(app)
      .patch(`/api/v1/tasks/${manualTaskId}`)
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ status: "in_progress" });

    expect(patchRes.status).toBe(200);
    expect(patchRes.body.task.status).toBe("in_progress");

    // Verify User B cannot modify or delete User A's task
    const bobPatch = await request(app)
      .patch(`/api/v1/tasks/${manualTaskId}`)
      .set("Authorization", `Bearer ${userBToken}`)
      .send({ status: "completed" });
    expect(bobPatch.status).toBe(404);
  });

  it("executes LangGraph agent, persists agent-created tasks, and records execution history", async () => {
    vi.spyOn(aiClient, "executeAgent").mockResolvedValueOnce({
      execution_id: "33333333-3333-4333-8333-333333333333",
      goal: "Search knowledge base for security policy and create an audit task",
      status: "completed",
      final_output:
        "I searched the knowledge base for the security policy and created the task 'Audit API Gateway Keys'.",
      steps: [
        {
          step_number: 1,
          node: "agent",
          action: "Selected tool(s): search_knowledge_base, create_task",
          tool_name: "search_knowledge_base",
          status: "success",
          latency_ms: 190,
        },
        {
          step_number: 2,
          node: "tools",
          action: "Executed tool 'search_knowledge_base'",
          tool_name: "search_knowledge_base",
          tool_input: { query: "security policy" },
          tool_output: { match_count: 2 },
          status: "success",
          latency_ms: 45,
        },
        {
          step_number: 3,
          node: "tools",
          action: "Executed tool 'create_task'",
          tool_name: "create_task",
          tool_input: { title: "Audit API Gateway Keys", priority: "high" },
          tool_output: { created: true },
          status: "success",
          latency_ms: 18,
        },
        {
          step_number: 4,
          node: "agent",
          action: "Synthesized final response",
          status: "success",
          latency_ms: 160,
        },
      ],
      tools_used: ["search_knowledge_base", "create_task"],
      created_tasks: [
        {
          id: "44444444-4444-4444-8444-444444444444",
          workspace_id: "ws-1",
          user_id: "u-1",
          title: "Audit API Gateway Keys",
          description: "Verify X-Internal-Key rotation schedule",
          status: "todo",
          priority: "high",
          created_by_agent: true,
          created_at: new Date().toISOString(),
        },
      ],
      pending_approval: null,
      model: "gpt-4o-mini",
      token_usage: {
        prompt_tokens: 210,
        completion_tokens: 65,
        total_tokens: 275,
      },
      total_latency_ms: 413,
      trace_id: "trace-agent-exec-1",
    });

    const execRes = await request(app)
      .post("/api/v1/agents/execute")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({
        goal: "Search knowledge base for security policy and create an audit task",
      });

    expect(execRes.status).toBe(201);
    expect(execRes.body.execution.status).toBe("completed");
    expect(execRes.body.execution.tools_used).toEqual([
      "search_knowledge_base",
      "create_task",
    ]);
    expect(execRes.body.createdTasks.length).toBe(1);
    executionId = execRes.body.execution.id;

    // Verify the agent-created task is now returned by GET /api/v1/tasks
    const tasksRes = await request(app)
      .get("/api/v1/tasks")
      .set("Authorization", `Bearer ${userAToken}`);

    expect(tasksRes.status).toBe(200);
    expect(tasksRes.body.tasks.length).toBe(2);
    const agentTask = tasksRes.body.tasks.find(
      (t: any) => t.title === "Audit API Gateway Keys"
    );
    expect(agentTask).toBeDefined();
    expect(agentTask.created_by_agent).toBe(true);

    // Verify execution history endpoint
    const historyRes = await request(app)
      .get(`/api/v1/agents/executions/${executionId}`)
      .set("Authorization", `Bearer ${userAToken}`);

    expect(historyRes.status).toBe(200);
    expect(historyRes.body.execution.steps.length).toBe(4);

    // Verify User B cannot read User A's agent execution
    const bobExecRes = await request(app)
      .get(`/api/v1/agents/executions/${executionId}`)
      .set("Authorization", `Bearer ${userBToken}`);
    expect(bobExecRes.status).toBe(404);
  });
});
