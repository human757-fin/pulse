import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function moduleExports(path) {
  const context = { exports: {}, Uint8Array, Number, Error };
  vm.createContext(context);
  vm.runInContext(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
  return context.exports;
}

test('five simultaneous downloads all write their own bytes through serialized saves', async () => {
  const { TaskQueue } = moduleExports('../src/task-queue.ts');
  const { writeDownload } = moduleExports('../src/download-save.ts');
  const transfers = new TaskQueue(2), saves = new TaskQueue(1);
  let activeTransfers = 0, maxTransfers = 0, activeSaves = 0, maxSaves = 0;
  const outputs = new Map();
  await Promise.all(Array.from({ length: 5 }, (_, index) => transfers.run(async () => {
    activeTransfers++; maxTransfers = Math.max(maxTransfers, activeTransfers);
    try {
      const original = new Uint8Array(300000 + index).fill(index + 17);
      await new Promise(resolve => setTimeout(resolve, 1));
      await saves.run(async () => {
        activeSaves++; maxSaves = Math.max(maxSaves, activeSaves);
        const parts = [];
        let closed = false;
        try {
          await writeDownload(new Blob([original]), {
            write: async bytes => { const length = Math.min(bytes.length, 32000); parts.push(Buffer.from(bytes.subarray(0, length))); return length; },
            close: async () => { closed = true; },
          });
          assert.equal(closed, true, 'completion waits for the file to close');
          const written = Buffer.concat(parts);
          assert.deepEqual(written, Buffer.from(original));
          outputs.set(index, written);
        } finally { activeSaves--; }
      });
    } finally { activeTransfers--; }
  })));
  assert.equal(outputs.size, 5);
  assert.equal(maxTransfers, 2);
  assert.equal(maxSaves, 1);
});

test('one failed save closes its handle and does not stop later downloads', async () => {
  const { TaskQueue } = moduleExports('../src/task-queue.ts');
  const { writeDownload } = moduleExports('../src/download-save.ts');
  const saves = new TaskQueue(1);
  const closed = [];
  const results = await Promise.allSettled(Array.from({ length: 5 }, (_, index) => saves.run(async () => {
    await writeDownload(new Blob([new Uint8Array([index])]), {
      write: async bytes => { if (index === 1) throw new Error('Disk unavailable'); return bytes.length; },
      close: async () => { closed.push(index); },
    });
  })));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 4);
  assert.equal(results[1].status, 'rejected');
  assert.deepEqual(closed, [0, 1, 2, 3, 4]);
});

test('zero-byte writes and close errors are failures, not completed downloads', async () => {
  const { writeDownload } = moduleExports('../src/download-save.ts');
  let closed = false;
  await assert.rejects(writeDownload(new Blob(['data']), { write: async () => 0, close: async () => { closed = true; } }));
  assert.equal(closed, true);
  await assert.rejects(writeDownload(new Blob(['data']), { write: async bytes => bytes.length, close: async () => { throw new Error('Close failed'); } }), /Close failed/);
});
