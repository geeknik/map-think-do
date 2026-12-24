import assert from 'assert/strict';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import fs from 'fs/promises';
import path from 'path';
import { FileSystemStore } from '../src/memory/file-system-store.js';
import { MemoryUtils, StoredThought } from '../src/memory/memory-store.js';

export async function runFileSystemStoreTests(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'map-think-do-files-'));
  try {
    await testStorage(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function testStorage(dir: string): Promise<void> {
  const base = path.join(dir, 'plain');
  const store = new FileSystemStore(base, { encryptSensitiveData: false });

  const thought: StoredThought = {
    id: MemoryUtils.generateThoughtId(),
    thought: 'persist me',
    thought_number: 1,
    total_thoughts: 1,
    next_thought_needed: false,
    timestamp: new Date(),
    session_id: 's1',
    context: {},
  };

  await store.storeThought(thought);
  const storedRaw = await fs.readFile(path.join(base, 'thoughts', `${thought.id}.json`), 'utf8');
  assert.ok(storedRaw.includes('persist me'), 'file contains plaintext');

  const loaded = await store.getThought(thought.id);
  assert.deepEqual(loaded?.thought, 'persist me');

  // Re-open store to test persistence
  const store2 = new FileSystemStore(base, { encryptSensitiveData: false });
  const loaded2 = await store2.getThought(thought.id);
  assert.ok(loaded2, 'thought loaded after reopen');

  // Cleanup old thoughts
  const removed = await store2.cleanupOldThoughts(new Date(Date.now() + 1000));
  assert.equal(removed, 1);
  const missing = await store2.getThought(thought.id);
  assert.equal(missing, null);

  // Encryption check
  const baseEnc = path.join(dir, 'encrypted');
  const previousKey = process.env.MEMORY_STORE_KEY;
  let encStore: FileSystemStore;
  // The constructor reads the key synchronously. Restore it before yielding.
  try {
    delete process.env.MEMORY_STORE_KEY;
    assert.throws(
      () => new FileSystemStore(baseEnc, { encryptSensitiveData: true }),
      /MEMORY_STORE_KEY is required/,
      'encrypted store should fail closed without a key'
    );
    process.env.MEMORY_STORE_KEY = randomBytes(32).toString('hex');
    encStore = new FileSystemStore(baseEnc, { encryptSensitiveData: true });
  } finally {
    if (previousKey === undefined) delete process.env.MEMORY_STORE_KEY;
    else process.env.MEMORY_STORE_KEY = previousKey;
  }
  const secretThought = { ...thought, id: MemoryUtils.generateThoughtId(), thought: 'secret' };
  await encStore.storeThought(secretThought);
  const encRaw = await fs.readFile(
    path.join(baseEnc, 'thoughts', `${secretThought.id}.json`),
    'utf8'
  );
  assert.ok(!encRaw.includes('secret'), 'encrypted file should not contain plaintext');
  const decThought = await encStore.getThought(secretThought.id);
  assert.equal(decThought?.thought, 'secret');

  const traversalThought = {
    ...thought,
    id: '../escape',
    session_id: 'valid_session',
  };
  await assert.rejects(
    () => store2.storeThought(traversalThought),
    /Invalid thought id/,
    'thought IDs should reject traversal characters'
  );

  const traversalSessionThought = {
    ...thought,
    id: MemoryUtils.generateThoughtId(),
    session_id: '../escape',
  };
  await assert.rejects(
    () => store2.storeThought(traversalSessionThought),
    /Invalid session id/,
    'session IDs should reject traversal characters'
  );

  console.log('✅ file-system-store tests passed');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runFileSystemStoreTests().catch(err => {
    console.error('💥 file-system-store tests failed', err);
    process.exit(1);
  });
}
