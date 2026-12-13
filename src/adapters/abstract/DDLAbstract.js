import { BaseAbstract } from './BaseAbstract.js';
import { AdapterError } from '../../core/errors/AdapterError.js';

/**
 * Base DDL abstract.
 * Defines the full DDL contract and provides adapter-agnostic helpers.
 * Orchestrates createTable/alterTable in ordered phases.
 * Adapter-specific subclasses must implement the low-level methods.
 */
export class DDLAbstract extends BaseAbstract {
  constructor(adapter) {
    super(adapter);
  }

  _q(name) {
    return this._adapter._quoteIdentifier(name);
  }

  // ---------------------------------------------------------------------------
  // Orchestration — ordered DDL phases
  // ---------------------------------------------------------------------------

  /**
   * Creates a new table, processing constraints in order:
   * 1. CREATE TABLE (columns + PK)
   * 2. ADD UNIQUE constraints
   * 3. CREATE INDEX
   * 4. ADD FOREIGN KEY
   * @param {object} definition - Table definition
   * @param {object} [options]
   */
  async createTable(definition, options = {}) {
    const def = this.normalizeDefinition(definition);
    const previousSchema = this._adapter.schemas.get(def.tableName);
    let structureCreated = false;
    this._registerSchema(def);
    try {
      await this.createTableStructure(def);
      structureCreated = true;
      for (const uk of def.uniqueConstraints) await this.addUniqueConstraint(def.tableName, uk);
      for (const idx of def.indexes) await this.addIndex(def.tableName, idx);
      for (const fk of def.foreignKeys) await this.addForeignKey(def.tableName, fk);
    } catch (error) {
      if (previousSchema) this._adapter.schemas.set(def.tableName, previousSchema);
      else this._adapter.schemas.delete(def.tableName);
      if (structureCreated) {
        try {
          await this.dropTable(def.tableName, { ifExists: true, ignoreForeignKeys: true });
        } catch (cleanupError) {
          error.cleanupError = cleanupError;
        }
      }
      throw error;
    }
  }

  /**
   * Alters a table to match a new definition.
   * Adds missing columns, unique constraints, indexes, and foreign keys.
   * @param {string} tableName
   * @param {object} definition - New table definition
   * @param {object} [options]
   * @returns {Promise<boolean>} Whether any changes were made
   */
  async alterTable(tableName, definition, options = {}) {
    const schema = this._adapter.schemas.get(tableName);
    if (!schema) throw new AdapterError(`Table "${tableName}" does not exist`, {code: 'SEQ_ADAPTER_TABLE_NOT_FOUND'});

    const def = this.normalizeDefinition(definition);
    let hasChanges = false;

    const missing = this.diffColumns(schema, def);
    if (Object.keys(missing).length > 0) {
      await this.addColumns(tableName, missing);
      hasChanges = true;
    }

    const existingUKNames = new Set(schema.uniqueConstraints.map(uk => uk.constraintName));
    for (const uk of def.uniqueConstraints) {
      if (!existingUKNames.has(uk.constraintName)) {
        await this.addUniqueConstraint(tableName, uk);
        hasChanges = true;
      }
    }

    const existingIdxNames = new Set(schema.indexes.map(idx => idx.name));
    for (const idx of def.indexes) {
      if (!existingIdxNames.has(idx.name)) {
        await this.addIndex(tableName, idx);
        hasChanges = true;
      }
    }

    const existingFKNames = new Set(schema.foreignKeys.map(fk => fk.constraintName));
    for (const fk of def.foreignKeys) {
      if (!existingFKNames.has(fk.constraintName)) {
        await this.addForeignKey(tableName, fk);
        hasChanges = true;
      }
    }

    return hasChanges;
  }

  // ---------------------------------------------------------------------------
  // Abstract methods — must be implemented by adapter subclasses
  // ---------------------------------------------------------------------------

  /**
   * Creates the base table structure (columns + primary key).
   * Does not add constraints — those are handled by createTable orchestration.
   * @param {object} def - Normalized definition
   */
  async createTableStructure(def) {
    throw new AdapterError('DDL createTableStructure is not implemented by this adapter', { code: 'SEQ_DDL_NOT_IMPLEMENTED' });
  }

  /**
   * Drops a table and removes its schema from the registry.
   * @param {string} tableName
   * @param {object} [options]
   */
  async dropTable(tableName, options = {}) {
    //this._log('trace', 'DDL.dropTable', tableName);
    this._adapter.schemas.delete(tableName);
  }

  /**
   * Removes all data from a table without removing its schema.
   * Adapters can use this as a pre-drop cleanup step for physical databases.
   * @param {string} tableName
   * @param {object} [options]
   */
  async truncateTable(tableName, options = {}) {
    throw new AdapterError('DDL truncateTable is not implemented by this adapter', { code: 'SEQ_DDL_NOT_IMPLEMENTED' });
  }

