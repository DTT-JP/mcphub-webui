import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInlineMarkdown, parseMarkdownBlocks } from './markdown';

test('parseMarkdownBlocks parses headings, lists, code blocks, quotes and paragraphs (#6)', () => {
  const src = [
    '# 見出し1',
    '',
    '導入の段落です。',
    '続きの行。',
    '',
    '## 手順',
    '- 箇条書 1 `code`',
    '- 箇条書 2 **太字**',
    '',
    '1. 番号 1',
    '2. 番号 2',
    '',
    '```ts',
    'const veryLongToken = "' + 'a'.repeat(200) + '";',
    '```',
    '',
    '> 引用テキスト',
    '> 2行目',
  ].join('\n');
  const blocks = parseMarkdownBlocks(src);
  assert.deepEqual(blocks[0], { type: 'heading', level: 1, text: '見出し1' });
  assert.deepEqual(blocks[1], { type: 'paragraph', text: '導入の段落です。\n続きの行。' });
  assert.deepEqual(blocks[2], { type: 'heading', level: 2, text: '手順' });
  assert.deepEqual(blocks[3], { type: 'list', ordered: false, items: ['箇条書 1 `code`', '箇条書 2 **太字**'] });
  assert.deepEqual(blocks[4], { type: 'list', ordered: true, items: ['番号 1', '番号 2'] });
  assert.equal(blocks[5].type, 'code');
  if (blocks[5].type === 'code') {
    assert.equal(blocks[5].lang, 'ts');
    assert.ok(blocks[5].code.includes('veryLongToken'));
  }
  assert.deepEqual(blocks[6], { type: 'quote', text: '引用テキスト\n2行目' });
});

test('parseMarkdownBlocks handles empty input, unclosed fences and h5+ headings', () => {
  assert.deepEqual(parseMarkdownBlocks(''), []);
  assert.deepEqual(parseMarkdownBlocks('   \n\n'), []);
  const unclosed = parseMarkdownBlocks('```\nline1\nline2');
  assert.deepEqual(unclosed, [{ type: 'code', lang: undefined, code: 'line1\nline2' }]);
  assert.deepEqual(parseMarkdownBlocks('##### 深い見出し'), [{ type: 'heading', level: 4, text: '深い見出し' }]);
});

test('parseInlineMarkdown splits inline code and bold, leaving unmatched markers as text', () => {
  assert.deepEqual(parseInlineMarkdown('前 `code` 後 **強調** 終'), [
    { type: 'text', text: '前 ' },
    { type: 'code', text: 'code' },
    { type: 'text', text: ' 後 ' },
    { type: 'bold', text: '強調' },
    { type: 'text', text: ' 終' },
  ]);
  assert.deepEqual(parseInlineMarkdown('**閉じない'), [{ type: 'text', text: '**閉じない' }]);
  assert.deepEqual(parseInlineMarkdown('plain'), [{ type: 'text', text: 'plain' }]);
});
