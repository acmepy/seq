import { DDLAbstract } from '../abstract/DDLAbstract.js';
import { AdapterError } from '../../core/errors/AdapterError.js';

export class SQLiteDDL extends DDLAbstract {
  constructor(adapter) {
    super(adapter);
  }

  _db() {
    return this._adapter._db;
  }

  async execute(sql, params = []) {
    return this._measureSql(sql.replaceAll('\n  ', ' '), params, () => this._db().prepare(sql).run(...params));
  }

  async createTableStructure(def) {
    const colDefs = [];
    const primaryKeys = Object.entries(def.columns)
      .filter(([, column]) => column.primaryKey)
      .map(([attr, column]) => column.field || attr);
    const compositePrimaryKey = primaryKeys.length > 1;
    if (compositePrimaryKey && (def.autoIncrement || Object.values(def.columns).some(column => column.autoIncrement))) {
      throw new AdapterError('SQLite does not support AUTOINCREMENT with a composite primary key', {
        code: 'SEQ_SQLITE_COMPOSITE_PK_AUTOINCREMENT'
      });
    }
    for (const [attrName, colDef] of Object.entries(def.columns)) {
      const colName = colDef.field || attrName;
      const parts = [this._q(colName)];
      parts.push(this._adapter.mapDataType(colDef.type));
      if (colDef.autoIncrement) parts.push('PRIMARY KEY AUTOINCREMENT');
      else if (colDef.primaryKey && !compositePrimaryKey) parts.push('PRIMARY KEY');
      if (!colDef.allowNull && (!colDef.primaryKey || compositePrimaryKey)) parts.push('NOT NULL');
      if (colDef.defaultCurrentTimestamp) {
        parts.push('DEFAULT CURRENT_TIMESTAMP');
      } else if (colDef.defaultValue !== undefined && colDef.defaultValue !== null && typeof colDef.defaultValue !== 'function') {
        parts.push(`DEFAULT ${this._literal(colDef.defaultValue)}`);
      }
      colDefs.push(parts.join(' '));
    }

    if (compositePrimaryKey) colDefs.push(`PRIMARY KEY (${primaryKeys.map(key => this._q(key)).join(', ')})`);

    for (const fk of (def.foreignKeys || [])) {
      if (this._adapter.fkStrategy !== 'inline') continue;
      const refTable = fk.references.table;
      const refCol = fk.references.column;
      const colName = fk.columnName;
      const fkName = fk.constraintName;
      const onDelete = fk.onDelete || 'RESTRICT';
      const onUpdate = fk.onUpdate || 'RESTRICT';
      colDefs.push(`CONSTRAINT ${this._q(fkName)} FOREIGN KEY (${(fk.columnNames || [colName]).map(column => this._q(column)).join(', ')}) REFERENCES ${this._q(refTable)} (${(fk.references.columns || [refCol]).map(column => this._q(column)).join(', ')}) ON DELETE ${onDelete} ON UPDATE ${onUpdate}`);
      const schema = this._adapter.schemas.get(def.tableName);
      schema.foreignKeys.push({ ...fk });
    }

    const sql = `CREATE TABLE ${this._q(def.tableName)} (\n  ${colDefs.join(',\n  ')}\n)`;
    await this.execute(sql);
  }

  async dropTable(tableName, options = {}) {
    await this.truncateTable(tableName, { ...options, ifExists: true, ignoreForeignKeys: true });
    await this.execute(`DROP TABLE IF EXISTS ${this._q(tableName)}`);
    await super.dropTable(tableName, options);
  }

  async truncateTable(tableName, options = {}) {
    if (options.ifExists && !(await this.hasTable(tableName))) return;

    const ignoreForeignKeys = options.ignoreForeignKeys !== false;
    const foreignKeysBefore = this._db().pragma('foreign_keys', { simple: true });

    try {
      if (ignoreForeignKeys && foreignKeysBefore) this._db().pragma('foreign_keys = OFF');
      await this.execute(`DELETE FROM ${this._q(tableName)}`);
      await this.execute('DELETE FROM sqlite_sequence WHERE name = ?', [tableName]);
    } finally {
      if (ignoreForeignKeys && foreignKeysBefore) this._db().pragma('foreign_keys = ON');
    }
  }

  async hasTable(tableName) {
    const sql = "SELECT name FROM sqlite_master WHERE type='table' AND name=?";
    const row = this._measureSql(sql, [tableName], () => this._db().prepare(sql).get(tableName));
    return !!row;
  }

  async describeTable(tableName) {
    if (!(await this.hasTable(tableName))) throw new AdapterError(`Table "${tableName}" does not exist`, { code: 'SEQ_ADAPTER_TABLE_NOT_FOUND' });
    const sql = `PRAGMA table_info(${this._q(tableName)})`;
    const rows = this._measureSql(sql, [], () => this._db().prepare(sql).all());
    return { tableName, columns: rows.map(row => ({ name: row.name, type: row.type, allowNull: !row.notnull, primaryKey: !!row.pk, defaultValue: row.dflt_value })) };
  }

