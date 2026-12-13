import { clone } from '../utils/clone.js';
import { Association } from './Association.js';
import { ModelError } from './errors/ModelError.js';
import { ValidationError, ValidationWhereError, ValidationOrderError, ValidationLimitError, ValidationOffsetError } from './errors/ValidationError.js';
import { DataTypes } from '../data-types/index.js';
import { normalizeInclude, resolveAssociation, resolveIncludeAlias } from '../utils/include.js';
import { primaryAttributes, keyObject, valuesFor } from '../utils/keys.js';
import { hasEffectiveWhere } from '../utils/where.js';
import { modelTenant } from './TenantResolver.js';
import { tenantQuery } from './TenantQueryScope.js';

/**
 * Base Model class. All user-defined models must extend this.
 * Provides static methods for CRUD operations and instance methods for record manipulation.
 *
 * @template TValues
 */
export class Model {
  /**
   * Creates a new Model instance representing a record.
   * @param {Partial<TValues>} values - The record values.
   * @param {import('../../types/index.d.ts').BuildOptions} [options] - Creation options.
   */
  constructor(values = {}, options = {}) {
    this._options = options;
    this.dataValues = {};
    this._changed = {};
    this._isNew = options._isNew !== undefined ? options._isNew : true;
    this._originalPrimaryKey = keyObject(primaryAttributes(this.constructor), valuesFor(values, primaryAttributes(this.constructor)));

    const Ctor = this.constructor;
    const attrs = Ctor.rawAttributes || {};
    Ctor.seq?._tenants.remember(this, values);
    const tenantAttribute = Ctor.options?.tenant ? modelTenant(Ctor)?.attribute : null;

    if (options._partial) {
      for (const [key, value] of Object.entries(values)) this.dataValues[key] = value;
      return;
    }

    for (const key of Object.keys(attrs)) {
      if (Ctor._isVirtualAttribute(attrs[key]) && !(key in values) && attrs[key].defaultValue === undefined) {
        continue;
      } else if (key in values) {
        this.dataValues[key] = values[key];
      } else if (key === tenantAttribute) {
        continue;
      } else if (attrs[key].defaultValue !== undefined) {
        const dv = attrs[key].defaultValue;
        this.dataValues[key] = typeof dv === 'function' ? dv() : dv;
      } else {
        this.dataValues[key] = null;
      }
    }

    // Include any extra values not in attributes (e.g. timestamps added externally)
    for (const key of Object.keys(values)) {
      if (!(key in this.dataValues)) this.dataValues[key] = values[key];
    }
  }

  /**
   * Initializes the model with attributes and options.
   * @param {import('../../types/index.d.ts').AttributeMap} attributes - Attribute definitions.
   * @param {import('../../types/index.d.ts').ModelOptions} options - Model options.
   * @returns {typeof Model}
   */
  static init(attributes, options = {}) {
    if (!attributes || typeof attributes !== 'object') throw new Error('Model.init requires an attributes object');

    this.rawAttributes = {};
    this.primaryKeyAttribute = null;
    this.primaryKeyAttributes = [];
    this.autoIncrementAttribute = null;

    for (const [name, def] of Object.entries(attributes)) {
      if (!def.type) throw new Error(`Attribute "${name}" must have a type`);
      for (const action of [def.onDelete, def.onUpdate]) {
        if (action !== undefined && !['RESTRICT', 'CASCADE', 'SET NULL'].includes(action)) {
          throw new ModelError(`Attribute "${name}" has an invalid foreign-key action`, { code: 'SEQ_ASSOCIATION_INVALID_ACTION' });
        }
      }
      this.rawAttributes[name] = { ...def, type: this._normalizeDataType(def.type) };
      if (def.primaryKey) {
        this.primaryKeyAttributes.push(name);
      }
      if (def.autoIncrement) {
        if (this.autoIncrementAttribute) throw new Error('Model must not have more than one autoIncrement attribute');
        this.autoIncrementAttribute = name;
      }
    }

    this.primaryKeyAttribute = this.primaryKeyAttributes.length === 1 ? this.primaryKeyAttributes[0] : null;

    // Schema versioning — models without a version stay outside migrations
    this.version = options.version === undefined ? null : options.version;
    if (this.version !== null && (!Number.isInteger(this.version) || this.version < 1)) {
      throw new ModelError('Model version must be a positive integer', { code: 'SEQ_MODEL_INVALID_VERSION', details: { model: this.modelName || options.modelName } });
    }
    for (const [name, def] of Object.entries(this.rawAttributes)) {
      const since = def.since === undefined ? 1 : def.since;
      const version = def.version === undefined ? since : def.version;
      if (!Number.isInteger(since) || since < 1 || !Number.isInteger(version) || version < 1 || version < since) {
        throw new ModelError(`Attribute "${name}" has inconsistent version metadata`, {
          code: 'SEQ_MODEL_INVALID_ATTRIBUTE_VERSION',
          details: { model: this.modelName || options.modelName, attribute: name, since, version }
        });
      }
      if (this.version !== null && version > this.version) {
        throw new ModelError(`Attribute "${name}" version ${version} exceeds model version ${this.version}`, {
          code: 'SEQ_MODEL_ATTRIBUTE_VERSION_AHEAD',
          details: { model: this.modelName || options.modelName, attribute: name, since, version, modelVersion: this.version }
        });
      }
      this.rawAttributes[name].since = since;
      this.rawAttributes[name].version = version;
      if (def.renameFrom !== undefined && (typeof def.renameFrom !== 'string' || def.renameFrom.trim() === '')) {
        throw new ModelError(`Attribute "${name}" renameFrom must be a non-empty string`, {
          code: 'SEQ_MODEL_INVALID_RENAME_FROM',
          details: { model: this.modelName || options.modelName, attribute: name }
        });
      }
    }

    // Timestamps
    const timestamps = options.timestamps !== undefined ? options.timestamps : true;
    this.options = { ...options, timestamps };

    if (timestamps) {
      const createdAtField = options.createdAt || 'createdAt';
      const updatedAtField = options.updatedAt || 'updatedAt';

      if (!this.rawAttributes[createdAtField]) {
        this.rawAttributes[createdAtField] = {type: DataTypes.DATE, allowNull: true, defaultValue: () => new Date(), defaultCurrentTimestamp: true};
      }
      if (!this.rawAttributes[updatedAtField]) {
        this.rawAttributes[updatedAtField] = {type: DataTypes.DATE, allowNull: true, defaultValue: () => new Date(), defaultCurrentTimestamp: true};
      }
    }

    this.modelName = options.modelName || this.name;
    this.tableName = options.tableName;
    this.seq = options.seq || null;
    this.associations = this.associations || {};
    this._hooks = {};
    for (const [hookName, handlers] of Object.entries(options.hooks || {})) {
      this._hooks[hookName] = Array.isArray(handlers) ? [...handlers] : [handlers];
    }

    this.alias = options.alias || this.modelName.split(/(?=[A-Z])/).map(w => w[0].toLowerCase()).join('');

    return this;
  }