  /**
   * Checks if a table exists.
   * @param {string} tableName
   * @returns {Promise<boolean>}
   */
  async hasTable(tableName) {
    throw new AdapterError('DDL hasTable is not implemented by this adapter', { code: 'SEQ_DDL_NOT_IMPLEMENTED' });
  }

  /**
   * Describes a table's schema.
   * @param {string} tableName
   * @returns {Promise<object>}
   */
  async describeTable(tableName) {
    throw new AdapterError('DDL describeTable is not implemented by this adapter', { code: 'SEQ_DDL_NOT_IMPLEMENTED' });
  }

  /**
   * Lists all table names.
   * @returns {Promise<string[]>}
   */
  async listTables() {
    throw new AdapterError('DDL listTables is not implemented by this adapter', { code: 'SEQ_DDL_NOT_IMPLEMENTED' });
  }

  /**
   * Executes a raw DDL statement. Adapters backed by a SQL driver may override
   * this with their native execution path.
   * @param {string} sql
   * @param {*[]} [params]
   */
  async execute(sql, params = []) {
    const db = this._adapter._db;
    if (!db || typeof db.prepare !== 'function') {
      throw new AdapterError('DDL execute is not implemented by this adapter', { code: 'SEQ_DDL_NOT_IMPLEMENTED' });
    }
    return this._measureSql(sql, params, () => db.prepare(sql).run(...params));
  }

  /**
   * Returns the real table structure in a normalized, dialect-independent
   * shape. Adapters with richer catalogs can extend the default result.
   * @param {string} tableName
   * @returns {Promise<{tableName: string, columns: object[], indexes: object[], foreignKeys: object[], writable: boolean}>}
   */
  async inspectStructure(tableName) {
    const described = await this.describeTable(tableName);
    const columns = Array.isArray(described.columns)
      ? described.columns
      : Object.entries(described.columns || {}).map(([name, column]) => ({ name: column?.name || name, ...column }));
    return {
      tableName,
      columns,
      indexes: [],
      foreignKeys: [],
      writable: this._adapter.capabilities?.writable !== false
    };
  }

  /**
   * Adds missing columns to an existing table.
   * Executes ALTER TABLE ADD COLUMN for each missing column.
   * @param {string} tableName
   * @param {object} missingColumns - Map of column names to definitions
   */
  async addColumns(tableName, missingColumns) {
    //this._log('DDL.addColumns', tableName, Object.keys(missingColumns));
    const schema = this._adapter.schemas.get(tableName);
    for (const [name, colDef] of Object.entries(missingColumns)) {
      const colType = this._adapter.mapDataType(colDef.type);
      const columnName = colDef.field || name;
      const constraints = [];
      if (!colDef.allowNull && colDef.defaultValue === undefined) {
        throw new AdapterError(`Cannot add required column "${name}" without a default value`, {
          code: 'SEQ_DDL_REQUIRED_COLUMN_NEEDS_DEFAULT', details: { tableName, field: name }
        });
      }
      if (!colDef.allowNull) constraints.push('NOT NULL');
      if (colDef.defaultValue !== undefined && colDef.defaultValue !== null) {
        const value = typeof colDef.defaultValue === 'function' ? colDef.defaultValue() : colDef.defaultValue;
        constraints.push(`DEFAULT ${this._formatDefaultValue(value)}`);
      }
      const sql = `ALTER TABLE ${this._q(tableName)} ADD COLUMN ${this._q(columnName)} ${colType}${constraints.length ? ` ${constraints.join(' ')}` : ''}`;
      this._measureSql(sql, [], () => this._adapter._db.prepare(sql).run());
      schema.columns[name] = colDef;
      schema.attrToColumn[name] = columnName;
      schema.columnToAttr[columnName] = name;
    }
  }

  _formatDefaultValue(value) {
    if (value === null) return 'NULL';
    if (value instanceof Date) return `'${value.toISOString().replaceAll("'", "''")}'`;
    if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
    if (typeof value === 'boolean') return value ? '1' : '0';
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (Array.isArray(value) || (typeof value === 'object' && value !== null)) {
      return `'${JSON.stringify(value).replaceAll("'", "''")}'`;
    }
    throw new AdapterError('Unsupported default value', { code: 'SEQ_DDL_INVALID_DEFAULT' });
  }

  /**
   * Adds a UNIQUE constraint to a table via CREATE UNIQUE INDEX.
   * @param {string} tableName
   * @param {object} constraint - { columns: string[], constraintName: string }
   */
  async addUniqueConstraint(tableName, constraint) {
    //this._log('DDL.addUniqueConstraint', tableName, constraint.constraintName);
    const schema = this._adapter.schemas.get(tableName);
    const cols = constraint.columns.map(c => this._q(c)).join(', ');
    const sql = `CREATE UNIQUE INDEX ${this._q(constraint.constraintName)} ON ${this._q(tableName)} (${cols})`;
    this._measureSql(sql, [], () => this._adapter._db.prepare(sql).run());
    schema.uniqueConstraints.push({ ...constraint });
  }

