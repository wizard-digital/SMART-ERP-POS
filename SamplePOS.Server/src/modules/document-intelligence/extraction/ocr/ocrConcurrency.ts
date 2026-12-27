import fs from 'fs';
import os from 'os';

function readLimit(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
}

/** Parallel OCR engines, bounded by the CPUs and memory available to this process or container. */
export function ocrConcurrency(): number {
  const configured = Number(process.env.DOCINT_OCR_CONCURRENCY);
  if (Number.isInteger(configured) && configured >= 1) return Math.min(configured, 4);

  let cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  const cpuMax = readLimit('/sys/fs/cgroup/cpu.max');
  if (cpuMax) {
    const [quota, period] = cpuMax.split(/\s+/).map(Number);
    if (quota! > 0 && period! > 0) cpus = Math.min(cpus, quota! / period!);
  } else {
    const quota = Number(readLimit('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'));
    const period = Number(readLimit('/sys/fs/cgroup/cpu/cpu.cfs_period_us'));
    if (quota > 0 && period > 0) cpus = Math.min(cpus, quota / period);
  }

  let memory = os.totalmem();
  for (const file of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    const limit = Number(readLimit(file));
    if (limit > 0) memory = Math.min(memory, limit);
  }
  const gb = 1024 ** 3;
  const byMemory = memory < 1.5 * gb ? 1 : memory < 3 * gb ? 2 : 3;
  // Leave capacity for API requests on small machines.
  const byCpu = cpus < 2 ? 1 : cpus < 4 ? 2 : 3;
  return Math.max(1, Math.min(byMemory, byCpu));
}
