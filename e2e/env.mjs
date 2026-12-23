// 화면 검사 스크립트가 함께 쓰는 경로. 맥·윈도우·리눅스 어디서든 돌도록 여기서만 정한다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** 프로젝트 폴더 */
export const ROOT = path.resolve(here, '..');
/** createRequire에 넘겨 프로젝트의 패키지(pngjs 등)를 찾는다 */
export const PKG = path.join(ROOT, 'package.json');
/** 찍은 화면이 쌓이는 곳(git 제외) */
export const OUT = path.join(here, 'out');
fs.mkdirSync(OUT, { recursive: true });
/** 기본 프로젝트(36㎡)의 저장 파일 */
export const STATE36 = path.join(ROOT, 'data', 'projects', '96c6f9d2-bf46-4ffa-8da2-88a35c2f80cc', 'state.json');

const env = process.env;
const candidates = {
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  win32: [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]
    .filter(Boolean)
    .map((dir) => path.join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')),
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
}[process.platform] ?? [];

/** 검사에 쓰는 크롬. 다른 곳에 깔려 있으면 CHROME_PATH 환경 변수로 알려 준다. */
export const CHROME = env.CHROME_PATH || candidates.find((p) => fs.existsSync(p));
if (!CHROME) {
  throw new Error(`크롬을 찾지 못했습니다. CHROME_PATH 환경 변수에 크롬 실행 파일 경로를 넣어 주세요. 찾아본 곳: ${candidates.join(', ') || '(없음)'}`);
}
