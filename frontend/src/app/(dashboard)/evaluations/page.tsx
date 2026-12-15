"use client";

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ShieldCheck,
  Play,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Activity,
  Clock,
  Cpu,
} from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import { useAuthStore } from "@/store/auth-store";
import { formatDateShort, formatPercent } from "@/lib/utils";

interface EvalCaseResult {
  case_id?: string;
  question_id?: string;
  category: string;
  question: string;
  expected_facts: string[];
  actual_answer?: string;
  generated_answer?: string;
  retrieval_score?: number;
  retrieval_relevance_score?: number;
  correctness_score?: number;
  fact_coverage_score?: number;
  structured_output_score?: number;
  overall_score: number;
  passed: boolean;
}

interface EvalRunRow {
  id: string;
  suite_name: string;
  total_cases: number;
  passed_cases: number;
  average_score: number;
  metrics_summary: {
    retrieval_relevance?: number;
    response_correctness?: number;
    structured_validation?: number;
  };
  results: EvalCaseResult[];
  latency_ms: number;
  created_at: string;
}

interface TelemetrySummary {
  langfuse_enabled: boolean;
  total_traces: number;
  total_tokens: number;
  avg_latency_ms: number;
  error_count: number;
  by_module: Record<string, number>;
  recent_traces: Array<{
    trace_id: string;
    name: string;
    module: string;
    model: string;
    total_tokens: number;
    latency_ms: number;
    status: string;
    timestamp: string;
  }>;
}

