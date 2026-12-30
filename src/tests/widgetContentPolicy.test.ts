import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {expect, test} from 'vitest';

const html = readFileSync(resolve(__dirname, '../../index.html'), 'utf8');
const sources = {
  'img-src': ['\'self\'', 'data:', 'blob:'],
  'media-src': ['\'self\'', 'data:', 'blob:'],
  'font-src': ['\'self\'', 'data:'],
  'style-src': ['\'self\'', '\'unsafe-inline\''],
  'form-action': ['\'none\''],
  'object-src': ['\'none\''],
  'base-uri': ['\'self\'']
};

function checkPolicy(source: string) {
  const {head} = new DOMParser().parseFromString(source, 'text/html');
  const meta = head.querySelector<HTMLMetaElement>('meta[http-equiv="Content-Security-Policy" i]');
  const directives = meta?.content.split(';').map((rule) => rule.trim().split(/\s+/)) ?? [];
  if(directives.some(([key]) => /^style-src-(attr|elem)$/i.test(key))) {
    throw new Error('Keep styles under the audited style-src directive.');
  }
  for(const [name, allowed] of Object.entries(sources)) {
    const entries = directives.filter(([directive]) => directive.toLowerCase() === name);
    if(entries.length !== 1 || entries[0].length < 2 || entries[0].slice(1).some((value) => !allowed.includes(value))) {
      throw new Error('Restore the widget policy in index.html for ' + name + '. Use only ' + allowed.join(' '));
    }
  }
}

test('widget markup is restricted by the app document', () => {
  checkPolicy(html);
  expect(() => checkPolicy(html.replace('style-src', 'style-src-elem *; style-src'))).toThrow('style-src');
});

test.each(Object.keys(sources))('rejects removal or broadening of %s', (name) => {
  expect(() => checkPolicy(html.replace(name, 'removed'))).toThrow(name);
  expect(() => checkPolicy(html.replace(name, name + ' https://example.org'))).toThrow(name);
});
