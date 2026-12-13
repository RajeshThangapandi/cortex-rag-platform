"use client";

import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  Play,
  Wrench,
  CheckCircle2,
  ShieldAlert,
  Clock,
  Plus,
  Trash2,
  CheckSquare,
  ChevronRight,
} from "lucide-react";
import { apiFetch } from "@/lib/api-client";
import { useAuthStore } from "@/store/auth-store";
import { MarkdownRenderer } from "@/components/markdown-renderer";
import { formatDateShort } from "@/lib/utils";

interface AgentToolSpec {
  name: string;
  description: string;
  requires_approval?: boolean;
  mutates_state?: boolean;
}

interface AgentStepTrace {
  step_number: number;
  node: string;
  action?: string;
  tool_name?: string | null;
  tool_input?: Record<string, unknown> | null;
  tool_output?: string | null;
  status: string;
}

interface AgentExecutionRow {
  id: string;
  goal: string;
  status: string;
  final_output: string;
  steps: AgentStepTrace[];
  tools_used: string[];
  total_latency_ms: number;
  created_at: string;
}

interface TaskItem {
  id: string;
  title: string;
  description: string | null;
  priority: "low" | "medium" | "high";
  status: "todo" | "in_progress" | "completed";
  created_by_agent: boolean;
  created_at: string;
}

