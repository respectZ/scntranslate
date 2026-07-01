/**
 * Batching utility — split an array of items into consecutive fixed-size
 * groups.  The last group may be smaller than `batchSize`.
 *
 * Returns an empty array for empty input.
 */
export function chunkForBatches<T>(items: T[], batchSize: number): T[][] {
  if (items.length === 0) return [];

  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    batches.push(items.slice(i, i + batchSize));
  }
  return batches;
}
