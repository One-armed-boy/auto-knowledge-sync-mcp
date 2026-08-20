import { isAbsolute } from 'node:path';
import { lstat, readFile } from 'node:fs/promises';

import { parse } from 'yaml';
import { z } from 'zod';

import type {
  ScannableArtifact,
  SecurityFinding,
  SourceContext,
} from '../../domain/types.js';
import type { PrivacyScanner } from '../../ports/privacy-scanner.js';
import { BasicPrivacyScanner } from './basic-privacy-scanner.js';

const policySchema = z
  .object({
    schema_version: z.literal(1),
    deny_exact: z.array(z.string().min(3).max(256)).max(100).default([]),
    deny_regex: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u).max(64),
            pattern: z.string().min(1).max(200),
            flags: z.string().regex(/^(?!.*(.).*\1)[iu]*$/u).default('u'),
          })
          .strict(),
      )
      .max(50)
      .default([]),
  })
  .strict();

export class FilePrivacyScanner implements PrivacyScanner {
  #cached:
    | { readonly identity: string; readonly scanner: BasicPrivacyScanner }
    | undefined;

  public constructor(private readonly policyPath: string | undefined) {
    if (policyPath !== undefined && !isAbsolute(policyPath)) {
      throw new Error('The privacy rules file path must be absolute.');
    }
  }

  public async scan(
    artifact: ScannableArtifact,
    sourceContext: SourceContext,
  ): Promise<readonly SecurityFinding[]> {
    return (await this.scanner()).scan(artifact, sourceContext);
  }

  private async scanner(): Promise<BasicPrivacyScanner> {
    if (this.policyPath === undefined) return new BasicPrivacyScanner();
    const metadata = await lstat(this.policyPath);
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 64 * 1024) {
      throw new Error('The privacy rules file is not a bounded regular file.');
    }
    const identity = `${String(metadata.dev)}:${String(metadata.ino)}:${String(metadata.size)}:${String(metadata.mtimeMs)}`;
    if (this.#cached?.identity === identity) return this.#cached.scanner;

    const parsed = policySchema.parse(parse(await readFile(this.policyPath, 'utf8')));
    const patterns = parsed.deny_regex.map((rule) => {
      assertBoundedRegex(rule.pattern);
      const flags = rule.flags.includes('u') ? rule.flags : `${rule.flags}u`;
      return { id: rule.id, pattern: new RegExp(rule.pattern, flags) };
    });
    const scanner = new BasicPrivacyScanner({ exactTokens: parsed.deny_exact, patterns });
    this.#cached = { identity, scanner };
    return scanner;
  }
}

function assertBoundedRegex(pattern: string): void {
  if (/\\[1-9]/u.test(pattern) || /\([^)]*[+*][^)]*\)[+*{]/u.test(pattern)) {
    throw new Error('The privacy deny regex contains an unsafe backreference or nested repetition.');
  }
}