export default function EvaluationsPage() {
  const queryClient = useQueryClient();
  const activeWorkspaceId = useAuthStore((s) => s.activeWorkspaceId);

  const [useLlmJudge, setUseLlmJudge] = useState(false);
  const [latestRun, setLatestRun] = useState<{
    run: EvalRunRow;
    disclaimer?: string;
  } | null>(null);

  const { data: runsData } = useQuery({
    queryKey: ["evaluation-runs", activeWorkspaceId],
    queryFn: () =>
      apiFetch<{ runs: EvalRunRow[] }>(
        `/evaluations/runs?workspaceId=${activeWorkspaceId}`
      ),
    enabled: Boolean(activeWorkspaceId),
  });

  const { data: telemetryData } = useQuery({
    queryKey: ["evaluation-telemetry", activeWorkspaceId],
    queryFn: () =>
      apiFetch<TelemetrySummary & { telemetry?: TelemetrySummary }>(
        `/evaluations/telemetry?workspaceId=${activeWorkspaceId}`
      ),
    enabled: Boolean(activeWorkspaceId),
  });

  const runEvalMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ run: EvalRunRow; disclaimer: string }>("/evaluations/run", {
        method: "POST",
        body: JSON.stringify({
          suiteName: "Nexus AI Core RAG & Agent Benchmark (12 Cases)",
          useLlmJudge,
        }),
      }),
    onSuccess: (res) => {
      setLatestRun(res);
      queryClient.invalidateQueries({
        queryKey: ["evaluation-runs", activeWorkspaceId],
      });
      queryClient.invalidateQueries({
        queryKey: ["evaluation-telemetry", activeWorkspaceId],
      });
    },
  });

  const activeRun = latestRun?.run ?? runsData?.runs?.[0] ?? null;
  const activeResults = activeRun?.results ?? [];
  const telemetry = telemetryData?.telemetry ?? telemetryData;

  return (
    <div className="mx-auto max-w-7xl space-y-8 p-6 lg:p-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-800 pb-6 sm:flex-row sm:items-center">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-emerald-400">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>AI Quality Benchmark & Langfuse Observability</span>
          </div>
          <h1 className="mt-1 text-2xl font-bold text-white">
            AI Evaluation & Trace Telemetry
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            12-case benchmark dataset evaluating retrieval relevance, factual
            grounding, refusal accuracy, and Pydantic structured output
            compliance.
          </p>
        </div>

        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={useLlmJudge}
              onChange={(e) => setUseLlmJudge(e.target.checked)}
              className="rounded accent-indigo-500"
            />
            <span>Enable LLM-as-a-Judge</span>
          </label>

          <button
            onClick={() => runEvalMutation.mutate()}
            disabled={runEvalMutation.isPending}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-xs font-semibold text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-500 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {runEvalMutation.isPending
              ? "Running 12-Case Benchmark..."
              : "Run Evaluation Suite"}
          </button>
        </div>
      </div>

      {/* Explicit Engineering Disclaimer */}
      <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
        <div>
          <span className="font-semibold">Engineering Scope Note: </span>
          {latestRun?.disclaimer ||
            "This 12-question evaluation suite serves as a regression and sanity benchmark for retrieval relevance, grounding, refusal guardrails, and schema validation. A small curated benchmark does not establish exhaustive production-grade model quality across arbitrary domain distributions."}
        </div>
      </div>

      {/* Evaluation Scorecard */}
      {activeRun && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <span className="text-xs text-slate-400">Pass Rate</span>
            <p className="mt-1 text-2xl font-bold text-emerald-400">
              {activeRun.passed_cases} / {activeRun.total_cases} Passed
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <span className="text-xs text-slate-400">Average Score</span>
            <p className="mt-1 text-2xl font-bold text-white">
              {formatPercent(activeRun.average_score)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <span className="text-xs text-slate-400">Retrieval Relevance</span>
            <p className="mt-1 text-2xl font-bold text-indigo-400">
              {formatPercent(
                activeRun.metrics_summary?.retrieval_relevance ??
                  activeRun.average_score
              )}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <span className="text-xs text-slate-400">
              Structured Schema Validation
            </span>
            <p className="mt-1 text-2xl font-bold text-cyan-400">
              {formatPercent(
                activeRun.metrics_summary?.structured_validation ?? 1
              )}
            </p>
          </div>
        </div>
      )}

      {/* Detailed Benchmark Cases Table */}
      {activeResults.length > 0 && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
          <h2 className="mb-4 text-sm font-semibold text-white">
            Evaluation Dataset Results ({activeResults.length} Cases)
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-slate-400">
                <tr>
                  <th className="pb-3 pr-4">ID</th>
                  <th className="pb-3 pr-4">Category</th>
                  <th className="pb-3 pr-4">Question & Generated Output</th>
                  <th className="pb-3 pr-4">Retrieval</th>
                  <th className="pb-3 pr-4">Fact Match</th>
                  <th className="pb-3 pr-4">Overall</th>
                  <th className="pb-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {activeResults.map((row, idx) => (
                  <tr
                    key={row.case_id || row.question_id || idx}
                    className="align-top"
                  >
                    <td className="py-3 pr-4 font-mono font-semibold text-indigo-300">
                      {row.case_id || row.question_id}
                    </td>
                    <td className="py-3 pr-4">
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] uppercase text-slate-300">
                        {row.category}
                      </span>
                    </td>
                    <td className="max-w-md py-3 pr-4">
                      <p className="font-medium text-slate-200">
                        {row.question}
                      </p>
                      <p className="mt-1 line-clamp-2 text-[11px] text-slate-400">
                        {row.actual_answer || row.generated_answer}
                      </p>
                    </td>
                    <td className="py-3 pr-4 text-slate-300">
                      {formatPercent(
                        row.retrieval_score ??
                          row.retrieval_relevance_score ??
                          0
                      )}
                    </td>
                    <td className="py-3 pr-4 text-slate-300">
                      {formatPercent(
                        row.correctness_score ?? row.fact_coverage_score ?? 0
                      )}
                    </td>
                    <td className="py-3 pr-4 font-semibold text-white">
                      {formatPercent(row.overall_score)}
                    </td>
                    <td className="py-3">
                      {row.passed ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-400">
                          <CheckCircle2 className="h-3 w-3" /> PASS
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-medium text-rose-400">
                          <XCircle className="h-3 w-3" /> FAIL
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Langfuse Trace Stream */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-2.5">
            <Activity className="h-4 w-4 text-violet-400" />
            <h2 className="text-sm font-semibold text-white">
              Langfuse Observability & Scrubbed LLM Traces
            </h2>
          </div>
          <div className="flex items-center gap-4 text-xs text-slate-400">
            <span className="flex items-center gap-1">
              <Cpu className="h-3.5 w-3.5" /> {telemetry?.total_tokens ?? 0}{" "}
              total tokens
            </span>
            <span className="flex items-center gap-1">
              <Clock className="h-3.5 w-3.5" /> {telemetry?.avg_latency_ms ?? 0}{" "}
              ms avg latency
            </span>
          </div>
        </div>

        <div className="mt-4 space-y-2.5">
          {(telemetry?.recent_traces ?? []).length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">
              No traces recorded in this workspace yet. Interact with Chat, RAG,
              Agents, or Evaluations to emit traces.
            </p>
          ) : (
            (telemetry?.recent_traces ?? []).map((tr) => (
              <div
                key={tr.trace_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3 text-xs"
              >
                <div className="flex items-center gap-3">
                  <span className="rounded bg-violet-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-violet-300">
                    {tr.module}
                  </span>
                  <span className="font-medium text-slate-200">{tr.name}</span>
                  <span className="text-slate-500">({tr.model})</span>
                </div>
                <div className="flex items-center gap-4 text-[11px] text-slate-400">
                  <span>{tr.total_tokens} tokens</span>
                  <span>{tr.latency_ms} ms</span>
                  <span className="text-emerald-400">{tr.status}</span>
                  <span>{formatDateShort(tr.timestamp)}</span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
