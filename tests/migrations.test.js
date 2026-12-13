import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Seq, Model, DataTypes, MigrationError } from '../src/index.js';
import { createTestContext, cleanupTestContext, testTable, testAdapterName } from './shared/test-context.js';

function defineUser(attributes, version, table) {
  class User extends Model {}
  User.init({
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(100), allowNull: false },
    ...attributes
  }, { modelName: 'User', tableName: table, timestamps: false, version });
  return User;
}

async function dropRegistry(context) {
  for (const name of ['seq_schema', 'SEQ_SCHEMA']) {
    try {
      if (await context.adapter.ddl.hasTable(name)) {
        await context.adapter.ddl.dropTable(name, { ifExists: true, ignoreForeignKeys: true });
      }
    } catch {
      // adapter may not support dropping; cleanup will handle it
    }
  }
}

describe(`Schema migrations [${testAdapterName()}]`, () => {
  let context, table;

  beforeEach(async () => {
    table = testTable('migrations_users');
    context = await createTestContext({ models: [defineUser({}, 1, table)], logging: false });
  });

  afterEach(async () => {
    await dropRegistry(context);
    await cleanupTestContext(context);
    context = null;
  });

  async function reopen(models) {
    const seq = new Seq({ adapter: context.adapter, models, logging: false });
    await seq.init();
    return seq;
  }

  it('plan() reports a createTable operation and does not modify the database', async () => {
    const plan = await context.seq.migrate.plan();
    const entry = plan.entries.find(item => item.table === table);
    assert.equal(entry.state, 'missing');
    assert.deepEqual(entry.operations.map(op => op.action), ['createTable']);
    assert.equal(await context.adapter.ddl.hasTable(table), false);
  });

  it('up() creates the table and records the installed version', async () => {
    const result = await context.seq.migrate.up();
    assert.equal(result.applied.length, 1);
    assert.equal(result.applied[0].version, 1);
    assert.equal(await context.adapter.ddl.hasTable(table), true);

    const status = await context.seq.migrate.status();
    assert.equal(status[0].installed, 1);
    assert.equal(status[0].target, 1);
    assert.equal(status[0].state, 'applied');
  });

  it('up() with no pending changes is a no-op', async () => {
    await context.seq.sync();
    await context.seq.migrate.up({ adopt: true });
    const second = await context.seq.migrate.up();
    assert.equal(second.applied.length, 0);
    assert.equal(second.skipped.length, 0);
  });

  it('requires explicit adoption for an existing table with no version', async () => {
    await context.seq.sync();
    const plan = await context.seq.migrate.plan();
    assert.equal(plan.entries.find(item => item.table === table).state, 'adopt');
    await assert.rejects(() => context.seq.migrate.up(), error =>
      error instanceof MigrationError && error.code === 'SEQ_MIGRATION_ADOPTION_REQUIRED');
    const result = await context.seq.migrate.up({ adopt: true });
    assert.equal(result.applied.length, 1);
  });

  it('adds a new attribute and initializes existing rows with initialValue', async () => {
    await context.seq.sync();
    await context.seq.migrate.up({ adopt: true });
    const UserV1 = context.models[0];
    await UserV1.create({ name: 'Ana' });

    const UserV2 = defineUser({
      email: { type: DataTypes.STRING(150), allowNull: true, since: 2, initialValue: 'unknown' }
    }, 2, table);
    const seq2 = await reopen([UserV2]);
    const plan = await seq2.migrate.plan();
    assert.ok(plan.operations.some(op => op.action === 'addColumn' && op.column === 'email'));

    await seq2.migrate.up();
    const rows = await UserV2.findAll();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].getDataValue('email'), 'unknown');

    const status = await seq2.migrate.status();
    assert.equal(status[0].installed, 2);
  });

  it('blocks a NOT NULL attribute without initialValue or defaultValue', async () => {
    await context.seq.sync();
    await context.seq.migrate.up({ adopt: true });

    const UserV2 = defineUser({
      role: { type: DataTypes.STRING(20), allowNull: false, since: 2 }
    }, 2, table);
    const seq2 = await reopen([UserV2]);
    const plan = await seq2.migrate.plan();
    const operation = plan.operations.find(op => op.action === 'addColumn' && op.column === 'role');
    assert.equal(operation.supported, false);
    assert.match(operation.reason, /NOT NULL/);

    const result = await seq2.migrate.up();
    assert.ok(result.skipped.some(item => item.action === 'addColumn'));
  });

  it('rejects a model version lower than the installed version', async () => {
    const UserV2 = defineUser({
      email: { type: DataTypes.STRING(150), since: 2, initialValue: 'x' }
    }, 2, table);
    const seq2 = await reopen([UserV2]);
    await seq2.migrate.up({ adopt: true });

    const seq1 = await reopen([defineUser({}, 1, table)]);
    const plan = await seq1.migrate.plan();
    assert.ok(plan.errors.some(error => error.code === 'SEQ_MIGRATION_VERSION_AHEAD'));
    await assert.rejects(() => seq1.migrate.up(), error => error.code === 'SEQ_MIGRATION_VERSION_AHEAD');
  });

  it('ignores models without a version', async () => {
    class Legacy extends Model {}
    Legacy.init({
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true }
    }, { modelName: 'Legacy', tableName: testTable('migrations_legacy'), timestamps: false });

    const seq = await reopen([Legacy]);
    const plan = await seq.migrate.plan();
    assert.ok(plan.entries.some(entry => entry.state === 'unversioned'));
    assert.equal(plan.operations.length, 0);
  });

  it('initializes a new attribute through a custom function', async () => {
    await context.seq.sync();
    await context.seq.migrate.up({ adopt: true });
    await context.models[0].create({ name: 'Juan' });

    const UserV2 = defineUser({
      code: {
        type: DataTypes.STRING(20),
        allowNull: true,
        since: 2,
        initialValue: async ctx => {
          assert.equal(ctx.attribute, 'code');
          assert.equal(ctx.model.modelName, 'User');
          assert.ok(ctx.adapter);
          return 'generated';
        }
      }
    }, 2, table);
    const seq2 = await reopen([UserV2]);
    await seq2.migrate.up();
    const rows = await UserV2.findAll();
    assert.equal(rows[0].getDataValue('code'), 'generated');
  });

  it('initializes a new attribute through an expression when supported', async () => {
    if (!context.adapter.capabilities.expressions) return;
    await context.seq.sync();
    await context.seq.migrate.up({ adopt: true });
    await context.models[0].create({ name: 'Ana' });

    const UserV2 = defineUser({
      source: { type: DataTypes.STRING(20), allowNull: true, since: 2, initialValue: { expression: "'expr'" } }
    }, 2, table);
    const seq2 = await reopen([UserV2]);
    await seq2.migrate.up();
    const rows = await UserV2.findAll();
    assert.equal(rows[0].getDataValue('source'), 'expr');
  });

  it('records a failed migration and allows a safe retry', async () => {
    await context.seq.sync();
    await context.seq.migrate.up({ adopt: true });
    await context.models[0].create({ name: 'Ana' });

    let attempts = 0;
    const UserV2 = defineUser({
      token: {
        type: DataTypes.STRING(20),
        allowNull: true,
        since: 2,
        initialValue: () => {
          attempts += 1;
          if (attempts === 1) throw new Error('temporary failure');
          return 'ok';
        }
      }
    }, 2, table);
    const seq2 = await reopen([UserV2]);

    await assert.rejects(() => seq2.migrate.up(), /temporary failure/);
    const status = await seq2.migrate.status();
    assert.equal(status[0].state, 'failed');
    assert.equal(status[0].installed, 1);

    await seq2.migrate.up();
    assert.equal(status[0].installed, 1); // status snapshot from before the retry
    const finalStatus = await seq2.migrate.status();
    assert.equal(finalStatus[0].installed, 2);
    assert.equal(finalStatus[0].state, 'applied');
    const rows = await UserV2.findAll();
    assert.equal(rows[0].getDataValue('token'), 'ok');
  });

  it('migrates across non-consecutive versions', async () => {
    await context.seq.sync();
    await context.seq.migrate.up({ adopt: true });
    await context.models[0].create({ name: 'Ana' });

    const UserV5 = defineUser({
      email: { type: DataTypes.STRING(150), since: 5, initialValue: 'v5' }
    }, 5, table);
    const seq2 = await reopen([UserV5]);
    const plan = await seq2.migrate.plan();
    assert.ok(plan.entries.some(entry => entry.installed === 1 && entry.target === 5));
    assert.ok(plan.operations.some(op => op.action === 'addColumn' && op.column === 'email'));

    await seq2.migrate.up();
    const rows = await UserV5.findAll();
    assert.equal(rows[0].getDataValue('email'), 'v5');
    assert.equal((await seq2.migrate.status())[0].installed, 5);
  });

  it('blocks destructive length reductions', async () => {
    await context.seq.sync();
    await context.seq.migrate.up({ adopt: true });

    class Shorter extends Model {}
    Shorter.init({
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      name: { type: DataTypes.STRING(10), since: 1, version: 2 }
    }, { modelName: 'User', tableName: table, timestamps: false, version: 2 });

    // SQLite maps every string to TEXT, so physical length is not observable.
    const structure = await context.adapter.ddl.inspectStructure(table);
    const physical = structure.columns.find(column => column.name === 'name');
    if (physical.length === undefined && !/\(\d+\)/.test(String(physical.type))) return;

    const seq2 = await reopen([Shorter]);
    const plan = await seq2.migrate.plan();
    const operation = plan.operations.find(op => op.action === 'modifyColumn' && op.column === 'name');
    assert.ok(operation);
    assert.equal(operation.destructive, true);
    assert.equal(operation.supported, false);
    assert.match(operation.reason, /destroy data/);
  });

  it('validates inconsistent attribute versions at model definition', () => {
    assert.throws(() => defineUser({
      bad: { type: DataTypes.STRING(10), since: 3 }
    }, 2, table), error => error.code === 'SEQ_MODEL_ATTRIBUTE_VERSION_AHEAD');
  });
});
