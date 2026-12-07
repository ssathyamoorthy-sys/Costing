import type { ExtractionResult } from './types';
import { makePhotoPair } from './lib/images';

const TOKEN_KEY = 'ttc_token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}
export function setToken(token: string | null) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;
  body: any;
  constructor(status: number, body: any) {
    super(typeof body?.error === 'string' ? body.error : JSON.stringify(body?.error ?? body));
    this.status = status;
    this.body = body;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`/api${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;

  if (!res.ok) {
    if (res.status === 401) setToken(null);
    throw new ApiError(res.status, data);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
};

export async function uploadFile<T>(path: string, file: File): Promise<T> {
  const token = getToken();
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    body: form,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new ApiError(res.status, data);
  return data as T;
}

/** Uploads a screenshot/Excel/CSV file, or pasted email text, for AI-assisted quote extraction.
 * `quoteId` scopes the extraction to an existing quote (customer already fixed, skipped). */
export async function aiExtractQuote(input: { file?: File; emailText?: string; quoteId?: number }): Promise<ExtractionResult> {
  const token = getToken();
  const form = new FormData();
  if (input.file) form.append('file', input.file);
  if (input.emailText) form.append('emailText', input.emailText);
  if (input.quoteId) form.append('quoteId', String(input.quoteId));
  const res = await fetch('/api/quotes/ai-extract', {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    body: form,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new ApiError(res.status, data);
  return data as ExtractionResult;
}

/** Opens a binary GET endpoint (PDF/xlsx) in a new tab, carrying the auth token via a short-lived blob URL. */
export async function openBinary(path: string, filename: string) {
  const token = getToken();
  const res = await fetch(`/api${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** Adds one picture to a design: the browser shrinks it to a full-size and a thumbnail JPEG first
 * (see lib/images.ts), so a phone photo of several MB becomes ~200KB before it ever leaves. */
export async function uploadDesignPhoto(designId: number, file: File): Promise<{ id: number }> {
  const { photo, thumb } = await makePhotoPair(file);
  const form = new FormData();
  form.append('photo', photo, 'photo.jpg');
  form.append('thumb', thumb, 'thumb.jpg');
  form.append('fileName', file.name);
  const token = getToken();
  const res = await fetch(`/api/designs/${designId}/photos`, { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : undefined, body: form });
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new ApiError(res.status, data);
  return data as { id: number };
}

/** Fetches a protected binary (a design photo) and returns an object URL for an <img>. An <img src>
 * can't send the auth header itself, so the picture is fetched here and shown from memory. */
const objectUrlCache = new Map<string, Promise<string>>();
export function fetchObjectUrl(path: string): Promise<string> {
  let p = objectUrlCache.get(path);
  if (!p) {
    const token = getToken();
    p = fetch(`/api${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }).then(async (res) => {
      if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
      return URL.createObjectURL(await res.blob());
    });
    // A failed fetch must not be remembered, or the picture could never load again this session.
    p.catch(() => objectUrlCache.delete(path));
    objectUrlCache.set(path, p);
  }
  return p;
}

/** Returns a PDF/binary GET as an object URL (for the in-page catalogue preview). */
export async function fetchBlobUrl(path: string): Promise<string> {
  const token = getToken();
  const res = await fetch(`/api${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
  return URL.createObjectURL(await res.blob());
}
