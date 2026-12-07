import request from "supertest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { aiClient } from "../src/services/ai-client.service";
import { setupInMemoryPostgres } from "./test-db-helper";

describe("Phase 5: AI Evaluation & Langfuse Observability", () => {
  let userAToken = "";
  let userBToken = "";
  let evalRunId = "";

  beforeAll(async () => {
    setupInMemoryPostgres();

    const resA = await request(app).post("/api/v1/auth/register").send({
      email: "eval-lead@nexus.ai",
      password: "Password123!",
      fullName: "Eval Lead",
    });
    userAToken = resA.body.token;

    const resB = await request(app).post("/api/v1/auth/register").send({
      email: "eval-viewer@nexus.ai",
      password: "Password123!",
      fullName: "Other Viewer",
    });
    userBToken = resB.body.token;
  });

  it("runs the 12-question evaluation benchmark, persists scorecard, and enforces workspace ownership", async () => {
    vi.spyOn(aiClient, "runEvaluationSuite").mockResolvedValueOnce({
      run_id: "77777777-7777-4777-8777-777777777777",
      suite_name: "Nexus AI Core Benchmark (12 Cases)",
      disclaimer:
        "Engineering Note: A small benchmark dataset does not establish production-grade model quality.",
      total_cases: 12,
      passed_cases: 12,
      failed_cases: 0,
      pass_rate: 100.0,
      average_score: 0.94,
      metrics_summary: {
        fact_correctness: 1.0,
        retrieval_relevance: 0.92,
        schema_validity_rate: 1.0,
        refusal_accuracy: 1.0,
      },
      results: [
        {
          case_id: "eval-01",
          category: "rag_factual",
          question: "Which embedding model does Nexus AI use?",
          expected_facts: ["text-embedding-3-small", "1536"],
          actual_output: "text-embedding-3-small (1536 dimensions)",
          retrieval_relevance_score: 0.92,
          fact_correctness_score: 1.0,
          schema_valid: true,
          overall_score: 0.98,
          passed: true,
          judge_rationale: "All facts grounded.",
          latency_ms: 4,
        },
      ],
      status: "completed",
      latency_ms: 48,
      trace_id: "trace-eval-1",
      created_at: new Date().toISOString(),
    });

    const runRes = await request(app)
      .post("/api/v1/evaluations/run")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({
        suiteName: "Nexus AI Core Benchmark (12 Cases)",
        useLlmJudge: false,
      });

    expect(runRes.status).toBe(201);
    expect(runRes.body.run.total_cases).toBe(12);
    expect(runRes.body.run.passed_cases).toBe(12);
    expect(runRes.body.passRate).toBe(100.0);
    expect(runRes.body.disclaimer).toContain("does not establish");
    evalRunId = runRes.body.run.id;

    // Fetch run detail
    const detailRes = await request(app)
      .get(`/api/v1/evaluations/runs/${evalRunId}`)
      .set("Authorization", `Bearer ${userAToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.run.average_score).toBe(0.94);

    // Ensure User B cannot access User A's evaluation run
    const bobRes = await request(app)
      .get(`/api/v1/evaluations/runs/${evalRunId}`)
      .set("Authorization", `Bearer ${userBToken}`);
    expect(bobRes.status).toBe(404);
  });

  it("returns Langfuse observability telemetry for the workspace", async () => {
    vi.spyOn(aiClient, "getObservabilityTelemetry").mockResolvedValueOnce({
      langfuse_enabled: true,
      langfuse_connected: false,
      langfuse_host: "https://cloud.langfuse.com",
      total_traces: 8,
      total_tokens: 1420,
      average_latency_ms: 195.4,
      error_count: 0,
      recent_traces: [
        {
          trace_id: "tr-1",
          name: "rag_grounded_answer",
          type: "generation",
          model: "gpt-4o-mini",
          latency_ms: 180,
          status: "success",
        },
      ],
    });

    const telRes = await request(app)
      .get("/api/v1/evaluations/telemetry")
      .set("Authorization", `Bearer ${userAToken}`);

    expect(telRes.status).toBe(200);
    expect(telRes.body.total_traces).toBe(8);
    expect(telRes.body.total_tokens).toBe(1420);
  });
});
