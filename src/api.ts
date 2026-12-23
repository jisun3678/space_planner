import type { OpeningType } from './recognize/core.js';

export interface ClassifyResult {
  labels: Record<number, OpeningType>;
  model: string;
  usage: { input: number; output: number };
}

export class ApiError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export async function hasApiKey(): Promise<boolean> {
  try {
    const res = await fetch('/api/status');
    if (!res.ok) return false;
    return Boolean((await res.json()).hasKey);
  } catch {
    return false;
  }
}

/** API 서버에 요청하고, 실패하면 화면에 보여 줄 수 있는 ApiError를 던진다. */
export async function request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, body === undefined ? { method } : {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError('offline', 'API 서버에 연결하지 못했습니다. npm run dev 로 서버가 함께 켜져 있는지 확인해 주세요.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(data?.code ?? 'unknown', data?.message ?? `API 서버 오류(${res.status})`);
  }
  return data as T;
}

export function classify(images: string[], count: number): Promise<ClassifyResult> {
  return request<ClassifyResult>('/api/classify', 'POST', { images, count });
}
