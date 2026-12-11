import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Seq, Model, DataTypes, DBFAdapter, BaseAdapter } from '../src/index.js';

const FIXTURE_DIR = 'tests/fixtures';

const ATTRIBUTES = {
  codigo: { type: DataTypes.INTEGER, primaryKey: true, field: 'CODIGO' },
  nombre: { type: DataTypes.STRING, field: 'NOMBRE' },
  activo: { type: DataTypes.BOOLEAN, field: 'ACTIVO' },
  fecha: { type: DataTypes.DATE, field: 'FECHA' },
  saldo: { type: DataTypes.DECIMAL, field: 'SALDO' }
};

const OPTIONS = { modelName: 'Cliente', tableName: 'CLIENTES', timestamps: false };

async function createContext() {
  const adapter = new DBFAdapter({ directory: FIXTURE_DIR, encoding: 'ISO-8859-1' });
  const seq = new Seq({ adapter });

  class Cliente extends Model {}
  Cliente.init(ATTRIBUTES, { ...OPTIONS, seq });
  seq.registerModel(Cliente);
  await seq.init();

  return { adapter, seq, Cliente };
}

describe('DBFAdapter', () => {
  afterEach(async (t) => {
    if (t.context?.seq) await t.context.seq.close();
  });

  it('extends BaseAdapter', () => {
    const adapter = new DBFAdapter({ directory: FIXTURE_DIR });
    assert.ok(adapter instanceof BaseAdapter);
  });

  it('requires directory', () => {
    assert.throws(() => new DBFAdapter(), { code: 'SEQ_DBF_MISSING_DIRECTORY' });
  });

  it('defaults encoding to ISO-8859-1', () => {
    const adapter = new DBFAdapter({ directory: FIXTURE_DIR });
    assert.equal(adapter.encoding, 'ISO-8859-1');
  });

  it('accepts custom encoding', () => {
    const adapter = new DBFAdapter({ directory: FIXTURE_DIR, encoding: 'cp850' });
    assert.equal(adapter.encoding, 'cp850');
  });

  it('connects and authenticates', async () => {
    const { adapter } = await createContext();
    assert.equal(await adapter.authenticate(), true);
  });

  it('lists tables as stems', async () => {
    const { adapter } = await createContext();
    const tables = await adapter.ddl.listTables();
    assert.deepEqual(tables, ['CLIENTES']);
  });

  it('findAll returns all records', async () => {
    const { Cliente } = await createContext();
    const rows = await Cliente.findAll();
    assert.equal(rows.length, 5);
    assert.equal(rows[0].get('codigo'), 1);
    assert.equal(rows[0].get('nombre'), 'Ana');
  });

  it('findAll with where', async () => {
    const { Cliente } = await createContext();
    const rows = await Cliente.findAll({ where: { activo: true } });
    assert.equal(rows.length, 3);
    assert.ok(rows.every(r => r.get('activo') === true));
  });

  it('findAll with attributes projection', async () => {
    const { Cliente } = await createContext();
    const rows = await Cliente.findAll({ attributes: ['codigo', 'nombre'] });
    assert.equal(rows.length, 5);
    assert.equal(rows[0].get('codigo'), 1);
    assert.equal(rows[0].get('nombre'), 'Ana');
    assert.equal(rows[0].get('activo'), undefined);
  });

  it('findAll with order', async () => {
    const { Cliente } = await createContext();
    const rows = await Cliente.findAll({ order: [['codigo', 'DESC']] });
    assert.equal(rows.length, 5);
    assert.equal(rows[0].get('codigo'), 5);
    assert.equal(rows[4].get('codigo'), 1);
  });

  it('findAll with limit and offset', async () => {
    const { Cliente } = await createContext();
    const rows = await Cliente.findAll({ limit: 2, offset: 1, order: [['codigo', 'ASC']] });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].get('codigo'), 2);
    assert.equal(rows[1].get('codigo'), 3);
  });

  it('findOne returns first match', async () => {
    const { Cliente } = await createContext();
    const row = await Cliente.findOne({ where: { codigo: 3 } });
    assert.ok(row);
    assert.equal(row.get('nombre'), 'Carol');
  });

  it('findOne returns null when no match', async () => {
    const { Cliente } = await createContext();
    const row = await Cliente.findOne({ where: { codigo: 999 } });
    assert.equal(row, null);
  });

  it('findByPk works', async () => {
    const { Cliente } = await createContext();
    const row = await Cliente.findByPk(4);
    assert.ok(row);
    assert.equal(row.get('nombre'), 'Dan');
  });

  it('count returns total', async () => {
    const { Cliente } = await createContext();
    assert.equal(await Cliente.count(), 5);
  });

  it('count with where', async () => {
    const { Cliente } = await createContext();
    assert.equal(await Cliente.count({ where: { activo: false } }), 2);
  });

  it('rejects insert', async () => {
    const { Cliente } = await createContext();
    await assert.rejects(
      Cliente.create({ codigo: 9, nombre: 'X', activo: true, fecha: new Date(), saldo: 1 }),
      { code: 'SEQ_DBF_READ_ONLY' }
    );
  });

  it('rejects update', async () => {
    const { Cliente } = await createContext();
    await assert.rejects(
      Cliente.update({ nombre: 'Changed' }, { where: { codigo: 1 } }),
      { code: 'SEQ_DBF_READ_ONLY' }
    );
  });

  it('rejects delete', async () => {
    const { Cliente } = await createContext();
    await assert.rejects(
      Cliente.destroy({ where: { codigo: 1 } }),
      { code: 'SEQ_DBF_READ_ONLY' }
    );
  });

  it('rejects bulkCreate', async () => {
    const { Cliente } = await createContext();
    await assert.rejects(
      Cliente.bulkCreate([{ codigo: 9, nombre: 'X' }]),
      { code: 'SEQ_DBF_READ_ONLY' }
    );
  });

  it('rejects upsert', async () => {
    const { Cliente } = await createContext();
    await assert.rejects(
      Cliente.upsert({ codigo: 1, nombre: 'X' }),
      { code: 'SEQ_DBF_READ_ONLY' }
    );
  });

  it('rejects truncate', async () => {
    const { Cliente } = await createContext();
    await assert.rejects(
      Cliente.truncate(),
      { code: 'SEQ_DBF_READ_ONLY' }
    );
  });

  it('rejects sync force', async () => {
    const { seq } = await createContext();
    await assert.rejects(seq.sync({ force: true }), { code: 'SEQ_DBF_READ_ONLY' });
  });

  it('rejects ddl drop/create directly', async () => {
    const { adapter } = await createContext();
    await assert.rejects(adapter.ddl.dropTable('CLIENTES'), { code: 'SEQ_DBF_READ_ONLY' });
    await assert.rejects(
      adapter.ddl.createTable({ tableName: 'NUEVO', columns: {}, primaryKey: null }),
      { code: 'SEQ_DBF_READ_ONLY' }
    );
  });

  it('rejects transaction', async () => {
    const { seq } = await createContext();
    await assert.rejects(
      seq.transaction(async () => {}),
      { code: 'SEQ_DBF_READ_ONLY' }
    );
  });

  it('rejects table path traversal', () => {
    const adapter = new DBFAdapter({ directory: FIXTURE_DIR });
    assert.throws(() => adapter.resolveFilePath('../package.json'), {
      code: 'SEQ_DBF_INVALID_PATH'
    });
  });
});
