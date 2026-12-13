import { DDLAbstract } from '../abstract/DDLAbstract.js';
import { AdapterError } from '../../core/errors/AdapterError.js';
import { MySQLError } from './MySQLError.js';
import { createHash } from 'crypto';

export class MySQLDDL extends DDLAbstract {
  constructor(adapter) {
    super(adapter);
  }

  _connection() {
    return this._adapter._connection();
  }

  async execute(sql, params = [], prepared = true) {
    return this._measureSql(sql.replaceAll('\n  ', ' '), params, async () => {
      try {
        const [result] = await this._adapter._withConnection(connection => prepared ? connection.execute(sql, params) : connection.query(sql, params));
        return result;
      } catch (error) {
        throw MySQLError.from(error);
      }
    });
  }

  async _prepareColumnTypes(columns) {
    const jsonTypes = new Set(['ArrayType', 'ObjectType', 'JSONType']);
    if (this._adapter._supportsJson !== undefined || !Object.values(columns).some(column => jsonTypes.has(column.type?.constructor?.name))) return;
    const row = await this._adapter.dml.executeGet('SELECT VERSION() AS version', []);
    const version = String(row.version);
    const maria = version.match(/(\d+)\.(\d+)\.(\d+)-MariaDB/i);
    const match = maria || version.match(/^(\d+)\.(\d+)\.(\d+)/);
    const [major, minor, patch] = match ? match.slice(1, 4).map(Number) : [];
    this._adapter._supportsJson = maria
      ? major > 10 || major === 10 && (minor > 2 || minor === 2 && patch >= 7)
      : major > 5 || major === 5 && (minor > 7 || minor === 7 && patch >= 8);
  }

  async createTableStructure(def) {
    await this._prepareColumnTypes(def.columns);
    const colDefs = [];
    const primaryKeys = [];
    const timestampColumns = Object.entries(def.columns).filter(([, column]) => column.defaultCurrentTimestamp);
    let supportsTimestampDefaults = true;
    if (timestampColumns.length) {
      const row = await this._adapter.dml.executeGet('SELECT VERSION() AS version', []);
      const version = String(row.version);
      const maria = version.match(/(\d+)\.(\d+)\.(\d+)-MariaDB/i);
      const match = maria || version.match(/^(\d+)\.(\d+)\.(\d+)/);
      const [major, minor, patch] = match ? match.slice(1, 4).map(Number) : [];
      supportsTimestampDefaults = maria ? major >= 10 : major > 5 || major === 5 && (minor > 6 || minor === 6 && patch >= 5);
    }

    for (const [attrName, colDef] of Object.entries(def.columns)) {
      const colName = colDef.field || attrName;
      const parts = [this._q(colName), this._adapter.mapDataType(colDef.type)];
      if (!colDef.allowNull && !colDef.primaryKey) parts.push('NOT NULL');
      if (colDef.autoIncrement) parts.push('AUTO_INCREMENT');
      if (colDef.defaultCurrentTimestamp && supportsTimestampDefaults) {
        parts.push('DEFAULT CURRENT_TIMESTAMP(3)');
      } else if (colDef.defaultValue !== undefined && colDef.defaultValue !== null && typeof colDef.defaultValue !== 'function') {
        parts.push(`DEFAULT ${this._formatDefaultValue(colDef.defaultValue)}`);
      }
      colDefs.push(parts.join(' '));
      if (colDef.primaryKey) primaryKeys.push(colName);
    }

    if (primaryKeys.length > 0) {
      colDefs.push(`PRIMARY KEY (${primaryKeys.map(col => this._q(col)).join(', ')})`);
    }

    const sql = `CREATE TABLE ${this._q(def.tableName)} (\n  ${colDefs.join(',\n  ')}\n)`;
    await this.execute(sql);
    if (timestampColumns.length && !supportsTimestampDefaults) {
      const trigger = `seq_ts_${createHash('sha256').update(def.tableName).digest('hex').slice(0, 24)}`;
      const assignments = timestampColumns.map(([name, column]) => {
        const field = `NEW.${this._q(column.field || name)}`;
        return `${field} = COALESCE(${field}, CURRENT_TIMESTAMP)`;
      });
      try {
        await this.execute(`CREATE TRIGGER ${this._q(trigger)} BEFORE INSERT ON ${this._q(def.tableName)} FOR EACH ROW SET ${assignments.join(', ')}`, [], false);
      } catch (error) {
        try {
          await this.execute(`DROP TABLE ${this._q(def.tableName)}`);
        } catch (cleanupError) {
          error.cleanupError = cleanupError;
        }
        throw error;
      }
    }
  }