  static _normalizeDataType(type) {
    if (typeof type === 'function' && type._defaultType) return type._defaultType();
    return type;
  }

  static _isVirtualAttribute(def) {
    return def?.type?.key === 'VIRTUAL' || def?.type?.constructor?.name === 'VirtualType';
  }

  static _resolveThrough(through) {
    if (typeof through === 'string') {
      return { through, throughModel: null, throughTable: through };
    }
    const throughModel = through?.model || through;
    if (typeof throughModel === 'function') {
      const throughTable = throughModel.tableName
        || throughModel.modelName
        || throughModel.name;
      return { through, throughModel, throughTable };
    }
    return { through, throughModel: null, throughTable: through };
  }

  /**
   * Hook for automatic initialization when registered with Seq.
   * Override in subclasses.
   * @param {import('./Seq.js').Seq} seq
   */
  static define(seq) {}

  static _defaultForeignKeyName(referencedModelName, pkAttr) {
    const ref = referencedModelName;
    const pk = pkAttr.charAt(0).toUpperCase() + pkAttr.slice(1);
    return ref.charAt(0).toLowerCase() + ref.slice(1) + pk;
  }

  static hasMany(target, options = {}) {
    if (!target) throw new ModelError('hasMany requires a target model', { code: 'SEQ_ASSOCIATION_INVALID_TARGET' });
    const fkAttr = this._associationForeignKey(target, options, false);
    if (!this.associations) this.associations = {};
    if (!options.as) options.as = (target.modelName || target.name || 'unknown').toLowerCase() + 's';
    const assoc = new Association('hasMany', this, target, { ...options, foreignKey: fkAttr });
    this._storeAssociation(assoc, target);
    return this;
  }

  static hasOne(target, options = {}) {
    if (!target) throw new ModelError('hasOne requires a target model', { code: 'SEQ_ASSOCIATION_INVALID_TARGET' });
    const fkAttr = this._associationForeignKey(target, options, false);
    if (!this.associations) this.associations = {};
    if (!options.as) options.as = (target.modelName || target.name || 'unknown').toLowerCase();
    const assoc = new Association('hasOne', this, target, { ...options, foreignKey: fkAttr });
    this._storeAssociation(assoc, target);
    return this;
  }

  static belongsTo(target, options = {}) {
    if (!target) throw new ModelError('belongsTo requires a target model', { code: 'SEQ_ASSOCIATION_INVALID_TARGET' });
    const fkAttr = this._associationForeignKey(target, options, true);
    if (!this.associations) this.associations = {};
    if (!options.as) options.as = (target.modelName || target.name || 'unknown').toLowerCase();
    const assoc = new Association('belongsTo', this, target, { ...options, foreignKey: fkAttr });
    this._storeAssociation(assoc, target);
    return this;
  }

  static belongsToMany(target, options = {}) {
    if (!target) throw new ModelError('belongsToMany requires a target model', { code: 'SEQ_ASSOCIATION_INVALID_TARGET' });
    if (primaryAttributes(this).length > 1 || primaryAttributes(target).length > 1 || Array.isArray(options.foreignKey) || Array.isArray(options.otherKey)) {
      throw new ModelError('belongsToMany does not support composite keys yet', { code: 'SEQ_ASSOCIATION_COMPOSITE_MANY_TO_MANY_UNSUPPORTED' });
    }
    if (!options.through) throw new ModelError('belongsToMany requires a "through" option', { code: 'SEQ_ASSOCIATION_MISSING_THROUGH' });

    const fkAttr = options.foreignKey || this._defaultForeignKeyName(this.modelName, this.primaryKeyAttribute || 'id');
    const otherKey = options.otherKey || this._defaultForeignKeyName(target.modelName || target.name, target.primaryKeyAttribute || 'id');
    const throughInfo = this._resolveThrough(options.through);
    if (!this.associations) this.associations = {};
    if (!options.as) options.as = (target.modelName || target.name || 'unknown').toLowerCase() + 's';
    const assoc = new Association('belongsToMany', this, target, { ...options, ...throughInfo, foreignKey: fkAttr, otherKey });
    this._storeAssociation(assoc, target);
    return this;
  }

