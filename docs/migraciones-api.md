# Migraciones declarativas — API implementada

Estado: primera etapa de `docs/migraciones.md`. Todo lo descrito aquí está implementado y cubierto por `tests/migrations.test.js` en SQLite, MySQL, Oracle 11, Oracle 12 y Oracle 26.

## Configuración de modelos

```js
class User extends Model {}
User.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  name: { type: DataTypes.STRING(100) },
  email: {
    type: DataTypes.STRING(150),
    since: 2,          // versión en que se incorporó (por defecto 1)
    version: 2,        // última modificación (por defecto = since)
    initialValue: 'unknown',
    renameFrom: 'correo'
  }
}, { modelName: 'User', version: 2 });
```

- `version` del modelo debe ser entero positivo. Modelos sin `version` no participan en migraciones.
- Las versiones de atributos no pueden superar la versión del modelo.
- `initialValue` puede ser un valor estático, `{ expression: 'SQL' }` o una función `async (ctx) => value`.
- El contexto de la función es `{ db, adapter, model, attribute, tableName, column }`.

## API

```js
await seq.migrate.status();                       // versiones instaladas
await seq.migrate.plan();                         // solo lectura
await seq.migrate.plan({ model: 'User' });
await seq.migrate.up();                           // ejecuta pendientes
await seq.migrate.up({ model: 'User', adopt: true });
```

`plan()` no modifica la base de datos. Devuelve:

```js
{
  entries: [{ model, table, installed, target, state, operations, warnings }],
  operations: [{ action, model, table, supported, destructive, reason }],
  errors: []
}
```

Estados: `unversioned`, `missing`, `adopt`, `ahead`, `pending`, `in-sync`.

## Tabla interna

`seq_schema` guarda `model`, `version`, `targetVersion`, `status`, `operations`, `error`, `startedAt`, `finishedAt`. No se registra en `sync()` ni en el modelo normal. Se crea directamente vía el contrato DDL.

## Operaciones soportadas

`createTable`, `addColumn`, `createIndex` (incluye únicos), `addForeignKey`. `adopt` registra una tabla existente sin versión.

## Limitaciones

- No se eliminan columnas, tablas, índices ni restricciones.
- `alterColumn`, `renameColumn` y reducciones de longitud se reportan en `plan()` con `supported: false` y se omiten en `up()`. Ningún adaptador implementa `ALTER COLUMN` o `RENAME COLUMN`.
- `initialValue` con expresiones requiere `capabilities.expressions === true`.
- Oracle no ofrece garantías transaccionales para DDL (commits implícitos); el estado persistente en `seq_schema` es la defensa ante ejecuciones parciales.
- DBF es solo lectura: `plan()` marca las operaciones como no soportadas y `up()` no ejecuta DDL.
- Map no inspecciona estructura física real.

## Recuperación

`status = running` bloquea nuevas ejecuciones (`SEQ_MIGRATION_IN_PROGRESS`). Si una operación falla, se registra `status = failed` con el error y se conserva la última versión aplicada, permitiendo reintentar. La versión solo avanza tras verificar la estructura.

## Pendiente para etapas posteriores

`down()`, rollback compensatorio y backup de tablas (`up({ backup: true })`).
