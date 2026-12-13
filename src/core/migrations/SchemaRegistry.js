import { Model } from '../Model.js';
import { DataTypes } from '../../data-types/index.js';

/**
 * Persists installed model versions in an internal `seq_schema` table.
 *
 * The table is created directly through the DDL contract. Its model is never
 * registered in Seq's model registry or sync pipeline, which avoids circular
 * dependencies with the migration system itself.
 */
export class SchemaRegistry {
  /**
   * @param {import('../Seq.js').Seq} seq
   */
  constructor(seq) {
    this._seq = seq;
    this.tableName = 'seq_schema';
    this._model = null;
  }

  get model() {
    if (!this._model) {
      class SeqSchema extends Model {}
      SeqSchema.init({
        model: { type: DataTypes.STRING(255), allowNull: false, unique: true },
        version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        targetVersion: { type: DataTypes.INTEGER, allowNull: true },
        status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'applied' },
        operations: { type: DataTypes.ARRAY(), allowNull: true },
        error: { type: DataTypes.STRING(4000), allowNull: true },
        startedAt: { type: DataTypes.DATE, allowNull: true },
        finishedAt: { type: DataTypes.DATE, allowNull: true }
      }, {
        seq: this._seq,
        modelName: 'SeqSchema',
        tableName: this.tableName,
        timestamps: false
      });
      this._model = SeqSchema;
    }
    return this._model;
  }

  _definition() {
    return this._seq.buildTableDefinition(this.model);
  }

  async exists() {
    return this._adapter.ddl.hasTable(this.tableName);
  }

  get _adapter() {
    return this._seq.adapter;
  }

  /**
   * Creates the internal table if needed and registers its schema so DML works.
   */
  async ensureTable() {
    const adapter = this._adapter;
    if (adapter.schemas.has(this.tableName)) return;
    if (await this.exists()) {
      const definition = this._definition();
      const introspected = typeof adapter.ddl.introspectDefinition === 'function'
        ? await adapter.ddl.introspectDefinition(definition)
        : adapter.ddl.normalizeDefinition(definition);
      adapter.ddl._registerSchema(introspected, { preserveConstraints: true });
      return;
    }
    await adapter.ddl.createTable(this._definition());
  }

  async read() {
    if (!(await this.exists())) return [];
    await this.ensureTable();
    const rows = await this._adapter.dml.selectAll(this.model, {});
    return rows.map(row => row.dataValues ? { ...row.dataValues } : { ...row });
  }

  async get(modelName) {
    const rows = await this.read();
    return rows.find(row => row.model === modelName) || null;
  }

  async write(record) {
    await this.ensureTable();
    const existing = await this.get(record.model);
    if (existing) {
      await this._adapter.dml.update(this.model, record, { where: { model: record.model } });
      return;
    }
    await this._adapter.dml.insert(this.model, record, {});
  }

  /**
   * Marks a model as being migrated. Used as a persistent guard against
   * concurrent migrations and partially applied runs.
   */
  async markRunning(modelName, target, operations) {
    const previous = await this.get(modelName);
    await this.write({
      model: modelName,
      version: previous?.version ?? 0,
      targetVersion: target,
      status: 'running',
      operations,
      error: null,
      startedAt: new Date(),
      finishedAt: null
    });
  }

  async markApplied(modelName, target, operations) {
    await this.write({
      model: modelName,
      version: target,
      targetVersion: target,
      status: 'applied',
      operations,
      error: null,
      startedAt: null,
      finishedAt: null
    });
  }

  async markFailed(modelName, target, operations, error) {
    const previous = await this.get(modelName);
    await this.write({
      model: modelName,
      version: previous?.version ?? 0,
      targetVersion: target,
      status: 'failed',
      operations,
      error: error ? JSON.stringify({ name: error.name, message: error.message, code: error.code ?? null }) : null,
      startedAt: null,
      finishedAt: null
    });
  }
}