  static _associationForeignKey(target, options, belongsTo) {
    const parent = belongsTo ? target : this;
    const child = belongsTo ? this : target;
    const keys = primaryAttributes(parent).length ? primaryAttributes(parent) : ['id'];
    const supplied = options.foreignKey;
    const defaultKeys = !belongsTo && keys.length === 1 ? [target.primaryKeyAttribute || 'id'] : keys;
    const fields = supplied === undefined ? defaultKeys.map(key => this._defaultForeignKeyName(parent.modelName || parent.name, key))
      : (Array.isArray(supplied) ? [...supplied] : [supplied]);
    if (fields.length !== keys.length || new Set(fields).size !== fields.length || fields.some(field => typeof field !== 'string' || !field)) {
      throw new ModelError('foreignKey must contain one distinct attribute for each referenced primary-key component, in order', { code: 'SEQ_ASSOCIATION_INVALID_FOREIGN_KEY' });
    }
    for (const field of fields) {
      if (child.rawAttributes && (!child.rawAttributes[field] || child._isVirtualAttribute(child.rawAttributes[field]))) {
        throw new ModelError(`Model "${child.modelName}" must have a "${field}" attribute for association`, { code: 'SEQ_ASSOCIATION_MISSING_FK' });
      }
    }
    return fields.length === 1 ? fields[0] : fields;
  }

  static _storeAssociation(association, target) {
    const alias = association.as || target.modelName || target.name;
    this.associations[alias] = association;
    const legacyKey = target.modelName || target.name;
    if (legacyKey && !Object.prototype.hasOwnProperty.call(this.associations, legacyKey)) {
      Object.defineProperty(this.associations, legacyKey, { value: association, configurable: true, writable: true });
    }
  }

  /**
   * Returns this model's associations as include descriptors.
   * @returns {Array<{ model: typeof Model, name: string, as: string, foreignKey: string|string[]|null, otherKey?: string|null }>}
   */
  static getAssociationIncludes() {
    const seen = new Set();
    const includes = [];
    for (const association of Object.values(this.associations || {})) {
      if (!association || seen.has(association)) continue;
      seen.add(association);
      const include = {
        model: association.target,
        name: association.target?.modelName || association.target?.name,
        as: association.as || association.target?.modelName || association.target?.name,
        foreignKey: association.foreignKey || null
      };
      if (association.otherKey) include.otherKey = association.otherKey;
      includes.push(include);
    }
    return includes;
  }

  /**
   * Returns the adapter associated with this model.
   */
  static get _adapter() {
    return this.seq?.adapter;
  }

  /**
   * Logs a message if logging is enabled on the Seq instance.
   * @param {...*} args
   */
  static _log(...args) {
    this.seq?._log(...args);
  }

  static async _measureOperation(operation, execute) {
    const startedAt = performance.now();
    try {
      const result = await execute();
      const operationDurationMs = performance.now() - startedAt;
      const level = this.seq?._isSlowOperation(operationDurationMs) ? 'warn' : 'trace';
      this._log(level, {
        type: 'model-operation',
        operation,
        model: this.modelName,
        operationDurationMs
      });
      return result;
    } catch (error) {
      const operationDurationMs = performance.now() - startedAt;
      this._log('error', {
        type: 'model-operation',
        operation,
        model: this.modelName,
        operationDurationMs,
        error: { name: error.name, message: error.message, code: error.code, errors: error.errors, details: error.details, stack: error.stack }
      });
      throw error;
    }
  }

  /**
   * Registers a model hook.
   * @param {string} name
   * @param {Function} handler
   * @returns {typeof Model}
   */
  static addHook(name, handler) {
    if (typeof handler !== 'function') {
      throw new TypeError(`Hook "${name}" must be a function`);
    }
    if (!this._hooks) this._hooks = {};
    if (!this._hooks[name]) this._hooks[name] = [];
    this._hooks[name].push(handler);
    return this;
  }

  /**
   * Runs registered hooks sequentially.
   * @param {string} name
   * @param {...*} args
   * @returns {Promise<void>}
   */
  static async _runHooks(name, ...args) {
    const hooks = this._hooks?.[name] || [];
    for (const hook of hooks) {
      await hook.apply(this, args);
    }
  }

  static async _invalidateCache(options = {}) {
    if (!this.seq || !this.seq.cache) return;
    const tenantId = this.seq._tenants.current();
    const invalidate = () => this.seq.cache.invalidate(this.modelName, modelTenant(this) ? { tenantId } : undefined);
    if (options.transaction && typeof options.transaction.afterCommit === 'function') {
      options.transaction.afterCommit(invalidate);
    } else {
      await invalidate();
    }
  }

  /**
   * Creates a new record.
   * @template {typeof Model} T
   * @this {T}
   * @param {object} values
   * @param {import('../../types/index.d.ts').MutationOptions} [options]
   * @returns {Promise<InstanceType<T>>}
   */
  static async create(values = {}, options = {}) {
    if (options.include) {
      const includes = normalizeInclude(options.include);
      this._validateIncludes(includes);
      const run = transaction => this._createWithIncludes(values, { ...options, include: includes, transaction });
      if (options.transaction || !this.seq) return run(options.transaction);
      return this.seq.transaction(run);
    }

    //this._log('trace', `${this.modelName}.create`, values);
    if (options.hooks !== false) await this._runHooks('beforeCreate', values, options);
    const result = await this._adapter.dml.insert(this, values, options);
    if (options.hooks !== false) await this._runHooks('afterCreate', result, options);
    await this._invalidateCache(options);
    return result;
  }

