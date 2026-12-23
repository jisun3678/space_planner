// 저장해 둔 결과(JSON)로 화면(HTML)만 다시 만든다. API를 부르지 않는다.
// 사용: node furniture-render.mjs <이름...>   예) node furniture-render.mjs chair desk
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'furniture-out');
const photoDir = path.join(here, '..', 'samples', 'furniture');
const template = fs.readFileSync(path.join(here, 'furniture.template.html'), 'utf8');
for (const name of process.argv.slice(2)) {
  const result = JSON.parse(fs.readFileSync(path.join(outDir, `${name}.json`), 'utf8'));
  const file = path.join(photoDir, result.source[0]);
  const type = path.extname(file).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
  const photo = `data:${type};base64,${fs.readFileSync(file).toString('base64')}`;
  fs.writeFileSync(path.join(outDir, `${name}.html`), template.replace('/*__DATA__*/null', JSON.stringify(result)).replace('__PHOTO__', photo));
  console.log('다시 만듦:', `${name}.html`);
}
