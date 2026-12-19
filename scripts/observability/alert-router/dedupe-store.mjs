import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

/**
 * @typedef {{ issueNumber: number; issueUrl?: string; lastActiveAt: number; resolved?: boolean }} ConfirmedRecord
 * @typedef {ConfirmedRecord & { pending?: never; marker?: never }} CompletedRecord
 * @typedef {{ lastActiveAt: number; pending: 'create'; marker: string; issueNumber?: never; issueUrl?: never; resolved?: never } | (ConfirmedRecord & { pending: 'resolve'; marker: string })} PendingRecord
 * @typedef {CompletedRecord | PendingRecord} AlertRecord
 */

export class AlertIncidentReconciliationRequired extends Error {
  constructor() {
    super('alert delivery requires reconciliation');
  }
}

export class AlertIncidentIntentNotDurable extends AlertIncidentReconciliationRequired {
  /** @param {string} marker */
  constructor(marker) {
    super();
    this.marker = marker;
  }
}

class DirectorySyncAfterRenameError extends Error {}

const markerFormat = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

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
      if (records.has(key) || !record || !Number.isFinite(record.lastActiveAt)) {
        throw new Error('Invalid alert incident record');
      }
      if (
        record.pending !== undefined &&
        ((record.pending !== 'create' && record.pending !== 'resolve') ||
          typeof record.marker !== 'string' ||
          !markerFormat.test(record.marker))
      ) {
        throw new Error('Invalid pending alert incident record');
      }
      if (record.pending === 'create') {
        if (
          record.issueNumber !== undefined ||
          record.issueUrl !== undefined ||
          record.resolved !== undefined
        ) {
          throw new Error('Invalid pending issue creation');
        }
        records.set(key, {
          lastActiveAt: record.lastActiveAt,
          pending: 'create',
          marker: record.marker,
        });
        continue;
      }
      if (
        !Number.isSafeInteger(record.issueNumber) ||
        record.issueNumber < 1 ||
        (record.issueUrl !== undefined && typeof record.issueUrl !== 'string') ||
        (record.resolved !== undefined && typeof record.resolved !== 'boolean') ||
        (record.pending === 'resolve' && record.resolved === true) ||
        (record.pending === undefined && record.marker !== undefined)
      ) {
        throw new Error('Invalid confirmed alert incident record');
      }
      /** @type {ConfirmedRecord} */
      const safe = { issueNumber: record.issueNumber, lastActiveAt: record.lastActiveAt };
      if (record.issueUrl !== undefined) safe.issueUrl = record.issueUrl;
      if (record.resolved !== undefined) safe.resolved = record.resolved;
      records.set(
        key,
        record.pending === 'resolve' ? { ...safe, pending: 'resolve', marker: record.marker } : safe
      );
    }
    return records;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
      return new Map();
    throw new Error('Alert incident state cannot be loaded safely');
  }
}

/**
 * @param {{ dedupeWindowMs?: number; stateFile?: string; syncDirectory?: typeof fsyncSync }} [options]
 */
