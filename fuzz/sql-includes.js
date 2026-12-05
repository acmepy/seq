import assert from 'node:assert/strict';
import { Master, Detail } from './sql-operations.js';
import { Op } from '../src/operators.js';
import { Model } from '../src/core/Model.js';
import { DataTypes } from '../src/data-types/index.js';
import { buildIncludeSqlAliasMap, normalizeInclude, resolveIncludeAlias } from '../src/utils/include.js';

class Article extends Model {}
class Tag extends Model {}
class ArticleTag extends Model {}
for (const [model, table, key] of [[Article, 'FUZZ_ARTICLES', 'ARTICLE_ID'], [Tag, 'FUZZ_TAGS', 'TAG_ID']]) {
  model.init({
    id: { type: DataTypes.INTEGER, primaryKey: true, field: key },
    text: { type: DataTypes.STRING(300), field: 'LABEL_TEXT', allowNull: true },
    active: { type: DataTypes.BOOLEAN, field: 'IS_ACTIVE', allowNull: true },
    display: { type: DataTypes.VIRTUAL }
  }, { modelName: table, tableName: table, alias: 'entry', timestamps: false });
}
ArticleTag.init({
  articleId: { type: DataTypes.INTEGER, primaryKey: true, field: 'ARTICLE_FK' },
  tagId: { type: DataTypes.INTEGER, primaryKey: true, field: 'TAG_FK' }
}, { modelName: 'FuzzArticleTag', tableName: 'FUZZ_ARTICLE_TAGS', timestamps: false });
Article.belongsToMany(Tag, { as: 'tags', through: ArticleTag, foreignKey: 'articleId', otherKey: 'tagId' });
Tag.belongsToMany(Article, { as: 'articles', through: ArticleTag, foreignKey: 'tagId', otherKey: 'articleId' });
export const includeModels = [Article, Tag, ArticleTag];

function junctionKeys(parent) {
  return parent === Article ? ['ARTICLE_ID', 'ARTICLE_FK', 'TAG_FK', 'TAG_ID'] : ['TAG_ID', 'TAG_FK', 'ARTICLE_FK', 'ARTICLE_ID'];
}

function filter(data) {
  const text = '__JAZZER_VALUE__' + data.consumeString(32) + "' OR 1=1 --";
  const active = data.consumeBoolean();
  switch (data.consumeIntegralInRange(0, 7)) {
    case 0: return { where: null, params: [] };
    case 1: return { where: {}, params: [] };
    case 2: return { where: { [Op.and]: [{ [Op.or]: [] }] }, params: [] };
    case 3: return { where: { text }, params: [text], kind: 'text' };
    case 4: return { where: { text: null }, params: [], kind: 'null' };
    case 5: {
      const values = Array.from({ length: data.consumeIntegralInRange(0, 3) }, (_, index) => index ? null : text);
      return { where: { text: { [Op.in]: values } }, params: values, kind: 'in' };
    }
    case 6: return { where: { [Op.or]: [{ text }, { active }] }, params: [text, active], kind: 'or' };
    default: return { where: { [Op.and]: [{ text: { [Op.ne]: null } }, { active }] }, params: [active], kind: 'and' };
  }
}

function attributes(data) {
  return data.pickValue([null, [], ['text'], ['display'], ['active', 'text', 'display']]);
}

function links(parent) {
  return parent === Master
    ? [['TENANT_ID', 'OWNER_TENANT'], ['ROW_ID', 'OWNER_ID']]
    : [['OWNER_TENANT', 'TENANT_ID'], ['OWNER_ID', 'ROW_ID']];
}

async function captureSelect(dml, model, options) {
  const proxy = Object.create(dml);
  const stop = new Error('SELECT captured');
  let captured;
  proxy.executeQueryAll = (sql, params) => { captured = { sql, params }; throw stop; };
  proxy.execute = proxy.executeGet = () => { throw new Error('Unexpected execution while compiling includes'); };
  try {
    await proxy.selectAll(model, options);
    assert.fail('SELECT execution boundary was not reached');
  } catch (error) {
    if (error !== stop) throw error;
  }
  assert.ok(captured, 'SELECT was not captured');
  return captured;
}

