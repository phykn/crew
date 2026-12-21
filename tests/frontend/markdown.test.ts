import { expect, test } from 'vitest';
import { parseBlocks, parseSpans } from '../../src/frontend/markdown';

test('an answer reads into its headings, words, nested lists, tables, and code', () => {
  const text = [
    '# 결과',
    '첫 줄',
    '둘째 줄',
    '',
    '- 하나',
    '  - 안쪽',
    '',
    '- 둘',
    '',
    '3. 셋',
    '4. 넷',
    '| 명령 | 뜻 |',
    '|---|:-:|',
    '| a \\| b | c |',
    '| 하나만 |',
    '```js',
    'if (x) {',
    '',
    '  # not a heading',
    '```',
    '> 인용',
    '---',
  ].join('\n');
  expect(parseBlocks(text)).toEqual([
    { kind: 'heading', text: '결과' },
    { kind: 'text', text: '첫 줄\n둘째 줄' },
    {
      kind: 'list',
      ordered: false,
      start: 1,
      items: [
        { text: '하나', body: [{ kind: 'list', ordered: false, start: 1, items: [{ text: '안쪽', body: [] }] }] },
        { text: '둘', body: [] },
      ],
    },
    {
      kind: 'list',
      ordered: true,
      start: 3,
      items: [
        { text: '셋', body: [] },
        { text: '넷', body: [] },
      ],
    },
    {
      kind: 'table',
      head: ['명령', '뜻'],
      rows: [
        ['a | b', 'c'],
        ['하나만', ''],
      ],
    },
    { kind: 'code', text: 'if (x) {\n\n  # not a heading' },
    { kind: 'quote', body: [{ kind: 'text', text: '인용' }] },
    { kind: 'rule' },
  ]);
});

test('code still streaming in shows as code, and code under a list item stays under it', () => {
  expect(parseBlocks('```\nconst a = 1;')).toEqual([{ kind: 'code', text: 'const a = 1;' }]);
  expect(parseBlocks('1. 실행\n\n   ```\n   npm test\n   ```\n2. 확인')).toEqual([
    {
      kind: 'list',
      ordered: true,
      start: 1,
      items: [
        { text: '실행', body: [{ kind: 'code', text: 'npm test' }] },
        { text: '확인', body: [] },
      ],
    },
  ]);
});

test('what only looks like Markdown stays words, and no input runs away', () => {
  for (const text of ['#태그', '2024. 12월', '-5도', 'a | b', '2 * 3 * 4', '\\n'])
    expect(parseBlocks(text)).toEqual([{ kind: 'text', text }]);
  const start = performance.now();
  parseBlocks('>'.repeat(5000));
  parseBlocks('- '.repeat(5000));
  parseBlocks(`# ${' '.repeat(20_000)}x`);
  parseBlocks(`- a${'\n'.repeat(20_000)}`);
  parseSpans('['.repeat(5000) + '**'.repeat(5000));
  expect(performance.now() - start).toBeLessThan(2000);
});

test('spans: code, bold holding code, wiki titles, and web addresses that stop before the sentence goes on', () => {
  expect(parseSpans('`a.ts`와 **굵은 `b`** [[문서 ]]')).toEqual([
    { kind: 'code', text: 'a.ts' },
    { kind: 'text', text: '와 ' },
    {
      kind: 'bold',
      body: [
        { kind: 'text', text: '굵은 ' },
        { kind: 'code', text: 'b' },
      ],
    },
    { kind: 'text', text: ' ' },
    { kind: 'doc', title: '문서' },
  ]);
  const urls = (s: string) => parseSpans(s).flatMap((x) => (x.kind === 'link' ? [x.url] : []));
  expect(urls('https://a.com/x를 보세요 (https://b.com/y). [c](https://c.com/w_(z))')).toEqual([
    'https://a.com/x',
    'https://b.com/y',
    'https://c.com/w_(z)',
  ]);
  // Nothing but a web address becomes a link
  expect(urls('[x](javascript:alert(1)) [y](file:///etc/passwd)')).toEqual([]);
  // Every word of the source is still there
  expect(
    parseSpans('(https://b.com/y). 끝')
      .map((s) => ('text' in s ? s.text : ''))
      .join(''),
  ).toBe('(https://b.com/y). 끝');
});

test('backticks closed on their own line do not open a block, and code beside an item mark is the item’s own', () => {
  expect(parseBlocks('Run:\n```npm test```\nThen')).toEqual([{ kind: 'text', text: 'Run:\n```npm test```\nThen' }]);
  const code = { text: '', body: [{ kind: 'code', text: 'npm i' }] };
  const list = { kind: 'list', ordered: true, start: 1, items: [code, { text: 'next', body: [] }] };
  expect(parseBlocks('1. ```bash\n   npm i\n   ```\n2. next')).toEqual([list]);
  expect(parseBlocks('1. ```bash\nnpm i\n```\n2. next')).toEqual([list]);
});

test('bold holds code with an asterisk in it', () => {
  expect(parseSpans('**`src/*.ts`** x')).toEqual([
    { kind: 'bold', body: [{ kind: 'code', text: 'src/*.ts' }] },
    { kind: 'text', text: ' x' },
  ]);
});

test('emphasis, bold with an asterisk, and a link to a file read as they were meant', () => {
  const text = (t: string) => ({ kind: 'text', text: t });
  expect(parseSpans('**src/*.ts** 끝')).toEqual([{ kind: 'bold', body: [text('src/*.ts')] }, text(' 끝')]);
  expect(parseSpans('*강조*는 2 * 3 * 4')).toEqual([{ kind: 'em', body: [text('강조')] }, text('는 2 * 3 * 4')]);
  expect(parseSpans('***x***')).toEqual([{ kind: 'bold', body: [{ kind: 'em', body: [text('x')] }] }]);
  expect(parseSpans('[a.ts](src/a.ts)')).toEqual([{ kind: 'code', text: 'src/a.ts' }]);
  expect(parseSpans('[설정](src/a.ts)')).toEqual([text('설정 '), { kind: 'code', text: 'src/a.ts' }]);
});
