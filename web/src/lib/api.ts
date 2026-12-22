/**
 * Where the quiz server lives. Empty in development (Vite proxies /api and /socket.io);
 * in production set VITE_SERVER_URL, e.g. https://live-quiz-server-vxg6.onrender.com.
 */
export const SERVER_URL = (import.meta.env.VITE_SERVER_URL ?? "").replace(/\/+$/, "");

export async function upload<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(SERVER_URL + path, { method: "POST", body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message ?? `Upload failed (${res.status})`);
  return data as T;
}

export async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(SERVER_URL + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message ?? `Request failed (${res.status})`);
  return data as T;
}