export default function AgentsPage() {
  const queryClient = useQueryClient();
  const activeWorkspaceId = useAuthStore((s) => s.activeWorkspaceId);

  const [goal, setGoal] = useState("");
  const [requireApproval, setRequireApproval] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskPriority, setNewTaskPriority] = useState<
    "low" | "medium" | "high"
  >("medium");
  const [latestRun, setLatestRun] = useState<{
    execution: AgentExecutionRow;
    pendingApproval: Record<string, unknown> | null;
  } | null>(null);

  const { data: toolsData } = useQuery({
    queryKey: ["agent-tools"],
    queryFn: () => apiFetch<{ tools: AgentToolSpec[] }>("/agents/tools"),
  });

  const { data: tasksData } = useQuery({
    queryKey: ["workspace-tasks", activeWorkspaceId],
    queryFn: () =>
      apiFetch<{ tasks: TaskItem[] }>(`/tasks?workspaceId=${activeWorkspaceId}`),
    enabled: Boolean(activeWorkspaceId),
  });

  const { data: historyData } = useQuery({
    queryKey: ["agent-executions", activeWorkspaceId],
    queryFn: () =>
      apiFetch<{ executions: AgentExecutionRow[] }>(
        `/agents/executions?workspaceId=${activeWorkspaceId}`
      ),
    enabled: Boolean(activeWorkspaceId),
  });

  const executeAgentMutation = useMutation({
    mutationFn: (approvedFlag: boolean) =>
      apiFetch<{
        execution: AgentExecutionRow;
        pendingApproval: Record<string, unknown> | null;
      }>("/agents/execute", {
        method: "POST",
        body: JSON.stringify({
          goal,
          maxIterations: 5,
          requireHumanApproval: requireApproval,
          approvedToolCalls: approvedFlag,
        }),
      }),
    onSuccess: (res) => {
      setLatestRun(res);
      queryClient.invalidateQueries({
        queryKey: ["workspace-tasks", activeWorkspaceId],
      });
      queryClient.invalidateQueries({
        queryKey: ["agent-executions", activeWorkspaceId],
      });
    },
  });

  const createTaskMutation = useMutation({
    mutationFn: () =>
      apiFetch("/tasks", {
        method: "POST",
        body: JSON.stringify({
          title: newTaskTitle,
          priority: newTaskPriority,
        }),
      }),
    onSuccess: () => {
      setNewTaskTitle("");
      queryClient.invalidateQueries({
        queryKey: ["workspace-tasks", activeWorkspaceId],
      });
    },
  });

  const toggleTaskMutation = useMutation({
    mutationFn: (task: TaskItem) =>
      apiFetch(`/tasks/${task.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          status: task.status === "completed" ? "todo" : "completed",
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["workspace-tasks", activeWorkspaceId],
      });
    },
  });

  const deleteTaskMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/tasks/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["workspace-tasks", activeWorkspaceId],
      });
    },
  });

  const tools = toolsData?.tools ?? [];
  const tasks = tasksData?.tasks ?? [];

  return (
    <div className="mx-auto max-w-7xl space-y-8 p-6 lg:p-8">
      {/* Header */}
      <div className="border-b border-slate-800 pb-6">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-amber-400">
          <Bot className="h-3.5 w-3.5" />
          <span>Stateful LangGraph Tool-Calling Agent</span>
        </div>
        <h1 className="mt-1 text-2xl font-bold text-white">
          AI Agent Platform & Task Orchestration
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Execute multi-step goals with LangGraph state routing, 7 real
          application tools, human-in-the-loop approval gates, and persistent
          step trace logs.
        </p>
      </div>

      {/* Available Tools Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {tools.map((tool) => (
          <div
            key={tool.name}
            className="rounded-xl border border-slate-800 bg-slate-900/50 p-3.5"
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-mono text-xs font-semibold text-indigo-300">
                <Wrench className="h-3 w-3" />
                {tool.name}
              </span>
              {(tool.requires_approval || tool.mutates_state) && (
                <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                  Writes DB
                </span>
              )}
            </div>
            <p className="mt-1.5 text-[11px] text-slate-400">
              {tool.description}
            </p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Left: Agent Execution Console & Step Trace */}
        <div className="space-y-6 lg:col-span-7">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <h2 className="text-sm font-semibold text-white">
              Dispatch LangGraph Agent Goal
            </h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {[
                "Create a high-priority task to review Q4 security audit and list current tasks",
                "Search the knowledge base for architecture notes and generate an executive report",
                "Get the current UTC datetime and list all workspace tasks",
              ].map((preset) => (
                <button
                  key={preset}
                  onClick={() => setGoal(preset)}
                  className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-[11px] text-slate-300 transition hover:border-indigo-500/40 hover:text-white"
                >
                  {preset}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (goal.trim()) executeAgentMutation.mutate(false);
              }}
              className="mt-4 space-y-4"
            >
              <textarea
                rows={3}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="Describe the goal for the LangGraph agent..."
                className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3.5 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />

              <div className="flex flex-wrap items-center justify-between gap-4">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={requireApproval}
                    onChange={(e) => setRequireApproval(e.target.checked)}
                    className="rounded border-slate-700 accent-indigo-500"
                  />
                  <span>
                    Require Human-in-the-Loop approval before mutating tools (
                    <code>create_task</code>)
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={executeAgentMutation.isPending || !goal.trim()}
                  className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-xs font-semibold text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-500 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  {executeAgentMutation.isPending
                    ? "Executing LangGraph..."
                    : "Run Agent"}
                </button>
              </div>
            </form>
          </div>

          {/* Latest Run Trace */}
          {latestRun && (
            <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  {latestRun.execution.status === "awaiting_approval" ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-300 border border-amber-500/30">
                      <ShieldAlert className="h-3.5 w-3.5" />
                      Paused: Awaiting Human Approval
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-400 border border-emerald-500/30">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Status: {latestRun.execution.status}
                    </span>
                  )}
                </div>
                <span className="flex items-center gap-1 text-xs text-slate-400">
                  <Clock className="h-3.5 w-3.5" />{" "}
                  {latestRun.execution.total_latency_ms} ms
                </span>
              </div>

              {latestRun.execution.status === "awaiting_approval" && (
                <div className="flex items-center justify-between rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
                  <p className="text-xs text-amber-200">
                    This agent run wants to execute a state-modifying tool.
                    Approve execution to proceed.
                  </p>
                  <button
                    onClick={() => executeAgentMutation.mutate(true)}
                    disabled={executeAgentMutation.isPending}
                    className="rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    Approve & Resume
                  </button>
                </div>
              )}

              <div className="rounded-xl bg-slate-950/90 p-4">
                <MarkdownRenderer
                  content={latestRun.execution.final_output || ""}
                />
              </div>

              {/* LangGraph Node Steps */}
              <div className="space-y-2 pt-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  LangGraph Execution Trace (
                  {(latestRun.execution.steps ?? []).length} steps)
                </h3>
                <div className="space-y-2">
                  {(latestRun.execution.steps ?? []).map((step) => (
                    <div
                      key={step.step_number}
                      className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-1.5 font-mono font-semibold text-indigo-300">
                          Step #{step.step_number}{" "}
                          <ChevronRight className="h-3 w-3" /> Node: {step.node}
                          {step.tool_name ? ` (${step.tool_name})` : ""}
                        </span>
                        <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-emerald-400">
                          {step.status}
                        </span>
                      </div>
                      {step.tool_output && (
                        <pre className="mt-2 overflow-x-auto rounded bg-slate-900 p-2 font-mono text-[11px] text-slate-300">
                          {step.tool_output}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Right: Workspace Tasks Board (Shared between Users & Agents) */}
        <div className="space-y-6 lg:col-span-5">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                <CheckSquare className="h-4 w-4 text-emerald-400" />
                Workspace Tasks ({tasks.length})
              </h2>
              <span className="text-[11px] text-slate-400">
                Synced with <code>create_task</code> & <code>list_tasks</code>
              </span>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (newTaskTitle.trim()) createTaskMutation.mutate();
              }}
              className="mt-4 flex gap-2"
            >
              <input
                type="text"
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="Add manual task..."
                className="flex-1 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              <select
                value={newTaskPriority}
                onChange={(e) =>
                  setNewTaskPriority(
                    e.target.value as "low" | "medium" | "high"
                  )
                }
                className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-2 text-xs text-slate-300"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
              <button
                type="submit"
                disabled={createTaskMutation.isPending || !newTaskTitle.trim()}
                className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
              </button>
            </form>

            <div className="mt-4 space-y-2.5">
              {tasks.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-500">
                  No tasks yet. Ask the agent to create tasks or add one above!
                </p>
              ) : (
                tasks.map((task) => (
                  <div
                    key={task.id}
                    className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 p-3"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <input
                        type="checkbox"
                        checked={task.status === "completed"}
                        onChange={() => toggleTaskMutation.mutate(task)}
                        className="h-4 w-4 rounded accent-emerald-500"
                      />
                      <div className="min-w-0">
                        <p
                          className={`truncate text-xs font-medium ${
                            task.status === "completed"
                              ? "line-through text-slate-500"
                              : "text-slate-200"
                          }`}
                        >
                          {task.title}
                        </p>
                        <div className="mt-1 flex items-center gap-2 text-[10px] text-slate-500">
                          <span className="uppercase">{task.priority}</span>
                          {task.created_by_agent && (
                            <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-indigo-300">
                              Created by AI Agent
                            </span>
                          )}
                          <span>{formatDateShort(task.created_at)}</span>
                        </div>
                      </div>
                    </div>

                    <button
                      onClick={() => deleteTaskMutation.mutate(task.id)}
                      className="text-slate-500 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Recent Agent Executions */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <h3 className="text-sm font-semibold text-white">
              Persisted Agent Execution History
            </h3>
            <div className="mt-3 space-y-2.5">
              {(historyData?.executions ?? []).slice(0, 5).map((item) => (
                <div
                  key={item.id}
                  onClick={() =>
                    setLatestRun({ execution: item, pendingApproval: null })
                  }
                  className="cursor-pointer rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs hover:border-indigo-500/40"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-200 truncate">
                      {item.goal}
                    </span>
                    <span className="shrink-0 text-[10px] text-emerald-400">
                      {item.status}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {item.total_latency_ms} ms •{" "}
                    {formatDateShort(item.created_at)}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
