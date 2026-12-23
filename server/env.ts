// 서버 공통: 프로젝트 위치, 쓰는 모델, API 키 읽기, Claude API 오류를 화면용 응답으로 바꾸기.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Response } from 'express';
import Anthropic from '@anthropic-ai/sdk';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MODEL = 'claude-opus-5-5';

/** .env를 요청 때마다 다시 읽는다. 키를 저장한 뒤 서버를 다시 켤 필요가 없다. */
export function readApiKey(): string | undefined {
  let text: string;
  try {
    text = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
  } catch {
    return undefined;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*ANTHROPIC_API_KEY\s*=\s*(.*)$/);
    if (!m) continue;
    const value = m[1].trim().replace(/^["']|["']$/g, '');
    if (value) return value;
  }
  return undefined;
}

/** 화면에 그대로 보여 줄 수 있는 오류 */
export class AppError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export function sendError(res: Response, error: unknown): void {
  if (error instanceof AppError) {
    res.status(error.status).json({ code: error.code, message: error.message });
  } else if (error instanceof Anthropic.AuthenticationError) {
    res.status(401).json({ code: 'bad_key', message: 'API 키가 올바르지 않습니다. .env 파일의 키를 확인해 주세요.' });
  } else if (error instanceof Anthropic.PermissionDeniedError) {
    res.status(403).json({ code: 'forbidden', message: `이 키로는 ${MODEL} 모델을 쓸 수 없습니다: ${error.message}` });
  } else if (error instanceof Anthropic.RateLimitError) {
    res.status(429).json({ code: 'rate_limit', message: '요청이 많아 잠시 막혔습니다. 조금 뒤에 다시 시도해 주세요.' });
  } else if (error instanceof Anthropic.APIConnectionError) {
    res.status(502).json({ code: 'network', message: 'Claude API에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.' });
  } else if (error instanceof Anthropic.APIError) {
    res.status(502).json({ code: 'api_error', message: `Claude API 오류(${error.status}): ${error.message}` });
  } else {
    console.error(error);
    res.status(500).json({ code: 'server_error', message: '서버에서 문제가 생겼습니다. 터미널의 오류 내용을 확인해 주세요.' });
  }
}
