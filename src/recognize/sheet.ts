import type { Candidate } from './core.js';

// 후보 구간을 AI에게 보여 줄 이미지로 만든다.
// 첫 장: 평면도 전체 + 번호 붙은 상자(맥락용). 나머지: 후보별 확대 조각을 격자로 모은 시트(판별용).
// Claude가 이미지를 줄이지 않고 그대로 보는 크기(약 375만 화소) 안에 들어오도록 한 변을 1,820px 이하로 맞춘다.
const MAX_EDGE = 1820;
const CELL = 252, GAP = 12, CAPTION = 30, COLUMNS = 6, PER_SHEET = 36;
const MARK = '#e6007e';

function toBase64(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL('image/png').split(',')[1];
}

function makeCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width);
  canvas.height = Math.round(height);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return { canvas, ctx };
}

export function buildSheets(image: CanvasImageSource, width: number, height: number, candidates: Candidate[]): string[] {
  const sheets: string[] = [];

  // 1. 전체 평면도
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  const whole = makeCanvas(width * scale, height * scale);
  whole.ctx.drawImage(image, 0, 0, whole.canvas.width, whole.canvas.height);
  whole.ctx.lineWidth = 2;
  whole.ctx.font = '700 20px sans-serif';
  whole.ctx.textAlign = 'center';
  whole.ctx.textBaseline = 'middle';
  for (const c of candidates) {
    whole.ctx.strokeStyle = MARK;
    whole.ctx.strokeRect(c.x * scale, c.y * scale, c.w * scale, c.h * scale);
    const tx = (c.x + c.w / 2) * scale, ty = (c.y + c.h / 2) * scale;
    whole.ctx.lineWidth = 5;
    whole.ctx.strokeStyle = '#fff';
    whole.ctx.strokeText(String(c.index), tx, ty);
    whole.ctx.lineWidth = 2;
    whole.ctx.fillStyle = MARK;
    whole.ctx.fillText(String(c.index), tx, ty);
  }
  sheets.push(toBase64(whole.canvas));

  // 2. 확대 조각 시트
  for (let start = 0; start < candidates.length; start += PER_SHEET) {
    const group = candidates.slice(start, start + PER_SHEET);
    const rows = Math.ceil(group.length / COLUMNS);
    const { canvas, ctx } = makeCanvas(COLUMNS * (CELL + GAP) + GAP, rows * (CELL + CAPTION + GAP) + GAP);
    ctx.font = '700 22px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    group.forEach((c, k) => {
      const dx = GAP + (k % COLUMNS) * (CELL + GAP);
      const dy = GAP + Math.floor(k / COLUMNS) * (CELL + CAPTION + GAP);
      // 구간을 가운데 두고, 구간 길이만큼의 주변을 함께 보여 준다.
      const longest = Math.max(c.w, c.h);
      const half = longest / 2 + longest * 0.9 + 30;
      const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
      const k2 = CELL / (half * 2);
      ctx.save();
      ctx.beginPath();
      ctx.rect(dx, dy, CELL, CELL);
      ctx.clip();
      ctx.drawImage(image, dx - (cx - half) * k2, dy - (cy - half) * k2, width * k2, height * k2);
      ctx.strokeStyle = MARK;
      ctx.lineWidth = 2;
      ctx.strokeRect(dx + (c.x - (cx - half)) * k2 - 2, dy + (c.y - (cy - half)) * k2 - 2, c.w * k2 + 4, c.h * k2 + 4);
      ctx.restore();
      ctx.strokeStyle = '#bbb';
      ctx.lineWidth = 1;
      ctx.strokeRect(dx + 0.5, dy + 0.5, CELL - 1, CELL - 1);
      ctx.fillStyle = '#000';
      ctx.fillText(`#${c.index}`, dx + CELL / 2, dy + CELL + CAPTION / 2);
    });
    sheets.push(toBase64(canvas));
  }
  return sheets;
}
