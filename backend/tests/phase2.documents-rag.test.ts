import request from "supertest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { aiClient } from "../src/services/ai-client.service";
import { storageService } from "../src/services/storage.service";
import { setupInMemoryPostgres } from "./test-db-helper";

describe("Phase 2: Document Knowledge Assistant (RAG)", () => {
  let userAToken = "";
  let userBToken = "";
  let uploadedDocId = "";
  let conversationId = "";

  beforeAll(async () => {
    setupInMemoryPostgres();

    const resA = await request(app).post("/api/v1/auth/register").send({
      email: "owner@nexus.ai",
      password: "Password123!",
      fullName: "Doc Owner",
    });
    userAToken = resA.body.token;

    const resB = await request(app).post("/api/v1/auth/register").send({
      email: "intruder@nexus.ai",
      password: "Password123!",
      fullName: "Other User",
    });
    userBToken = resB.body.token;

    const convRes = await request(app)
      .post("/api/v1/conversations")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ title: "RAG Q&A Session", mode: "rag" });
    conversationId = convRes.body.conversation.id;
  });

  it("blocks path traversal attempts in storageService", () => {
    expect(() =>
      storageService.resolveSafePath("/etc/passwd")
    ).toThrowError(/Path traversal detected/);
  });

  it("rejects unsupported file extensions (.exe) with 400", async () => {
    const res = await request(app)
      .post("/api/v1/documents/upload")
      .set("Authorization", `Bearer ${userAToken}`)
      .attach("file", Buffer.from("malicious binary"), "exploit.exe");

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("UNSUPPORTED_FILE_TYPE");
  });

  it("uploads a Markdown document, triggers AI ingestion, and persists chunks", async () => {
    vi.spyOn(aiClient, "ingestDocument").mockResolvedValueOnce({
      document_id: "mock-doc-id",
      status: "ready",
      chunk_count: 2,
      total_tokens: 94,
      doc_metadata: {
        original_filename: "product_spec.md",
        file_type: "md",
        chunk_count: 2,
        total_tokens: 94,
      },
      chunks: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          chunk_index: 0,
          content: "Nexus AI supports PDF, DOCX, TXT, and Markdown documents.",
          token_count: 48,
          chunk_metadata: { filename: "product_spec.md", chunk_index: 0 },
          embedding: [0.1, 0.2, 0.3],
        },
        {
          id: "22222222-2222-4222-8222-222222222222",
          chunk_index: 1,
          content: "Embeddings are stored in PostgreSQL using pgvector HNSW index.",
          token_count: 46,
          chunk_metadata: { filename: "product_spec.md", chunk_index: 1 },
          embedding: [0.3, 0.2, 0.1],
        },
      ],
      latency_ms: 180,
      trace_id: "trace-ingest-1",
    });

    const uploadRes = await request(app)
      .post("/api/v1/documents/upload")
      .set("Authorization", `Bearer ${userAToken}`)
      .attach(
        "file",
        Buffer.from(
          "# Product Spec\nNexus AI supports PDF, DOCX, TXT, and Markdown."
        ),
        "product_spec.md"
      );

    expect(uploadRes.status).toBe(201);
    expect(uploadRes.body.document.status).toBe("ready");
    expect(uploadRes.body.document.chunk_count).toBe(2);
    expect(uploadRes.body.ingestion.totalTokens).toBe(94);
    uploadedDocId = uploadRes.body.document.id;

    // Fetch document details + chunks
    const detailRes = await request(app)
      .get(`/api/v1/documents/${uploadedDocId}`)
      .set("Authorization", `Bearer ${userAToken}`);

    expect(detailRes.status).toBe(200);
    expect(detailRes.body.chunks.length).toBe(2);
    expect(detailRes.body.chunks[0].content).toContain("PDF, DOCX, TXT");
  });

  it("enforces document ownership so User B cannot read, filter, or delete User A's document", async () => {
    const readRes = await request(app)
      .get(`/api/v1/documents/${uploadedDocId}`)
      .set("Authorization", `Bearer ${userBToken}`);
    expect(readRes.status).toBe(404);

    const filterRes = await request(app)
      .post("/api/v1/documents/query")
      .set("Authorization", `Bearer ${userBToken}`)
      .send({
        query: "What is in User A's doc?",
        documentIds: [uploadedDocId],
      });
    expect(filterRes.status).toBe(403);
    expect(filterRes.body.code).toBe("FORBIDDEN_DOCUMENT_FILTER");

    const delRes = await request(app)
      .delete(`/api/v1/documents/${uploadedDocId}`)
      .set("Authorization", `Bearer ${userBToken}`);
    expect(delRes.status).toBe(404);
  });

  it("queries the knowledge base and persists grounded citations in conversation history", async () => {
    vi.spyOn(aiClient, "queryKnowledgeBase").mockResolvedValueOnce({
      answer:
        "Nexus AI supports PDF, DOCX, TXT, and Markdown documents [S1] and indexes vectors with pgvector HNSW [S2].",
      citations: [
        {
          source_id: "S1",
          document_id: uploadedDocId,
          filename: "product_spec.md",
          chunk_index: 0,
          page_number: null,
          similarity_score: 0.91,
          excerpt: "Nexus AI supports PDF, DOCX, TXT, and Markdown documents.",
        },
      ],
      retrieved_chunk_count: 2,
      has_sufficient_context: true,
      model: "gpt-4o-mini",
      token_usage: { prompt_tokens: 70, completion_tokens: 25, total_tokens: 95 },
      latency_ms: 230,
      trace_id: "trace-rag-query-1",
    });

    const queryRes = await request(app)
      .post("/api/v1/documents/query")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({
        query: "What file formats and vector index does Nexus AI support?",
        documentIds: [uploadedDocId],
        conversationId,
      });

    expect(queryRes.status).toBe(200);
    expect(queryRes.body.hasSufficientContext).toBe(true);
    expect(queryRes.body.citations.length).toBe(1);
    expect(queryRes.body.citations[0].filename).toBe("product_spec.md");

    // Verify conversation persisted the assistant answer with citations
    const convRes = await request(app)
      .get(`/api/v1/conversations/${conversationId}`)
      .set("Authorization", `Bearer ${userAToken}`);

    expect(convRes.status).toBe(200);
    expect(convRes.body.messages.length).toBe(2);
    expect(convRes.body.messages[1].citations[0].source_id).toBe("S1");
  });
});
