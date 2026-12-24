/**
 * @fileoverview Manages storing and retrieving prompt argument values.
 *
 * This provides persistence for prompt arguments between sessions,
 * allowing users to avoid repetitive entry of common values.
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';
import { PROMPT_VALUES_FILE } from '../utils/config.js';
import { safeJoin } from '../utils/path-validator.js';

// Structure for stored prompt values
interface StoredPromptValues {
  global: Record<string, string>;
  prompts: Record<string, Record<string, string>>;
}

/**
 * Manages the storage and retrieval of prompt argument values.
 */
export class PromptValueManager {
  private static readonly MAX_FILE_BYTES = 256 * 1024;
  private static readonly MAX_STORED_VALUE_LENGTH = 4096;
  private static readonly GLOBAL_PERSISTED_ARGUMENTS = new Set(['working_directory']);
  private static readonly PROMPT_PERSISTED_ARGUMENTS = new Set(['language']);
  private readonly valuesFilePath: string;
  private canPersist = true;
  private values: StoredPromptValues;

  /**
   * Creates a new PromptValueManager.
   *
   * @param configDir The directory where configuration files are stored
   */
  constructor(configDir: string) {
    this.valuesFilePath = safeJoin(configDir, path.basename(PROMPT_VALUES_FILE));
    this.values = this.loadValues();
  }

  private loadValues(): StoredPromptValues {
    try {
      // Reject links and special files before opening, including on platforms
      // without O_NOFOLLOW. Verify the open descriptor as well.
      if (!fs.lstatSync(this.valuesFilePath).isFile()) {
        throw new Error('Expected a regular prompt values file');
      }
      const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
      const fd = fs.openSync(this.valuesFilePath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
      try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.size > PromptValueManager.MAX_FILE_BYTES) {
          throw new Error('Invalid prompt values file');
        }
        const content = Buffer.alloc(stat.size);
        if (fs.readSync(fd, content) !== stat.size) {
          throw new Error('Incomplete prompt values file');
        }
        return this.sanitizeLoadedValues(JSON.parse(content.toString('utf8')));
      } finally {
        fs.closeSync(fd);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Leave inaccessible or invalid files untouched.
        this.canPersist = false;
        console.error('Cannot load prompt values. Using in-memory settings.');
      }
      return { global: {}, prompts: Object.create(null) };
    }
  }

  private sanitizeLoadedValues(input: unknown): StoredPromptValues {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Invalid prompt values');
    }

    const raw = input as {
      global?: unknown;
      prompts?: unknown;
    };

    const sanitized: StoredPromptValues = {
      global: this.filterStoredRecord(raw.global, PromptValueManager.GLOBAL_PERSISTED_ARGUMENTS),
      prompts: Object.create(null),
    };

    if (raw.prompts && typeof raw.prompts === 'object' && !Array.isArray(raw.prompts)) {
      for (const [promptName, promptValues] of Object.entries(raw.prompts)) {
        sanitized.prompts[promptName] = this.filterStoredRecord(
          promptValues,
          PromptValueManager.PROMPT_PERSISTED_ARGUMENTS
        );
      }
    }

    return sanitized;
  }

  private filterStoredRecord(
    value: unknown,
    allowedKeys: ReadonlySet<string>
  ): Record<string, string> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {};
    }

    const sanitized: Record<string, string> = {};
    for (const [key, entryValue] of Object.entries(value)) {
      if (!allowedKeys.has(key) || typeof entryValue !== 'string') {
        continue;
      }

      const trimmed = entryValue.trim();
      if (trimmed.length === 0 || trimmed.length > PromptValueManager.MAX_STORED_VALUE_LENGTH) {
        continue;
      }

      sanitized[key] = trimmed;
    }

    return sanitized;
  }

  // applyPrompt is synchronous. Publish a complete snapshot before returning so a
  // new manager never sees a pending write or a partially truncated file.
  private saveValues(content: string): void {
    const dir = path.dirname(this.valuesFilePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temporary = safeJoin(dir, `.prompt-values-${randomUUID()}.tmp`);
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(fd, content);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temporary, this.valuesFilePath);
    } catch (error) {
      fs.rmSync(temporary, { force: true });
      throw error;
    }
  }

  /**
   * Gets stored argument values for a prompt.
   *
   * @param promptName The name of the prompt
   * @returns An object with stored argument values
   */
  getStoredValues(promptName: string): Record<string, string> {
    // Start with global values
    const result: Record<string, string> = { ...this.values.global };

    // Add prompt-specific values if they exist
    if (this.values.prompts[promptName]) {
      Object.assign(result, this.values.prompts[promptName]);
    }

    return result;
  }

  /**
   * Updates stored values with the new values provided.
   *
   * @param promptName The name of the prompt
   * @param args The argument values to store
   */
  updateStoredValues(promptName: string, args: Record<string, string>): void {
    const global = this.filterStoredRecord(args, PromptValueManager.GLOBAL_PERSISTED_ARGUMENTS);
    const local = this.filterStoredRecord(args, PromptValueManager.PROMPT_PERSISTED_ARGUMENTS);
    const current = this.getStoredValues(promptName);
    if (Object.entries({ ...global, ...local }).every(([key, value]) => current[key] === value)) {
      return;
    }

    const next: StoredPromptValues = {
      global: { ...this.values.global, ...global },
      prompts: Object.assign(Object.create(null), this.values.prompts),
    };
    if (Object.keys(local).length > 0) {
      next.prompts[promptName] = { ...next.prompts[promptName], ...local };
    }

    const content = JSON.stringify(next, null, 2);
    if (Buffer.byteLength(content) > PromptValueManager.MAX_FILE_BYTES) {
      console.error('Prompt values exceed the storage limit. Skipping update.');
      return;
    }
    this.values = next;
    if (!this.canPersist) return;

    try {
      this.saveValues(content);
    } catch {
      console.error('Cannot save prompt values. Changes are in memory only.');
    }
  }
}
