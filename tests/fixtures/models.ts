import * as fs from 'node:fs';
import * as path from 'node:path';
import { defaultCycladeHomeDir } from '@cyclade/engine';

/** Share the parent process's model pack without sharing its registry or client files. */
export function linkModelsForTest(isolatedHome: string): void {
  const source = path.join(defaultCycladeHomeDir(), 'models');
  const target = path.join(isolatedHome, 'models');
  if (fs.existsSync(source) && !fs.existsSync(target)) {
    fs.symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir');
  }
}
