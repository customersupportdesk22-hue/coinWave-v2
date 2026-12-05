'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const pages = fs.readdirSync(root).filter(name => name.endsWith('.html'));
let checked = 0;

for (const page of pages) {
  const source = fs.readFileSync(path.join(root, page), 'utf8');
  const tags = [...source.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)];

  for (let index = 0; index < tags.length; index += 1) {
    const attributes = tags[index][1] || '';
    const body = tags[index][2] || '';

    // External scripts are loaded separately; their inline body is ignored by browsers.
    if (/\\bsrc\\s*=/.test(attributes) || !body.trim()) continue;

    const type = (attributes.match(/\\btype\\s*=\\s*["']([^"']+)["']/i) || [])[1] || '';
    try {
      if (/^(application\\/(?:ld\\+json|json))$/i.test(type)) {
        JSON.parse(body);
      } else {
        new vm.Script(body, { filename: page + ':inline-script-' + (index + 1) });
      }
      checked += 1;
    } catch (error) {
      console.error('Inline script check failed:', page, 'script', index + 1);
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}

if (!process.exitCode) {
  console.log('Checked ' + checked + ' inline HTML script block(s) across ' + pages.length + ' page(s).');
}
