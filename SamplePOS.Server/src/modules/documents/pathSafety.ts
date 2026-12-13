import path from 'path';

/**
 * Ensure resolved file path stays inside the upload root (path jail).
 */
export function assertPathInsideRoot(rootDir: string, candidatePath: string): string {
  const root = path.resolve(rootDir);
  const resolved = path.resolve(candidatePath);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Document path escapes upload root');
  }
  return resolved;
}

/**
 * Resolve a relative storage path against upload root with jail check.
 */
export function resolveSafeDocumentPath(uploadDir: string, relativePath: string): string {
  if (!relativePath || relativePath.includes('\0')) {
    throw new Error('Invalid document path');
  }
  const normalizedRel = relativePath.replace(/\\/g, '/');
  if (normalizedRel.startsWith('/') || /^[a-zA-Z]:/.test(normalizedRel)) {
    throw new Error('Absolute document paths are not allowed');
  }
  const joined = path.join(uploadDir, normalizedRel);
  return assertPathInsideRoot(uploadDir, joined);
}
