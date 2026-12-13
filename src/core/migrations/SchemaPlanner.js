import { MigrationError } from '../errors/MigrationError.js';

const ORDER = {
  createTable: 0,
  adopt: 1,
  renameColumn: 2,
  addColumn: 3,
  modifyColumn: 4,
  changeDefault: 5,
  createIndex: 6,
  addForeignKey: 7
};

function normalizeName(name) {
  return String(name ?? '').replaceAll('_', '').toLowerCase();
}

function compareName(a, b) {
  return normalizeName(a) === normalizeName(b);
}

function typeKey(type) {
  if (!type) return null;
  if (typeof type === 'string') return type.toUpperCase().split('(')[0].trim();
  return type.key || type.constructor?.name || null;
}

function parseLength(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const match = String(value).match(/\(\s*(\d+)\s*(?:,\s*\d+)?\s*\)/);
  return match ? Number(match[1]) : null;
}

function desiredLength(def) {
  const direct = parseLength(def?.length);
  if (direct !== null) return direct;
  return parseLength(def?.type?.options?.length);
}

function normalizeDefault(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'function') return undefined;
  if (value instanceof Date) return value.toISOString();
  let text = String(value).trim();
  if ((text.startsWith("'") && text.endsWith("'")) || (text.startsWith('"') && text.endsWith('"'))) {
    text = text.slice(1, -1).replaceAll("''", "'");
  }
  if (/^null$/i.test(text)) return null;
  return text;
}

function findColumn(columns, name, definition) {
  const direct = columns.find(column => compareName(column.name, name));
  if (direct) return direct;
  if (definition?.timestamps && (definition.createdAt === name || definition.updatedAt === name)) {
    return columns.find(column => compareName(column.name, name));
  }
  return null;
}

/**
 * Builds a dialect-independent migration plan by comparing model definitions
 * against the real structure reported by the adapter.
 *
 * This function never touches the database.
 *
 * @param {object} options
 * @param {Array<typeof import('../../core/Model.js').Model>} options.models
 * @param {Array<object>} options.definitions - Table definitions built from models.
 * @param {Array<object>} options.versions - Records from the internal version table.
 * @param {(tableName: string) => Promise<object>} options.inspect - Structure inspector.
 * @param {object} options.capabilities - Adapter capabilities.
 * @returns {Promise<object>}
 */
