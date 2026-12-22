import { parentPort, workerData } from 'node:worker_threads';
import { Potion101JsTokenizer } from './cyclade1';

// One local task, no long-lived worker or persistent cache. The parent starts
// this only after checking the model and vocabulary digests.
if (parentPort && require.main === module) {
  const wd = workerData as string | { dir: string; vocabFileName?: string };
  const tokenizer = typeof wd === 'string'
    ? new Potion101JsTokenizer(wd)
    : new Potion101JsTokenizer(wd.dir, wd.vocabFileName);
  parentPort.postMessage(tokenizer, tokenizer.transferBuffers());
}
