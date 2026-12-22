import { createHash } from 'node:crypto';
import type { Tensor } from 'onnxruntime-node';
import type { Cyclade1Perception } from './cyclade1-types';

// Hash the actual ONNX feeds, including their boundaries, after tokenization,
// crop selection and neighbor construction. New model inputs are covered too.
export function fingerprintFeeds(feeds: Record<string, Tensor>): string {
  const hash = createHash('sha256');
  for (const [name, tensor] of Object.entries(feeds)) {
    const data = tensor.data;
    if (!ArrayBuffer.isView(data)) throw new TypeError('Expected numeric Cyclade-1 input');
    hash.update(JSON.stringify([name, tensor.type, tensor.dims, data.byteLength]));
    hash.update(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }
  return hash.digest('hex');
}

// SDK callers own their arrays and can change or transfer them between reads.
// A small receipt avoids retaining another copy of the embeddings per page.
function fingerprintOutput(output: Cyclade1Perception): string {
  const hash = createHash('sha256');
  for (const [name, data] of Object.entries(output)) {
    if (name === 'inferMs' || name === 'reused') continue;
    if (ArrayBuffer.isView(data)) {
      hash.update(JSON.stringify([name, data.constructor.name, data.byteLength]));
      hash.update(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    } else {
      hash.update(JSON.stringify([name, data]));
    }
  }
  return hash.digest('hex');
}

/** One engine. A page can only nominate its own preceding perception. */
export class ObservationReuse {
  private readonly receipts = new WeakMap<Cyclade1Perception, { input: string; output: string }>();

  remember(input: string, value: Cyclade1Perception): void {
    this.receipts.set(value, { input, output: fingerprintOutput(value) });
  }

  restore(input: string, previous: Cyclade1Perception): Cyclade1Perception | undefined {
    const receipt = this.receipts.get(previous);
    if (!receipt || receipt.input !== input) return;
    try {
      // Copy each tensor directly, avoiding a second serialization buffer for
      // large pages. Verify the resulting bytes before returning any of them.
      const copy = { ...previous };
      const fields: Record<string, unknown> = copy;
      for (const [name, data] of Object.entries(copy)) {
        if (data instanceof Float32Array) fields[name] = new Float32Array(data);
        else if (data instanceof Int32Array) fields[name] = new Int32Array(data);
        else if (typeof data !== 'number' && typeof data !== 'boolean') return;
      }
      if (fingerprintOutput(copy) !== receipt.output) return;
      copy.reused = true;
      this.receipts.set(copy, receipt);
      return copy;
    } catch {
      // A caller may have transferred a buffer to another worker.
      return;
    }
  }
}
