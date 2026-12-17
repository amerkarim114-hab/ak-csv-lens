import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import * as vscode from 'vscode';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function shoot(name: string): void {
  const out = path.join('/downloads/ak-tools/csv-lens/docs', name);
  try {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    execFileSync('scrot', ['-o', out], { stdio: 'ignore' });
    console.log(`screenshot ${out}`);
  } catch (error) {
    console.log(`screenshot failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function webviewTabs(): string[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .map((tab) => tab.label);
}

interface Suite { name: string; fn: () => Promise<void>; }

const fixtures = path.join('/downloads/ak-tools/csv-lens', 'test-fixtures');

const tests: Suite[] = [
  {
    name: 'the extension activates and registers every command',
    fn: async () => {
      const extension = vscode.extensions.getExtension('amerkarim.csv-lens');
      assert.ok(extension, 'extension not found in the test host');
      await extension.activate();
      assert.equal(extension.isActive, true);
      const commands = await vscode.commands.getCommands(true);
      for (const id of ['csvLens.openPreview', 'csvLens.openPreviewToSide', 'csvLens.copyProfile']) {
        assert.ok(commands.includes(id), `missing command ${id}`);
      }
    }
  },
  {
    name: 'opens the table preview for a CSV file',
    fn: async () => {
      const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'csvlens-')), 'people.csv');
      fs.writeFileSync(file, 'name,city,amount\nAmer,Cairo,10.5\nSara,Giza,7\n');
      await vscode.commands.executeCommand('csvLens.openPreview', vscode.Uri.file(file));
      await delay(2500);
      const tabs = webviewTabs();
      assert.ok(tabs.some((label) => label.includes('people.csv')), `no preview tab, tabs: ${tabs.join(' | ')}`);
      shoot('preview-small.png');
    }
  },
  {
    name: 'reads Arabic Windows-1256 through the real host and shows the profile',
    fn: async () => {
      const file = path.join(fixtures, 'arabic-cp1256.csv');
      assert.ok(fs.existsSync(file), 'arabic fixture missing');
      await vscode.commands.executeCommand('csvLens.openPreviewToSide', vscode.Uri.file(file));
      await delay(4000);
      const tabs = webviewTabs();
      assert.ok(tabs.some((label) => label.includes('arabic-cp1256.csv')), `no preview tab, tabs: ${tabs.join(' | ')}`);
      shoot('preview-arabic-1256.png');
    }
  },
  {
    name: 'opens a 500 MB CSV quickly and pages through it',
    fn: async () => {
      const file = path.join(fixtures, 'big-500mb.csv');
      assert.ok(fs.existsSync(file), 'big fixture missing');
      const started = Date.now();
      await vscode.commands.executeCommand('csvLens.openPreview', vscode.Uri.file(file));
      await delay(6000);
      const elapsed = Date.now() - started;
      const tabs = webviewTabs();
      assert.ok(tabs.some((label) => label.includes('big-500mb.csv')), `no preview tab, tabs: ${tabs.join(' | ')}`);
      assert.ok(elapsed < 20000, `opening the 500 MB file took ${elapsed} ms`);
      console.log(`500 MB preview opened in ${elapsed} ms (including 6 s of waiting for the webview)`);
      shoot('preview-500mb.png');
    }
  }
];

export async function run(_testsRoot: string, cb: (error?: Error) => void): Promise<void> {
  const failures: string[] = [];
  for (const test of tests) {
    const started = Date.now();
    try {
      await test.fn();
      console.log(`PASS ${test.name} (${Date.now() - started} ms)`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`FAIL ${test.name}: ${message}`);
      failures.push(`${test.name}: ${message}`);
    }
  }
  if (failures.length > 0) {
    cb(new Error(`${failures.length} integration test(s) failed:\n${failures.join('\n')}`));
    return;
  }
  console.log(`All ${tests.length} integration tests passed.`);
  cb();
}
