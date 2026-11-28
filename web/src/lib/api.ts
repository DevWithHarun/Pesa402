import type { ApiError } from './contract.ts'

const rawBase: string | undefined = import.meta.env.VITE_API_BASE_URL

export const API_BASE_URL = (rawBase ?? '').replace(/\/+$/, '')

export class ApiRequestError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
    this.code = code
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT'
  body?: unknown
  token?: string
  signal?: AbortSignal
}

export async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set. Copy web/.env.example to web/.env.local.')
  }
  const headers: Record<string, string> = {}
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  if (options.token) headers.Authorization = `Bearer ${options.token}`

  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  })

  const data: unknown = await res.json().catch(() => null)
  if (!res.ok) {
    const err = (data as Partial<ApiError> | null)?.error
    throw new ApiRequestError(res.status, err?.code ?? 'unknown', err?.message ?? res.statusText)
  }
  return data as T
}

/**
 * Like apiFetch, but never throws on an HTTP status: callers that treat non-2xx codes as data
 * (the x402 402 response, 409/410 on checkout) read `status` and `data` themselves.
 */
export async function apiRequest(
  path: string,
  options: { signal?: AbortSignal } = {},
): Promise<{ status: number; data: unknown }> {
  if (!API_BASE_URL) {
    throw new Error('VITE_API_BASE_URL is not set. Copy web/.env.example to web/.env.local.')
  }
  const res = await fetch(`${API_BASE_URL}${path}`, { signal: options.signal })
  const data: unknown = await res.json().catch(() => null)
  return { status: res.status, data }
}

export interface HealthResponse {
  ok: boolean
}

// Render's free tier sleeps; the first request can take up to a minute.
export function getHealth(timeoutMs = 60_000): Promise<HealthResponse> {
  return apiFetch<HealthResponse>('/health', { signal: AbortSignal.timeout(timeoutMs) })
}
