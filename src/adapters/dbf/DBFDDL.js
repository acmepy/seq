import { DDLAbstract } from '../abstract/DDLAbstract.js';
import { AdapterError } from '../../core/errors/AdapterError.js';
import { readdir, access, constants } from 'node:fs/promises';
import { readTable, resolveFilePath } from './dbf-source.js';

let DBFFile = null;

async function loadDBFFile() {
  if (!DBFFile) {
    const module = await import('dbffile');
    DBFFile = module.DBFFile;
  }
  return DBFFile;
}

const READ_ONLY_CODE = 'SEQ_DBF_READ_ONLY';

function rejectWrite(operation) {
  throw new AdapterError(`DBF is read-only: ${operation} is not supported`, {
    code: READ_ONLY_CODE,
    details: { capability: 'write', operation }
  });
}

export class DBFDDL extends DDLAbstract {
  constructor(adapter) {
    super(adapter);
  }

  async listTables() {
    const entries = await readdir(this._adapter.options.directory, { withFileTypes: true });
    return entries
      .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.dbf'))
      .map(entry => entry.name.slice(0, -4))
      .sort();
  }

  async hasTable(tableName) {
    try {
      await access(resolveFilePath(this._adapter.options.directory, tableName), constants.R_OK);
      return true;
    } catch {
      return false;
    }
  }

  async describeTable(tableName) {
    const dbf = await this._open(tableName);
    const columns = {};
    for (const field of dbf.fields) {
      columns[field.name] = {
        name: field.name,
        type: field.type,
        size: field.size,
        decimalPlaces: field.decimalPlaces,
        allowNull: true,
        primaryKey: false,
        autoIncrement: false,
        field: field.name
      };
    }
    return { tableName, columns };
  }

  introspectDefinition(definition) {
    const def = this.normalizeDefinition(definition);
    const dbfPath = resolveFilePath(this._adapter.options.directory, def.tableName);
    return this._introspectFromFile(def, dbfPath);
  }

  async _introspectFromFile(def, dbfPath) {
    const DBFFileClass = await loadDBFFile();
    let dbf;
    try {
      dbf = await DBFFileClass.open(dbfPath, {
        encoding: this._adapter.options.encoding,
        readMode: 'strict'
      });
    } catch (error) {
      throw new AdapterError(`Cannot inspect DBF table "${def.tableName}": ${error.message}`, {
        code: 'SEQ_ADAPTER_TABLE_NOT_FOUND',
        details: { table: def.tableName, path: dbfPath, cause: error.message }
      });
    }

    const fieldsByName = new Map(dbf.fields.map(f => [f.name.toUpperCase(), f]));
    const columns = {};
    const attrToColumn = {};
    const columnToAttr = {};

    for (const [attrName, colDef] of Object.entries(def.columns)) {
      const fieldName = colDef.field || attrName;
      const field = fieldsByName.get(String(fieldName).toUpperCase()) || dbf.fields.find(f => f.name === fieldName);
      if (!field) continue;

      columns[attrName] = { ...colDef, field: field.name, dbType: field.type };
      attrToColumn[attrName] = field.name;
      columnToAttr[field.name] = attrName;
    }

    return {
      ...def,
      columns,
      attrToColumn,
      columnToAttr,
      uniqueConstraints: [],
      indexes: [],
      foreignKeys: [],
      primaryKey: def.primaryKey ? attrToColumn[def.primaryKey] || null : null,
      primaryKeys: (def.primaryKeys || []).map(attr => attrToColumn[attr] || attr).filter(Boolean),
      primaryKeyAttribute: def.primaryKeyAttribute ? attrToColumn[def.primaryKeyAttribute] || null : null,
      autoIncrement: null,
      autoIncrementAttribute: null
    };
  }

  async createTableStructure() {
    rejectWrite('createTableStructure');
  }

  async dropTable() {
    rejectWrite('dropTable');
  }

  async truncateTable() {
    rejectWrite('truncateTable');
  }

  async addColumns() {
    rejectWrite('addColumns');
  }

  async addUniqueConstraint() {
    rejectWrite('addUniqueConstraint');
  }

  async addIndex() {
    rejectWrite('addIndex');
  }

  async addForeignKey() {
    rejectWrite('addForeignKey');
  }

  async _open(tableName) {
    const DBFFileClass = await loadDBFFile();
    try {
      return await DBFFileClass.open(resolveFilePath(this._adapter.options.directory, tableName), {
        encoding: this._adapter.options.encoding,
        readMode: 'strict'
      });
    } catch (error) {
      throw new AdapterError(`Cannot open DBF table "${tableName}": ${error.message}`, {
        code: 'SEQ_ADAPTER_TABLE_NOT_FOUND',
        details: { table: tableName, cause: error.message }
      });
    }
  }
}
