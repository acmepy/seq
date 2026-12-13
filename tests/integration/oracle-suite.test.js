import '../shared/oracle-client.js';

if (!['oracle11', 'oracle12', 'oracle26'].includes(process.env.SEQ_TEST_ADAPTER)) {
  throw new Error('SEQ_TEST_ADAPTER must be "oracle11", "oracle12" or "oracle26" for the Oracle integration suite.');
}

await import('./adapter-oracle.test.js');
await import('../data-types.test.js');
await import('../associations.test.js');
await import('../cache.test.js');
await import('../ddl-phases.test.js');
await import('../hardening.test.js');
await import('../hooks.test.js');
await import('../include.test.js');
await import('../logging-levels.test.js');
await import('../model-crud.test.js');
await import('../model-init.test.js');
await import('../migrations.test.js');
await import('../naming-conventions.test.js');
await import('../nested-create.test.js');
await import('../nested-update.test.js');
await import('../nested-upsert.test.js');
await import('../operators.test.js');
await import('../operators-logical.test.js');
await import('../sequelize-compat.test.js');
await import('../sync.test.js');
await import('../transactions.test.js');
await import('../unique-constraint.test.js');
await import('../upsert.test.js');
await import('../where-guard.test.js');

await import('../composite-keys.test.js');
await import('../tenant.test.js');

await import('../timezone.test.js');

await import('../raw-execution.test.js');

await import('../oracle-sequence-naming.test.js');
