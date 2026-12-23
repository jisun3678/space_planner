// 검사용 브라우저에서 WebGPU가 되는지 본다. 사용: node gpu-check.mjs <이름> [브라우저 인자...]
import { CHROME, OUT, PKG, STATE36 } from './env.mjs';
import puppeteer from 'puppeteer-core';
const [name, ...args] = process.argv.slice(2);
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args });
const page = await browser.newPage();
await page.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' });
const info = await page.evaluate(async () => {
  if (!navigator.gpu) return 'navigator.gpu 없음';
  const a = await navigator.gpu.requestAdapter();
  if (!a) return '어댑터 없음';
  const c = document.createElement('canvas').getContext('webgl2');
  const dbg = c?.getExtension('WEBGL_debug_renderer_info');
  return { vendor: a.info?.vendor, arch: a.info?.architecture, device: a.info?.device, desc: a.info?.description, fallback: a.info?.isFallbackAdapter ?? a.isFallbackAdapter, webgl: dbg ? c.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null };
});
console.log(name, JSON.stringify(info));
await browser.close();
