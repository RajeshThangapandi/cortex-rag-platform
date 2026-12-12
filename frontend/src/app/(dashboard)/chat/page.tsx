"use client";

import React, { useState, useEffect, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  MessageSquare,
  Plus,
  Send,
  Trash2,
  Sparkles,
  Bot,
  User,
  Clock,
  Cpu,
  AlertCircle,
} from "lucide-react";
import { apiFetch, streamConversationMessage } from "@/lib/api-client";
import { useAuthStore } from "@/store/auth-store";
import { MarkdownRenderer } from "@/components/markdown-renderer";
import { formatDateShort } from "@/lib/utils";

interface ConversationItem {
  id: string;
  title: string;
  model: string;
  system_prompt: string | null;
  updated_at: string;
}

interface MessageItem {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  token_count?: number;
  latency_ms?: number;
  created_at: string;
}

export default function ChatPage() {
  const queryClient = useQueryClient();
  const activeWorkspaceId = useAuthStore((s) => s.activeWorkspaceId);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [temperature, setTemperature] = useState(0.3);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState("");
  const [streamError, setStreamError] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);

  const { data: conversationsData, isLoading: loadingConversations } = useQuery({
    queryKey: ["conversations", activeWorkspaceId],
    queryFn: () =>
      apiFetch<{ conversations: ConversationItem[] }>(
        `/conversations?workspaceId=${activeWorkspaceId}`
      ),
    enabled: Boolean(activeWorkspaceId),
  });

  const conversations = conversationsData?.conversations ?? [];

  useEffect(() => {
    if (!selectedId && conversations.length > 0) {
      setSelectedId(conversations[0].id);
    }
  }, [conversations, selectedId]);

  const { data: activeConversationData, isLoading: loadingMessages } = useQuery({
    queryKey: ["conversation-messages", selectedId],
    queryFn: () =>
      apiFetch<{ conversation: ConversationItem; messages: MessageItem[] }>(
        `/conversations/${selectedId}`
      ),
    enabled: Boolean(selectedId),
  });

  const messages = activeConversationData?.messages ?? [];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, streamingContent]);

  const createConversationMutation = useMutation({
    mutationFn: (title?: string) =>
      apiFetch<{ conversation: ConversationItem }>("/conversations", {
        method: "POST",
        body: JSON.stringify({
          workspaceId: activeWorkspaceId,
          title: title || "New AI Conversation",
        }),
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({
        queryKey: ["conversations", activeWorkspaceId],
      });
      setSelectedId(res.conversation.id);
    },
  });

  const deleteConversationMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/conversations/${id}`, { method: "DELETE" }),
    onSuccess: (_, deletedId) => {
      queryClient.invalidateQueries({
        queryKey: ["conversations", activeWorkspaceId],
      });
      if (selectedId === deletedId) {
        setSelectedId(null);
      }
    },
  });

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isStreaming || !activeWorkspaceId) return;

    const userText = input.trim();
    setInput("");
    setStreamError(null);

    let targetConversationId = selectedId;
    if (!targetConversationId) {
      try {
        const created = await createConversationMutation.mutateAsync(
          userText.slice(0, 60)
        );
        targetConversationId = created.conversation.id;
      } catch (err) {
        setStreamError(
          err instanceof Error ? err.message : "Could not create conversation"
        );
        return;
      }
    }

    setIsStreaming(true);
    setStreamingContent("");

    await streamConversationMessage(
      targetConversationId,
      userText,
      temperature,
      (token) => {
        setStreamingContent((prev) => prev + token);
      },
      () => {
        setIsStreaming(false);
        setStreamingContent("");
        queryClient.invalidateQueries({
          queryKey: ["conversation-messages", targetConversationId],
        });
        queryClient.invalidateQueries({
          queryKey: ["conversations", activeWorkspaceId],
        });
      },
      (errMsg) => {
        setIsStreaming(false);
        setStreamError(errMsg);
      }
    );
  };

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left Conversation History Sidebar */}
      <div className="flex w-72 flex-col border-r border-slate-800 bg-slate-900/50">
        <div className="p-4">
          <button
            onClick={() => createConversationMutation.mutate("New Chat")}
            disabled={createConversationMutation.isPending}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white shadow-md shadow-indigo-600/20 transition hover:bg-indigo-500"
          >
            <Plus className="h-4 w-4" />
            New Conversation
          </button>
        </div>

        <div className="flex-1 space-y-1 overflow-y-auto px-3 pb-4">
          {loadingConversations ? (
            <div className="space-y-2 p-2">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-10 animate-pulse rounded-lg bg-slate-800/60"
                />
              ))}
            </div>
          ) : conversations.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-slate-500">
              No conversations yet. Click &ldquo;New Conversation&rdquo; or send
              a message to begin.
            </div>
          ) : (
            conversations.map((conv) => (
              <div
                key={conv.id}
                onClick={() => setSelectedId(conv.id)}
                className={`group flex cursor-pointer items-center justify-between rounded-lg px-3 py-2.5 text-xs transition ${
                  selectedId === conv.id
                    ? "bg-indigo-600/15 text-indigo-300 border border-indigo-500/30"
                    : "text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                  <div className="min-w-0">
                    <p className="truncate font-medium">{conv.title}</p>
                    <p className="text-[10px] text-slate-500">
                      {formatDateShort(conv.updated_at)}
                    </p>
                  </div>
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteConversationMutation.mutate(conv.id);
                  }}
                  className="opacity-0 transition group-hover:opacity-100 text-slate-500 hover:text-rose-400"
                  title="Delete conversation"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Main Chat Viewport */}
      <div className="flex flex-1 flex-col bg-slate-950">
        {/* Top Bar */}
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-3.5">
          <div className="flex items-center gap-2.5">
            <Sparkles className="h-4 w-4 text-indigo-400" />
            <h1 className="text-sm font-semibold text-white">
              {activeConversationData?.conversation.title ||
                "AI Chat Assistant (Direct OpenAI Streaming)"}
            </h1>
          </div>

          <div className="flex items-center gap-3 text-xs text-slate-400">
            <label className="flex items-center gap-2">
              <span>Temperature: {temperature}</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.1}
                value={temperature}
                onChange={(e) => setTemperature(parseFloat(e.target.value))}
                className="w-20 accent-indigo-500"
              />
            </label>
          </div>
        </div>

        {/* Message List */}
        <div className="flex-1 space-y-6 overflow-y-auto p-6">
          {loadingMessages && selectedId ? (
            <div className="space-y-4">
              {[1, 2].map((i) => (
                <div
                  key={i}
                  className="h-20 animate-pulse rounded-xl bg-slate-900"
                />
              ))}
            </div>
          ) : messages.length === 0 && !isStreaming ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
                <Bot className="h-6 w-6" />
              </div>
              <h2 className="text-base font-semibold text-white">
                Nexus AI Streaming Assistant
              </h2>
              <p className="mt-1 max-w-md text-xs text-slate-400">
                Powered directly by the OpenAI SDK with Server-Sent Events (SSE)
                token streaming, full Markdown & syntax code blocks, and
                persistent conversation history.
              </p>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {[
                  "Explain how pgvector HNSW indexing works in PostgreSQL",
                  "Write a TypeScript Express middleware for Zod validation",
                  "Compare LangChain retrievers vs LangGraph stateful agents",
                ].map((prompt) => (
                  <button
                    key={prompt}
                    onClick={() => setInput(prompt)}
                    className="rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 text-xs text-slate-300 transition hover:border-indigo-500/40 hover:text-white"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex gap-3.5 ${
                    msg.role === "user" ? "justify-end" : "justify-start"
                  }`}
                >
                  {msg.role !== "user" && (
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600/20 text-indigo-400 border border-indigo-500/30">
                      <Bot className="h-4 w-4" />
                    </div>
                  )}

                  <div
                    className={`max-w-3xl rounded-2xl px-4 py-3 ${
                      msg.role === "user"
                        ? "bg-indigo-600 text-white"
                        : "border border-slate-800 bg-slate-900/90 text-slate-100"
                    }`}
                  >
                    {msg.role === "user" ? (
                      <p className="whitespace-pre-wrap text-sm">
                        {msg.content}
                      </p>
                    ) : (
                      <MarkdownRenderer content={msg.content} />
                    )}

                    {msg.role === "assistant" && (
                      <div className="mt-2.5 flex items-center gap-4 border-t border-slate-800/80 pt-2 text-[11px] text-slate-500">
                        {msg.token_count ? (
                          <span className="flex items-center gap-1">
                            <Cpu className="h-3 w-3" /> {msg.token_count} tokens
                          </span>
                        ) : null}
                        {msg.latency_ms ? (
                          <span className="flex items-center gap-1">
                            <Clock className="h-3 w-3" /> {msg.latency_ms} ms
                          </span>
                        ) : null}
                      </div>
                    )}
                  </div>

                  {msg.role === "user" && (
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-800 text-slate-300">
                      <User className="h-4 w-4" />
                    </div>
                  )}
                </div>
              ))}

              {isStreaming && (
                <div className="flex gap-3.5 justify-start">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600/20 text-indigo-400 border border-indigo-500/30">
                    <Bot className="h-4 w-4 animate-pulse" />
                  </div>
                  <div className="max-w-3xl rounded-2xl border border-indigo-500/30 bg-slate-900/90 px-4 py-3 text-slate-100">
                    {streamingContent ? (
                      <MarkdownRenderer content={streamingContent} />
                    ) : (
                      <div className="flex items-center gap-2 text-xs text-slate-400">
                        <span className="h-2 w-2 animate-ping rounded-full bg-indigo-400" />
                        Streaming response...
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {streamError && (
            <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
              <span>{streamError}</span>
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        {/* Input Composer */}
        <form
          onSubmit={handleSend}
          className="border-t border-slate-800 bg-slate-900/60 p-4"
        >
          <div className="mx-auto flex max-w-4xl items-center gap-3">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={isStreaming}
              placeholder="Ask anything or write code... (Press Enter to stream)"
              className="flex-1 rounded-xl border border-slate-800 bg-slate-950 px-4 py-3 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={isStreaming || !input.trim()}
              className="flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-sm font-medium text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-500 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              <span>Send</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
