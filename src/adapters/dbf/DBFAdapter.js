import { BaseAdapter } from '../BaseAdapter.js';
import { AdapterError } from '../../core/errors/AdapterError.js';
import { access, constants } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DBFDDL } from './DBFDDL.js';
import { DBFDML } from './DBFDML.js';
import { DBFDCL } from './DBFDCL.js';
import { DBFTCL } from './DBFTCL.js';

let DBFFile = null;

async function loadDBFFile() {
  if (!DBFFile) {
    const module = await import('dbffile');
    DBFFile = module.DBFFile;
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
    this.options.directory = resolve(options.directory);
    this.options.encoding = options.encoding ?? 'ISO-8859-1';
    this.options.includeDeletedRecords = options.includeDeletedRecords ?? false;
    this.ddl = new DBFDDL(this);
    this.dml = new DBFDML(this);
    this.dcl = new DBFDCL(this);
    this.tcl = new DBFTCL(this);
  }

  get capabilities() {
    return {
      ...super.capabilities,
      writable: false,
      addColumn: false,
      addIndex: false,
      addConstraint: false,
      expressions: false,
      transactions: false
    };
  }

  async connect() {
    try {
      await access(this.options.directory, constants.R_OK);
    } catch (error) {
      throw new AdapterError(`DBF directory not accessible: ${this.options.directory}`, {
        code: 'SEQ_DBF_DIRECTORY_NOT_FOUND',
        details: { directory: this.options.directory, cause: error.message }
      });
    }
    await loadDBFFile();
    this._log('info', { type: 'connection', operation: 'connect', message: 'conectado', directory: this.options.directory });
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
    this._log('info', { type: 'connection', operation: 'disconnect', message: 'desconectado', directory: this.options.directory });
  }

  async inspectDatabase() {
    const tables = await this.ddl.listTables();
    return { tables };
  }

  mapDataType(dataType) {
    return dataType?.toString?.() || String(dataType);
  }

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
}
