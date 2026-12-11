import { DMLAbstract } from '../abstract/DMLAbstract.js';
import { AdapterError } from '../../core/errors/AdapterError.js';
import { readTable } from './dbf-source.js';

const READ_ONLY_CODE = 'SEQ_DBF_READ_ONLY';

function rejectWrite(operation) {
  throw new AdapterError(`DBF is read-only: ${operation} is not supported`, {
    code: READ_ONLY_CODE,
    details: { capability: 'write', operation }
  });
}

function rejectSql(operation) {
  throw new AdapterError(`DBF is read-only and does not execute SQL: ${operation} is not supported`, {
    code: READ_ONLY_CODE,
    details: { capability: 'write', operation }
  });
}

export class DBFDML extends DMLAbstract {
  constructor(adapter) {
    super(adapter);
  }

  async selectAll(model, options = {}) {
    this._assertTransaction(options);
    const { schema } = this._schema(model);
    const tableName = model.tableName;

    const table = await readTable(this._adapter.options, tableName);
    const records = table.records.map(record => record.data);

    let results = records;

    if (options.where) {
      const colWhere = this._translateWhere(options.where, schema);
      results = results.filter(record => this._matchWhere(record, colWhere));
    }

    if (options.order) {
      const colOrder = options.order.map(([attr, dir]) => {
        const col = schema.attrToColumn?.[attr] || attr;
        return [col, dir];
      });
      results = this._sortRecords(results, colOrder);
    }

    const offset = options.offset || 0;
    const limit = options.limit;
    if (offset > 0) results = results.slice(offset);
    if (limit !== undefined) results = results.slice(0, limit);

    if (Array.isArray(options.attributes) && options.attributes.length > 0) {
      const selectedColumns = new Set(
        options.attributes
          .filter(attr => !schema.virtualAttributes?.includes(attr))
          .map(attr => schema.attrToColumn?.[attr] || attr)
      );
      results = results.map(record => {
        const projected = {};
        for (const col of selectedColumns) {
          if (Object.prototype.hasOwnProperty.call(record, col)) projected[col] = record[col];
        }
        return projected;
      });
    }

    return results.map(record => {
      const attrRecord = this._toAttrNames(record, schema);
      return new model(attrRecord, {
        _isNew: false,
        _partial: Array.isArray(options.attributes) && options.attributes.length > 0
      });
    });
  }

  async count(model, options = {}) {
    this._assertTransaction(options);
    const { schema } = this._schema(model);
    const tableName = model.tableName;

    const table = await readTable(this._adapter.options, tableName);
    const records = table.records.map(record => record.data);

    if (!options.where) return records.length;

    const colWhere = this._translateWhere(options.where, schema);
    let count = 0;
    for (const record of records) {
      if (this._matchWhere(record, colWhere)) count++;
    }
    return count;
  }

  async selectOne(model, options = {}) {
    return super.selectOne(model, { ...options, limit: 1, offset: 0 });
  }

  async insert() {
    rejectWrite('insert');
  }

  async bulkInsert() {
    rejectWrite('bulkInsert');
  }

  async update() {
    rejectWrite('update');
  }

  async delete() {
    rejectWrite('delete');
  }

  async upsert() {
    rejectWrite('upsert');
  }

  async truncate() {
    rejectWrite('truncate');
  }

  async executeQueryAll() {
    rejectSql('executeQueryAll');
  }

  async executeGet() {
    rejectSql('executeGet');
  }

  async execute() {
    rejectSql('execute');
  }

  _mapRows() {
    rejectSql('_mapRows');
  }

  async selectAssociationJunctionRows() {
    rejectWrite('selectAssociationJunctionRows');
  }

  _sortRecords(records, colOrder) {
    return [...records].sort((a, b) => {
      for (const [field, direction] of colOrder) {
        const dir = (direction || 'ASC').toUpperCase();
        const aVal = a[field];
        const bVal = b[field];
        if (aVal === bVal) continue;
        if (aVal === null || aVal === undefined) return dir === 'ASC' ? -1 : 1;
        if (bVal === null || bVal === undefined) return dir === 'ASC' ? 1 : -1;
        const cmp = aVal < bVal ? -1 : 1;
        return dir === 'ASC' ? cmp : -cmp;
      }
      return 0;
    });
  }
}
