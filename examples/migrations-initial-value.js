import { Seq, Model, DataTypes } from '../src/index.js';
import { createExampleAdapter } from './adapter.js';

const TABLE = 'migration_initial_values';

function defineUser(attributes, version) {
  class User extends Model {}
  User.init({
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(100), allowNull: false },
    ...attributes
  }, { modelName: 'User', tableName: TABLE, timestamps: false, version });
  return User;
}

const adapter = createExampleAdapter();
await adapter.connect();

for (const name of [TABLE, 'seq_schema', 'SEQ_SCHEMA']) {
  if (await adapter.ddl.hasTable(name)) {
    await adapter.ddl.dropTable(name, { ifExists: true, ignoreForeignKeys: true });
  }
}

const UserV1 = defineUser({}, 1);
const seqV1 = new Seq({ adapter, models: [UserV1], logging: false });
await seqV1.init();
await seqV1.sync();
await seqV1.migrate.up({ adopt: true });
await UserV1.create({ name: 'Ana' });

const UserV2 = defineUser({
  origin: {
    type: DataTypes.STRING(50),
    since: 2,
    initialValue: 'valor-estatico'
  },
  code: {
    type: DataTypes.STRING(50),
    since: 2,
    initialValue: async ({ model, attribute }) => `${model.modelName}.${attribute}`
  },
  note: {
    type: DataTypes.STRING(50),
    since: 2,
    initialValue: { expression: "'desde-sql'" }
  }
}, 2);

const seqV2 = new Seq({ adapter, models: [UserV2], logging: false });
await seqV2.init();

const plan = await seqV2.migrate.plan();
console.log('\n--- Operaciones pendientes ---');
console.dir(plan.operations, { depth: 4 });

await seqV2.migrate.up();

console.log('\n--- Atributos inicializados en registros existentes ---');
for (const user of await UserV2.findAll()) console.log(user.get({ plain: true }));

console.log('\n--- defaultValue sigue aplicando a registros nuevos ---');
const nuevo = await UserV2.create({
  name: 'Juan',
  origin: 'otro',
  code: 'otro',
  note: 'otro'
});
console.log(nuevo.get({ plain: true }));

await seqV2.close();