  async inspectStructure(tableName) {
    const base = await super.inspectStructure(tableName);
    const indexSql = `PRAGMA index_list(${this._q(tableName)})`;
    const indexRows = this._measureSql(indexSql, [], () => this._db().prepare(indexSql).all());
    const indexes = indexRows
      .filter(row => row.origin !== 'pk')
      .map(row => ({ name: row.name, unique: !!row.unique }));

    const fkSql = `PRAGMA foreign_key_list(${this._q(tableName)})`;
    const fkRows = this._measureSql(fkSql, [], () => this._db().prepare(fkSql).all());
    const foreignKeys = [];
    for (const row of fkRows) {
      if (row.seq !== 0) continue;
      const constraintName = `fk_${tableName}_${row.from}`;
      foreignKeys.push({ constraintName, name: constraintName, column: row.from, table: row.table, to: row.to });
    }
    return { ...base, indexes, foreignKeys };
  }

  introspectDefinition(definition) {
    const def = this.normalizeDefinition(definition);
    const tableInfoSql = `PRAGMA table_info(${this._q(def.tableName)})`;
    const tableInfo = this._measureSql(tableInfoSql, [], () => this._db().prepare(tableInfoSql).all());
    const physicalColumnNames = tableInfo.map(row => row.name);
    const physicalColumns = new Map(physicalColumnNames.map(name => [name.toLowerCase(), name]));
    const columns = {};
    const attrToColumn = {};
    const columnToAttr = {};
    for (const [attrName, colDef] of Object.entries(def.columns)) {
      const columnName = colDef.field || def.attrToColumn[attrName] || attrName;
      let physicalColumnName = physicalColumns.get(columnName.toLowerCase());
      if (!physicalColumnName && def.timestamps && (attrName === def.createdAt || attrName === def.updatedAt)) {
        const normalizedTimestampName = columnName.replaceAll('_', '').toLowerCase();
        physicalColumnName = physicalColumnNames.find(name => name.replaceAll('_', '').toLowerCase() === normalizedTimestampName);
      }
      if (!physicalColumnName) continue;
      columns[attrName] = { ...colDef, field: physicalColumnName };
      attrToColumn[attrName] = physicalColumnName;
      columnToAttr[physicalColumnName] = attrName;
    }

    const indexSql = `PRAGMA index_list(${this._q(def.tableName)})`;
    const indexRows = this._measureSql(indexSql, [], () => this._db().prepare(indexSql).all());
    const existingIndexNames = new Set(indexRows.map(row => row.name));
    const uniqueConstraints = def.uniqueConstraints.filter(item => existingIndexNames.has(item.constraintName));
    const indexes = def.indexes.filter(item => existingIndexNames.has(item.name));

    const foreignKeySql = `PRAGMA foreign_key_list(${this._q(def.tableName)})`;
    const physicalFKs = this._measureSql(foreignKeySql, [], () => this._db().prepare(foreignKeySql).all());
    const foreignKeys = def.foreignKeys.filter(fk => {
      const columns = fk.columnNames || [fk.columnName];
      const references = fk.references.columns || [fk.references.column];
      return physicalFKs.some(first => first.seq === 0 && columns.every((column, index) =>
        physicalFKs.some(row => row.id === first.id && row.seq === index && row.from === column && row.table === fk.references.table && row.to === references[index])));
    });

    return { ...def, columns, attrToColumn, columnToAttr, uniqueConstraints, indexes, foreignKeys };
  }

  async listTables() {
    const sql = "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'";
    const rows = this._measureSql(sql, [], () => this._db().prepare(sql).all());
    return rows.map(r => r.name);
  }

  async addForeignKey(tableName, fk) {
    if (this._adapter.fkStrategy === 'alter') return super.addForeignKey(tableName, fk);
    const schema = this._adapter.schemas.get(tableName);
    if (schema?.foreignKeys.some(existing => existing.constraintName === fk.constraintName)) return;
    throw new AdapterError('SQLite cannot add a foreign key to an existing table without rebuilding it', {
      code: 'SEQ_DDL_FOREIGN_KEY_ALTER_NOT_SUPPORTED',
      details: { tableName, constraintName: fk.constraintName }
    });
  }

  _literal(value) {
    if (value === null) return 'NULL';
    if (value instanceof Date) return `'${value.toISOString().replaceAll("'", "''")}'`;
    if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
    if (typeof value === 'boolean') return value ? '1' : '0';
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (Array.isArray(value) || (typeof value === 'object' && value !== null)) {
      return `'${JSON.stringify(value).replaceAll("'", "''")}'`;
    }
    throw new AdapterError('Unsupported SQLite default value', { code: 'SEQ_DDL_INVALID_DEFAULT' });
  }

  _formatDefaultValue(value) {
    return this._literal(value);
  }
}
