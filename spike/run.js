'use strict';
// 사용법: node run.js <평면도.png>
// 평면도를 인식해서 result.json 과, 2D 겹쳐 보기 + 3D 미리보기가 들어 있는 result.html 을 만든다.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { PNG } = require('pngjs');
const { recognize } = require('./recognize.js');

// 샘플별 설정. calib: 축척을 맞추는 데 쓰는 숫자 하나(어느 방의 가로 폭).
// rooms / openings: 원본 자료에 적혀 있는 값(눈으로 읽어 옮긴 것). 인식 결과와 대조하는 데만 쓴다.
const SAMPLES = {
  'apt-36': {
    out: 'result.html',
    title: '원룸형 평면도(회색 벽, 치수 표기)',
    expectedFrom: '도면 표기',
    calib: { name: '거실&다이닝', at: [0.42, 0.67], w: 4450 },
    rooms: [
      { name: '거실&다이닝', at: [0.42, 0.67], area: 26 },
      { name: '침실', at: [0.68, 0.25], h: 2700, area: 6 },
      { name: '욕실', at: [0.72, 0.47], w: 1500, h: 2295, area: 3 },
      { name: '발코니', at: [0.40, 0.89], w: 3148, h: 1121, area: 4 },
      { name: '다용도실', at: [0.75, 0.89], w: 1162, h: 1121, area: 1 },
    ],
    openings: [],
    counts: { door: 4, window: 4 },
  },
  'apt-51': {
    out: 'result-51.html',
    title: '51㎡ 평면도(검은 벽, 치수 없음)',
    expectedFrom: '건축 도면·창호표',
    labels: 'labels-51.json',
    calib: { name: '침실1', at: [0.24, 0.63], w: 3200 },
    rooms: [
      { name: '침실1', at: [0.24, 0.63], h: 2700 },
      { name: '침실2', at: [0.80, 0.65], w: 2700 },
      { name: '욕실', at: [0.18, 0.43], w: 1500, h: 2100 },
    ],
    openings: [
      { name: '거실 창', index: 13, len: 2700 }, { name: '침실2 창', index: 9, len: 1800 },
      { name: '침실1 발코니 창', index: 8, len: 1400 }, { name: '발코니1 창', index: 11, len: 1400 },
      { name: '주방 창', index: 1, len: 1200 }, { name: '발코니2 창', index: 0, len: 600 },
      { name: '현관문', index: 4, len: 1100 }, { name: '침실1 문', index: 6, len: 1000 },
      { name: '침실2 문', index: 7, len: 900 }, { name: '발코니2 문', index: 18, len: 900 },
      { name: '욕실 문', index: 17, len: 750 }, { name: '실외기실 문', index: 16, len: 750 },
    ],
  },
};

const file = process.argv[2];
const key = file && Object.keys(SAMPLES).find((k) => path.basename(file).includes(k));
if (!key) {
  console.error('사용법: node run.js <평면도.png>   (run.js 안의 SAMPLES에 설정이 있는 샘플만)');
  process.exit(1);
}
const cfg = SAMPLES[key];

const png = PNG.sync.read(fs.readFileSync(file));
let labels;
if (cfg.labels) {
  labels = JSON.parse(fs.readFileSync(path.join(__dirname, cfg.labels), 'utf8'));
  const n = recognize(png).candidates.length;
  if (n !== labels._candidates) throw new Error(`후보 구간 수가 달라졌습니다(${labels._candidates} → ${n}). 시트를 다시 만들고 판별도 다시 해야 합니다.`);
}
const started = Date.now();
const plan = recognize(png, labels);
const elapsedMs = Date.now() - started;

const roomAt = ([rx, ry]) => {
  const px = rx * plan.width, py = ry * plan.height;
  return plan.rooms.find((r) => r.rects.some((q) => px >= q.x && px < q.x + q.w && py >= q.y && py < q.y + q.h));
};
// 축척: 사용자가 알려준 숫자 하나(방 하나의 가로 폭)로 맞춘다.
const calibRoom = roomAt(cfg.calib.at);
if (!calibRoom) throw new Error(`축척 기준 방(${cfg.calib.name})을 찾지 못했습니다.`);
const mmPerPx = cfg.calib.w / calibRoom.w;
const mm = (px) => Math.round(px * mmPerPx);
const sqm = (px2) => px2 * mmPerPx * mmPerPx / 1e6;
const signed = (n) => `${n >= 0 ? '+' : ''}${n} mm`;