  async dropTable(tableName, options = {}) {
    if (options.ignoreForeignKeys !== false) await this.execute('SET FOREIGN_KEY_CHECKS = 0');
    try {
      await this.execute(`DROP TABLE IF EXISTS ${this._q(tableName)}`);
    } finally {
      if (options.ignoreForeignKeys !== false) await this.execute('SET FOREIGN_KEY_CHECKS = 1');
    }
    await super.dropTable(tableName, options);
  }

  async truncateTable(tableName, options = {}) {
    if (options.ifExists && !(await this.hasTable(tableName))) return;
    if (options.ignoreForeignKeys !== false) await this.execute('SET FOREIGN_KEY_CHECKS = 0');
    try {
      await this.execute(`TRUNCATE TABLE ${this._q(tableName)}`);
    } finally {
      if (options.ignoreForeignKeys !== false) await this.execute('SET FOREIGN_KEY_CHECKS = 1');
    }
  }

  async hasTable(tableName) {
    const row = await this.executeGet(
      'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1',
      [tableName]
    );
    return !!row;
  }

  async describeTable(tableName) {
    if (!(await this.hasTable(tableName))) {
      throw new AdapterError(`Table "${tableName}" does not exist`, { code: 'SEQ_ADAPTER_TABLE_NOT_FOUND' });
    }
    const rows = await this.executeQueryAll(
      `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT, EXTRA
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
       ORDER BY ORDINAL_POSITION`,
      [tableName]
    );
    return {
      tableName,
      columns: rows.map(row => ({
        name: row.COLUMN_NAME,
        type: row.COLUMN_TYPE,
        allowNull: row.IS_NULLABLE === 'YES',
        primaryKey: row.COLUMN_KEY === 'PRI',
        autoIncrement: String(row.EXTRA || '').includes('auto_increment'),
        defaultValue: row.COLUMN_DEFAULT
      }))
    };
  }

  async inspectStructure(tableName) {
    const base = await super.inspectStructure(tableName);
    const indexRows = await this.executeQueryAll(
      'SELECT DISTINCT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
      [tableName]
    );
    const fkRows = await this.executeQueryAll(
      'SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL',
      [tableName]
    );
    return {
      ...base,
      indexes: indexRows.map(row => ({ name: row.INDEX_NAME })),
      foreignKeys: fkRows.map(row => ({ constraintName: row.CONSTRAINT_NAME, name: row.CONSTRAINT_NAME }))
    };
  }

  async introspectDefinition(definition) {
    const def = this.normalizeDefinition(definition);
    const columnsInfo = await this.executeQueryAll(
      `SELECT COLUMN_NAME
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [def.tableName]
    );
    const physicalColumnNames = columnsInfo.map(row => row.COLUMN_NAME);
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

    const indexRows = await this.executeQueryAll(
      `SELECT DISTINCT INDEX_NAME
       FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [def.tableName]
    );
    const existingIndexNames = new Set(indexRows.map(row => row.INDEX_NAME));
    const uniqueConstraints = def.uniqueConstraints.filter(item => existingIndexNames.has(item.constraintName));
    const indexes = def.indexes.filter(item => existingIndexNames.has(item.name));

    const fkRows = await this.executeQueryAll(
      `SELECT CONSTRAINT_NAME
       FROM information_schema.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL`,
      [def.tableName]
    );
    const existingFKNames = new Set(fkRows.map(row => row.CONSTRAINT_NAME));
    const foreignKeys = def.foreignKeys.filter(fk => existingFKNames.has(fk.constraintName));

    return { ...def, columns, attrToColumn, columnToAttr, uniqueConstraints, indexes, foreignKeys };
  }

