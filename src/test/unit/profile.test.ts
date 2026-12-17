import test from 'node:test';
import assert from 'node:assert';
import { ProfileBuilder } from '../../csv/profile';

test('infers integer, decimal, date, boolean, text and empty columns', () => {
  const builder = new ProfileBuilder(['id', 'price', 'when', 'ok', 'name', 'blank'], 100);
  builder.addRow(['1', '10.5', '2026-01-02', 'true', 'Amer', '']);
  builder.addRow(['2', '11', '2026-02-03', 'false', 'Sara', '']);
  builder.addRow(['3', '12.25', '2026-03-04', 'yes', 'Omar', '']);
  const columns = builder.finish();
  assert.strictEqual(columns[0].type, 'integer');
  assert.strictEqual(columns[1].type, 'decimal');
  assert.strictEqual(columns[2].type, 'date');
  assert.strictEqual(columns[3].type, 'boolean');
  assert.strictEqual(columns[4].type, 'text');
  assert.strictEqual(columns[5].type, 'empty');
});

test('counts distinct values, empties and min/max', () => {
  const builder = new ProfileBuilder(['amount', 'city'], 100);
  builder.addRow(['5', 'Cairo']);
  builder.addRow(['', 'Giza']);
  builder.addRow(['12', 'Cairo']);
  builder.addRow(['-3', '']);
  const [amount, city] = builder.finish();
  assert.strictEqual(amount.nonEmpty, 3);
  assert.strictEqual(amount.empty, 1);
  assert.strictEqual(amount.distinct, 3);
  assert.strictEqual(amount.min, '-3');
  assert.strictEqual(amount.max, '12');
  assert.strictEqual(city.distinct, 2);
  assert.strictEqual(city.empty, 1);
});

test('stops counting distinct values at the cap', () => {
  const builder = new ProfileBuilder(['value'], 3);
  for (let i = 0; i < 50; i++) {
    builder.addRow([String(i)]);
  }
  const [value] = builder.finish();
  assert.strictEqual(value.distinctCapped, true);
  assert.ok(value.distinct <= 3);
});

test('a mostly numeric column with a few words stays text', () => {
  const builder = new ProfileBuilder(['mixed'], 100);
  for (let i = 0; i < 9; i++) {
    builder.addRow([String(i)]);
  }
  builder.addRow(['n/a']);
  builder.addRow(['n/a']);
  const [mixed] = builder.finish();
  assert.strictEqual(mixed.type, 'text');
});
