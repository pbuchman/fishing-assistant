import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

/**
 * @typedef {{ issueNumber: number; issueUrl?: string; lastActiveAt: number; resolved?: boolean }} AlertRecord
 */

/**
 * @param {string | undefined} path
 * @returns {Map<string, AlertRecord>}
 */
function readRecords(path) {
  if (path === undefined) return new Map();
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid?.()) {
      throw new Error('Alert incident state must be an owner-only regular file');
    }
    const source = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(source)) throw new Error('Invalid alert incident state');
    /** @type {Map<string, AlertRecord>} */
    const records = new Map();
    for (const entry of source) {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string') {
        throw new Error('Invalid alert incident entry');
      }
      const [key, record] = entry;
      if (
        records.has(key) ||
        !record ||
        !Number.isSafeInteger(record.issueNumber) ||
        record.issueNumber < 1 ||
        !Number.isFinite(record.lastActiveAt) ||
        (record.issueUrl !== undefined && typeof record.issueUrl !== 'string') ||
        (record.resolved !== undefined && typeof record.resolved !== 'boolean')
      ) {
        throw new Error('Invalid alert incident record');
      }
      const safe = { issueNumber: record.issueNumber, lastActiveAt: record.lastActiveAt };
      if (record.issueUrl !== undefined) Object.assign(safe, { issueUrl: record.issueUrl });
      if (record.resolved !== undefined) Object.assign(safe, { resolved: record.resolved });
      records.set(key, safe);
    }
    return records;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
      return new Map();
    throw new Error('Alert incident state cannot be loaded safely');
  }
}

/**
 * @param {{ dedupeWindowMs?: number; stateFile?: string }} [options]
 */
export function createDedupeStore(options = {}) {
  const dedupeWindowMs = options.dedupeWindowMs ?? 15 * 60 * 1000;
  const records = readRecords(options.stateFile);
  let dirty = false;

  function flush() {
    const path = options.stateFile;
    if (path === undefined || !dirty) return;
    try {
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify([...records]), { mode: 0o600, flag: 'wx', flush: true });
      renameSync(tmp, path);
      dirty = false;
    } catch {
      throw new Error('Alert incident state cannot be saved safely');
    }
  }

  function save() {
    dirty = options.stateFile !== undefined;
    flush();
  }

  return {
    /** @param {string} fingerprint */
    get(fingerprint) {
      flush();
      return records.get(fingerprint);
    },
    /**
     * @param {string} fingerprint
     * @param {{ number: number; html_url?: string }} issue
     * @param {number} [now]
     */
    rememberActive(fingerprint, issue, now = Date.now()) {
      /** @type {AlertRecord} */
      const record = {
        issueNumber: issue.number,
        lastActiveAt: now,
      };

      if (issue.html_url !== undefined) record.issueUrl = issue.html_url;
      records.set(fingerprint, record);
      save();
    },
    /** @param {string} fingerprint @param {number} [now] */
    rememberDuplicate(fingerprint, now = Date.now()) {
      const existing = records.get(fingerprint);
      if (existing !== undefined) {
        existing.lastActiveAt = now;
        save();
      }
    },
    /** @param {string} fingerprint */
    rememberResolved(fingerprint) {
      const existing = records.get(fingerprint);
      if (existing !== undefined) {
        existing.resolved = true;
        save();
      }
    },
    /** @param {string} fingerprint @param {number} [now] @param {boolean} [stable] */
    shouldCreateActive(fingerprint, now = Date.now(), stable = false) {
      flush();
      const existing = records.get(fingerprint);
      return existing === undefined || (!stable && now - existing.lastActiveAt > dedupeWindowMs);
    },
  };
}
