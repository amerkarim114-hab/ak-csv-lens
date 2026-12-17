import test from 'node:test';
import assert from 'node:assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildIndex, parseRows, readPage } from '../../csv/indexer';

function tempFile(name: string, content: Buffer | string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csv-lens-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

test('parses quoted newlines and escaped quotes', () => {
  const rows = parseRows('a,"multi\nline",c\n"he said ""hi""",2,3\n', ',');
  assert.deepStrictEqual(rows, [
    ['a', 'multi\nline', 'c'],
    ['he said "hi"', '2', '3']
  ]);
});

test('parses CRLF files', () => {
  assert.deepStrictEqual(parseRows('a,b\r\n1,2\r\n', ','), [['a', 'b'], ['1', '2']]);
});

test('indexes rows without loading the file and reads pages back', async () => {
  const lines: string[] = ['id,name,note'];
  for (let i = 0; i < 500; i++) {
    lines.push(`${i},name ${i},"note ${i}"`);
  }
  const file = tempFile('small.csv', lines.join('\n') + '\n');
  const index = await buildIndex(file, 'utf8', 0, 1024);
  assert.strictEqual(index.rowCount, 501);
  const page = await readPage(file, index, 1, 3, 'utf8', ',');
  assert.deepStrictEqual(page.rows, [
    ['0', 'name 0', 'note 0'],
    ['1', 'name 1', 'note 1'],
    ['2', 'name 2', 'note 2']
  ]);
  const last = await readPage(file, index, 499, 10, 'utf8', ',');
  assert.deepStrictEqual(last.rows, [
    ['498', 'name 498', 'note 498'],
    ['499', 'name 499', 'note 499']
  ]);
});

test('a quoted line break does not create an extra row', async () => {
  const file = tempFile('quoted.csv', 'a,b\n"one\ntwo",2\nthree,4\n');
  const index = await buildIndex(file, 'utf8', 0, 4);
  assert.strictEqual(index.rowCount, 3);
  const page = await readPage(file, index, 0, 10, 'utf8', ',');
  assert.deepStrictEqual(page.rows[1], ['one\ntwo', '2']);
});

test('handles CRLF row offsets', async () => {
  const file = tempFile('crlf.csv', 'a,b\r\n1,2\r\n3,4\r\n');
  const index = await buildIndex(file, 'utf8', 0, 3);
  assert.strictEqual(index.rowCount, 3);
  const page = await readPage(file, index, 1, 5, 'utf8', ',');
  assert.deepStrictEqual(page.rows, [['1', '2'], ['3', '4']]);
});

test('handles UTF-16LE files', async () => {
  const body = Buffer.from('a,b\n1,2\n3,4\n', 'utf16le');
  const file = tempFile('wide.csv', Buffer.concat([Buffer.from([0xff, 0xfe]), body]));
  const index = await buildIndex(file, 'utf16le', 2, 8);
  assert.strictEqual(index.rowCount, 3);
  const page = await readPage(file, index, 0, 5, 'utf16le', ',');
  assert.deepStrictEqual(page.rows, [['a', 'b'], ['1', '2'], ['3', '4']]);
});

test('empty file has no rows', async () => {
  const file = tempFile('empty.csv', '');
  const index = await buildIndex(file, 'utf8', 0, 16);
  assert.strictEqual(index.rowCount, 0);
  const page = await readPage(file, index, 0, 10, 'utf8', ',');
  assert.deepStrictEqual(page.rows, []);
});