  static async _createWithIncludes(values = {}, options = {}) {
    const includes = options.include || [];
    this._validateNestedCreateIncludes(includes);
    const parentValues = this._stripNestedCreateValues(values, includes);
    if (options.hooks !== false) await this._runHooks('beforeCreate', parentValues, options);
    const result = await this._adapter.dml.insert(this, parentValues, options);

    for (const include of includes) await this._createIncludedAssociation(result, values, include, options);

    if (options.hooks !== false) await this._runHooks('afterCreate', result, options);
    await this._invalidateCache(options);
    return result;
  }

  static _validateNestedCreateIncludes(includes) {
    for (const include of includes) {
      const assoc = resolveAssociation(this, include);
      const alias = resolveIncludeAlias(include, this);
      if (!assoc) throw new ModelError(`No association found for include "${alias}" on model "${this.modelName}"`, { code: 'SEQ_INCLUDE_ASSOCIATION_NOT_FOUND' });
      if (assoc.type !== 'hasMany' && assoc.type !== 'hasOne') {
        throw new ModelError(`Nested create only supports hasMany and hasOne includes; "${alias}" is ${assoc.type}`, {
          code: 'SEQ_NESTED_CREATE_UNSUPPORTED_ASSOCIATION',
          details: { model: this.modelName, include: alias, associationType: assoc.type }
        });
      }
    }
  }

  static _stripNestedCreateValues(values, includes) {
    const nestedKeys = new Set(includes.map(include => resolveIncludeAlias(include, this)));
    return Object.fromEntries(Object.entries(values).filter(([key]) => !nestedKeys.has(key)));
  }

  static async _createIncludedAssociation(parent, sourceValues, include, options) {
    const assoc = resolveAssociation(this, include);
    const alias = resolveIncludeAlias(include, this);

    const nestedValue = sourceValues[alias];
    if (nestedValue === undefined) return;

    const foreignValues = keyObject(assoc.foreignKeys, valuesFor(parent, assoc.referencedKeys));
    const childOptions = { ...options, include: include.include || [] };

    if (assoc.type === 'hasMany') {
      if (!Array.isArray(nestedValue)) throw new ModelError(`Nested create include "${alias}" must be an array for hasMany association`, {code: 'SEQ_NESTED_CREATE_INVALID_VALUE', details: { model: this.modelName, include: alias, associationType: assoc.type }});
      const children = [];
      for (const childValue of nestedValue) children.push(await assoc.target.create({ ...childValue, ...foreignValues }, childOptions));
      parent.setDataValue(alias, children);
      return;
    }

    if (nestedValue === null) {
      parent.setDataValue(alias, null);
      return;
    }
    if (typeof nestedValue !== 'object' || Array.isArray(nestedValue)) {
      throw new ModelError(`Nested create include "${alias}" must be an object for hasOne association`, {
        code: 'SEQ_NESTED_CREATE_INVALID_VALUE',
        details: { model: this.modelName, include: alias, associationType: assoc.type }
      });
    }
    const child = await assoc.target.create({ ...nestedValue, ...foreignValues }, childOptions);
    parent.setDataValue(alias, child);
  }

  /**
   * Creates multiple records.
   * @template {typeof Model} T
   * @this {T}
   * @param {object[]} records
   * @param {import('../../types/index.d.ts').MutationOptions} [options]
   * @returns {Promise<Array<InstanceType<T>>>}
   */
  static async bulkCreate(records = [], options = {}) {
    //this._log('trace', `${this.modelName}.bulkCreate`, records);
    if (options.hooks !== false) await this._runHooks('beforeBulkCreate', records, options);
    const result = await this._adapter.dml.bulkInsert(this, records, options);
    if (options.hooks !== false) await this._runHooks('afterBulkCreate', result, options);
    await this._invalidateCache(options);
    return result;
  }

  /**
   * Creates a record or updates the existing one matched by the adapter.
   * @template {typeof Model} T
   * @this {T}
   * @param {object} values
   * @param {import('../../types/index.d.ts').UpsertOptions} [options]
   * @returns {Promise<[InstanceType<T>, boolean]>}
   */
  static async upsert(values = {}, options = {}) {
    //this._log('trace', `${this.modelName}.upsert`, values, options);
    if (options?.where !== undefined && !hasEffectiveWhere(options.where)) throw new ValidationWhereError();
    if (options.include) {
      const includes = normalizeInclude(options.include);
      this._validateIncludes(includes);
      const run = transaction => this._upsertWithIncludes(values, { ...options, include: includes, transaction });
      if (options.transaction || !this.seq) return run(options.transaction);
      return this.seq.transaction(run);
    }

    if (options.hooks !== false) await this._runHooks('beforeUpsert', values, options);
    const result = await this._adapter.dml.upsert(this, values, options);
    if (options.hooks !== false) await this._runHooks('afterUpsert', result, options);
    await this._invalidateCache(options);
    return result;
  }

  static async _upsertWithIncludes(values = {}, options = {}) {
    const includes = options.include || [];
    this._validateNestedCreateIncludes(includes);
    const parentValues = this._stripNestedCreateValues(values, includes);
    const mutationOptions = { ...options };
    delete mutationOptions.include;

    if (options.hooks !== false) await this._runHooks('beforeUpsert', parentValues, mutationOptions);
    const result = await this._adapter.dml.upsert(this, parentValues, mutationOptions);
    const [parent] = result;

    for (const include of includes) await this._upsertIncludedAssociation(parent, values, include, mutationOptions);

    if (options.hooks !== false) await this._runHooks('afterUpsert', result, mutationOptions);
    await this._invalidateCache(mutationOptions);
    return result;
  }