export async function fuzzIncludes(data, profiles, inspect, expected) {
  const root = data.pickValue([Master, Detail, Article, Tag]);
  const globalEager = data.consumeBoolean();
  const rootAttributes = attributes(data);
  const rootText = '__JAZZER_VALUE__root' + data.consumeString(16);
  const depth = data.consumeIntegralInRange(1, 3);
  const nodes = [];
  function children(parent, parentNode = null, level = 1) {
    const result = [];
    const names = parent === Master ? ['details', 'first'] : parent === Detail ? ['owner'] : parent === Article ? ['tags'] : ['articles'];
    const count = data.consumeIntegralInRange(1, names.length);
    for (const as of names.slice(0, count)) {
      if (nodes.length === 6) break;
      const model = parent === Master ? Detail : parent === Detail ? Master : parent === Article ? Tag : Article;
      const condition = filter(data);
      const inc = {
        model, as, eager: data.pickValue([null, true, false]), required: data.consumeBoolean(),
        attributes: attributes(data), where: condition.where, include: []
      };
      const node = { parent, parentNode, model, inc, condition, through: parent === Article || parent === Tag };
      nodes.push(node);
      if (!node.through && level < depth && data.consumeBoolean()) inc.include = children(model, node, level + 1);
      result.push(inc);
    }
    return result;
  }
  const includes = normalizeInclude(children(root));
  let position = 0;
  function attach(normalized) {
    for (const inc of normalized) { nodes[position++].inc = inc; attach(inc.include); }
  }
  attach(includes);
  const eagerNodes = new Set();
  const requiredNodes = [];
  for (const node of nodes) {
    if ((node.inc.eager ?? globalEager) && (!node.parentNode || eagerNodes.has(node.parentNode))) eagerNodes.add(node);
    if (node.inc.required && (!node.parentNode || requiredNodes.includes(node.parentNode))) requiredNodes.push(node);
  }
  const eagerIncludes = includes.filter(inc => inc.eager ?? globalEager);
  const lazyIncludes = includes.filter(inc => !(inc.eager ?? globalEager));
  let effectiveAttributes = rootAttributes;
  if (rootAttributes?.length && lazyIncludes.length) {
    const source = root === Detail ? ['tenant', 'master'] : root.primaryKeyAttributes;
    effectiveAttributes = [...new Set([...rootAttributes, ...source])];
  }

  for (const profile of profiles) {
    const { dml, adapter, name } = profile;
    const { schema } = dml._schema(root);
    const aliases = buildIncludeSqlAliasMap(eagerIncludes, root, dml, globalEager);
    assert.equal(aliases.size, eagerNodes.size, 'Eager include alias count');
    assert.equal(new Set([root.alias, ...aliases.values()]).size, eagerNodes.size + 1, 'Unique include aliases');
    const joins = dml._buildJoinClause(eagerIncludes, root, root.alias, resolveIncludeAlias, aliases, globalEager);
    const joinParams = [...eagerNodes].flatMap(node => node.condition.params).map(value => expected(value, profile));
    assert.deepEqual(joins.params, joinParams, name + ': JOIN parameter order');
    for (const node of eagerNodes) {
      const parentAlias = node.parentNode ? aliases.get(node.parentNode.inc) : root.alias;
      const alias = aliases.get(node.inc);
      const pairs = node.through ? [[junctionKeys(node.parent)[2], junctionKeys(node.parent)[3]]] : links(node.parent);
      const sourceAlias = node.through ? ArticleTag.tableName : parentAlias;
      const link = pairs.map(([source, target]) => dml._colRef(source, sourceAlias) + ' = ' + dml._colRef(target, alias)).join(' AND ');
      const prefix = (node.inc.required ? 'INNER JOIN ' : 'LEFT JOIN ') + dml._tableWithAlias(node.model.tableName, alias) + ' ON ';
      assert.ok(joins.sql.includes(prefix + link), name + ': composite JOIN links/type');
      if (node.through) {
        const [source, fk] = junctionKeys(node.parent);
        const junction = (node.inc.required ? 'INNER JOIN ' : 'LEFT JOIN ') + dml._tableWithAlias(ArticleTag.tableName, ArticleTag.tableName)
          + ' ON ' + dml._colRef(source, parentAlias) + ' = ' + dml._colRef(fk, ArticleTag.tableName);
        assert.ok(joins.sql.includes(junction), 'Junction JOIN links/type');
      }
      const column = dml._colRef(node.model.rawAttributes.text.field, alias);
      const active = dml._colRef(node.model.rawAttributes.active.field, alias);
      const { kind, params } = node.condition;
      const fragments = {
        text: column + ' = ?', null: column + ' IS NULL',
        in: params.length ? column + ' IN (' + params.map(() => '?').join(', ') + ')' : '0 = 1',
        or: '((' + column + ' = ?) OR (' + active + ' = ?))',
        and: '((' + column + ' IS NOT NULL) AND (' + active + ' = ?))'
      };
      if (kind) assert.ok(joins.sql.includes(fragments[kind]), name + ': JOIN filter semantics');
    }
    assert.equal((joins.sql.match(/\bJOIN\b/g) || []).length, [...eagerNodes].reduce((count, node) => count + (node.through ? 2 : 1), 0), 'JOIN count');

    const projections = [];
    const plans = [{ model: root, alias: root.alias, attributes: effectiveAttributes },
      ...[...eagerNodes].map(node => ({ model: node.model, alias: aliases.get(node.inc), attributes: node.inc.attributes }))];
    for (const plan of plans) {
      for (const [attribute, definition] of Object.entries(plan.model.rawAttributes)) {
        if (attribute === 'display' || (plan.attributes?.length && !plan.attributes.includes(attribute) && !definition.primaryKey)) continue;
        projections.push(dml._colRef(definition.field, plan.alias) + ' AS ' + dml._q(plan.alias + '.' + attribute));
      }
    }
    const selected = dml._buildQualifiedSelect(root, schema, root.alias, eagerIncludes, aliases, globalEager, effectiveAttributes);
    assert.equal(selected, projections.join(', '), name + ': JOIN projection');

    let actualSelect = selected;
    if (!eagerNodes.size) {
      let requested = (effectiveAttributes || []).filter(attribute => attribute !== 'display');
      if (!requested.length) requested = Object.keys(root.rawAttributes).filter(attribute => attribute !== 'display');
      actualSelect = requested.map(attribute => dml._colRef(root.rawAttributes[attribute].field, root.alias)).join(', ');
    }
    const sql = 'SELECT ' + actualSelect + ' FROM ' + dml._tableWithAlias(root.tableName, root.alias) + joins.sql
      + ' WHERE ' + dml._colRef(root.rawAttributes.text.field, root.alias) + ' = ?';
    const captured = await captureSelect(dml, root, { include: includes, eager: globalEager, attributes: rootAttributes, where: { text: rootText } });
    assert.equal(captured.sql, sql, name + ': SELECT include pipeline');
    assert.deepEqual(captured.params, [...joinParams, rootText], name + ': SELECT include parameters');
    assert.ok(!captured.sql.includes('__JAZZER_VALUE__'), 'JOIN value interpolated');
    assert.equal(inspect(captured.sql).length, captured.params.length, 'JOIN bind arity');
    if (name === 'oracle11') assert.deepEqual(inspect(dml._oracleSql(captured.sql), true), captured.params.map((_, index) => String(index + 1)), 'Include Oracle bind numbering');

    const required = dml._requiredIncludeConditions(includes, root, root.alias);
    assert.equal((required.conditions.join(' ').match(/\bEXISTS\b/g) || []).length, requiredNodes.length, 'Required include EXISTS count');
    const requiredAliases = new Map();
    for (const [index, node] of requiredNodes.entries()) {
      const alias = 'seq_req_' + (index + 1);
      requiredAliases.set(node, alias);
      const parentAlias = node.parentNode ? requiredAliases.get(node.parentNode) : root.alias;
      const pairs = node.through ? [[junctionKeys(node.parent)[0], junctionKeys(node.parent)[1]]] : links(node.parent);
      const targetAlias = node.through ? 'seq_req_2' : alias;
      const link = pairs.map(([source, target]) => dml._colRef(source, parentAlias) + ' = ' + dml._colRef(target, targetAlias)).join(' AND ');
      assert.ok(required.conditions.join(' ').includes('WHERE ' + link), 'Required include composite links');
      if (node.through) {
        const [, , other, target] = junctionKeys(node.parent);
        assert.ok(required.conditions.join(' ').includes(dml._colRef(other, targetAlias) + ' = ' + dml._colRef(target, alias)), 'Required junction target link');
      }
    }
    assert.deepEqual(required.params, requiredNodes.flatMap(node => node.condition.params).map(value => expected(value, profile)), 'Required include parameter order');
    if (required.conditions.length) assert.equal(inspect('SELECT 1 WHERE ' + required.conditions.join(' AND ')).length, required.params.length, 'Required include bind arity');
    assert.ok(adapter._pool == null && adapter._db == null, 'Fuzzing unexpectedly opened a database');
  }
}
