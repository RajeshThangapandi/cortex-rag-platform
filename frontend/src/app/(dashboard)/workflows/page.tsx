"use client";

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  GitBranch,
  Play,
  CheckCircle2,
  Clock,
  Tag,
  ListChecks,
  Sparkles,
} from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import { useAuthStore } from "@/store/auth-store";
import { formatDateShort } from "@/lib/utils";

interface WorkflowStructuredOutput {
  title?: string;
  document_title?: string;
  executive_summary?: string;
  category?: string;
  confidence?: number;
  confidence_score?: number;
  sentiment?: string;
  key_entities?: string[];
  action_items?: Array<string | { title: string; priority?: string }>;
  keywords?: string[];
}

interface WorkflowExecutionRow {
  id: string;
  workflow_name: string;
  status: string;
  current_step: string;
  step_results: Record<string, any>;
  structured_output: WorkflowStructuredOutput;
  retry_count: number;
  latency_ms: number;
  created_at: string;
}

export default function WorkflowsPage() {
  const queryClient = useQueryClient();
  const activeWorkspaceId = useAuthStore((s) => s.activeWorkspaceId);

  const [selectedDocId, setSelectedDocId] = useState<string>("");
  const [customText, setCustomText] = useState<string>("");
  const [latestWorkflow, setLatestWorkflow] =
    useState<WorkflowExecutionRow | null>(null);

  const { data: docsData } = useQuery({
    queryKey: ["documents", activeWorkspaceId],
    queryFn: () =>
      apiFetch<{
        documents: Array<{
          id: string;
          title?: string;
          original_filename: string;
          file_type: string;
        }>;
      }>(`/documents?workspaceId=${activeWorkspaceId}`),
    enabled: Boolean(activeWorkspaceId),
  });

  const { data: executionsData } = useQuery({
    queryKey: ["workflow-executions", activeWorkspaceId],
    queryFn: () =>
      apiFetch<{ executions: WorkflowExecutionRow[] }>(
        `/workflows/executions?workspaceId=${activeWorkspaceId}`
      ),
    enabled: Boolean(activeWorkspaceId),
  });

  const runWorkflowMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ execution: WorkflowExecutionRow }>("/workflows/execute", {
        method: "POST",
        body: JSON.stringify({
          documentId: selectedDocId || undefined,
          rawText: customText.trim() || undefined,
          workflowName: "Document Intelligence Pipeline",
        }),
      }),
    onSuccess: (res) => {
      setLatestWorkflow(res.execution);
      queryClient.invalidateQueries({
        queryKey: ["workflow-executions", activeWorkspaceId],
      });
    },
  });

  const documents = (docsData?.documents ?? []).filter(
    (d) => d.file_type !== "csv"
  );

  const so = latestWorkflow?.structured_output || {};
  const stepEntries = Object.entries(latestWorkflow?.step_results || {});

  return (
    <div className="mx-auto max-w-7xl space-y-8 p-6 lg:p-8">
      {/* Header */}
      <div className="border-b border-slate-800 pb-6">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-cyan-400">
          <GitBranch className="h-3.5 w-3.5" />
          <span>Multi-Step Stateful LangGraph Pipeline</span>
        </div>
        <h1 className="mt-1 text-2xl font-bold text-white">
          Automated Document Intelligence Workflows
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Orchestrates a 4-stage LangGraph pipeline: <code>extract_text</code> →{" "}
          <code>summarize_content</code> → <code>classify_document</code> →{" "}
          <code>generate_structured_output</code> with Pydantic schema
          validation and retry protection.
        </p>
      </div>

      {/* Pipeline Visual Stages */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        {[
          {
            step: "1. Extract Text",
            desc: "Load & normalize document chunks or raw text input",
          },
          {
            step: "2. Summarize Content",
            desc: "Synthesize executive summary with retry resilience",
          },
          {
            step: "3. Classify & Sentiment",
            desc: "Categorize domain, confidence score, and tone",
          },
          {
            step: "4. Structured JSON",
            desc: "Validate entities, action items, and keywords via Pydantic",
          },
        ].map((stage) => (
          <div
            key={stage.step}
            className="rounded-xl border border-slate-800 bg-slate-900/50 p-4"
          >
            <p className="text-xs font-semibold text-cyan-300">{stage.step}</p>
            <p className="mt-1 text-[11px] text-slate-400">{stage.desc}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Left: Trigger Workflow Form */}
        <div className="space-y-6 lg:col-span-5">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <h2 className="text-sm font-semibold text-white">
              Trigger Workflow Execution
            </h2>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                runWorkflowMutation.mutate();
              }}
              className="mt-4 space-y-4"
            >
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Select Indexed Workspace Document (Optional)
                </label>
                <select
                  value={selectedDocId}
                  onChange={(e) => setSelectedDocId(e.target.value)}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2.5 text-xs text-slate-200"
                >
                  <option value="">-- Or provide custom text below --</option>
                  {documents.map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.original_filename || doc.title} (
                      {doc.file_type.toUpperCase()})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Or Paste Raw Document Text
                </label>
                <textarea
                  rows={5}
                  value={customText}
                  onChange={(e) => setCustomText(e.target.value)}
                  placeholder="Paste a technical specification, contract, financial memo, or meeting notes..."
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={
                  runWorkflowMutation.isPending ||
                  (!selectedDocId && customText.trim().length < 10)
                }
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-500 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                {runWorkflowMutation.isPending
                  ? "Running 4-Step LangGraph Pipeline..."
                  : "Execute Workflow Pipeline"}
              </button>
            </form>
          </div>

          {/* Execution History */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <h3 className="text-sm font-semibold text-white">
              Workflow Execution History
            </h3>
            <div className="mt-3 space-y-2.5">
              {(executionsData?.executions ?? []).length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-500">
                  No workflow executions recorded yet.
                </p>
              ) : (
                (executionsData?.executions ?? []).map((exec) => (
                  <div
                    key={exec.id}
                    onClick={() => setLatestWorkflow(exec)}
                    className="cursor-pointer rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs transition hover:border-indigo-500/40"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-200">
                        {exec.structured_output?.title ||
                          exec.structured_output?.document_title ||
                          exec.workflow_name}
                      </span>
                      <span className="rounded bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-400">
                        {exec.status}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">
                      Category: {exec.structured_output?.category || "N/A"} •{" "}
                      {exec.latency_ms} ms • {formatDateShort(exec.created_at)}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Right: Structured Output & Step-Level Results */}
        <div className="space-y-6 lg:col-span-7">
          {latestWorkflow ? (
            <div className="space-y-6 rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-4">
                <div>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Workflow {latestWorkflow.status}
                  </span>
                  <h2 className="mt-2 text-lg font-bold text-white">
                    {so.title ||
                      so.document_title ||
                      latestWorkflow.workflow_name}
                  </h2>
                </div>
                <div className="text-right text-xs text-slate-400">
                  <p className="flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" />{" "}
                    {latestWorkflow.latency_ms} ms
                  </p>
                </div>
              </div>

              {/* Classification Badges */}
              <div className="flex flex-wrap gap-3">
                <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs">
                  <span className="text-slate-400">Category: </span>
                  <span className="font-semibold text-indigo-300">
                    {so.category || "General"}
                  </span>
                </div>
                {so.sentiment && (
                  <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs">
                    <span className="text-slate-400">Sentiment: </span>
                    <span className="font-semibold text-cyan-300 capitalize">
                      {so.sentiment}
                    </span>
                  </div>
                )}
                <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs">
                  <span className="text-slate-400">Confidence: </span>
                  <span className="font-semibold text-emerald-400">
                    {Math.round(
                      (so.confidence ?? so.confidence_score ?? 0.9) * 100
                    )}
                    %
                  </span>
                </div>
              </div>

              {/* Executive Summary */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-4">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Executive Summary
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-200">
                  {so.executive_summary || "No summary generated."}
                </p>
              </div>

              {/* Action Items & Entities */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                  <h4 className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                    <ListChecks className="h-4 w-4" /> Extracted Action Items
                  </h4>
                  <ul className="mt-2.5 list-disc space-y-1.5 pl-4 text-xs text-slate-300">
                    {(so.action_items || []).map((item, idx) => (
                      <li key={idx}>
                        {typeof item === "string" ? item : item.title}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                  <h4 className="flex items-center gap-1.5 text-xs font-semibold text-indigo-300">
                    <Tag className="h-4 w-4" /> Key Entities & Keywords
                  </h4>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {[
                      ...(so.key_entities || []),
                      ...(so.keywords || []),
                    ].map((kw, idx) => (
                      <span
                        key={idx}
                        className="rounded-md bg-slate-800 px-2 py-1 text-[11px] text-slate-300"
                      >
                        {kw}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              {/* Step-level execution logs */}
              {stepEntries.length > 0 && (
                <div className="space-y-2 pt-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Step-Level Execution Trace
                  </h3>
                  <div className="space-y-2">
                    {stepEntries.map(([stepName, val]) => (
                      <div
                        key={stepName}
                        className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 text-xs"
                      >
                        <div>
                          <span className="font-mono font-semibold text-cyan-300">
                            {stepName}
                          </span>
                          <p className="text-[11px] text-slate-400">
                            {typeof val === "object" && val !== null
                              ? JSON.stringify(val).slice(0, 120)
                              : String(val)}
                          </p>
                        </div>
                        <span className="rounded bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-400">
                          completed
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex h-full min-h-[360px] flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-8 text-center">
              <Sparkles className="h-8 w-8 text-slate-600" />
              <p className="mt-3 text-sm font-medium text-slate-300">
                Select a document or paste text to run the workflow
              </p>
              <p className="mt-1 max-w-md text-xs text-slate-500">
                The LangGraph pipeline will extract text, generate an executive
                summary, classify domain & sentiment, and validate structured
                JSON output.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