export function createDedupeStore(options = {}) {
  const dedupeWindowMs = options.dedupeWindowMs ?? 15 * 60 * 1000;
  const records = readRecords(options.stateFile);
  const syncDirectory = options.syncDirectory ?? fsyncSync;
  let dirty = false;

  function flush() {
    const path = options.stateFile;
    if (path === undefined || !dirty) return;
    let tempDirectory;
    let tempFile;
    let ownsTempFile = false;
    let renamed = false;
    try {
      // The rename is atomic within this filesystem. Never reuse a previous
      // invocation's name or unlink anything outside our own private directory.
      tempDirectory = mkdtempSync(`${path}.tmp-`);
      tempFile = `${tempDirectory}/state`;
      const handle = openSync(tempFile, 'wx', 0o600);
      ownsTempFile = true;
      try {
        writeFileSync(handle, JSON.stringify([...records]));
        fsyncSync(handle);
      } finally {
        closeSync(handle);
      }
      const directory = openSync(dirname(path), 'r');
      try {
        renameSync(tempFile, path);
        renamed = true;
        // Sync the directory entry too, so systemd restart and host reboot
        // both retain an intent before any external operation is attempted.
        syncDirectory(directory);
      } finally {
        closeSync(directory);
      }
      dirty = false;
    } catch {
      if (renamed) throw new DirectorySyncAfterRenameError();
      throw new Error('Alert incident state cannot be saved safely');
    } finally {
      if (tempDirectory !== undefined) {
        try {
          if (!renamed && ownsTempFile && tempFile !== undefined) unlinkSync(tempFile);
        } catch {
          // A failed cleanup cannot prevent a later write with a fresh name.
        }
        try {
          rmdirSync(tempDirectory);
        } catch {
          // Leave unexpected contents alone. Do not mask the commit outcome.
        }
      }
    }
  }

  function save() {
    dirty = options.stateFile !== undefined;
    flush();
  }

  /**
   * @param {string} fingerprint
   * @returns {CompletedRecord | undefined}
   */
  function get(fingerprint) {
    flush();
    const record = records.get(fingerprint);
    if (record?.pending !== undefined) throw new AlertIncidentReconciliationRequired();
    return record;
  }

  /**
   * @param {string} fingerprint
   * @param {PendingRecord} intent
   * @param {CompletedRecord | undefined} previous
   */
  function persistIntent(fingerprint, intent, previous) {
    records.set(fingerprint, intent);
    try {
      save();
    } catch (error) {
      if (error instanceof DirectorySyncAfterRenameError) {
        // Rename already changed observable state. Keep the pending record
        // dirty for re-sync; neither this nor a replay may call GitHub.
        throw new AlertIncidentIntentNotDurable(intent.marker);
      }
      // The write failed before the atomic rename; no external request began.
      if (previous === undefined) records.delete(fingerprint);
      else records.set(fingerprint, previous);
      dirty = false;
      throw error;
    }
    return intent.marker;
  }

  return {
    get,
    /** @param {string} fingerprint @param {number} [now] */
    beginCreate(fingerprint, now = Date.now()) {
      const existing = get(fingerprint);
      return persistIntent(
        fingerprint,
        { pending: 'create', marker: randomUUID(), lastActiveAt: now },
        existing
      );
    },
    /** @param {string} fingerprint */
    beginResolve(fingerprint) {
      const existing = get(fingerprint);
      if (existing === undefined || existing.resolved) {
        throw new Error('No active incident to resolve');
      }
      return persistIntent(
        fingerprint,
        { ...existing, pending: 'resolve', marker: randomUUID() },
        existing
      );
    },
    /**
     * @param {string} fingerprint
     * @param {{ number: number; html_url?: string }} issue
     * @param {number} [now]
     */
    rememberActive(fingerprint, issue, now = Date.now()) {
      if (
        records.get(fingerprint)?.pending !== 'create' ||
        !Number.isSafeInteger(issue.number) ||
        issue.number < 1
      ) {
        throw new AlertIncidentReconciliationRequired();
      }
      /** @type {CompletedRecord} */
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
      const existing = get(fingerprint);
      if (existing !== undefined) {
        existing.lastActiveAt = now;
        save();
      }
    },
    /** @param {string} fingerprint */
    rememberResolved(fingerprint) {
      const existing = records.get(fingerprint);
      if (existing?.pending !== 'resolve') throw new AlertIncidentReconciliationRequired();
      records.set(fingerprint, {
        issueNumber: existing.issueNumber,
        lastActiveAt: existing.lastActiveAt,
        ...(existing.issueUrl === undefined ? {} : { issueUrl: existing.issueUrl }),
        resolved: true,
      });
      save();
    },
    /** @param {string} fingerprint @param {number} [now] @param {boolean} [stable] */
    shouldCreateActive(fingerprint, now = Date.now(), stable = false) {
      const existing = get(fingerprint);
      return existing === undefined || (!stable && now - existing.lastActiveAt > dedupeWindowMs);
    },
  };
}