  /**
   * Creates an index on a table.
   * @param {string} tableName
   * @param {object} index - { columns: string[], name: string, unique: boolean }
   */
  async addIndex(tableName, index) {
    //this._log('DDL.addIndex', tableName, index.name);
    const schema = this._adapter.schemas.get(tableName);
    const cols = index.columns.map(c => this._q(c)).join(', ');
    const unique = index.unique ? 'UNIQUE ' : '';
    const sql = `CREATE ${unique}INDEX ${this._q(index.name)} ON ${this._q(tableName)} (${cols})`;
    this._measureSql(sql, [], () => this._adapter._db.prepare(sql).run());
    schema.indexes.push({ ...index });
  }

  /**
   * Adds a foreign key constraint to a table's schema.
   * @param {string} tableName
   * @param {object} fk - Foreign key definition
   */
  async addForeignKey(tableName, fk) {
    //this._log('DDL.addForeignKey', tableName, fk.constraintName);
    if (this._adapter.fkStrategy === 'alter'){
      const sql = `ALTER TABLE ${this._q(tableName)} ADD CONSTRAINT ${this._q(fk.constraintName)} FOREIGN KEY (${this._q(fk.columnName)}) REFERENCES ${this._q(fk.references.table)} (${this._q(fk.references.column)}) ON DELETE ${fk.onDelete || 'RESTRICT'} ON UPDATE ${fk.onUpdate || 'RESTRICT'}`;
      this._measureSql(sql, [], () => this._adapter._db.prepare(sql).run());
    }
    const schema = this._adapter.schemas.get(tableName);
    schema.foreignKeys.push({ ...fk });
  }

  // ---------------------------------------------------------------------------
  // Shared helpers — reusable by all adapter subclasses
  // ---------------------------------------------------------------------------

  /**
   * Registers a table schema in the adapter's schema registry.
   * @param {object} def - Normalized definition
   * @param {object} [options]
   * @param {boolean} [options.preserveConstraints=false] - Keep constraints already present in the definition.
   */
  _registerSchema(def, options = {}) {
    const {columns = {}, virtualAttributes = {}, attrToColumn = {}, columnToAttr = {}} = def;
    const [uniqueConstraints, indexes, foreignKeys] = options.preserveConstraints?[def.uniqueConstraints, def.indexes, def.foreignKeys]:[[], [], []];
    this._adapter.schemas.set(def.tableName, {...def, columns, uniqueConstraints, indexes, foreignKeys, virtualAttributes, attrToColumn, columnToAttr});
  }

  /**
   * Normalizes a table definition, filling in defaults for optional fields.
   * @param {object} definition
   * @returns {object} Normalized definition
   */
  normalizeDefinition(definition) {
    return {
      modelName: definition.modelName || null,
      tableName: definition.tableName,
      columns: { ...(definition.columns || {}) },
      uniqueConstraints: [...(definition.uniqueConstraints || [])],
      indexes: [...(definition.indexes || [])],
      foreignKeys: [...(definition.foreignKeys || [])],
      primaryKey: definition.primaryKey || null,
      autoIncrement: definition.autoIncrement || null,
      primaryKeyAttribute: definition.primaryKeyAttribute || null,
      primaryKeyAttributes: definition.primaryKeyAttributes || (definition.primaryKeyAttribute ? [definition.primaryKeyAttribute] : []),
      primaryKeys: definition.primaryKeys || (definition.primaryKey ? [definition.primaryKey] : []),
      autoIncrementAttribute: definition.autoIncrementAttribute || null,
      timestamps: definition.timestamps || false,
      createdAt: definition.createdAt || 'createdAt',
      updatedAt: definition.updatedAt || 'updatedAt',
      virtualAttributes: [...(definition.virtualAttributes || [])],
      attrToColumn: definition.attrToColumn || {},
      columnToAttr: definition.columnToAttr || {}
    };
  }

  /**
   * Returns columns present in newDefinition but missing from existingSchema.
   * @param {object} existingSchema - Current schema stored by the adapter
   * @param {object} newDefinition - New table definition
   * @returns {object} Map of missing column names to their definitions
   */
  diffColumns(existingSchema, newDefinition) {
    const missing = {};
    const newColumns = newDefinition.columns || {};

    for (const [name, colDef] of Object.entries(newColumns)) {
      if (!(name in existingSchema.columns)) {
        missing[name] = colDef;
      }
    }

    return missing;
  }
}
