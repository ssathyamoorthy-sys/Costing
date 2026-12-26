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

// Fired on window when the server says the session is over (expired, or the account was changed), so the
// app can return to the sign-in page instead of failing one request after another.
export const SESSION_ENDED = 'session-ended';
// Fired when the server refuses something: an Admin may have changed this person's rights since the page opened.
export const REFUSED = 'request-refused';

function messageFrom(status: number, body: any): string {
  const error = body?.error;
  if (typeof error === 'string' && error) return error;
  if (typeof body?.warning === 'string') return body.warning;
  if (status === 413) return 'That file is too large to upload.';
  if (status === 502 || status === 503 || status === 504) return 'The costing server is not responding. Wait a moment and try again.';
  return `Something went wrong on the server (error ${status}). Try again, and tell your administrator if it keeps happening.`;
}

export class ApiError extends Error {
  status: number;
  body: any;
  constructor(status: number, body: any) {
    super(messageFrom(status, body));
    this.status = status;
    this.body = body;
  }
}

/** The text to show a person for anything a request can throw. */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// Every request goes through here: adds the sign-in token, and turns each way it can fail into an
// ApiError with a readable message (status 0 = the server could not be reached at all).
async function send(method: string, path: string, body?: BodyInit, contentType?: string): Promise<Response> {
  const token = getToken();
  const headers: Record<string, string> = {};
  if (contentType) headers['Content-Type'] = contentType;
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, headers, body });
  } catch {
    throw new ApiError(0, { error: "Can't reach the costing server. Check your network connection and try again." });
  }
  if (res.ok) return res;

  const error = new ApiError(res.status, await res.json().catch(() => undefined));
  // Only when a token was sent: a wrong password on the sign-in page is also a 401.
  if (res.status === 401 && token && token === getToken()) {
    setToken(null);
    window.dispatchEvent(new Event(SESSION_ENDED));
  }
  if (res.status === 403) window.dispatchEvent(new Event(REFUSED));
  throw error;
}

async function readJson<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(res.status, { error: 'The server sent back something unexpected. Refresh the page and try again.' });
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  return readJson<T>(await send(method, path, body !== undefined ? JSON.stringify(body) : undefined, 'application/json'));
}

async function sendForm<T>(path: string, form: FormData): Promise<T> {
  return readJson<T>(await send('POST', path, form));
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
};

export async function uploadFile<T>(path: string, file: File): Promise<T> {
  const form = new FormData();
  form.append('file', file);
  return sendForm<T>(path, form);
}

/** Several files in one go. */
export async function uploadFiles<T>(path: string, files: File[]): Promise<T> {
  const form = new FormData();
  files.forEach((f) => form.append('files', f));
  return sendForm<T>(path, form);
}

/** Uploads a screenshot/Excel/CSV file, or pasted email text, for AI-assisted quote extraction.
 * `quoteId` scopes the extraction to an existing quote (customer already fixed, skipped). */
export async function aiExtractQuote(input: { file?: File; emailText?: string; quoteId?: number }): Promise<ExtractionResult> {
  const form = new FormData();
  if (input.file) form.append('file', input.file);
  if (input.emailText) form.append('emailText', input.emailText);
  if (input.quoteId) form.append('quoteId', String(input.quoteId));
  return sendForm<ExtractionResult>('/quotes/ai-extract', form);
}

/** Opens a binary GET endpoint (PDF/xlsx) in a new tab, carrying the auth token via a short-lived blob URL. */
export async function openBinary(path: string, filename: string) {
  const blob = await (await send('GET', path)).blob();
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
  return sendForm<{ id: number }>(`/designs/${designId}/photos`, form);
}

/** Fetches a protected binary (a design photo) and returns an object URL for an <img>. An <img src>
 * can't send the auth header itself, so the picture is fetched here and shown from memory. */
const objectUrlCache = new Map<string, Promise<string>>();
export function fetchObjectUrl(path: string): Promise<string> {
  let p = objectUrlCache.get(path);
  if (!p) {
    p = fetchBlobUrl(path);
    // A failed fetch must not be remembered, or the picture could never load again this session.
    p.catch(() => objectUrlCache.delete(path));
    objectUrlCache.set(path, p);
  }
  return p;
}

/** Returns a PDF/binary GET as an object URL (for the in-page catalogue preview). */
export async function fetchBlobUrl(path: string): Promise<string> {
  return URL.createObjectURL(await (await send('GET', path)).blob());
}
