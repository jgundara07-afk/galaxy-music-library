import fs from 'node:fs';
import path from 'node:path';

export function safeUnlink(filePath) {
  if (!filePath) return;
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // best effort
  }
}

export function safeUnlinkDir(dirPath) {
  if (!dirPath) return;
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
    // best effort
  }
}

export function moveFileSync(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error;
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
  }
}

export function moveFileWithRollback(from, to) {
  moveFileSync(from, to);
  return () => {
    try {
      if (fs.existsSync(to) && !fs.existsSync(from)) {
        fs.mkdirSync(path.dirname(from), { recursive: true });
        moveFileSync(to, from);
      }
    } catch {
      // best effort rollback
    }
  };
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}
