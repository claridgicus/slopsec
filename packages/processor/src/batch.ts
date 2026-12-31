import path from "node:path";
import type { FileRecord } from "@slopsec/core";

const DEFAULT_BATCH_SIZE = 5;

/**
 * Groups file records by directory, then splits into batches of at most `maxSize`.
 * Files in the same directory are likely related and benefit from shared context.
 */
export function batchFiles(
  records: FileRecord[],
  maxSize: number = DEFAULT_BATCH_SIZE,
): FileRecord[][] {
  // A flag that didn't parse arrives as NaN; 0 or less would never advance.
  const size = Math.max(1, Math.floor(maxSize) || DEFAULT_BATCH_SIZE);

  // Group by directory
  const byDir = new Map<string, FileRecord[]>();
  for (const r of records) {
    const dir = path.dirname(r.filePath);
    const group = byDir.get(dir) ?? [];
    group.push(r);
    byDir.set(dir, group);
  }

  // Split groups that exceed the size, merge small groups
  const batches: FileRecord[][] = [];
  let currentBatch: FileRecord[] = [];

  for (const group of byDir.values()) {
    if (group.length >= size) {
      for (let i = 0; i < group.length; i += size) {
        batches.push(group.slice(i, i + size));
      }
    } else if (currentBatch.length + group.length > size) {
      if (currentBatch.length > 0) {
        batches.push(currentBatch);
      }
      currentBatch = [...group];
    } else {
      currentBatch.push(...group);
    }
  }

  if (currentBatch.length > 0) {
    batches.push(currentBatch);
  }

  return batches;
}
