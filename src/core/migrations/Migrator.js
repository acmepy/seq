import { MigrationError } from '../errors/MigrationError.js';
import { SchemaRegistry } from './SchemaRegistry.js';
import { buildMigrationPlan } from './SchemaPlanner.js';
import { prepareInitialValue } from './ValueInitializer.js';

/**
 * Coordinates declarative, version-driven schema migrations.
 *
 * Migrations are explicit: nothing runs on Seq.init(). `plan()` is read-only.
 */
export class Migrator {
  /**
   * @param {import('../Seq.js').Seq} seq
   */
  constructor(seq) {
    this._seq = seq;
    this._registry = new SchemaRegistry(seq);
  }

  get adapter() {
    return this._seq.adapter;
  }

  get capabilities() {
    return this.adapter.capabilities || {};
  }

  _models() {
    return [...this._seq.models].filter(model => model && model.modelName !== 'SeqSchema');
  }

  _definitions(models) {
    return models.map(model => this._seq.buildTableDefinition(model));
  }

  async _versions() {
    return this._registry.read();
  }

  async _inspect(tableName) {
    const ddl = this.adapter.ddl;
    if (typeof ddl.inspectStructure === 'function') return ddl.inspectStructure(tableName);
    if (typeof ddl.describeTable === 'function') return ddl.describeTable(tableName);
    throw new MigrationError('This adapter does not support schema inspection', {
      code: 'SEQ_MIGRATION_INSPECTOR_REQUIRED',
      details: { table: tableName }
    });
  }

  /**
   * Returns installed versions without inspecting table structure.
   * @returns {Promise<Array<object>>}
   */
  async status() {
    const versions = await this._versions();
    const byModel = new Map(versions.map(record => [record.model, record]));
    return this._models().map(model => {
      const record = byModel.get(model.modelName) || null;
      const target = model.options?.version ?? null;
      return {
        model: model.modelName,
        table: model.tableName,
        installed: record?.version ?? null,
        target: Number.isInteger(target) ? target : null,
        state: record?.status || (target ? 'uninstalled' : 'unversioned'),
        pending: target ? (record?.version ?? 0) < target : false
      };
    });
  }

  /**
   * Returns a read-only plan of pending operations.
   * @param {object} [options]
   * @param {string|string[]} [options.model]
   * @returns {Promise<object>}
   */
  async plan(options = {}) {
    const models = this._models().filter(model => this._matches(model, options.model));
    const versions = await this._versions();
    return buildMigrationPlan({
      models,
      definitions: this._definitions(models),
      versions,
      inspect: tableName => this._inspect(tableName),
      capabilities: this.capabilities
    });
  }

  _matches(model, selector) {
    if (selector === undefined) return true;
    if (Array.isArray(selector)) return selector.includes(model.modelName) || selector.includes(model.tableName);
    return selector === model.modelName || selector === model.tableName;
  }

  /**
   * Executes pending migrations.
   * @param {object} [options]
   * @param {string|string[]} [options.model]
   * @param {boolean|string[]} [options.adopt] - Explicitly adopt tables without a version record.
   * @returns {Promise<object>}
   */
  async up(options = {}) {
    const versions = await this._versions();
    const running = versions.find(record => record.status === 'running');
    if (running) {
      throw new MigrationError(`Model "${running.model}" has a migration in progress`, {
        code: 'SEQ_MIGRATION_IN_PROGRESS',
        details: { model: running.model }
      });
    }

    const plan = await this.plan(options);
    if (plan.errors.length > 0) throw plan.errors[0];

    await this._registry.ensureTable();

    const applied = [];
    const skipped = [];

    for (const entry of plan.entries) {
      if (!['missing', 'adopt', 'pending'].includes(entry.state)) continue;

      if (entry.state === 'adopt' && !this._isAdopted(entry.model, options.adopt)) {
        throw new MigrationError(`Table "${entry.table}" exists without a recorded version; adoption is required`, {
          code: 'SEQ_MIGRATION_ADOPTION_REQUIRED',
          details: { model: entry.model, table: entry.table }
        });
      }

      const operations = entry.operations.map(operation => ({ ...operation }));
      await this._registry.markRunning(entry.model, entry.target, operations.map(op => ({ action: op.action, supported: op.supported })));

      try {
        for (const operation of operations) {
          const executed = await this._executeOperation(entry, operation);
          if (!executed) skipped.push({ model: entry.model, table: entry.table, action: operation.action, reason: operation.reason });
        }
        await this._verify(entry);
        await this._registry.markApplied(entry.model, entry.target, operations.map(op => ({ action: op.action, supported: op.supported })));
        applied.push({ model: entry.model, table: entry.table, version: entry.target });
      } catch (error) {
        await this._registry.markFailed(entry.model, entry.target, operations.map(op => ({ action: op.action, supported: op.supported })), error);
        throw error;
      }
    }

    this._seq._log('info', {
      type: 'migration',
      message: 'Migration complete',
      applied: applied.length,
      skipped: skipped.length
    });
    return { applied, skipped, plan };
  }

  _isAdopted(modelName, adopt) {
    if (adopt === true) return true;
    if (Array.isArray(adopt)) return adopt.includes(modelName);
    return false;
  }

  async _executeOperation(entry, operation) {
    const ddl = this.adapter.ddl;
    const model = this._seq.getModel(entry.model);

    if (operation.action === 'createTable') {
      await ddl.createTable(operation.definition);
      return true;
    }
    if (operation.action === 'adopt') return true;

    if (operation.supported === false) return false;

    if (operation.action === 'addColumn') {
      const { columnDef, after } = await prepareInitialValue({
        columnDef: operation.definition,
        rawAttribute: model?.rawAttributes?.[operation.attribute] || {},
        context: {
          adapter: this.adapter,
          db: this.adapter,
          model,
          attribute: operation.attribute,
          tableName: entry.table,
          column: operation.column
        },
        capabilities: this.capabilities
      });
      await ddl.addColumns(entry.table, { [operation.attribute]: columnDef });
      for (const callback of after) await callback();
      return true;
    }

    if (operation.action === 'createIndex') {
      const definition = operation.definition;
      if (definition.unique === true) await ddl.addUniqueConstraint(entry.table, definition);
      else await ddl.addIndex(entry.table, definition);
      return true;
    }

    if (operation.action === 'addForeignKey') {
      await ddl.addForeignKey(entry.table, operation.definition);
      return true;
    }

    return false;
  }

  async _verify(entry) {
    if (this.capabilities.writable === false) return;
    try {
      await this._inspect(entry.table);
    } catch (error) {
      throw new MigrationError(`Migration verification failed for table "${entry.table}"`, {
        code: 'SEQ_MIGRATION_VERIFY_FAILED',
        cause: error,
        details: { model: entry.model, table: entry.table }
      });
    }
  }
}
