import { Seq, Model, DataTypes } from '../src/index.js';
import { createExampleAdapter } from './adapter.js';

const TABLE = 'migration_users';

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

// Hace el ejemplo repetible en bases persistentes (Oracle).
for (const name of [TABLE, 'seq_schema', 'SEQ_SCHEMA']) {
  if (await adapter.ddl.hasTable(name)) {
    await adapter.ddl.dropTable(name, { ifExists: true, ignoreForeignKeys: true });
  }
}

// Versión 1: tabla creada con sync, sin registro de versión todavía.
const UserV1 = defineUser({}, 1);
const seqV1 = new Seq({ adapter, models: [UserV1], logging: false });
await seqV1.init();
await seqV1.sync();
await UserV1.create({ name: 'Ana' });

console.log('\n--- Estado inicial ---');
console.log(await seqV1.migrate.status());

const adoptionPlan = await seqV1.migrate.plan();
console.log('\n--- plan() no modifica la base ---');
console.log('estado:', adoptionPlan.entries[0].state);
console.log('operaciones:', adoptionPlan.operations.map(op => op.action));

// Una tabla existente sin versión requiere adopción explícita.
await seqV1.migrate.up({ adopt: true });
console.log('\n--- Versión 1 instalada ---');
console.log(await seqV1.migrate.status());

// Versión 3 (salto de 1 a 3): email se incorpora en la versión 3.
const UserV3 = defineUser({
  email: { type: DataTypes.STRING(150), since: 3, initialValue: 'sin-email' }
}, 3);
const seqV3 = new Seq({ adapter, models: [UserV3], logging: false });
await seqV3.init();

const plan = await seqV3.migrate.plan();
console.log('\n--- plan() v1 → v3 ---');
console.log('instalada:', plan.entries[0].installed, 'destino:', plan.entries[0].target);
console.dir(plan.operations, { depth: 4 });

await seqV3.migrate.up();

console.log('\n--- Registros migrados ---');
for (const user of await UserV3.findAll()) console.log(user.get({ plain: true }));

console.log('\n--- Estado final ---');
console.log(await seqV3.migrate.status());

await seqV3.close();
