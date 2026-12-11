import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DBFFile } from 'dbffile';
import { readTable, resolveFilePath } from '../src/adapters/dbf/dbf-source.js';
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

function dbfConfig(directory) {
  return { directory, encoding: 'ISO-8859-1' };
}

async function createContext() {
  const adapter = new DBFAdapter(dbfConfig(FIXTURE_DIR));
  const seq = new Seq({ adapter, logging: false });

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
    const adapter = new DBFAdapter(dbfConfig(FIXTURE_DIR));
    assert.ok(adapter instanceof BaseAdapter);
  });

  it('requires directory', () => {
    assert.throws(() => new DBFAdapter(), { code: 'SEQ_DBF_MISSING_DIRECTORY' });
  });

  it('defaults encoding to ISO-8859-1', () => {
    const adapter = new DBFAdapter(dbfConfig(FIXTURE_DIR));
    assert.equal(adapter.options.encoding, 'ISO-8859-1');
  });

  it('accepts custom encoding', () => {
    const adapter = new DBFAdapter({ ...dbfConfig(FIXTURE_DIR), encoding: 'cp850' });
    assert.equal(adapter.options.encoding, 'cp850');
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
    assert.throws(() => resolveFilePath(FIXTURE_DIR, '../package.json'), {
      code: 'SEQ_DBF_INVALID_PATH'
    });
  });
});

async function physicalFixture(t, count = 1003) {
  const directory = await mkdtemp(join(tmpdir(), 'seq-dbf-physical-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'FISICOS.dbf');
  const dbf = await DBFFile.create(path, [
    { name: 'CODIGO', type: 'C', size: 6 },
    { name: 'NOMBRE', type: 'C', size: 30 },
    { name: 'RECNO', type: 'C', size: 6 },
    { name: 'DELETED', type: 'L', size: 1 }
  ], { encoding: 'cp850' });
  await dbf.appendRecords(Array.from({ length: count }, (_, index) => ({
    CODIGO: String(index + 1).padStart(6, '0'), NOMBRE: 'Empresa Ñ á', RECNO: 'dato', DELETED: false
  })));
  const content = await readFile(path);
  const header = content.readUInt16LE(8);
  const length = content.readUInt16LE(10);
  for (const index of [0, Math.floor(count / 2), count - 1]) content[header + index * length] = 0x2a;
  await writeFile(path, content);
  return { directory, path, content, header, length };
}

it('readTable retains physical RECNO, deleted rows, OEM text and colliding field names across batches', async t => {
  const source = await physicalFixture(t);
  const config = { directory: source.directory, encoding: 'cp850' };
  const active = await readTable(config, 'FISICOS');
  assert.equal(active.recordCount, 1003);
  assert.equal(active.records.length, 1000);
  assert.equal(active.records[0].recno, 2);
  assert.equal(active.records.at(-1).recno, 1002);
  assert.ok(active.records.every(row => !row.deleted));
  const all = await readTable(config, 'FISICOS', { includeDeletedRecords: true });
  assert.equal(all.records.length, 1003);
  assert.deepEqual(all.records.filter(row => row.deleted).map(row => row.recno), [1, 502, 1003]);
  assert.deepEqual(all.records[0], { recno: 1, deleted: true,
    data: { CODIGO: '000001', NOMBRE: 'Empresa Ñ á', RECNO: 'dato', DELETED: false } });
  assert.equal(all.languageDriver, source.content[29]);
  assert.equal(all.fields.length, 4);
  assert.deepEqual(await readFile(source.path), source.content);
});

it('includeDeletedRecords applies to ORM queries while readTable can override it per call', async t => {
  const source = await physicalFixture(t, 5);
  for (const includeDeletedRecords of [false, true]) {
    const adapter = new DBFAdapter({ ...dbfConfig(source.directory), encoding: 'cp850', includeDeletedRecords });
    const seq = new Seq({ adapter, logging: false });
    class Fisico extends Model {}
    Fisico.init({ codigo: { type: DataTypes.STRING(6), field: 'CODIGO', primaryKey: true } },
      { seq, tableName: 'FISICOS', timestamps: false, tenant: false });
    seq.registerModel(Fisico);
    try {
      await seq.init();
      assert.equal(await Fisico.count(), includeDeletedRecords ? 5 : 2);
      assert.equal((await Fisico.findAll()).length, includeDeletedRecords ? 5 : 2);
      assert.equal(Boolean(await Fisico.findByPk('000001')), includeDeletedRecords);
      const filtered = await Fisico.findAll({ order: [['codigo', 'DESC']], offset: 1, limit: 1, plain: true });
      assert.equal(filtered[0].codigo, includeDeletedRecords ? '000004' : '000002');
      const config = { directory: source.directory, encoding: 'cp850' };
      assert.equal((await readTable(config, 'FISICOS', { includeDeletedRecords: false })).records.length, 2);
    } finally { await seq.close(); }
  }
});

it('readTable rejects truncated sources and invalid deletion markers', async t => {
  const source = await physicalFixture(t, 5);
  const config = { directory: source.directory, encoding: 'cp850' };
  for (const content of [source.content.subarray(0, 20), source.content.subarray(0, source.header + source.length)]) {
    await writeFile(source.path, content);
    await assert.rejects(readTable(config, 'FISICOS'), { code: 'SEQ_DBF_INVALID_FILE' });
  }
  const invalid = Buffer.from(source.content);
  invalid[source.header + source.length] = 0x21;
  await writeFile(source.path, invalid);
  await assert.rejects(readTable(config, 'FISICOS'), { code: 'SEQ_DBF_INVALID_FILE' });
});
