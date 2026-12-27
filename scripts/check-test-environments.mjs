import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const roots = ['src', 'functions'];
const domPattern = /\b(document|navigator|indexedDB|HTMLElement|matchMedia)\b|\bwindow\.(history|localStorage|setInterval|clearInterval)\b/;
const offenders = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(name)) {
      const text = readFileSync(path, 'utf8');
      if (domPattern.test(text) && !text.startsWith('// @vitest-environment jsdom')) offenders.push(path);
    }
  }
}
for (const root of roots) walk(root);
if (offenders.length) {
  console.error(`DOM-dependent tests need // @vitest-environment jsdom:\n${offenders.join('\n')}`);
  process.exit(1);
}