  static async _upsertIncludedAssociation(parent, sourceValues, include, options) {
    const assoc = resolveAssociation(this, include);
    const alias = resolveIncludeAlias(include, this);
    const nestedValue = sourceValues[alias];
    if (nestedValue === undefined) return;

    const foreignValues = keyObject(assoc.foreignKeys, valuesFor(parent, assoc.referencedKeys));
    const childOptions = { ...options, include: include.include || [] };

    if (assoc.type === 'hasMany') {
      if (!Array.isArray(nestedValue)) throw new ModelError(`Nested upsert include "${alias}" must be an array for hasMany association`, { code: 'SEQ_NESTED_UPSERT_INVALID_VALUE', details: { model: this.modelName, include: alias, associationType: assoc.type } });
      const children = [];
      for (const childValue of nestedValue) {
        const [child] = await assoc.target.upsert({ ...childValue, ...foreignValues }, childOptions);
        children.push(child);
      }
      parent.setDataValue(alias, children);
      return;
    }

    if (nestedValue === null) {
      parent.setDataValue(alias, null);
      return;
    }
    if (typeof nestedValue !== 'object' || Array.isArray(nestedValue)) {
      throw new ModelError(`Nested upsert include "${alias}" must be an object or null for hasOne association`, {
        code: 'SEQ_NESTED_UPSERT_INVALID_VALUE',
        details: { model: this.modelName, include: alias, associationType: assoc.type }
      });
    }
    const [child] = await assoc.target.upsert({ ...nestedValue, ...foreignValues }, childOptions);
    parent.setDataValue(alias, child);
  }

  /**
   * Finds a record by primary key.
   * @template {typeof Model} T
   * @this {T}
   * @param {*} id
   * @param {import('../../types/index.d.ts').QueryOptions} [options]
   * @returns {Promise<InstanceType<T>|null>}
   */
  static async findByPk(id, options = {}) {
    //this._log('trace', `${this.modelName}.findByPk`, id);
    const keys = primaryAttributes(this);
    if (!keys.length) throw new Error(`Model "${this.modelName}" has no primary key`);
    let where;
    if (keys.length === 1) where = { [keys[0]]: id };
    else {
      const valid = value => typeof value === 'string' || typeof value === 'boolean' || typeof value === 'bigint'
        || (typeof value === 'number' && Number.isFinite(value)) || (value instanceof Date && Number.isFinite(value.getTime()));
      if (!id || typeof id !== 'object' || Array.isArray(id) || Object.keys(id).length !== keys.length || keys.some(key => !Object.hasOwn(id, key) || !valid(id[key]))) {
        throw new ModelError('findByPk requires an object with every primary-key component', { code: 'SEQ_MODEL_INVALID_PRIMARY_KEY' });
      }
      where = keyObject(keys, valuesFor(id, keys));
    }
    return this.findOne({ ...options, where });
  }

  /**
   * Finds a record matching where or creates it when it does not exist.
   * @template {typeof Model} T
   * @this {T}
   * @param {object} where
   * @param {object} values
   * @param {import('../../types/index.d.ts').MutationOptions} [options]
   * @returns {Promise<[InstanceType<T>, boolean]>}
   */
  static async findOrCreate(where, values = {}, options = {}) {
    const instance = await this.findOne({ ...options, where });
    if (instance) return [instance, false];

    return [await this.create({ ...values, ...where }, options), true];
  }

  static _toPlainValue(value) {
    if (value === null || value === undefined) return value;
    if (Array.isArray(value)) return value.map(item => this._toPlainValue(item));
    if (value instanceof Model) return value.get({ plain: true });
    if (value instanceof Date) return value;
    if (typeof value === 'object') {
      const plain = {};
      for (const [key, child] of Object.entries(value)) plain[key] = this._toPlainValue(child);
      return plain;
    }
    return value;
  }

  static _normalizeFindResult(result, plain = false) {
    if (!plain || result === null || result === undefined) return result;
    return this._toPlainValue(result);
  }

  /**
   * Finds one record matching the options.
   * @template {typeof Model} T
   * @this {T}
   * @param {import('../../types/index.d.ts').QueryOptions} [options]
   * @returns {Promise<InstanceType<T>|null>}
   */
  static async findOne(options = {}) {
    //this._log('trace', `${this.modelName}.findOne`, options);
    if (options.hooks !== false) await this._runHooks('beforeFind', options);
    options = tenantQuery(this, options);
    this.seq?._tenants.assertTransaction(options.transaction);
    
    const useCache = options.cache !== false && !options.transaction && this.seq?.cache;
    if (useCache) {
      const cacheResult = await this.seq.cache.get(this.modelName, 'findOne', options);
      if (cacheResult.hit) return this._normalizeFindResult(cacheResult.value, options.plain);
    }

    const result = await this._adapter.dml.selectOne(this, options);
    if (options.hooks !== false) await this._runHooks('afterFind', result, options);
    
    if (useCache) {
      await this.seq.cache.set(this.modelName, 'findOne', options, result);
    }
    
    return this._normalizeFindResult(result, options.plain);
  }

