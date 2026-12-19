// node sync-paper.mjs /path/to/smithers [--write]
// https://github.com/smithersai/smithers/blob/main/packages/smithers/ui/design/paper.css
// https://github.com/smithersai/smithers/blob/main/packages/ci/scripts/site/mark.svg
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [, , repo, mode] = process.argv;
const source = path => readFileSync(join(repo, 'packages', path), 'utf8');
const css = source('smithers/ui/design/paper.css');
const end = css.indexOf('.sm-paper {\n  background:');
if (end < 0) throw new Error('Review the Paper token boundary');
const tokens = css.slice(0, end).trimEnd().replaceAll('.sm-paper', ':root');
const mark = source('ci/scripts/site/mark.svg').trim();

function sync(path, expected) {
  const file = new URL(path, import.meta.url);
  if (mode === '--write') writeFileSync(file, expected);
  else if (readFileSync(file, 'utf8') !== expected) throw new Error('Paper drift in ' + path);
}

// Keep the published page self-contained.
const html = readFileSync(new URL('index.html', import.meta.url), 'utf8');
const styles = /\/\* Paper start \*\/[\s\S]*?\/\* Paper end \*\//;
const logo = /<svg .*?<\/svg>/;
if (!styles.test(html) || !logo.test(html)) throw new Error('Missing Paper embed');
sync('index.html', html
  .replace(styles, '/* Paper start */\n' + tokens + '\n/* Paper end */')
  .replace(logo, mark));