const checks = [];
for (const exp of cfg.rooms) {
  const room = roomAt(exp.at);
  if (!room) { checks.push({ item: exp.name, expected: '방', got: '찾지 못함', diff: '' }); continue; }
  room.name = exp.name;
  if (exp.w && exp !== cfg.rooms.find((r) => r.name === cfg.calib.name && r.w === cfg.calib.w)) {
    checks.push({ item: `${exp.name} 가로`, expected: `${exp.w} mm`, got: `${mm(room.w)} mm`, diff: signed(mm(room.w) - exp.w) });
  }
  if (exp.h) checks.push({ item: `${exp.name} 세로`, expected: `${exp.h} mm`, got: `${mm(room.h)} mm`, diff: signed(mm(room.h) - exp.h) });
  if (exp.area) {
    const a = sqm(room.area);
    checks.push({ item: `${exp.name} 면적`, expected: `${exp.area} ㎡`, got: `${a.toFixed(1)} ㎡`, diff: Math.round(a) === exp.area ? '반올림하면 일치' : '불일치' });
  }
}
for (const exp of cfg.openings) {
  const o = plan.candidates[exp.index];
  const len = mm(o.dir === 'h' ? o.w : o.h);
  checks.push({ item: `${exp.name} 폭`, expected: `${exp.len} mm`, got: `${len} mm`, diff: signed(len - exp.len) });
}
const doors = plan.openings.filter((o) => o.type === 'door').length;
const windows = plan.openings.filter((o) => o.type === 'window').length;
if (cfg.counts) {
  checks.push({ item: '문 개수', expected: `${cfg.counts.door}`, got: `${doors}`, diff: doors === cfg.counts.door ? '일치' : '불일치' });
  checks.push({ item: '창 개수', expected: `${cfg.counts.window}`, got: `${windows}`, diff: windows === cfg.counts.window ? '일치' : '불일치' });
}

const summary =
  `${cfg.title}. 캡처 한 장에서 문 ${doors}곳, 창 ${windows}곳, 방 ${plan.rooms.length}개를 찾았습니다(벽 인식 ${(elapsedMs / 1000).toFixed(1)}초). ` +
  `실제 크기는 ${cfg.calib.name} 가로 폭 ${cfg.calib.w}mm 하나만 알려주고 맞췄고, 나머지 치수는 인식 결과에서 나온 값입니다.`;
const classifiedBy = labels
  ? '벽은 이미지 처리로 찾았고, 문·창·통로 구분은 후보 구간을 모은 시트를 Claude가 한 번 보고 판별했습니다. 실제 프로그램에서는 이 판별을 AI 호출로 자동화해야 합니다.'
  : '벽과 문·창 모두 이미지 처리 규칙만으로 찾았습니다(AI 사용 없음).';

// 바닥 텍스처·2D 배경으로 쓸 이미지를 JPEG로 줄여서 HTML 안에 넣는다(sips는 macOS 기본 도구).
let imageUrl;
try {
  const tmp = path.join(os.tmpdir(), `plan-${process.pid}.jpg`);
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', file, '--out', tmp], { stdio: 'ignore' });
  imageUrl = 'data:image/jpeg;base64,' + fs.readFileSync(tmp).toString('base64');
  fs.unlinkSync(tmp);
} catch {
  imageUrl = 'data:image/png;base64,' + fs.readFileSync(file).toString('base64');
}

const result = { source: path.basename(file), mmPerPx, elapsedMs, summary, classifiedBy, expectedFrom: cfg.expectedFrom, ...plan, checks };
delete result.candidates;
const outBase = cfg.out.replace(/\.html$/, '');
fs.writeFileSync(path.join(__dirname, `${outBase}.json`), JSON.stringify(result, null, 1));

const template = fs.readFileSync(path.join(__dirname, 'result.template.html'), 'utf8');
const html = template
  .replace('/*__DATA__*/null', () => JSON.stringify(result))
  .replace('__IMAGE__', () => imageUrl);
fs.writeFileSync(path.join(__dirname, cfg.out), html);

console.log(`${cfg.out}: 축척 ${mmPerPx.toFixed(3)} mm/px · 벽 조각 ${plan.walls.length} · 문 ${doors} · 창 ${windows} · 방 ${plan.rooms.length}`);
for (const c of checks) console.log(`  ${c.item.padEnd(14)} 기준 ${c.expected.padEnd(9)} 인식 ${c.got.padEnd(9)} ${c.diff}`);
