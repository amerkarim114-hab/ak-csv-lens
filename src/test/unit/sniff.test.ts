import test from 'node:test';
import assert from 'node:assert';
import { countFields, decodeBuffer, detectDelimiter, detectEncoding } from '../../csv/sniff';

// A few Arabic letters in Windows-1256, enough to build realistic samples.
const CP1256: Record<string, number> = {
  'ا': 0xc7, 'ب': 0xc8, 'ت': 0xca, 'ث': 0xcb, 'ج': 0xcc, 'ح': 0xcd, 'خ': 0xce,
  'د': 0xcf, 'ذ': 0xd0, 'ر': 0xd1, 'ز': 0xd2, 'س': 0xd3, 'ش': 0xd4, 'ص': 0xd5,
  'ض': 0xd6, 'ط': 0xd8, 'ظ': 0xd9, 'ع': 0xda, 'غ': 0xdb, 'ف': 0xdd, 'ق': 0xde,
  'ك': 0xdf, 'ل': 0xe1, 'م': 0xe3, 'ن': 0xe6, 'ه': 0xe5, 'و': 0xe4, 'ي': 0xed,
  'ة': 0xc9, ',': 0x2c, ' ': 0x20, '\n': 0x0a, '\r': 0x0d
};

function cp1256(text: string): Buffer {
  const bytes: number[] = [];
  for (const ch of text) {
    const byte = CP1256[ch];
    if (byte !== undefined) {
      bytes.push(byte);
    } else {
      const code = ch.charCodeAt(0);
      assert.ok(code < 0x80, `no cp1256 mapping for ${ch}`);
      bytes.push(code);
    }
  }
  return Buffer.from(bytes);
}

test('counts fields and ignores delimiters inside quotes', () => {
  assert.strictEqual(countFields('a,b,c', ','), 3);
  assert.strictEqual(countFields('a,"b,c",d', ','), 3);
  assert.strictEqual(countFields('a,"b""c",d', ','), 3);
});

test('detects a comma file', () => {
  const guess = detectDelimiter('name,age,city\nAmer,24,Cairo\nSara,31,Giza\n');
  assert.strictEqual(guess.delimiter, ',');
  assert.strictEqual(guess.fields, 3);
  assert.strictEqual(guess.confidence, 1);
});

test('detects a semicolon file whose values contain commas', () => {
  const guess = detectDelimiter('city;note\nCairo;"busy, loud, fast"\nGiza;"quiet"\n');
  assert.strictEqual(guess.delimiter, ';');
  assert.strictEqual(guess.fields, 2);
});

test('detects tab and pipe files', () => {
  assert.strictEqual(detectDelimiter('a\tb\tc\n1\t2\t3\n').delimiter, '\t');
  assert.strictEqual(detectDelimiter('a|b|c\n1|2|3\n').delimiter, '|');
});

test('single column files fall back to comma', () => {
  const guess = detectDelimiter('value\none\ntwo\n');
  assert.strictEqual(guess.delimiter, ',');
  assert.strictEqual(guess.fields, 1);
});

test('detects UTF-8 with and without BOM', () => {
  assert.strictEqual(detectEncoding(Buffer.from('name,age\nAmer,24\n', 'utf8')).encoding, 'utf8');
  const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('name,age\n', 'utf8')]);
  const guess = detectEncoding(withBom);
  assert.strictEqual(guess.encoding, 'utf8');
  assert.strictEqual(guess.bomBytes, 3);
});

test('detects UTF-16LE with BOM', () => {
  const body = Buffer.from('name,age\nAmer,24\n', 'utf16le');
  const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), body]);
  const guess = detectEncoding(buf);
  assert.strictEqual(guess.encoding, 'utf16le');
  assert.strictEqual(guess.bomBytes, 2);
});

test('detects UTF-16LE without BOM from NUL padding', () => {
  const buf = Buffer.from('name,age\nAmer,24\n', 'utf16le');
  assert.strictEqual(detectEncoding(buf).encoding, 'utf16le');
});

test('detects Arabic Windows-1256 instead of calling it UTF-8', () => {
  const buf = cp1256('الاسم,العمر\nاحمد,25\nسارة,31\n');
  const guess = detectEncoding(buf);
  assert.strictEqual(guess.encoding, 'windows-1256');
  assert.strictEqual(decodeBuffer(buf, 'windows-1256').split('\n')[0], 'الاسم,العمر');
});

test('keeps real Arabic UTF-8 as UTF-8', () => {
  const buf = Buffer.from('الاسم,العمر\nاحمد,25\n', 'utf8');
  assert.strictEqual(detectEncoding(buf).encoding, 'utf8');
});

test('keeps accented Latin UTF-8 as UTF-8', () => {
  const buf = Buffer.from('ville,note\nOrléans,déjà vu\n', 'utf8');
  assert.strictEqual(detectEncoding(buf).encoding, 'utf8');
});
