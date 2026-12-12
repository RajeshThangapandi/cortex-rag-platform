"use client";

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  FileText,
  Upload,
  Search,
  Trash2,
  BookOpen,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Layers,
} from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import { useAuthStore } from "@/store/auth-store";
import { MarkdownRenderer } from "@/components/markdown-renderer";
import { formatBytes, formatDateShort, formatPercent } from "@/lib/utils";

interface DocumentRecord {
  id: string;
  title?: string;
  original_filename: string;
  file_type: string;
  file_size?: number;
  file_size_bytes?: number;
  status: string;
  chunk_count: number;
  created_at: string;
}

interface CitationItem {
  source_id?: string;
  citation_id?: string;
  document_id: string;
  filename?: string;
  document_title?: string;
  chunk_index: number;
  similarity?: number;
  similarity_score?: number;
  excerpt: string;
}

interface RagQueryResponse {
  answer: string;
  hasSufficientContext?: boolean;
  has_sufficient_context?: boolean;
  citations: CitationItem[];
  retrievedChunkCount?: number;
  retrieved_chunks_count?: number;
  model: string;
  latencyMs?: number;
  latency_ms?: number;
}

export default function KnowledgeBasePage() {
  const queryClient = useQueryClient();
  const activeWorkspaceId = useAuthStore((s) => s.activeWorkspaceId);

  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [question, setQuestion] = useState("");
  const [topK, setTopK] = useState(5);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [ragResult, setRagResult] = useState<RagQueryResponse | null>(null);

  const { data: docsData, isLoading } = useQuery({
    queryKey: ["documents", activeWorkspaceId],
    queryFn: () =>
      apiFetch<{ documents: DocumentRecord[] }>(
        `/documents?workspaceId=${activeWorkspaceId}`
      ),
    enabled: Boolean(activeWorkspaceId),
  });

  const documents = (docsData?.documents ?? []).filter(
    (d) => d.file_type !== "csv"
  );

  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("workspaceId", activeWorkspaceId || "");
      formData.append("title", file.name);
      return apiFetch("/documents/upload", {
        method: "POST",
        body: formData,
      });
    },
    onSuccess: () => {
      setUploadError(null);
      queryClient.invalidateQueries({
        queryKey: ["documents", activeWorkspaceId],
      });
    },
    onError: (err) => {
      setUploadError(
        err instanceof Error ? err.message : "Document upload failed"
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/documents/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["documents", activeWorkspaceId],
      });
    },
  });

  const queryMutation = useMutation({
    mutationFn: () =>
      apiFetch<RagQueryResponse>("/documents/query", {
        method: "POST",
        body: JSON.stringify({
          query: question,
          topK,
          documentIds: selectedDocIds.length > 0 ? selectedDocIds : undefined,
        }),
      }),
    onSuccess: (res) => {
      setRagResult(res);
    },
  });

  const toggleDocSelection = (id: string) => {
    setSelectedDocIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const sufficientContext =
    ragResult?.hasSufficientContext ?? ragResult?.has_sufficient_context ?? false;
  const retrievedCount =
    ragResult?.retrievedChunkCount ?? ragResult?.retrieved_chunks_count ?? 0;
  const latencyMs = ragResult?.latencyMs ?? ragResult?.latency_ms ?? 0;

  return (
    <div className="mx-auto max-w-7xl space-y-8 p-6 lg:p-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-800 pb-6 sm:flex-row sm:items-center">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-emerald-400">
            <BookOpen className="h-3.5 w-3.5" />
            <span>pgvector Retrieval-Augmented Generation (RAG)</span>
          </div>
          <h1 className="mt-1 text-2xl font-bold text-white">
            Document Knowledge Base
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Upload PDF, DOCX, TXT, or Markdown files. Documents are chunked via
            LangChain, embedded with OpenAI, indexed in PostgreSQL pgvector, and
            queried with grounded source citations.
          </p>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-medium text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-500">
          <Upload className="h-4 w-4" />
          <span>
            {uploadMutation.isPending
              ? "Ingesting & Embedding..."
              : "Upload Document (PDF, DOCX, TXT, MD)"}
          </span>
          <input
            type="file"
            accept=".pdf,.docx,.txt,.md"
            className="hidden"
            disabled={uploadMutation.isPending}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) uploadMutation.mutate(file);
              e.target.value = "";
            }}
          />
        </label>
      </div>

      {uploadError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-300">
          {uploadError}
        </div>
      )}

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Left Column: Indexed Documents List */}
        <div className="space-y-4 lg:col-span-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">
              Indexed Workspace Documents ({documents.length})
            </h2>
            {selectedDocIds.length > 0 && (
              <button
                onClick={() => setSelectedDocIds([])}
                className="text-xs text-indigo-400 hover:underline"
              >
                Clear filter ({selectedDocIds.length} selected)
              </button>
            )}
          </div>

          {isLoading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-16 animate-pulse rounded-xl bg-slate-900"
                />
              ))}
            </div>
          ) : documents.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 p-8 text-center">
              <FileText className="mx-auto h-8 w-8 text-slate-600" />
              <p className="mt-2 text-xs font-medium text-slate-300">
                No knowledge documents uploaded yet
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Upload a PDF, DOCX, TXT, or Markdown file to index chunks into
                pgvector.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {documents.map((doc) => {
                const isSelected = selectedDocIds.includes(doc.id);
                return (
                  <div
                    key={doc.id}
                    onClick={() => toggleDocSelection(doc.id)}
                    className={`flex cursor-pointer items-center justify-between rounded-xl border p-3.5 transition ${
                      isSelected
                        ? "border-indigo-500 bg-indigo-500/10"
                        : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
                    }`}
                  >
                    <div className="min-w-0 flex-1 pr-3">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold uppercase text-indigo-300">
                          {doc.file_type}
                        </span>
                        <p className="truncate text-xs font-semibold text-slate-100">
                          {doc.original_filename || doc.title}
                        </p>
                      </div>
                      <div className="mt-1.5 flex items-center gap-3 text-[11px] text-slate-400">
                        <span>
                          {formatBytes(
                            doc.file_size ?? doc.file_size_bytes ?? 0
                          )}
                        </span>
                        <span>•</span>
                        <span className="flex items-center gap-1 text-emerald-400">
                          <Layers className="h-3 w-3" /> {doc.chunk_count} chunks
                        </span>
                        <span>•</span>
                        <span>{formatDateShort(doc.created_at)}</span>
                      </div>
                    </div>

                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteMutation.mutate(doc.id);
                      }}
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-500/10 hover:text-rose-400"
                      title="Delete document"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Column: RAG Semantic Search & Grounded Answer */}
        <div className="space-y-6 lg:col-span-7">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              <Sparkles className="h-4 w-4 text-indigo-400" />
              Ask Your Knowledge Base
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              {selectedDocIds.length > 0
                ? `Searching across ${selectedDocIds.length} selected document(s).`
                : "Searching across all indexed documents in this workspace."}
            </p>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (question.trim()) queryMutation.mutate();
              }}
              className="mt-4 space-y-3"
            >
              <textarea
                rows={3}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask a specific question about your uploaded documents..."
                className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3.5 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />

              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-xs text-slate-400">
                  <span>Top-K Chunks:</span>
                  <select
                    value={topK}
                    onChange={(e) => setTopK(Number(e.target.value))}
                    className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1 text-xs text-slate-200"
                  >
                    <option value={3}>3 chunks</option>
                    <option value={5}>5 chunks</option>
                    <option value={8}>8 chunks</option>
                  </select>
                </label>

                <button
                  type="submit"
                  disabled={queryMutation.isPending || !question.trim()}
                  className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-xs font-semibold text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-500 disabled:opacity-50"
                >
                  <Search className="h-3.5 w-3.5" />
                  {queryMutation.isPending
                    ? "Retrieving & Synthesizing..."
                    : "Search & Answer"}
                </button>
              </div>
            </form>
          </div>

          {queryMutation.error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-300">
              {queryMutation.error instanceof Error
                ? queryMutation.error.message
                : "Failed to query knowledge base"}
            </div>
          )}

          {/* Grounded Answer & Citations */}
          {ragResult && (
            <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  {sufficientContext ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-400 border border-emerald-500/20">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Grounded in Retrieved Context
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-300 border border-amber-500/20">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Insufficient Context Guardrail Triggered
                    </span>
                  )}
                </div>
                <span className="text-xs text-slate-500">
                  {retrievedCount} chunks retrieved • {latencyMs} ms
                </span>
              </div>

              <div className="rounded-xl bg-slate-950/80 p-4">
                <MarkdownRenderer content={ragResult.answer} />
              </div>

              {ragResult.citations && ragResult.citations.length > 0 && (
                <div className="space-y-2.5 pt-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Verified Source Citations ({ragResult.citations.length})
                  </h3>
                  <div className="grid grid-cols-1 gap-3">
                    {ragResult.citations.map((cit) => (
                      <div
                        key={`${cit.document_id}-${cit.chunk_index}`}
                        className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-indigo-300">
                            [{cit.source_id || cit.citation_id}]{" "}
                            {cit.filename || cit.document_title} (Chunk #
                            {cit.chunk_index})
                          </span>
                          <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-emerald-400">
                            Similarity:{" "}
                            {formatPercent(
                              cit.similarity ?? cit.similarity_score ?? 0
                            )}
                          </span>
                        </div>
                        <p className="mt-2 line-clamp-3 text-slate-400 italic">
                          &ldquo;{cit.excerpt}&rdquo;
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
