"use client";

import React, { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { BarChart3, Upload, Table, Sparkles, Send } from "lucide-react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  LineChart,
  Line,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import { apiFetch } from "@/lib/api-client";
import { useAuthStore } from "@/store/auth-store";
import { MarkdownRenderer } from "@/components/markdown-renderer";
import { formatBytes } from "@/lib/utils";

interface CsvColumnStats {
  name: string;
  dtype: string;
  null_count?: number;
  missing_count?: number;
  null_percentage?: number;
  missing_pct?: number;
  unique_count: number;
  sample_values: unknown[];
  min?: number | null;
  max?: number | null;
  mean?: number | null;
  median?: number | null;
}

interface CsvChartSpec {
  chart_id?: string;
  title: string;
  chart_type: "bar" | "line" | "pie";
  x_key: string;
  y_key: string;
  data: Array<Record<string, unknown>>;
}

interface CsvProfileResponse {
  document_id: string;
  filename: string;
  row_count: number;
  column_count: number;
  total_missing_values?: number;
  missing_cells?: number;
  columns: CsvColumnStats[];
  sample_rows: Array<Record<string, unknown>>;
  charts: CsvChartSpec[];
  summary_insights?: string[];
}

const CHART_COLORS = [
  "#6366f1",
  "#10b981",
  "#06b6d4",
  "#f59e0b",
  "#ec4899",
  "#8b5cf6",
];

export default function CsvAnalystPage() {
  const queryClient = useQueryClient();
  const activeWorkspaceId = useAuthStore((s) => s.activeWorkspaceId);

  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [qaResult, setQaResult] = useState<{
    answer: string;
    supportingStatistics?: Record<string, unknown>;
    chart?: CsvChartSpec | null;
  } | null>(null);

  const { data: datasetsData } = useQuery({
    queryKey: ["csv-datasets", activeWorkspaceId],
    queryFn: () =>
      apiFetch<{
        datasets: Array<{
          id: string;
          title?: string;
          original_filename: string;
          file_size?: number;
          file_size_bytes?: number;
        }>;
      }>(`/csv/datasets?workspaceId=${activeWorkspaceId}`),
    enabled: Boolean(activeWorkspaceId),
  });

  const datasets = datasetsData?.datasets ?? [];

  useEffect(() => {
    if (!selectedDocId && datasets.length > 0) {
      setSelectedDocId(datasets[0].id);
    }
  }, [datasets, selectedDocId]);

  const { data: profileData, isLoading: loadingProfile } = useQuery({
    queryKey: ["csv-profile", selectedDocId],
    queryFn: () =>
      apiFetch<{ profile: CsvProfileResponse }>(
        `/csv/${selectedDocId}/profile`
      ),
    enabled: Boolean(selectedDocId),
  });

  const uploadCsvMutation = useMutation({
    mutationFn: async (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("workspaceId", activeWorkspaceId || "");
      formData.append("title", file.name);
      return apiFetch<{
        dataset?: { id: string };
        document?: { id: string };
        profile: CsvProfileResponse;
      }>("/csv/upload", {
        method: "POST",
        body: formData,
      });
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({
        queryKey: ["csv-datasets", activeWorkspaceId],
      });
      const newId = res.dataset?.id || res.document?.id;
      if (newId) setSelectedDocId(newId);
    },
  });

  const askCsvMutation = useMutation({
    mutationFn: () =>
      apiFetch<{
        answer: string;
        supportingStatistics?: Record<string, unknown>;
        chart?: CsvChartSpec | null;
      }>(`/csv/${selectedDocId}/query`, {
        method: "POST",
        body: JSON.stringify({ question }),
      }),
    onSuccess: (res) => {
      setQaResult(res);
    },
  });

  const profile = profileData?.profile;

  return (
    <div className="mx-auto max-w-7xl space-y-8 p-6 lg:p-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-800 pb-6 sm:flex-row sm:items-center">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-indigo-400">
            <BarChart3 className="h-3.5 w-3.5" />
            <span>Safe Pandas Analytics & Recharts Visualizations</span>
          </div>
          <h1 className="mt-1 text-2xl font-bold text-white">CSV AI Analyst</h1>
          <p className="mt-1 text-sm text-slate-400">
            Upload CSV datasets for deterministic Pandas statistical profiling,
            missing-value audits, interactive Recharts charts, and natural
            language data Q&A.
          </p>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-500">
          <Upload className="h-4 w-4" />
          <span>
            {uploadCsvMutation.isPending
              ? "Profiling Dataset..."
              : "Upload CSV Dataset"}
          </span>
          <input
            type="file"
            accept=".csv"
            className="hidden"
            disabled={uploadCsvMutation.isPending}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) uploadCsvMutation.mutate(file);
              e.target.value = "";
            }}
          />
        </label>
      </div>

      {/* Dataset Selector Bar */}
      {datasets.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {datasets.map((ds) => (
            <button
              key={ds.id}
              onClick={() => {
                setSelectedDocId(ds.id);
                setQaResult(null);
              }}
              className={`rounded-xl border px-3.5 py-2 text-xs font-medium transition ${
                selectedDocId === ds.id
                  ? "border-indigo-500 bg-indigo-600/15 text-indigo-300"
                  : "border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200"
              }`}
            >
              {ds.original_filename || ds.title} (
              {formatBytes(ds.file_size ?? ds.file_size_bytes ?? 0)})
            </button>
          ))}
        </div>
      )}

      {!selectedDocId && !loadingProfile ? (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-12 text-center">
          <Table className="mx-auto h-10 w-10 text-slate-600" />
          <h2 className="mt-3 text-base font-semibold text-slate-200">
            No CSV Dataset Uploaded Yet
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Upload any CSV file above to inspect column distributions, summary
            statistics, Recharts graphs, and ask natural-language questions.
          </p>
        </div>
      ) : profile ? (
        <div className="space-y-8">
          {/* Summary KPI Row */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
              <span className="text-xs text-slate-400">Total Rows</span>
              <p className="mt-1 text-2xl font-bold text-white">
                {profile.row_count.toLocaleString()}
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
              <span className="text-xs text-slate-400">Total Columns</span>
              <p className="mt-1 text-2xl font-bold text-indigo-400">
                {profile.column_count}
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
              <span className="text-xs text-slate-400">Missing Values</span>
              <p className="mt-1 text-2xl font-bold text-amber-400">
                {profile.missing_cells ?? profile.total_missing_values ?? 0}
              </p>
            </div>
          </div>

          {/* Interactive Recharts Visualizations */}
          {profile.charts && profile.charts.length > 0 && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
              {profile.charts.map((chart, idx) => (
                <div
                  key={chart.chart_id || idx}
                  className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5"
                >
                  <h3 className="mb-4 text-xs font-semibold text-slate-200">
                    {chart.title}
                  </h3>
                  <div className="h-60 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      {chart.chart_type === "bar" ? (
                        <BarChart data={chart.data}>
                          <CartesianGrid
                            strokeDasharray="3 3"
                            stroke="#1e293b"
                          />
                          <XAxis
                            dataKey={chart.x_key}
                            tick={{ fill: "#94a3b8", fontSize: 11 }}
                          />
                          <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: "#0f172a",
                              borderColor: "#334155",
                              fontSize: 12,
                            }}
                          />
                          <Bar
                            dataKey={chart.y_key}
                            fill="#6366f1"
                            radius={[4, 4, 0, 0]}
                          />
                        </BarChart>
                      ) : chart.chart_type === "line" ? (
                        <LineChart data={chart.data}>
                          <CartesianGrid
                            strokeDasharray="3 3"
                            stroke="#1e293b"
                          />
                          <XAxis
                            dataKey={chart.x_key}
                            tick={{ fill: "#94a3b8", fontSize: 11 }}
                          />
                          <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} />
                          <Tooltip
                            contentStyle={{
                              backgroundColor: "#0f172a",
                              borderColor: "#334155",
                              fontSize: 12,
                            }}
                          />
                          <Line
                            type="monotone"
                            dataKey={chart.y_key}
                            stroke="#10b981"
                            strokeWidth={2}
                          />
                        </LineChart>
                      ) : (
                        <PieChart>
                          <Pie
                            data={chart.data}
                            dataKey={chart.y_key}
                            nameKey={chart.x_key}
                            cx="50%"
                            cy="50%"
                            outerRadius={75}
                            label
                          >
                            {chart.data.map((_, index) => (
                              <Cell
                                key={`cell-${index}`}
                                fill={
                                  CHART_COLORS[index % CHART_COLORS.length]
                                }
                              />
                            ))}
                          </Pie>
                          <Tooltip
                            contentStyle={{
                              backgroundColor: "#0f172a",
                              borderColor: "#334155",
                              fontSize: 12,
                            }}
                          />
                        </PieChart>
                      )}
                    </ResponsiveContainer>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Natural Language Dataset Q&A */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
              <Sparkles className="h-4 w-4 text-indigo-400" />
              Ask Natural-Language Questions About This Dataset
            </h3>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (question.trim()) askCsvMutation.mutate();
              }}
              className="mt-3 flex gap-3"
            >
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="e.g., Which region has the highest total revenue, and what is the average growth?"
                className="flex-1 rounded-xl border border-slate-800 bg-slate-950 px-4 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={askCsvMutation.isPending || !question.trim()}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {askCsvMutation.isPending ? "Analyzing..." : "Ask Analyst"}
              </button>
            </form>

            {qaResult && (
              <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/80 p-4">
                <MarkdownRenderer content={qaResult.answer} />
              </div>
            )}
          </div>

          {/* Column Schema & Statistics Table */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <h3 className="mb-4 text-sm font-semibold text-white">
              Column Schema, Missing Values & Summary Statistics
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-slate-400">
                  <tr>
                    <th className="pb-2.5 pr-4">Column</th>
                    <th className="pb-2.5 pr-4">Data Type</th>
                    <th className="pb-2.5 pr-4">Missing</th>
                    <th className="pb-2.5 pr-4">Unique</th>
                    <th className="pb-2.5 pr-4">Min</th>
                    <th className="pb-2.5 pr-4">Mean</th>
                    <th className="pb-2.5 pr-4">Median</th>
                    <th className="pb-2.5">Max</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-slate-200">
                  {profile.columns.map((col) => (
                    <tr key={col.name}>
                      <td className="py-2.5 pr-4 font-mono font-semibold text-indigo-300">
                        {col.name}
                      </td>
                      <td className="py-2.5 pr-4 text-slate-400">{col.dtype}</td>
                      <td className="py-2.5 pr-4">
                        {col.missing_count ?? col.null_count ?? 0} (
                        {col.missing_pct ?? col.null_percentage ?? 0}%)
                      </td>
                      <td className="py-2.5 pr-4">{col.unique_count}</td>
                      <td className="py-2.5 pr-4">{col.min ?? "—"}</td>
                      <td className="py-2.5 pr-4">{col.mean ?? "—"}</td>
                      <td className="py-2.5 pr-4">{col.median ?? "—"}</td>
                      <td className="py-2.5">{col.max ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
