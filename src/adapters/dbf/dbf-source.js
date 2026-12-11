import { access, constants, readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { AdapterError } from '../../core/errors/AdapterError.js';

let DBFFile = null;
let DELETED = null;

async function loadDBFFile() {
  if (!DBFFile) {
    const module = await import('dbffile');
    DBFFile = module.DBFFile;
    DELETED = module.DELETED;
  }
  return DBFFile;
}

function resolveFilePath(directory, tableName) {
  if (typeof tableName !== 'string' || tableName.length === 0) {
    throw new AdapterError('Table name must be a non-empty string', { code: 'SEQ_DBF_INVALID_TABLE_NAME' });
  }
  const base = resolve(directory);
  const target = resolve(base, `${tableName}.dbf`);
  const relative = target.slice(base.length);
  if (relative.startsWith(`${sep}..`) || relative.startsWith('..') || target !== base + relative) {
    throw new AdapterError(`Table path escapes the configured directory: ${tableName}`, {
      code: 'SEQ_DBF_INVALID_PATH',
      details: { directory: base, table: tableName }
    });
  }
  return target;
}

const invalid = (message, tableName, path) => new AdapterError(message, {
  code: 'SEQ_DBF_INVALID_FILE',
  details: { table: tableName, path }
});

export async function readTable(config, tableName, options = {}) {
  const includeDeletedRecords = options.includeDeletedRecords ?? config.includeDeletedRecords ?? false;
  const path = resolveFilePath(config.directory, tableName);

  const content = await readFile(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    throw new AdapterError(`Cannot open DBF table "${tableName}": ${error.message}`, {
      code: 'SEQ_ADAPTER_TABLE_NOT_FOUND',
      details: { table: tableName, cause: error.message }
    });
  });

  if (content.length < 32) throw invalid('Incomplete DBF header.', tableName, path);
  const recordCount = content.readUInt32LE(4);
  const headerLength = content.readUInt16LE(8);
  const recordLength = content.readUInt16LE(10);
  if (headerLength < 33 || recordLength < 1 || headerLength + recordCount * recordLength > content.length) {
    throw invalid('DBF is truncated or declares invalid record lengths.', tableName, path);
  }

  const DBFFileClass = await loadDBFFile();
  const dbf = await DBFFileClass.open(path, {
    encoding: config.encoding,
    readMode: 'strict',
    includeDeletedRecords: true
  });

  const records = [];
  let recno = 0;
  for await (const row of dbf) {
    const marker = content[headerLength + recno * recordLength];
    recno++;
    const deleted = row[DELETED] === true;
    if (![0x20, 0x2a].includes(marker) || deleted !== (marker === 0x2a)) {
      throw invalid(`Invalid deletion marker or inconsistent physical position at RECNO ${recno}.`, tableName, path);
    }
    if (includeDeletedRecords || !deleted) {
      records.push({ recno, deleted, data: Object.fromEntries(Object.entries(row)) });
    }
  }

  if (recno !== recordCount) throw invalid('Could not read every physical DBF record.', tableName, path);
  if (!content.equals(await readFile(path))) {
    throw new AdapterError('DBF changed during reading.', { code: 'SEQ_DBF_SOURCE_CHANGED', details: { table: tableName, path } });
  }

  return {
    fields: dbf.fields.map(field => ({ ...field })),
    recordCount,
    languageDriver: content[29],
    records
  };
}

export { resolveFilePath };
