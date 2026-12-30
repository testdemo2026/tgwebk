export const MIB = 1024 * 1024;

export type ParallelDownload = {
  threads: number,
  resume?: boolean,
  pool?: number,
  outputName?: string,
  partSize: number,
  target?: FileSystemFileHandle,
  externalCache?: boolean
};

export function parallelism(size: number, threads: number) {
  const max = size < MIB ? 1 : size < 5 * MIB ? 2 : size < 20 * MIB ? 4 : size < 50 * MIB ? 8 : threads;
  return Math.min(threads, max);
}
