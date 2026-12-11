import { BaseAdapter } from '../BaseAdapter.js';
import { AdapterError } from '../../core/errors/AdapterError.js';
import { access, constants, readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { DBFDDL } from './DBFDDL.js';
import { DBFDML } from './DBFDML.js';
import { DBFDCL } from './DBFDCL.js';
import { DBFTCL } from './DBFTCL.js';

let DBFFile = null;
let DELETED;

async function loadDBFFile() {
  if (!DBFFile) {
    const module = await import('dbffile');
    DBFFile = module.DBFFile;
    DELETED = module.DELETED;
  }
  return DBFFile;
}

export class DBFAdapter extends BaseAdapter {
  static defaultNaming = {
    tables: undefined,
    columns: undefined,
    prefix: undefined,
    caseStyle: undefined,
    maxLength: 50
  };

  constructor(options = {}) {
    if (!options.directory) {
      throw new AdapterError('DBFAdapter requires a "directory" option', {
        code: 'SEQ_DBF_MISSING_DIRECTORY'
      });
    }
    super({ fkStrategy: 'none', ...options });
    this.directory = resolve(options.directory);
    this.encoding = options.encoding ?? 'ISO-8859-1';
    this.includeDeletedRecords = options.includeDeletedRecords ?? false;
    this.ddl = new DBFDDL(this);
    this.dml = new DBFDML(this);
    this.dcl = new DBFDCL(this);
    this.tcl = new DBFTCL(this);
  }

  async connect() {
    try {
      await access(this.directory, constants.R_OK);
    } catch (error) {
      throw new AdapterError(`DBF directory not accessible: ${this.directory}`, {
        code: 'SEQ_DBF_DIRECTORY_NOT_FOUND',
        details: { directory: this.directory, cause: error.message }
      });
    }
    await loadDBFFile();
    this._log('info', { type: 'connection', operation: 'connect', message: 'conectado', directory: this.directory });
  }

  async authenticate() {
    await this.connect();
    return true;
  }

  async validateDependencies() {
    await loadDBFFile();
    return true;
  }

  async initialize() {
    await this.connect();
  }

  async close() {
    this._log('info', { type: 'connection', operation: 'disconnect', message: 'desconectado', directory: this.directory });
  }

  async inspectDatabase() {
    const tables = await this.ddl.listTables();
    return { tables };
  }

  /** Read a DBF snapshot with physical record numbers and deletion flags. */
  async readTable(tableName, { includeDeletedRecords = this.includeDeletedRecords } = {}) {
    const path = this.resolveFilePath(tableName);
    const content = await readFile(path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      throw new AdapterError(`Cannot open DBF table "${tableName}": ${error.message}`, {
        code: 'SEQ_ADAPTER_TABLE_NOT_FOUND', details: { table: tableName, cause: error.message }
      });
    });
    const invalid = message => new AdapterError(message, {
      code: 'SEQ_DBF_INVALID_FILE', details: { table: tableName, path }
    });
    if (content.length < 32) throw invalid('Incomplete DBF header.');
    const recordCount = content.readUInt32LE(4);
    const headerLength = content.readUInt16LE(8);
    const recordLength = content.readUInt16LE(10);
    if (headerLength < 33 || recordLength < 1 || headerLength + recordCount * recordLength > content.length) {
      throw invalid('DBF is truncated or declares invalid record lengths.');
    }
    const DBFFileClass = await loadDBFFile();
    // Read every physical row so filtering deleted rows never renumbers RECNO.
    const dbf = await DBFFileClass.open(path, {
      encoding: this.encoding, readMode: 'strict', includeDeletedRecords: true
    });
    const records = [];
    let recno = 0;
    for await (const row of dbf) {
      const marker = content[headerLength + recno * recordLength];
      recno++;
      const deleted = row[DELETED] === true;
      if (![0x20, 0x2a].includes(marker) || deleted !== (marker === 0x2a)) {
        throw invalid(`Invalid deletion marker or inconsistent physical position at RECNO ${recno}.`);
      }
      if (includeDeletedRecords || !deleted) {
        records.push({ recno, deleted, data: Object.fromEntries(Object.entries(row)) });
      }
    }
    if (recno !== recordCount) throw invalid('Could not read every physical DBF record.');
    if (!content.equals(await readFile(path))) {
      throw new AdapterError('DBF changed during reading.', { code: 'SEQ_DBF_SOURCE_CHANGED', details: { table: tableName, path } });
    }
    return { fields: dbf.fields.map(field => ({ ...field })), recordCount, languageDriver: content[29], records };
  }

  mapDataType(dataType) {
    return dataType?.toString?.() || String(dataType);
  }

  cloneRecord(record) {
    return { ...record };
  }

  /**
   * Normalizes a model tableName to the DBF file stem.
   * Accepts 'CLIENTES' or 'CLIENTES.dbf' -> returns 'CLIENTES'.
   * @param {import('../../core/Model.js').Model} modelClass
   * @returns {string}
   */
  resolveTableName(modelClass) {
    if (modelClass.tableName != null) {
      let name = String(modelClass.tableName);
      if (name.toLowerCase().endsWith('.dbf')) {
        name = name.slice(0, -4);
      }
      return name;
    }
    return super.resolveTableName(modelClass);
  }

  /**
   * Resolves the physical .dbf file path for a logical table name.
   * Ensures the resolved path stays inside the configured directory.
   * @param {string} tableName - Logical table name (stem, without extension)
   * @returns {string}
   */
  resolveFilePath(tableName) {
    if (typeof tableName !== 'string' || tableName.length === 0) {
      throw new AdapterError('Table name must be a non-empty string', { code: 'SEQ_DBF_INVALID_TABLE_NAME' });
    }
    const base = resolve(this.directory);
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
}
