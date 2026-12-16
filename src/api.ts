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

export async function classify(images: string[], count: number): Promise<ClassifyResult> {
  let res: Response;
  try {
    res = await fetch('/api/classify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ images, count }),
    });
  } catch {
    throw new ApiError('offline', 'API 서버에 연결하지 못했습니다. npm run dev 로 서버가 함께 켜져 있는지 확인해 주세요.');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(body?.code ?? 'unknown', body?.message ?? `API 서버 오류(${res.status})`);
  }
  return body as ClassifyResult;
}