  async listTables() {
    const rows = await this.executeQueryAll(
      'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = ?',
      ['BASE TABLE']
    );
    return rows.map(row => row.TABLE_NAME);
  }

  async addColumns(tableName, missingColumns) {
    await this._prepareColumnTypes(missingColumns);
    const schema = this._adapter.schemas.get(tableName);
    for (const [name, colDef] of Object.entries(missingColumns)) {
      const colType = this._adapter.mapDataType(colDef.type);
      const columnName = colDef.field || name;
      const constraints = [];
      if (!colDef.allowNull && colDef.defaultValue === undefined) {
        throw new AdapterError(`Cannot add required column "${name}" without a default value`, {
          code: 'SEQ_DDL_REQUIRED_COLUMN_NEEDS_DEFAULT',
          details: { tableName, field: name }
        });
      }
      if (!colDef.allowNull) constraints.push('NOT NULL');
      if (colDef.defaultValue !== undefined && colDef.defaultValue !== null) {
        const value = typeof colDef.defaultValue === 'function' ? colDef.defaultValue() : colDef.defaultValue;
        constraints.push(`DEFAULT ${this._formatDefaultValue(value)}`);
      }
      await this.execute(`ALTER TABLE ${this._q(tableName)} ADD COLUMN ${this._q(columnName)} ${colType}${constraints.length ? ` ${constraints.join(' ')}` : ''}`);
      schema.columns[name] = colDef;
      schema.attrToColumn[name] = columnName;
      schema.columnToAttr[columnName] = name;
    }
  }

  async addUniqueConstraint(tableName, constraint) {
    const schema = this._adapter.schemas.get(tableName);
    const cols = constraint.columns.map(c => this._q(c)).join(', ');
    await this.execute(`CREATE UNIQUE INDEX ${this._q(constraint.constraintName)} ON ${this._q(tableName)} (${cols})`);
    schema.uniqueConstraints.push({ ...constraint });
  }

  async addIndex(tableName, index) {
    const schema = this._adapter.schemas.get(tableName);
    const cols = index.columns.map(c => this._q(c)).join(', ');
    const unique = index.unique ? 'UNIQUE ' : '';
    await this.execute(`CREATE ${unique}INDEX ${this._q(index.name)} ON ${this._q(tableName)} (${cols})`);
    schema.indexes.push({ ...index });
  }

  async addForeignKey(tableName, fk) {
    const sql = `ALTER TABLE ${this._q(tableName)} ADD CONSTRAINT ${this._q(fk.constraintName)} FOREIGN KEY (${(fk.columnNames || [fk.columnName]).map(column => this._q(column)).join(', ')}) REFERENCES ${this._q(fk.references.table)} (${(fk.references.columns || [fk.references.column]).map(column => this._q(column)).join(', ')}) ON DELETE ${fk.onDelete || 'RESTRICT'} ON UPDATE ${fk.onUpdate || 'RESTRICT'}`;
    await this.execute(sql);
    const schema = this._adapter.schemas.get(tableName);
    schema.foreignKeys.push({ ...fk });
  }

  async executeQueryAll(sql, params = []) {
    return this._measureSql(sql, params, async () => {
      try {
        const [rows] = await this._adapter._withConnection(connection => connection.execute(sql, params));
        return rows;
      } catch (error) {
        throw MySQLError.from(error);
      }
    });
  }

  async executeGet(sql, params = []) {
    const rows = await this.executeQueryAll(sql, params);
    return rows[0] || null;
  }

  _formatDefaultValue(value) {
    if (value === null) return 'NULL';
    if (value instanceof Date) return `'${this._formatDate(value)}'`;
    if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
    if (typeof value === 'boolean') return value ? '1' : '0';
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (Array.isArray(value) || (typeof value === 'object' && value !== null)) {
      return `'${JSON.stringify(value).replaceAll("'", "''")}'`;
    }
    throw new AdapterError('Unsupported MySQL default value', { code: 'SEQ_DDL_INVALID_DEFAULT' });
  }

  _formatDate(date) {
    return this._adapter.dml._formatDate(date);
  }
}
