import { useAuthStore } from "@/store/auth-store";

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000/api/v1";

export const BACKEND_ROOT_URL = API_BASE_URL.replace(/\/api\/v1\/?$/, "");

function buildHeaders(isJson = true): Record<string, string> {
  const { token, activeWorkspace, activeWorkspaceId } = useAuthStore.getState();
  const headers: Record<string, string> = {};
  if (isJson) {
    headers["Content-Type"] = "application/json";
  }
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  const wsId = activeWorkspace?.id || activeWorkspaceId;
  if (wsId) {
    headers["X-Workspace-Id"] = wsId;
  }
  return headers;
}

export async function apiRequest<T = any>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const isFormData =
    typeof FormData !== "undefined" && options.body instanceof FormData;
  const headers = {
    ...buildHeaders(!isFormData),
    ...(options.headers as Record<string, string> | undefined),
  };

  const url = endpoint.startsWith("http")
    ? endpoint
    : `${API_BASE_URL}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;

  const response = await fetch(url, {
    ...options,
    headers,
  });

  if (response.status === 401 && !endpoint.includes("/auth/login")) {
    useAuthStore.getState().clearSession();
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      data.error || data.detail || `Request failed (${response.status})`
    );
  }

  return data as T;
}

export const apiFetch = apiRequest;

export async function streamConversationMessage(
  conversationId: string,
  content: string,
  temperature: number,
  onToken: (delta: string) => void,
  onDone: () => void,
  onError: (errMessage: string) => void
): Promise<void> {
  try {
    const response = await fetch(
      `${API_BASE_URL}/conversations/${conversationId}/messages/stream`,
      {
        method: "POST",
        headers: buildHeaders(true),
        body: JSON.stringify({ content, temperature }),
      }
    );

    if (!response.ok || !response.body) {
      const errBody = await response.json().catch(() => ({}));
      onError(errBody.error || "Failed to start AI response stream");
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() || "";

      for (const rawBlock of blocks) {
        const lines = rawBlock
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
        let eventType = "message";
        let dataLine = "";

        for (const line of lines) {
          if (line.startsWith("event:")) {
            eventType = line.slice("event:".length).trim();
          } else if (line.startsWith("data:")) {
            dataLine = line.slice("data:".length).trim();
          }
        }

        if (!dataLine) continue;

        try {
          const parsed = JSON.parse(dataLine);
          if (eventType === "token" || parsed.token !== undefined) {
            onToken(parsed.token || parsed.content || "");
          } else if (eventType === "done" || parsed.type === "done") {
            onDone();
            return;
          } else if (eventType === "error" || parsed.type === "error") {
            onError(parsed.error || parsed.message || "Streaming error");
            return;
          }
        } catch (_err) {
          // Ignore malformed chunk
        }
      }
    }

    onDone();
  } catch (err) {
    onError(err instanceof Error ? err.message : "Stream connection error");
  }
}
