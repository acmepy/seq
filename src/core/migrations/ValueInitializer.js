import { MigrationError } from '../errors/MigrationError.js';

/**
 * True when the attribute explicitly declares an initialValue, including an
 * explicit `null`, `false`, `0` or empty string.
 */
export function hasInitialValue(rawAttribute) {
  return !!rawAttribute && Object.prototype.hasOwnProperty.call(rawAttribute, 'initialValue');
}

function isExpression(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) && typeof value.expression === 'string' && value.expression.trim() !== '';
}

/**
 * Resolves an initialValue into a column definition plus follow-up work.
 *
 * Context passed to custom functions is deliberately controlled:
 * `{ db, adapter, model, attribute, tableName, column }`, where `db` is the
 * active Seq adapter (ddl/dml/tcl are available through it).
 *
 * @param {object} options
 * @param {object} options.columnDef - Column definition from the table definition.
 * @param {object} options.rawAttribute - Raw attribute definition from the model.
 * @param {object} options.context
 * @param {object} options.capabilities
 * @returns {Promise<{ columnDef: object, after: Function[] }>}
 */
export async function prepareInitialValue({ columnDef, rawAttribute = {}, context, capabilities = {} }) {
  const explicit = hasInitialValue(rawAttribute);
  const value = explicit ? rawAttribute.initialValue : columnDef.defaultValue;
  const after = [];

  if (isExpression(value)) {
    if (capabilities.expressions !== true) {
      throw new MigrationError('initialValue expressions are not supported by this adapter', {
        code: 'SEQ_MIGRATION_EXPRESSION_UNSUPPORTED',
        details: { model: context.model?.modelName, attribute: context.attribute, expression: value.expression }
      });
    }
    const expression = value.expression;
    after.push(async () => {
      const sql = `UPDATE ${context.adapter.ddl._q(context.tableName)} SET ${context.adapter.ddl._q(context.column)} = (${expression})`;
      await context.adapter.ddl.execute(sql);
    });
    return { columnDef: { ...columnDef, allowNull: true }, after };
  }

  let resolved = value;
  if (typeof value === 'function') {
    resolved = await value({
      db: context.adapter,
      adapter: context.adapter,
      model: context.model,
      attribute: context.attribute,
      tableName: context.tableName,
      column: context.column
    });
    if (resolved === undefined) resolved = columnDef.defaultValue;
  }

  if (resolved === undefined) {
    if (columnDef.allowNull === false) {
      throw new MigrationError(`Cannot initialize NOT NULL attribute "${context.attribute}" without an initialValue or defaultValue`, {
        code: 'SEQ_MIGRATION_INITIAL_VALUE_REQUIRED',
        details: { model: context.model?.modelName, attribute: context.attribute }
      });
    }
    return { columnDef, after };
  }

  if (resolved === null && columnDef.allowNull === false) {
    throw new MigrationError(`Attribute "${context.attribute}" declared an explicit null initialValue but does not allow NULL`, {
      code: 'SEQ_MIGRATION_INVALID_INITIAL_VALUE',
      details: { model: context.model?.modelName, attribute: context.attribute }
    });
  }

  return { columnDef: { ...columnDef, defaultValue: resolved }, after };
}