export async function buildMigrationPlan({ models = [], definitions = [], versions = [], inspect, capabilities = {} }) {
  if (typeof inspect !== 'function') {
    throw new MigrationError('A structure inspector is required to build a migration plan', { code: 'SEQ_MIGRATION_INSPECTOR_REQUIRED' });
  }

  const modelByTable = new Map();
  for (const model of models) {
    if (model.tableName) modelByTable.set(model.tableName, model);
  }
  const versionByModel = new Map(versions.map(record => [record.model, record]));
  const operations = [];
  const errors = [];
  const entries = [];

  for (const definition of definitions) {
    const model = modelByTable.get(definition.tableName);
    const target = model ? model.options?.version : null;
    if (!model || !Number.isInteger(target) || target < 1) {
      entries.push({
        model: model?.modelName || definition.modelName || null,
        table: definition.tableName,
        installed: null,
        target: target ?? null,
        state: 'unversioned',
        operations: [],
        warnings: []
      });
      continue;
    }

    const installedRecord = versionByModel.get(model.modelName);
    const installed = installedRecord?.version ?? null;
    const entry = {
      model: model.modelName,
      table: definition.tableName,
      installed,
      target,
      state: 'in-sync',
      operations: [],
      warnings: []
    };

    const push = operation => {
      entry.operations.push(operation);
      operations.push(operation);
    };

    let structure;
    try {
      structure = await inspect(definition.tableName);
    } catch (error) {
      if (error?.code === 'SEQ_ADAPTER_TABLE_NOT_FOUND' || error?.code === 'SEQ_MIGRATION_TABLE_NOT_FOUND') {
        structure = null;
      } else {
        throw error;
      }
    }

    if (!structure) {
      entry.state = 'missing';
      push({ action: 'createTable', model: model.modelName, table: definition.tableName, definition, supported: capabilities.writable !== false, destructive: false });
      entries.push(entry);
      continue;
    }

    if (installed === null) {
      entry.state = 'adopt';
      push({ action: 'adopt', model: model.modelName, table: definition.tableName, target, supported: true, destructive: false, requiresExplicit: true });
      entries.push(entry);
      continue;
    }

    if (installed > target) {
      entry.state = 'ahead';
      errors.push(new MigrationError(`Installed version ${installed} of model "${model.modelName}" is greater than defined version ${target}`, {
        code: 'SEQ_MIGRATION_VERSION_AHEAD',
        details: { model: model.modelName, installed, target }
      }));
      entries.push(entry);
      continue;
    }

    const physicalColumns = Array.isArray(structure.columns)
      ? structure.columns
      : Object.entries(structure.columns || {}).map(([name, column]) => ({ name: column?.name || name, ...column }));

    for (const [attrName, columnDef] of Object.entries(definition.columns || {})) {
      const desiredName = columnDef.field || definition.attrToColumn?.[attrName] || attrName;
      const raw = model.rawAttributes?.[attrName] || {};
      const physical = findColumn(physicalColumns, desiredName, definition);

      if (!physical) {
        const renameFrom = raw.renameFrom;
        const previous = renameFrom ? findColumn(physicalColumns, renameFrom, definition) : null;
        if (previous) {
          push({
            action: 'renameColumn',
            model: model.modelName,
            table: definition.tableName,
            column: desiredName,
            from: previous.name,
            to: desiredName,
            supported: capabilities.renameColumn === true,
            destructive: false,
            reason: capabilities.renameColumn === true ? undefined : 'adapter does not support renaming columns'
          });
          continue;
        }

        const initialValue = Object.prototype.hasOwnProperty.call(raw, 'initialValue') ? raw.initialValue : columnDef.defaultValue;
        const expression = initialValue && typeof initialValue === 'object' && typeof initialValue.expression === 'string';
        const canInitialize = initialValue !== undefined || columnDef.allowNull !== false;
        const supported = canInitialize && (!expression || capabilities.expressions === true);
        push({
          action: 'addColumn',
          model: model.modelName,
          table: definition.tableName,
          column: desiredName,
          attribute: attrName,
          definition: columnDef,
          initialValue,
          supported,
          destructive: false,
          reason: !canInitialize ? 'NOT NULL column without initialValue or defaultValue'
            : !supported ? 'initialValue expressions are not supported by this adapter'
              : undefined
        });
        continue;
      }

      const desiredLen = desiredLength(columnDef);
      const physicalLen = parseLength(physical.length ?? physical.type);
      if (desiredLen !== null && physicalLen !== null && desiredLen !== physicalLen) {
        const widening = desiredLen > physicalLen;
        push({
          action: 'modifyColumn',
          model: model.modelName,
          table: definition.tableName,
          column: physical.name,
          attribute: attrName,
          from: physicalLen,
          to: desiredLen,
          destructive: !widening,
          supported: widening && capabilities.alterColumn === true && capabilities.writable !== false,
          reason: widening
            ? (capabilities.alterColumn === true ? undefined : 'adapter does not support altering columns')
            : 'reducing length may destroy data'
        });
      }

      const desiredDefault = normalizeDefault(columnDef.defaultValue);
      const physicalDefault = normalizeDefault(physical.defaultValue);
      if (columnDef.defaultCurrentTimestamp !== true && desiredDefault !== undefined && desiredDefault !== physicalDefault) {
        push({
          action: 'changeDefault',
          model: model.modelName,
          table: definition.tableName,
          column: physical.name,
          attribute: attrName,
          from: physicalDefault,
          to: desiredDefault,
          supported: capabilities.alterColumn === true && capabilities.writable !== false,
          destructive: false,
          reason: capabilities.alterColumn === true ? undefined : 'adapter does not support altering columns'
        });
      }
    }

    const desiredColumns = Object.entries(definition.columns || {})
      .map(([attrName, columnDef]) => columnDef.field || definition.attrToColumn?.[attrName] || attrName);
    for (const column of physicalColumns) {
      const expected = desiredColumns.some(name => compareName(name, column.name));
      if (!expected) entry.warnings.push({ type: 'unmanagedColumn', table: definition.tableName, column: column.name });
    }

    const inspectorNames = new Set((structure.indexes || []).map(index => index.name || index.constraintName));
    for (const index of definition.indexes || []) {
      if (!inspectorNames.has(index.name)) {
        push({ action: 'createIndex', model: model.modelName, table: definition.tableName, definition: index, supported: capabilities.addIndex === true && capabilities.writable !== false, destructive: false });
      }
    }
    for (const uk of definition.uniqueConstraints || []) {
      if (!inspectorNames.has(uk.constraintName)) {
        push({ action: 'createIndex', model: model.modelName, table: definition.tableName, definition: { ...uk, name: uk.constraintName, unique: true }, supported: capabilities.addIndex === true && capabilities.writable !== false, destructive: false });
      }
    }

    const fkNames = new Set((structure.foreignKeys || []).map(fk => fk.constraintName || fk.name));
    for (const fk of definition.foreignKeys || []) {
      if (!fkNames.has(fk.constraintName)) {
        push({ action: 'addForeignKey', model: model.modelName, table: definition.tableName, definition: fk, supported: capabilities.addConstraint === true && capabilities.writable !== false, destructive: false });
      }
    }

    if (entry.operations.length > 0) entry.state = 'pending';
    entries.push(entry);
  }

  operations.sort((a, b) => (ORDER[a.action] ?? 99) - (ORDER[b.action] ?? 99));
  return { entries, operations, errors };
}
