import fs from 'node:fs';
import { PNG } from 'pngjs';
import { analyze } from '../src/recognize/core.js';
const png = PNG.sync.read(fs.readFileSync(new URL('../data/projects/96c6f9d2-bf46-4ffa-8da2-88a35c2f80cc/plan.png', import.meta.url)));
const a = analyze({ width: png.width, height: png.height, data: png.data });
console.log('thick', a.wallThicknessPx, 'walls', a.walls.length);
for (const w of a.walls) if (w.x < 420 && w.y + w.h > 1100 && w.y < 1480) console.log(JSON.stringify(w));
const r = a.resolve();
for (const room of r.rooms) if (room.rects.some((q: any) => q.x < 400 && q.y < 1400 && q.y + q.h > 1150)) console.log('room', room.id, JSON.stringify(room.rects));
