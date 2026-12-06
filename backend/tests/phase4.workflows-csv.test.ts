import request from "supertest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { aiClient } from "../src/services/ai-client.service";
import { setupInMemoryPostgres } from "./test-db-helper";

describe("Phase 4: Multi-Step Workflow Automation & CSV AI Analyst", () => {
  let userAToken = "";
  let userBToken = "";
  let workflowExecId = "";
  let csvDocId = "";

  beforeAll(async () => {
    setupInMemoryPostgres();

    const resA = await request(app).post("/api/v1/auth/register").send({
      email: "workflow-owner@nexus.ai",
      password: "Password123!",
      fullName: "Workflow Architect",
    });
    userAToken = resA.body.token;

    const resB = await request(app).post("/api/v1/auth/register").send({
      email: "outsider@nexus.ai",
      password: "Password123!",
      fullName: "Outsider User",
    });
    userBToken = resB.body.token;
  });

  it("executes a multi-step LangGraph document workflow, persists structured output, and auto-creates tasks", async () => {
    vi.spyOn(aiClient, "executeWorkflow").mockResolvedValueOnce({
      execution_id: "55555555-5555-4555-8555-555555555555",
      workflow_name: "Security Compliance Pipeline",
      document_id: null,
      status: "completed",
      current_step: "generate_structured_output",
      step_results: {
        extract_text: { step_name: "extract_text", status: "completed", attempts: 1, latency_ms: 5 },
        summarize_content: { step_name: "summarize_content", status: "completed", attempts: 1, latency_ms: 140 },
        classify_document: { step_name: "classify_document", status: "completed", attempts: 1, latency_ms: 120 },
        generate_structured_output: { step_name: "generate_structured_output", status: "completed", attempts: 1, latency_ms: 155 },
      },
      structured_output: {
        title: "SOC2 Type II Readiness Checklist",
        category: "policy_compliance",
        urgency: "high",
        sentiment: "neutral",
        confidence_score: 0.96,
        executive_summary: "Checklist for SOC2 access control and key rotation.",
        key_highlights: ["Rotate JWT secrets every 90 days"],
        key_entities: ["SOC2", "Engineering Security"],
        action_items: [
          {
            title: "Configure automated 90-day JWT secret rotation",
            owner_role: "SecOps",
            priority: "high",
          },
        ],
        risks_or_gaps: ["Manual audit log export"],
        metadata_tags: ["soc2", "compliance"],
      },
      created_tasks: [
        {
          id: "66666666-6666-4666-8666-666666666666",
          workspace_id: "ws-1",
          user_id: "u-1",
          title: "Configure automated 90-day JWT secret rotation",
          description: "Auto-extracted by workflow",
          status: "todo",
          priority: "high",
          created_by_agent: true,
          created_at: new Date().toISOString(),
        },
      ],
      retry_count: 0,
      latency_ms: 420,
      trace_id: "trace-wf-1",
      error_message: null,
    });

    const wfRes = await request(app)
      .post("/api/v1/workflows/execute")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({
        workflowName: "Security Compliance Pipeline",
        title: "soc2_checklist.md",
        rawText:
          "# SOC2 Type II Checklist\nAll production services must rotate JWT secrets every 90 days.",
        autoCreateTasks: true,
      });

    expect(wfRes.status).toBe(201);
    expect(wfRes.body.execution.status).toBe("completed");
    expect(wfRes.body.execution.structured_output.category).toBe(
      "policy_compliance"
    );
    expect(wfRes.body.createdTasks.length).toBe(1);
    workflowExecId = wfRes.body.execution.id;

    // Fetch workflow execution detail
    const detailRes = await request(app)
      .get(`/api/v1/workflows/executions/${workflowExecId}`)
      .set("Authorization", `Bearer ${userAToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.execution.workflow_name).toBe(
      "Security Compliance Pipeline"
    );

    // Ensure User B cannot access User A's workflow execution
    const bobWfRes = await request(app)
      .get(`/api/v1/workflows/executions/${workflowExecId}`)
      .set("Authorization", `Bearer ${userBToken}`);
    expect(bobWfRes.status).toBe(404);
  });

  it("uploads a CSV dataset, returns Pandas profile & Recharts specs, and answers natural-language questions", async () => {
    vi.spyOn(aiClient, "profileCSV").mockResolvedValue({
      document_id: "mock-csv-id",
      filename: "revenue_2026.csv",
      row_count: 4,
      column_count: 3,
      duplicate_rows: 0,
      total_missing_cells: 0,
      missing_percentage: 0,
      memory_kb: 1.2,
      columns: [
        { name: "quarter", dtype: "object", inferred_kind: "categorical" },
        { name: "arr", dtype: "int64", inferred_kind: "numeric" },
        { name: "nps", dtype: "float64", inferred_kind: "numeric" },
      ],
      correlations: [{ column_a: "arr", column_b: "nps", correlation: 0.92 }],
      sample_rows: [{ quarter: "Q1", arr: 120000, nps: 64 }],
      charts: [
        {
          chart_id: "chart-grouped-bar",
          title: "arr by quarter",
          chart_type: "bar",
          x_key: "quarter",
          y_keys: ["arr"],
          data: [{ quarter: "Q1", arr: 120000 }],
        },
      ],
      key_insights: ["Dataset contains 4 rows across 3 columns."],
      latency_ms: 35,
      trace_id: "trace-csv-prof-1",
    });

    const uploadRes = await request(app)
      .post("/api/v1/csv/upload")
      .set("Authorization", `Bearer ${userAToken}`)
      .attach(
        "file",
        Buffer.from("quarter,arr,nps\nQ1,120000,64\nQ2,150000,68\n"),
        "revenue_2026.csv"
      );

    expect(uploadRes.status).toBe(201);
    expect(uploadRes.body.dataset.file_type).toBe("csv");
    expect(uploadRes.body.profile.row_count).toBe(4);
    expect(uploadRes.body.profile.charts.length).toBe(1);
    csvDocId = uploadRes.body.dataset.id;

    // Query CSV natural language endpoint
    vi.spyOn(aiClient, "queryCSV").mockResolvedValueOnce({
      document_id: csvDocId,
      filename: "revenue_2026.csv",
      question: "What is the correlation between ARR and NPS?",
      answer: "ARR and NPS have a strong positive correlation of 0.92.",
      supporting_statistics: { row_count: 4, correlation: 0.92 },
      chart: {
        chart_id: "chart-grouped-bar",
        title: "arr by quarter",
        chart_type: "bar",
        x_key: "quarter",
        y_keys: ["arr"],
        data: [{ quarter: "Q1", arr: 120000 }],
      },
      model: "gpt-4o-mini",
      token_usage: { prompt_tokens: 90, completion_tokens: 18, total_tokens: 108 },
      latency_ms: 175,
      trace_id: "trace-csv-qa-1",
    });

    const qaRes = await request(app)
      .post(`/api/v1/csv/${csvDocId}/query`)
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ question: "What is the correlation between ARR and NPS?" });

    expect(qaRes.status).toBe(200);
    expect(qaRes.body.answer).toContain("0.92");
    expect(qaRes.body.chart.chart_type).toBe("bar");

    // Verify User B cannot query User A's CSV dataset
    const bobCsvRes = await request(app)
      .post(`/api/v1/csv/${csvDocId}/query`)
      .set("Authorization", `Bearer ${userBToken}`)
      .send({ question: "Steal data" });
    expect(bobCsvRes.status).toBe(404);
  });
});
