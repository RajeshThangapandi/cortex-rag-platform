"use client";

import React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  MessageSquare,
  FileText,
  Bot,
  GitBranch,
  Activity,
  Sparkles,
  ArrowUpRight,
  Clock,
} from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import { useAuthStore } from "@/store/auth-store";
import { formatDateShort } from "@/lib/utils";

interface OverviewResponse {
  counts: {
    conversations: number;
    documents: number;
    chunks: number;
    agentExecutions: number;
    workflowExecutions: number;
    tasks: number;
  };
  recent?: {
    conversations: Array<{
      id: string;
      title: string;
      model: string;
      updated_at: string;
    }>;
    documents: Array<{
      id: string;
      title?: string;
      original_filename?: string;
      file_type: string;
      status: string;
      chunk_count: number;
      created_at: string;
    }>;
    agentExecutions: Array<{
      id: string;
      goal: string;
      status: string;
      total_latency_ms?: number;
      latency_ms?: number;
      created_at: string;
    }>;
  };
  telemetry: {
    langfuse_enabled?: boolean;
    total_traces?: number;
    total_tokens?: number;
    avg_latency_ms?: number;
    error_count?: number;
    by_module?: Record<string, number>;
  };
}

export default function OverviewPage() {
  const activeWorkspaceId = useAuthStore((s) => s.activeWorkspaceId);
  const user = useAuthStore((s) => s.user);

  const { data, isLoading, error } = useQuery({
    queryKey: ["workspace-overview", activeWorkspaceId],
    queryFn: () =>
      apiFetch<OverviewResponse>(`/workspaces/${activeWorkspaceId}/overview`),
    enabled: Boolean(activeWorkspaceId),
  });

  const recentConversations = data?.recent?.conversations ?? [];
  const recentDocuments = data?.recent?.documents ?? [];
  const recentAgents = data?.recent?.agentExecutions ?? [];

  const statCards = [
    {
      label: "Conversations",
      value: data?.counts.conversations ?? 0,
      sub: "Streaming OpenAI sessions",
      icon: MessageSquare,
      href: "/chat",
      color: "text-indigo-400 bg-indigo-500/10 border-indigo-500/20",
    },
    {
      label: "Indexed Documents",
      value: data?.counts.documents ?? 0,
      sub: `${data?.counts.chunks ?? 0} pgvector chunks`,
      icon: FileText,
      href: "/knowledge",
      color: "text-emerald-400 bg-emerald-500/10 border-emerald-500/20",
    },
    {
      label: "Agent Executions",
      value: data?.counts.agentExecutions ?? 0,
      sub: "Stateful LangGraph runs",
      icon: Bot,
      href: "/agents",
      color: "text-amber-400 bg-amber-500/10 border-amber-500/20",
    },
    {
      label: "Workflows Executed",
      value: data?.counts.workflowExecutions ?? 0,
      sub: `${data?.counts.tasks ?? 0} workspace tasks`,
      icon: GitBranch,
      href: "/workflows",
      color: "text-cyan-400 bg-cyan-500/10 border-cyan-500/20",
    },
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-8 p-6 lg:p-8">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-800/80 pb-6 sm:flex-row sm:items-center">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-indigo-400">
            <Sparkles className="h-3.5 w-3.5" />
            <span>Workspace Command Center</span>
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-white">
            Welcome back, {user?.fullName || "Engineer"}
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Unified AI chat, pgvector RAG knowledge retrieval, LangGraph agents,
            automated document workflows, and Langfuse observability.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Link
            href="/chat"
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-500"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            New AI Chat
          </Link>
          <Link
            href="/knowledge"
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
          >
            <FileText className="h-3.5 w-3.5" />
            Upload Document
          </Link>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-300">
          Failed to load workspace overview:{" "}
          {error instanceof Error ? error.message : "Unknown error"}
        </div>
      )}

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {statCards.map((card) => {
          const Icon = card.icon;
          return (
            <Link
              key={card.label}
              href={card.href}
              className="group rounded-xl border border-slate-800 bg-slate-900/60 p-5 transition hover:border-slate-700 hover:bg-slate-900"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-400">
                  {card.label}
                </span>
                <div
                  className={`flex h-8 w-8 items-center justify-center rounded-lg border ${card.color}`}
                >
                  <Icon className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-3 flex items-baseline justify-between">
                <span className="text-3xl font-bold text-white">
                  {isLoading ? "—" : card.value}
                </span>
                <ArrowUpRight className="h-4 w-4 text-slate-500 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-indigo-400" />
              </div>
              <p className="mt-1.5 text-xs text-slate-500">{card.sub}</p>
            </Link>
          );
        })}
      </div>

      {/* AI Observability & Telemetry Bar */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-500/10 text-violet-400 border border-violet-500/20">
              <Activity className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">
                AI Usage & Langfuse Observability
              </h2>
              <p className="text-xs text-slate-400">
                Real-time trace metrics across Chat, RAG, LangGraph Agents, and
                Workflows (PII & API keys scrubbed)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-xs">
            <div>
              <span className="text-slate-400">Traces Recorded: </span>
              <span className="font-semibold text-white">
                {data?.telemetry?.total_traces ?? 0}
              </span>
            </div>
            <div>
              <span className="text-slate-400">Tokens Processed: </span>
              <span className="font-semibold text-indigo-300">
                {data?.telemetry?.total_tokens ?? 0}
              </span>
            </div>
            <div>
              <span className="text-slate-400">Avg Latency: </span>
              <span className="font-semibold text-emerald-300">
                {data?.telemetry?.avg_latency_ms ?? 0} ms
              </span>
            </div>
            <div>
              <span className="text-slate-400">Langfuse Sink: </span>
              <span className="inline-flex items-center rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-300">
                {data?.telemetry?.langfuse_enabled
                  ? "Connected"
                  : "Local Buffer Active"}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Recent Activity Columns */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Recent Conversations */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">
              Recent Conversations
            </h3>
            <Link
              href="/chat"
              className="text-xs text-indigo-400 hover:text-indigo-300"
            >
              View all →
            </Link>
          </div>

          {isLoading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-12 animate-pulse rounded-lg bg-slate-800/60"
                />
              ))}
            </div>
          ) : recentConversations.length ? (
            <div className="space-y-2.5">
              {recentConversations.map((conv) => (
                <Link
                  key={conv.id}
                  href="/chat"
                  className="flex items-center justify-between rounded-lg border border-slate-800/80 bg-slate-950/60 p-3 transition hover:border-slate-700"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-slate-200">
                      {conv.title}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {conv.model}
                    </p>
                  </div>
                  <span className="shrink-0 text-[11px] text-slate-500">
                    {formatDateShort(conv.updated_at)}
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <p className="py-6 text-center text-xs text-slate-500">
              No conversations yet. Start chatting with AI!
            </p>
          )}
        </div>

        {/* Recent Documents */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">
              Knowledge Base Documents
            </h3>
            <Link
              href="/knowledge"
              className="text-xs text-indigo-400 hover:text-indigo-300"
            >
              Manage →
            </Link>
          </div>

          {isLoading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-12 animate-pulse rounded-lg bg-slate-800/60"
                />
              ))}
            </div>
          ) : recentDocuments.length ? (
            <div className="space-y-2.5">
              {recentDocuments.map((doc) => (
                <Link
                  key={doc.id}
                  href="/knowledge"
                  className="flex items-center justify-between rounded-lg border border-slate-800/80 bg-slate-950/60 p-3 transition hover:border-slate-700"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-slate-200">
                      {doc.original_filename || doc.title}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {doc.file_type.toUpperCase()} • {doc.chunk_count} chunks
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-400">
                    {doc.status}
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <p className="py-6 text-center text-xs text-slate-500">
              No documents indexed yet. Upload PDF, DOCX, TXT, or MD files.
            </p>
          )}
        </div>

        {/* Recent Agent Runs */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-5">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">
              Recent LangGraph Agent Runs
            </h3>
            <Link
              href="/agents"
              className="text-xs text-indigo-400 hover:text-indigo-300"
            >
              Launch Agent →
            </Link>
          </div>

          {isLoading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-12 animate-pulse rounded-lg bg-slate-800/60"
                />
              ))}
            </div>
          ) : recentAgents.length ? (
            <div className="space-y-2.5">
              {recentAgents.map((ag) => (
                <Link
                  key={ag.id}
                  href="/agents"
                  className="flex items-center justify-between rounded-lg border border-slate-800/80 bg-slate-950/60 p-3 transition hover:border-slate-700"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-slate-200">
                      {ag.goal}
                    </p>
                    <p className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-500">
                      <Clock className="h-3 w-3" />
                      {ag.total_latency_ms ?? ag.latency_ms ?? 0} ms
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-300">
                    {ag.status}
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <p className="py-6 text-center text-xs text-slate-500">
              No agent executions yet. Run a multi-tool agent task!
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