  /**
   * Finds all records matching the options.
   * @template {typeof Model} T
   * @this {T}
   * @param {import('../../types/index.d.ts').QueryOptions} [options]
   * @returns {Promise<Array<InstanceType<T>>>}
   */
  static async findAll(options = {}) {
    if (options.hooks !== false) await this._runHooks('beforeFind', options);
    options = tenantQuery(this, options);
    this.seq?._tenants.assertTransaction(options.transaction);
    if (options.where !== undefined && (typeof options.where !== 'object' || Array.isArray(options.where))) throw new ValidationWhereError();
    if (options.order !== undefined) this._validateOrder(options.order);
    if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1))  throw new ValidationLimitError();
    if (options.offset !== undefined && (!Number.isInteger(options.offset) || options.offset < 0)) throw new ValidationOffsetError();
    if (options.attributes !== undefined) this._validateAttributes(options.attributes);
    if (options.include) options.include = normalizeInclude(options.include);
    this._validateIncludes(options.include || []);
    //this._log('trace', `${this.modelName}.findAll`, options);
    
    const useCache = options.cache !== false && !options.transaction && this.seq?.cache;
    if (useCache) {
      const cacheResult = await this.seq.cache.get(this.modelName, 'findAll', options);
      if (cacheResult.hit) return this._normalizeFindResult(cacheResult.value, options.plain);
    }
    const result = await this._adapter.dml.selectAll(this, options);
    if (options.hooks !== false) await this._runHooks('afterFind', result, options);
    if (useCache) await this.seq.cache.set(this.modelName, 'findAll', options, result);
    return this._normalizeFindResult(result, options.plain);
  }

  static _validateIncludes(includes) {
    for (const include of includes || []) {
      if (!include.model) throw new ModelError('include requires a model', { code: 'SEQ_INCLUDE_INVALID_MODEL' });
      if (include.attributes != null) include.model._validateAttributes(include.attributes);
      include.model._validateIncludes(include.include || []);
    }
  }

  static _validateOrder(order) {
    if (!Array.isArray(order) || order.some(item => !Array.isArray(item) || item.length < 1 || item.length > 2)) {
      throw new ValidationOrderError();
    }
    for (const [attribute, direction = 'ASC'] of order) {
      if (typeof attribute !== 'string' || !Object.prototype.hasOwnProperty.call(this.rawAttributes || {}, attribute)) {
        throw new ValidationOrderError('order contains an unknown attribute');
      }
      if (typeof direction !== 'string' || !['ASC', 'DESC'].includes(direction.toUpperCase())) {
        throw new ValidationOrderError('order direction must be ASC or DESC');
      }
    }
  }

  static _validateAttributes(attributes) {
    if (!Array.isArray(attributes) || attributes.length === 0 || attributes.some(attribute =>
      typeof attribute !== 'string' || !Object.prototype.hasOwnProperty.call(this.rawAttributes || {}, attribute)
    )) {
      throw new ValidationError('attributes must contain known model attributes', { code: 'SEQ_VALIDATION_ATTRIBUTES' });
    }
  }

  /**
   * Counts records matching the options.
   * @param {import('../../types/index.d.ts').QueryOptions} [options]
   * @returns {Promise<number>}
   */
  static async count(options = {}) {
    if (options.hooks !== false) await this._runHooks('beforeCount', options);
    options = tenantQuery(this, options);
    this.seq?._tenants.assertTransaction(options.transaction);
    if (options.where !== undefined && (typeof options.where !== 'object' || Array.isArray(options.where))) throw new ValidationWhereError();
    //this._log('trace', `${this.modelName}.count`, options);
    const useCache = options.cache !== false && !options.transaction && this.seq?.cache;
    if (useCache) {
      const cacheResult = await this.seq.cache.get(this.modelName, 'count', options);
      if (cacheResult.hit) return cacheResult.value;
    }
    const result = await this._adapter.dml.count(this, options);
    if (options.hooks !== false) await this._runHooks('afterCount', result, options);
    if (useCache) await this.seq.cache.set(this.modelName, 'count', options, result);
    return result;
  }

  /**
   * Finds records and returns the total count for the same base query.
   * Pagination options apply only to rows, matching Sequelize's common usage.
   * @template {typeof Model} T
   * @this {T}
   * @param {import('../../types/index.d.ts').QueryOptions} [options]
   * @returns {Promise<{ count: number, rows: Array<InstanceType<T>> }>}
   */
  static async findAndCountAll(options = {}) {
    //this._log('trace', `${this.modelName}.findAndCountAll`, options);
    const findOptions = { ...options };
    const countOptions = { ...options };
    delete countOptions.attributes;
    delete countOptions.order;
    delete countOptions.limit;
    delete countOptions.offset;
    const [count, rows] = await Promise.all([this.count(countOptions), this.findAll(findOptions)]);

    return { count, rows };
  }

  /**
   * Updates records matching the where clause.
   * @param {object} values
   * @param {import('../../types/index.d.ts').MutationOptions} [options]
   * @returns {Promise<Model[]>}
   */
  static async update(values, options = {}) {
    if (!options?.include && !hasEffectiveWhere(options?.where)) throw new ValidationWhereError();
    if (options?.include) {
      const includes = normalizeInclude(options.include);
      this._validateIncludes(includes);
      const run = transaction => this._updateWithIncludes(values, { ...options, include: includes, transaction });
      if (options.transaction || !this.seq) return run(options.transaction);
      return this.seq.transaction(run);
    }

    //this._log('trace', `${this.modelName}.update`, values, options);
    if (options.hooks !== false) await this._runHooks('beforeUpdate', values, options);
    const result = await this._adapter.dml.update(this, values, options);
    if (options.hooks !== false) await this._runHooks('afterUpdate', result, options);
    await this._invalidateCache(options);
    return result;
  }

  static async _updateWithIncludes(values = {}, options = {}) {
    const includes = options.include || [];
    this._validateNestedCreateIncludes(includes);

    const where = this._resolveNestedUpdateWhere(values, options);
    const parentValues = this._stripNestedCreateValues(values, includes);
    const mutationOptions = { ...options, where };
    delete mutationOptions.include;
    if (options.hooks !== false) await this._runHooks('beforeUpdate', parentValues, mutationOptions);
    const result = Object.keys(parentValues).length || this.options.timestamps
      ? await this._adapter.dml.update(this, parentValues, mutationOptions)
      : await this._adapter.dml.selectAll(this, mutationOptions);
    for (const parent of result) for (const include of includes) await this._replaceIncludedAssociation(parent, values, include, mutationOptions);
    if (options.hooks !== false) await this._runHooks('afterUpdate', result, mutationOptions);
    await this._invalidateCache(mutationOptions);
    return result;
  }

  static _resolveNestedUpdateWhere(values, options) {
    if (options?.where !== undefined) {
      if (!hasEffectiveWhere(options.where)) throw new ValidationWhereError();
      return options.where;
    }
    const keys = primaryAttributes(this).length ? primaryAttributes(this) : ['id'];
    const pk = keys.join(', ');
    if (keys.some(key => values?.[key] === undefined || values[key] === null)) {
      throw new ModelError(`Nested update for model "${this.modelName}" requires options.where or a "${pk}" value`, {code: 'SEQ_NESTED_UPDATE_MISSING_TARGET',details: { model: this.modelName, primaryKey: pk }});
    }
    return keyObject(keys, valuesFor(values, keys));
  }

  static async _replaceIncludedAssociation(parent, sourceValues, include, options) {
    const assoc = resolveAssociation(this, include);
    const alias = resolveIncludeAlias(include, this);
    const nestedValue = sourceValues[alias];
    if (nestedValue === undefined) return;

    const foreignValues = keyObject(assoc.foreignKeys, valuesFor(parent, assoc.referencedKeys));
    const childOptions = { ...options, include: include.include || [] };

    if (assoc.type === 'hasMany') {
      if (!Array.isArray(nestedValue)) throw new ModelError(`Nested update include "${alias}" must be an array for hasMany association`, {code: 'SEQ_NESTED_UPDATE_INVALID_VALUE', details: { model: this.modelName, include: alias, associationType: assoc.type }});
      await assoc.target.destroy({ ...options, where: { ...foreignValues } });
      const children = [];
      for (const childValue of nestedValue) children.push(await assoc.target.create({ ...childValue, ...foreignValues }, childOptions));
      parent.setDataValue(alias, children);
      return;
    }

    if (nestedValue !== null && (typeof nestedValue !== 'object' || Array.isArray(nestedValue))) {
      throw new ModelError(`Nested update include "${alias}" must be an object or null for hasOne association`, {code: 'SEQ_NESTED_UPDATE_INVALID_VALUE', details: { model: this.modelName, include: alias, associationType: assoc.type }});
    }

    await assoc.target.destroy({ ...options, where: { ...foreignValues } });
    if (nestedValue === null) {
      parent.setDataValue(alias, null);
      return;
    }
    const child = await assoc.target.create({ ...nestedValue, ...foreignValues }, childOptions);
    parent.setDataValue(alias, child);
  }

  /**
   * Destroys records matching the where clause.
   * @param {import('../../types/index.d.ts').MutationOptions} [options]
   * @returns {Promise<number>}
   */
  static async destroy(options = {}) {
    if (!hasEffectiveWhere(options?.where)) throw new ValidationWhereError();
    //this._log('trace', `${this.modelName}.destroy`, options);
    if (options.hooks !== false) await this._runHooks('beforeDestroy', options);
    const result = await this._adapter.dml.delete(this, options);
    if (options.hooks !== false) await this._runHooks('afterDestroy', result, options);
    await this._invalidateCache(options);
    return result;
  }

  /**
   * Truncates all records in the table.
   * @param {import('../../types/index.d.ts').MutationOptions} [options]
   * @returns {Promise<void>}
   */
  static async truncate(options = {}) {
    //this._log('trace', `${this.modelName}.truncate`);
    if (options.hooks !== false) await this._runHooks('beforeTruncate', options);
    const result = await this._adapter.dml.truncate(this, options);
    if (options.hooks !== false) await this._runHooks('afterTruncate', options);
    await this._invalidateCache(options);
    return result;
  }

  /**
   * Builds a new instance without persisting it.
   * @template {typeof Model} T
   * @this {T}
   * @param {object} values
   * @param {import('../../types/index.d.ts').BuildOptions} [options]
   * @returns {InstanceType<T>}
   */
  static build(values = {}, options = {}) {
    return new this(values, options);
  }

  /**
   * Returns the value of a data field.
   * @param {string} key
   * @returns {*}
   */
  getDataValue(key) {
    const attr = this.constructor.rawAttributes?.[key];
    if (this.constructor._isVirtualAttribute(attr) && typeof attr.get === 'function') return attr.get.call(this);
    return this.dataValues[key];
  }

  /**
   * Sets the value of a data field.
   * @param {string} key
   * @param {*} value
   */
  setDataValue(key, value) {
    const attr = this.constructor.rawAttributes?.[key];
    if (this.constructor._isVirtualAttribute(attr) && typeof attr.set === 'function') {
      attr.set.call(this, value);
      this._changed[key] = true;
      return;
    }
    this.dataValues[key] = value;
    this._changed[key] = true;
  }

  /**
   * Returns a data field value or a plain object with all data values.
   * @param {string | { plain?: boolean }} [key]
   * @returns {TValues & Record<string, *>}
   */
  get(key) {
    if (typeof key === 'string') return this.getDataValue(key);

    const options = key && typeof key === 'object' ? key : {};
    const plain = options.plain === true;

    const values = clone(this.dataValues);
    const attrs = this.constructor.rawAttributes || {};
    for (const [attrKey, attr] of Object.entries(attrs)) {
      if (this.constructor._isVirtualAttribute(attr) && typeof attr.get === 'function') values[attrKey] = attr.get.call(this);
    }

    if (plain) return this.constructor._toPlainValue(values);
    return values;
  }

  /**
   * Returns a JSON-safe plain object.
   * @returns {TValues & Record<string, *>}
   */
  toJSON() {
    return this.get({ plain: true });
  }

  /**
   * Saves the instance (create or update).
   * @param {import('../../types/index.d.ts').MutationOptions} [options]
   * @returns {Promise<this>}
   */
  async save(options = {}) {
    const Ctor = this.constructor;
    Ctor.seq?._tenants.assertInstance(this);
    const isNew = this._isNew;
    if (options.hooks !== false) {
      await Ctor._runHooks('beforeSave', this, options);
      await Ctor._runHooks(isNew ? 'beforeCreate' : 'beforeUpdate', this, options);
    }
    const values = { ...this.dataValues };
    for (const assoc of Object.values(Ctor.associations || {})) delete values[assoc.as];

    if (this._isNew) {
      const result = await Ctor._adapter.dml.insert(Ctor, values, options);
      Object.assign(this.dataValues, result.dataValues);
      this._isNew = false;
      Ctor.seq?._tenants.remember(this, this.dataValues);
      this._originalPrimaryKey = keyObject(primaryAttributes(Ctor), valuesFor(this.dataValues, primaryAttributes(Ctor)));
      this._changed = {};
      if (options.hooks !== false) {
        await Ctor._runHooks('afterCreate', this, options);
        await Ctor._runHooks('afterSave', this, options);
      }
      await Ctor._invalidateCache(options);
      return this;
    }
    const where = this._instancePrimaryKeyWhere();
    const result = await Ctor._adapter.dml.update(Ctor, values, { ...options, where });
    if (result && result.length > 0) {
      Object.assign(this.dataValues, result[0].dataValues);
      this._originalPrimaryKey = keyObject(primaryAttributes(Ctor), valuesFor(this.dataValues, primaryAttributes(Ctor)));
    }
    this._changed = {};
    if (options.hooks !== false) {
      await Ctor._runHooks('afterUpdate', this, options);
      await Ctor._runHooks('afterSave', this, options);
    }
    await Ctor._invalidateCache(options);
    return this;
  }

  /**
   * Updates values and saves the instance.
   * @param {Partial<TValues>} values
   * @param {import('../../types/index.d.ts').MutationOptions} [options]
   * @returns {Promise<this>}
   */
  async update(values, options = {}) {
    this.constructor.seq?._tenants.assertInstance(this);
    for (const [key, value] of Object.entries(values)) this.setDataValue(key, value);
    this._isNew = false;
    return this.save(options);
  }

  /**
   * Destroys this record.
   * @param {import('../../types/index.d.ts').MutationOptions} [options]
   * @returns {Promise<void>}
   */
  async destroy(options = {}) {
    const Ctor = this.constructor;
    Ctor.seq?._tenants.assertInstance(this);
    if (options.hooks !== false) await Ctor._runHooks('beforeDestroy', this, options);
    const where = this._instancePrimaryKeyWhere();
    await Ctor.destroy({ ...options, where, hooks: false });
    if (options.hooks !== false) await Ctor._runHooks('afterDestroy', this, options);
  }

  _instancePrimaryKeyWhere() {
    const keys = primaryAttributes(this.constructor);
    if (!keys.length) throw new ModelError(`Model "${this.constructor.modelName}" has no primary key`, { code: 'SEQ_MODEL_NO_PRIMARY_KEY' });
    const values = keys.map(key => this._originalPrimaryKey[key] ?? this.dataValues[key]);
    if (values.some(value => value === null || value === undefined)) throw new ModelError('Instance requires every primary-key component', { code: 'SEQ_MODEL_INVALID_PRIMARY_KEY' });
    return keyObject(keys, values);
  }
}

const measuredStaticOperations = [
  'create', 'bulkCreate', 'upsert', 'findByPk', 'findOrCreate', 'findOne',
  'findAll', 'count', 'findAndCountAll', 'update', 'destroy', 'truncate'
];

for (const operation of measuredStaticOperations) {
  const original = Model[operation];
  Object.defineProperty(Model, operation, {
    configurable: true,
    writable: true,
    value: function (...args) {
      const run = () => this._measureOperation(operation, () => {
        this.seq?._tenants.resolve(this);
        return original.apply(this, args);
      });
      return this.seq?._tenants ? this.seq._tenants.run(run) : run();
    }
  });
}

const measuredInstanceOperations = ['save', 'update', 'destroy'];

for (const operation of measuredInstanceOperations) {
  const original = Model.prototype[operation];
  Object.defineProperty(Model.prototype, operation, {
    configurable: true,
    writable: true,
    value: function (...args) {
      const run = () => this.constructor._measureOperation(`instance.${operation}`, () => original.apply(this, args));
      return this.constructor.seq?._tenants ? this.constructor.seq._tenants.run(run) : run();
    }
  });
}
