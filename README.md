# seq

`seq` es un micro ORM modular para Node.js, inspirado en Sequelize y pensado para crecer por adapters. Incluye adapters en memoria (`MapAdapter`), SQLite, Oracle 11/12 y lectura de archivos DBF (`DBFAdapter`).

El paquete expone modelos, tipos de datos, asociaciones, operadores de consulta, hooks, sincronizacion de schema y transacciones con una API asincrona.

## Requisitos

- Node.js 22 o superior
- npm

## Instalacion

```bash
npm install
```

La distribucion Git incluye `dist` precompilado y los tipos. Instalar Seq como dependencia no ejecuta compilacion ni pruebas del ORM. Para desarrollar y regenerar los artefactos en este repositorio:

```bash
npm install
npm run compile
```

`compile` ejecuta las pruebas y Rollup. `npm pack` no compila automaticamente; actualiza y versiona `dist` antes de subir o publicar una version. Los drivers siguen siendo peers opcionales: instala solamente el correspondiente al adaptador que uses.

## Inicio rapido con SQLite

```js
import { Seq, Model, DataTypes, SQLiteAdapter } from 'seq';

class User extends Model {
  static define(seq) {
    return this.init(
      {
        id: {
          type: DataTypes.INTEGER,
          primaryKey: true,
          autoIncrement: true,
          allowNull: false
        },
        name: {
          type: DataTypes.STRING(100),
          allowNull: false
        },
        email: {
          type: DataTypes.STRING(150),
          allowNull: false,
          unique: true
        },
        active: {
          type: DataTypes.BOOLEAN,
          allowNull: false,
          defaultValue: true
        }
      },
      {
        seq,
        modelName: 'User',
        timestamps: true
      }
    );
  }
}

const adapter = new SQLiteAdapter({ database: ':memory:' });

const seq = new Seq({
  adapter,
  models: [User],
  logging: false
});

await seq.authenticate();
await seq.sync();

const user = await User.create({
  name: 'Ana',
  email: 'ana@example.com'
});

console.log(user.toJSON());

await seq.close();
```

En desarrollo local tambien se puede importar desde `./src/index.js`, como hacen los ejemplos del repositorio.

## API exportada

```js
import {
  Seq,
  Model,
  ModelRegistry,
  Association,
  BaseAdapter,
  MapAdapter,
  SQLiteAdapter,
  Oracle11Adapter,
  Oracle12Adapter,
  Oracle26Adapter,
  DBFAdapter,
  DataTypes,
  Op,
  SeqError,
  ConfigurationError,
  ModelError,
  ValidationError,
  AdapterError
} from 'seq';
```

## Configuracion de Seq

```js
const seq = new Seq({
  adapter: new SQLiteAdapter({
    database: 'app.sqlite',
    naming: {
      prefix: 'app',
      caseStyle: 'lower'
    },
    fkStrategy: 'inline',
    eager: false
  }),
  models: [User, Task],
  logging: {
    info: console.log,
    trace: console.log,
    warn: console.log,
    error: console.error
  },
  define: {}
});
```

Opciones principales:

| Opcion | Descripcion |
| --- | --- |
| `adapter` | Adapter activo. Es requerido. |
| `models` | Clases que extienden `Model`. |
| `logging` | `false`, `true`, funcion u objeto por niveles. |
| `define` | Opciones por defecto reservadas para definicion de modelos. |
| `tenant` | `{ attribute: 'tenantId' }`: atributo compartido por los modelos con `tenant: true`. |
| `getContext` | Funcion que devuelve el contexto actual, incluido `tenantId` para aislamiento y `txId` para logs. |

## Aislamiento multitenant

El aislamiento por columna es optativo. Cada modelo protegido declara `tenant: true` para usar el atributo global o `tenant: { attribute: 'company' }` para indicar otro atributo. Los modelos sin configuracion de tenant o con `tenant: false` son globales.

```js
class Customer extends Model {}
Customer.init({
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  tenantId: { type: DataTypes.INTEGER, field: 'tenant_id' },
  name: { type: DataTypes.STRING(80) }
}, { modelName: 'Customer', tableName: 'customers', tenant: true });

const seq = new Seq({
  adapter,
  models: [Customer],
  getContext, // Devuelve { tenantId, txId? } del contexto autenticado de api-kit.
  tenant: { attribute: 'tenantId' }
});
```

`attribute` es el nombre del atributo del modelo; el adaptador resuelve su columna fisica mediante `field` y su estrategia de nombres. Debe declararse como atributo persistente. No hay atributo implicito ni tenant por defecto. El identificador se obtiene exclusivamente de `getContext().tenantId`: `0` es valido, se conserva el tipo y `123` no equivale a `'123'`. Un tipo incompatible con el atributo o un contexto ausente produce `TenantError` antes de acceder a datos protegidos.

Las consultas agregan el tenant con `AND`. Las escrituras lo incorporan desde el contexto y rechazan valores diferentes, incluso con `hooks: false`. Esto incluye `findOrCreate`, `build().save()`, llamadas DML con modelos y escrituras anidadas. Las instancias persistidas y las transacciones no pueden reutilizarse bajo otro tenant. `truncate()` se rechaza en modelos protegidos; `destroy()` permite eliminar los registros del tenant actual.

En asociaciones lazy y eager se filtra cada modelo protegido. Por ejemplo, un pais global puede incluir todas sus ciudades globales y solo los clientes de ese pais que pertenezcan al tenant del contexto. Los filtros de relaciones se conservan y los `LEFT JOIN` mantienen los padres sin hijos accesibles. Las referencias escritas a modelos protegidos se validan con el mismo contexto.

Toda clave de cache incluye en su hash el tenant y su tipo, incluso para modelos globales. Las consultas exclusivamente globales pueden ejecutarse sin tenant y usan una identidad de ausencia separada. Las invalidaciones de modelos protegidos corresponden al tenant de la escritura y se posponen hasta el commit; las escrituras globales invalidan las particiones dependientes de todos los tenants. Tambien se invalidan resultados con includes y dependencias de cascadas.

Las restricciones de negocio deben declararse segun la aplicacion: por ejemplo, un indice UNIQUE sobre `['tenantId', 'code']` permite repetir un codigo entre tenants. Para integridad fisica entre tablas con identidades locales, declara claves y referencias compuestas que incluyan el tenant. Los conflictos con una PK o UNIQUE global de otro tenant fallan sin modificar el registro ajeno. La funcionalidad no reemplaza ni reescribe automaticamente las restricciones existentes. Las tablas intermedias automaticas de asociaciones protegidas incluyen una columna de tenant; las existentes requieren revisar su migracion. Las consultas SQL arbitrarias y cambios directos a la base quedan fuera del aislamiento automatico.

Ejemplo ejecutable con SQLite, modelos globales, detalles con atributo personalizado y consultas concurrentes: `node examples/tenant.js`. La validacion de esta funcionalidad se realizo con SQLite; las pruebas genericas estan incluidas en las suites de MySQL, Oracle 11 y Oracle 12 para su ejecucion posterior.

## Configuracion de adapters

Los adapters aceptan opciones comunes para ajustar nombres fisicos y estrategias internas:

```js
const adapter = new SQLiteAdapter({
  database: 'app.sqlite',
  naming: {
    tables: 'snake_case',
    columns: 'snake_case',
    prefix: 'app',
    caseStyle: 'lower'
  },
  fkStrategy: 'inline', // 'alter', 'inline' o 'none'
  eager: true           // default para includes
});
```

| Opcion | Descripcion |
| --- | --- |
| `naming.tables` | Convencion de tablas: `snake_case` o `camelCase`. |
| `naming.columns` | Convencion de columnas: `snake_case` o `camelCase`. |
| `naming.prefix` | Prefijo global opcional para tablas. |
| `naming.caseStyle` | Fuerza el case fisico de tablas/columnas: `'lower'`, `'upper'` o `null` para no transformar. |
| `fkStrategy` | Estrategia de FK: `'alter'`, `'inline'` o `'none'`. SQLite usa `'inline'` por defecto y Map usa `'none'`. |
| `eager` | Default global del adapter para includes. Si es `true`, `findAll({ include })` usa JOIN salvo override con `eager: false`. |

Defaults:

| Adapter | `fkStrategy` | `eager` |
| --- | --- | --- |
| `BaseAdapter` | `'alter'` | `false` |
| `SQLiteAdapter` | `'inline'` | `false` |
| `MapAdapter` | `'none'` | `false` |
| `DBFAdapter` | `'none'` | `false` |

Defaults de naming:

| Adapter | `tables` | `columns` | `prefix` | `caseStyle` |
| --- | --- | --- | --- | --- |
| `BaseAdapter` | Sin convencion | Sin convencion | Sin prefijo | Sin transformar |
| `SQLiteAdapter` | `snake_case` | `snake_case` | Sin prefijo | `'lower'` |
| `MapAdapter` | `camelCase` | `camelCase` | Sin prefijo | `'lower'` |
| `DBFAdapter` | Sin convencion | Sin convencion | Sin prefijo | Sin transformar |

La prioridad de `eager` es: include individual, opcion de query, opcion del adapter, y finalmente `false`.

Los nombres automaticos de constraints e indices unicos se construyen con el nombre fisico completo de la tabla, incluido su prefijo. Esto se aplica a FK, restricciones unicas y tablas intermedias, y a PK y NOT NULL en Oracle. Por ejemplo: `PK_REP_USERS_ID`, `UK_REP_USERS_EMAIL` y `FK_REP_FACTURAS_DET_FACTURA_ID`. Se mantienen la conversion de mayusculas/minusculas y el truncado por el medio segun `naming.maxLength`. Los nombres explicitos de indices y constraints se conservan. Este cambio afecta la generacion de nombres; no renombra objetos existentes.

Los nombres automaticos de las claves foraneas siguen `FK_tabla_hija_columnas`, aplicando las mayusculas/minusculas y el limite de longitud configurados. Por ejemplo: `FK_REP_FACTURAS_DET_FACTURA_ID` y `FK_REP_FACTURAS_COB_FACTURA_ID`. La tabla referenciada no forma parte del nombre. Los nombres explicitos mediante `constraintName` se conservan.


## Logging

Por defecto, `seq` registra mensajes `info`, `trace` y `warn` con `console.log`, y mensajes `error` con `console.error`. Los logs SQL del adapter SQLite se emiten en `trace`.

```js
const seq = new Seq({
  adapter,
  models: [User],
  logging: {
    info: console.log,
    trace: console.debug,
    warn: console.warn,
    error: console.error
  }
});
```

Tambien se puede desactivar todo:

```js
const seq = new Seq({
  adapter,
  models: [User],
  logging: false
});
```

`logging: true` activa los defaults. Tambien se puede pasar directamente una instancia de logger con los metodos `info`, `trace`, `warn` y `error`; `seq` conserva automaticamente su contexto. Para personalizar handlers individuales se puede pasar un objeto por niveles, donde cada nivel acepta una funcion o `false`.

La clave `warn` usa la misma convencion que `console.warn` y loggers como `com.acmepy.logger-js`, cuyos metodos reciben primero el origen del mensaje y luego los datos:

```js
import { createLogger, logger, LEVELS } from 'com.acmepy.logger-js';

createLogger({
  name: '[seq]',
  displayConsole: true,
  level: LEVELS.INFO
});

const seq = new Seq({
  adapter,
  models: [User],
  logging: logger
});
```

Seq entrega `[SEQ]` como primer argumento al handler, seguido del `txId` activo (si existe) y un unico objeto de evento. La fecha y el nivel los agrega el logger configurado; Seq no los duplica ni agrega etiquetas de operacion al encabezado.

Los handlers personalizados reciben el objeto sin serializar. Los handlers de consola (incluidos los defaults) reciben ese objeto convertido a una cadena JSON:

```text
[SEQ] 5208b08d-c3db-4325-b54a-38f4fe7e9a61 {"type":"sql","sql":"SELECT ... WHERE id = ?","params":[1],"sqlDurationMs":2.4}
```

Los eventos SQL incluyen `type: 'sql'`, `sql`, `params` y `sqlDurationMs`. Las operaciones de modelo incluyen `type: 'model-operation'`, `model`, `operation` y `operationDurationMs`. La cache emite `type: 'cache'`, `model`, `operation`, `key` y `hit`. Todos los eventos incluyen un `type` no vacio. Los mensajes generales usan `type: 'message'` y `message`; los fallos incluyen `error` con el stack y los detalles disponibles.

Tipos de evento:

| `type` | Caso |
| --- | --- |
| `sql` | Ejecucion de SQL, incluido SELECT. |
| `model-operation` | Operaciones de modelos. |
| `cache` | Aciertos y fallos de cache. |
| `connection` | Conexion y desconexion, con `operation: 'connect'` o `'disconnect'`. |
| `init` | Inicializacion completada. |
| `sync` | Sincronizacion completada o fallida. |
| `dependency` | Diagnostico de dependencias del adaptador. |
| `error` | Un objeto Error enviado directamente al log. |
| `message` | Mensajes generales o eventos sin un tipo valido. |
| `logging-error` | Fallo al serializar los datos del evento. |

Los tipos personalizados no vacios se conservan. La fecha, el nivel y el encabezado siguen a cargo del logger.

Los campos sensibles se ocultan con `[REDACTED]`. Los datos se copian sin modificar los originales; los valores `bigint` se representan como cadenas y las referencias circulares como `[Circular]`. Al serializar a JSON, los saltos de linea se escapan como `\n`.

`getContext` permite correlacionar los logs con la peticion activa. Recibe una funcion sin argumentos que devuelve un contexto con `txId` (o `null`/`undefined`). Se consulta al emitir cada log SQL, de modelo o de cache, y se agrega el `txId` despues de `[SEQ]` y antes del objeto de evento. Los demas campos del contexto no se registran. Fuera de una peticion, o sin `txId`, el formato permanece igual. Con logging desactivado no se consulta el contexto.

```js
const seq = new Seq({ adapter, logging: logger, getContext });
```

## Definir modelos

Un modelo debe extender `Model` y definir sus atributos con `init()`. La forma mas comun en este repo es implementar `static define(seq)`.

```js
class Task extends Model {
  static define(seq) {
    return this.init(
      {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        title: { type: DataTypes.STRING(100), allowNull: false },
        completed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
        userId: { type: DataTypes.INTEGER, allowNull: false }
      },
      {
        seq,
        modelName: 'Task',
        timestamps: false
      }
    );
  }
}
```

Opciones de modelo:

| Opcion | Descripcion |
| --- | --- |
| `seq` | Instancia de `Seq`. |
| `modelName` | Nombre logico del modelo. Por defecto usa el nombre de la clase. |
| `tableName` | Nombre fisico de la tabla. Si se define, no se aplica convencion automatica. |
| `timestamps` | Agrega `createdAt` y `updatedAt`. Por defecto es `true`. |
| `createdAt` | Nombre personalizado para el campo de creacion. |
| `updatedAt` | Nombre personalizado para el campo de actualizacion. |
| `hooks` | Hooks iniciales del modelo. |
| `alias` | Alias usado por includes/asociaciones. |

Opciones de atributo:

| Opcion | Descripcion |
| --- | --- |
| `type` | Tipo de `DataTypes`. Requerido. |
| `primaryKey` | Marca una columna de la PK. Varias columnas forman una clave compuesta, en el orden de declaración; sus componentes no admiten `null`. |
| `autoIncrement` | Autoincremento. Solo se admite uno por modelo. |
| `allowNull` | Permite `null`. Por defecto es `true`. |
| `defaultValue` | Valor por defecto o funcion `() => value`. |
| `unique` | Crea/enforcea una restriccion unica. |
| `field` | Nombre fisico de columna. Omite la convencion para ese atributo. |
| `references` | FK directa: `{ model, key, constraintName }`. |
| `onDelete` | Accion FK: `RESTRICT`, `CASCADE` o `SET NULL`. |
| `onUpdate` | Accion FK: `RESTRICT`, `CASCADE` o `SET NULL`. |
| `validate.len` | Valida longitud con `[min, max]`. |
| `validate.isEmail` | Valida formato de email basico. |

### Claves primarias compuestas y maestro/detalle

Puedes marcar varias columnas con `primaryKey: true`, tanto en el maestro como en el detalle:

```js
class Pedido extends Model {}
Pedido.init({
  empresaId: { type: DataTypes.INTEGER, primaryKey: true },
  numero: { type: DataTypes.INTEGER, primaryKey: true },
  nombre: { type: DataTypes.STRING(30) }
}, { modelName: 'Pedido', timestamps: false });

class Detalle extends Model {}
Detalle.init({
  empresaId: { type: DataTypes.INTEGER, primaryKey: true },
  numeroPedido: { type: DataTypes.INTEGER, primaryKey: true },
  linea: { type: DataTypes.INTEGER, primaryKey: true },
  descripcion: { type: DataTypes.STRING(30) }
}, { modelName: 'Detalle', timestamps: false });

Pedido.hasMany(Detalle, {
  as: 'detalles',
  foreignKey: ['empresaId', 'numeroPedido'],
  onDelete: 'CASCADE',
  onUpdate: 'CASCADE'
});
Detalle.belongsTo(Pedido, {
  as: 'pedido',
  foreignKey: ['empresaId', 'numeroPedido']
});

// Después de registrar los modelos e inicializar seq:
const pedido = await Pedido.findByPk({ empresaId: 1, numero: 100 }, {
  include: [{ model: Detalle, as: 'detalles', eager: true }]
});
const detalle = await Detalle.findByPk({ empresaId: 1, numeroPedido: 100, linea: 2 });
```

`foreignKey` enumera los atributos del modelo hijo en el mismo orden que las columnas PK del maestro. La relación genera una sola restricción FK compuesta; no varias restricciones independientes. `hasMany`, `hasOne` y `belongsTo` admiten estas relaciones en carga lazy o eager, con filtros, proyecciones, paginación y includes anidados. También puede tener PK compuesta solo el detalle y mantener una FK simple hacia su maestro.

`findByPk()` exige un objeto con todos los componentes de una PK compuesta. Para PK simples se mantiene `findByPk(valor)`. `primaryKeyAttributes` contiene la lista ordenada; `primaryKeyAttribute` conserva el nombre para PK simples y es `null` para las compuestas.

`save()`, `update()`, `destroy()` y `upsert()` identifican los registros por la clave completa. Al cambiar un componente mediante una instancia, `save()` utiliza la clave anterior para localizar la fila. Sin un `where` o `conflictFields` explícito, `upsert()` requiere la PK completa o una restricción única con valores completos. Las mutaciones anidadas `hasMany`/`hasOne` asignan todos los componentes de la FK y conservan su comportamiento transaccional.

En SQLite no se admite `AUTOINCREMENT` dentro de una PK compuesta. En Oracle, las cascadas de actualización usan FK `DEFERRABLE` para permitir el rollback; `seq` crea así las nuevas FK con `onUpdate: 'CASCADE'` o `'SET NULL'`. No convierte automáticamente las restricciones existentes. `belongsToMany` con PK compuesta en el origen o destino todavía se rechaza explícitamente.

## Compatibilidad con `sequelize.define`

Tambien se puede definir modelos con un estilo cercano a Sequelize usando `seq.define(nombre, atributos, opciones)`. Esto permite migrar archivos existentes con cambios pequenos: cambiar el import, recibir una instancia `Seq`, y mantener `associate(models)` si ya existe.

```js
import { DataTypes } from 'seq';

export default function init(seq) {
  const usuarios = seq.define(
    'usuarios',
    {
      id: { type: DataTypes.STRING, primaryKey: true },
      usuario: {
        type: DataTypes.STRING(20),
        allowNull: false,
        unique: true,
        validate: { len: [3, 20] }
      },
      correo: {
        type: DataTypes.STRING,
        allowNull: false,
        validate: { isEmail: true }
      },
      rolId: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: 'roles', key: 'id' }
      }
    },
    {
      timestamps: false,
      tableName: 'repUsuarios',
      labels: {
        usuario: 'Usuario',
        correo: 'Correo'
      }
    }
  );

  usuarios.associate = (models) => {
    usuarios.belongsTo(models.roles, { foreignKey: 'rolId' });
  };

  usuarios.list = async () => await usuarios.findAll({ attributes: ['id', 'usuario'] });

  return usuarios;
}
```

`seq.models` conserva comportamiento de array y ademas expone accesos por nombre de modelo o tabla, por ejemplo `seq.models.usuarios` y `seq.models.repUsuarios`.

Al registrar un modelo, Seq fija su nombre fisico en `Modelo.tableName`. Si es `null` o `undefined`, lo genera una vez con las convenciones del adaptador; si tiene un valor, lo conserva. Las consultas, asociaciones y la cache usan ese mismo atributo.

```js
await seq.init();
console.log(User.tableName); // Nombre fisico listo para usar.
```

## Tipos de datos

| Tipo | Ejemplo |
| --- | --- |
| `INTEGER` | `DataTypes.INTEGER` |
| `DECIMAL(p, s)` | `DataTypes.DECIMAL(12, 2)` |
| `NUMBER(p, s)` | `DataTypes.NUMBER(10, 0)` |
| `STRING(len)` | `DataTypes.STRING` o `DataTypes.STRING(100)` |
| `BOOLEAN` | `DataTypes.BOOLEAN` |
| `DATE` | `DataTypes.DATE` |
| `ARRAY(type)` | `DataTypes.ARRAY(DataTypes.STRING(50))` |
| `OBJECT` | `DataTypes.OBJECT` |
| `JSON` | `DataTypes.JSON` |
| `VIRTUAL` | `DataTypes.VIRTUAL` |

Cada tipo implementa `validate(value)` y retorna `{ valid, message }`. Los valores `null` son validos a nivel de tipo; la nulabilidad de un atributo se controla con `allowNull`.

Los atributos `VIRTUAL` existen solo en la instancia del modelo: no crean columnas, no se insertan ni se actualizan en la base. Se pueden usar con `get` y `set` para valores derivados.

```js
const User = seq.define('User', {
  firstName: { type: DataTypes.STRING(100), allowNull: false },
  lastName: { type: DataTypes.STRING(100), allowNull: false },
  fullName: {
    type: DataTypes.VIRTUAL(DataTypes.STRING(200), ['firstName', 'lastName']),
    get() {
      return `${this.getDataValue('firstName')} ${this.getDataValue('lastName')}`;
    },
    set(value) {
      const [firstName, ...lastName] = String(value).split(' ');
      this.setDataValue('firstName', firstName);
      this.setDataValue('lastName', lastName.join(' '));
    }
  }
}, { timestamps: false });
```

## CRUD

```js
const ana = await User.create({ name: 'Ana', email: 'ana@example.com' });

const userWithTasks = await User.create({
  name: 'Carla',
  email: 'carla@example.com',
  tasks: [
    { title: 'Create parent and children', completed: true },
    { title: 'Review nested create result', completed: false }
  ],
  profile: { bio: 'Nested create example' }
}, {
  include: [Task, Profile]
});

const users = await User.bulkCreate([
  { name: 'Juan', email: 'juan@example.com' },
  { name: 'Luis', email: 'luis@example.com' }
]);

const byPk = await User.findByPk(1);
const [user, userCreated] = await User.findOrCreate({ id: 1 }, {
  name: 'Ana',
  email: 'ana@example.com'
});
const one = await User.findOne({ where: { email: 'ana@example.com' } });
const all = await User.findAll({ where: { active: true }, limit: 10 });
const total = await User.count({ where: { active: true } });
const page = await User.findAndCountAll({
  where: { active: true },
  order: [['name', 'ASC']],
  limit: 10,
  offset: 0
});

const [savedUser, created] = await User.upsert(
  { email: 'ana@example.com', name: 'Ana Maria' },
  { conflictFields: ['email'] }
);

const [order, orderCreated] = await Order.upsert({
  number: 'A-100',
  details: [{ sku: 'BOOK', qty: 2 }],
  shipment: { trackingCode: 'TRK-1' }
}, {
  conflictFields: ['number'],
  include: [{ model: OrderDetail, as: 'details' }, Shipment]
});

await User.update({ active: false }, { where: { name: 'Luis' } });
await Order.update({
  id: 1,
  details: [{ sku: 'PEN', qty: 5 }],
  shipment: null
}, {
  include: [{ model: OrderDetail, as: 'details' }, Shipment]
});
await User.destroy({ where: { name: 'Luis' } });
await User.truncate();
```

`findAndCountAll()` retorna `{ count, rows }`. `rows` respeta `limit`, `offset` y `order`; `count` devuelve el total de registros que coinciden con el `where` sin paginacion.

`findOrCreate(where, values, options)` busca con el objeto `where` y, si no existe, crea el registro combinando `values` con ese `where`. Retorna `[instance, created]`.

`upsert()` retorna `[instance, created]`. Para encontrar el registro a actualizar se puede usar `options.where`, `options.conflictFields` o un valor de llave primaria. SQLite usa `ON CONFLICT` cuando el conflicto se puede resolver nativamente; si no, cae al flujo comun del adapter.

`create()`, `update()` y `upsert()` aceptan `include` para escribir hijos `hasMany` y `hasOne` junto con el padre. Los valores anidados usan el alias de la asociacion, por ejemplo `tasks`, `profile` o el `as` explicito del include. Las asociaciones `belongsTo` y `belongsToMany` no se escriben de forma anidada.

En mutaciones anidadas, `create()` crea los hijos recibidos; `update()` reemplaza los hijos recibidos para cada padre actualizado; `upsert()` hace upsert de los hijos recibidos. Si se omite la clave anidada no toca esa asociacion. En `hasOne`, `null` no crea hijo en `create()`, elimina el hijo actual en `update()` y deja intacto el hijo existente en `upsert()`.

Instancias:

```js
const user = User.build({ name: 'Ana', email: 'ana@example.com' });

await user.save();

user.setDataValue('name', 'Ana Maria');
await user.save();

await user.update({ active: false });
await user.destroy();

console.log(user.get('name'));
console.log(user.get());
console.log(user.get({ plain: true }));
console.log(user.toJSON());
```

`user.get('name')` y `user.getDataValue('name')` retornan el mismo valor de campo. `user.get()` devuelve una copia de todos los valores de datos e incluye virtuals con getter. `user.get({ plain: true })` ademas convierte instancias incluidas y arrays anidados a objetos planos; `toJSON()` usa esa misma forma. Se prefiere `get('name')` para codigo de aplicacion; `getDataValue('name')` queda disponible para compatibilidad o para logica interna de getters/setters.

`Model.create()` inserta directamente y ejecuta hooks de create. `instance.save()` ejecuta hooks de save y luego los hooks de create/update segun corresponda.

## Consultas y operadores

```js
import { Op } from 'seq';

await Task.findAll({
  where: {
    completed: false,
    priority: { [Op.gte]: 2 }
  },
  order: [['priority', 'DESC']],
  limit: 10,
  offset: 0
});

await Task.findAll({ where: { title: { [Op.like]: '%docs%' } } });
await Task.findAll({ where: { id: { [Op.in]: [1, 3, 5] } } });
await Task.findAll({ where: { priority: { [Op.between]: [1, 3] } } });
await Task.findAll({
  where: {
    [Op.or]: [
      { completed: false },
      { priority: { [Op.gte]: 3 } }
    ]
  }
});

const plainTasks = await Task.findAll({
  where: { completed: false },
  include: [User],
  plain: true
});
```

`plain: true` esta disponible en `findOne()`, `findAll()` y `findAndCountAll()`. Convierte el resultado final a objetos planos, incluyendo asociaciones cargadas, pero no es equivalente a `raw`: la consulta sigue hidratando instancias internamente, ejecuta hooks y loaders de include, y recien al final serializa con la misma logica de `get({ plain: true })`.

Operadores disponibles:

| Operador | Uso |
| --- | --- |
| `Op.eq` | Igualdad explicita |
| `Op.ne` | Distinto |
| `Op.gt`, `Op.gte` | Mayor que, mayor o igual |
| `Op.lt`, `Op.lte` | Menor que, menor o igual |
| `Op.like`, `Op.notLike` | Patron SQL-like |
| `Op.in`, `Op.notIn` | Incluido/no incluido en una lista |
| `Op.between`, `Op.notBetween` | Dentro/fuera de un rango |
| `Op.and`, `Op.or` | Composicion logica de condiciones |

## Asociaciones e include

seq soporta:

- `hasMany`
- `hasOne`
- `belongsTo`
- `belongsToMany`

Las asociaciones deben declararse antes de inicializar la instancia, ya sea con `seq.authenticate()` o `seq.init()`. En `hasMany`, `hasOne` y `belongsTo`, el atributo FK debe existir en el modelo que lo guarda.

```js
User.hasMany(Task, { foreignKey: 'userId', onDelete: 'CASCADE' });
Task.belongsTo(User, { foreignKey: 'userId' });

const users = await User.findAll({ include: Task });
```

Tambien se pueden obtener todas las asociaciones directas de un modelo como descriptores listos para `include`:

```js
const users = await User.findAll({
  include: User.getAssociationIncludes()
});
```

El metodo retorna objetos con la forma `{ model, name, as, foreignKey }`, por ejemplo `[{ model: Task, name: 'Task', as: 'tasks', foreignKey: 'userId' }]`. En asociaciones `belongsToMany` tambien incluye `otherKey`.

Para muchos-a-muchos, `through` puede ser el nombre de la tabla intermedia o un modelo que represente esa tabla.

```js
User.belongsToMany(Role, {
  through: 'user_roles',
  foreignKey: 'userId',
  otherKey: 'roleId'
});

Role.belongsToMany(User, {
  through: 'user_roles',
  foreignKey: 'roleId',
  otherKey: 'userId'
});

const users = await User.findAll({ include: Role });
const eagerUsers = await User.findAll({ include: Role, eager: true });
```

Si `through` es un modelo, ese modelo debe estar incluido en `models` para que `sync()` cree su tabla. Seq usa su `tableName` real y no genera una tabla intermedia automatica adicional.

```js
const UserRole = seq.define('UserRole', {
  userId: { type: DataTypes.INTEGER, allowNull: false },
  roleId: { type: DataTypes.INTEGER, allowNull: false }
}, {
  tableName: 'users_roles',
  timestamps: false
});

User.belongsToMany(Role, {
  through: UserRole,
  foreignKey: 'userId',
  otherKey: 'roleId',
  as: 'roles'
});
```

Tambien se puede pasar un objeto de include:

```js
await Role.findAll({
  include: [{
    model: Permission,
    where: { name: 'read' },
    attributes: ['id', 'name'],
    required: true
  }],
  eager: true
});
```

Los includes pueden anidarse. Por defecto usan la misma estrategia lazy/eager efectiva de la query o del adapter, pero cada nivel puede sobrescribirla con `eager`:

```js
await User.findAll({
  include: [{
    model: Role,
    include: [{ model: Permission, where: { name: 'read' } }]
  }],
  eager: true
});
```

El anidamiento es recursivo: cada include puede tener su propio `include`, `where`, `attributes`, `required` y `eager`. Esto funciona tanto en carga lazy como eager, y tambien en mutaciones anidadas de `create()`, `update()` y `upsert()` para asociaciones `hasMany`/`hasOne`:

```js
const order = await Order.create({
  number: 'A-101',
  details: [{
    sku: 'BOOK',
    qty: 1,
    taxes: [{ name: 'VAT', amount: 10 }]
  }]
}, {
  include: [{
    model: OrderDetail,
    as: 'details',
    include: [{ model: Tax, as: 'taxes' }]
  }]
});

const users = await User.findAll({
  include: [{
    model: Role,
    include: [{
      model: Permission,
      include: [Scope]
    }]
  }],
  plain: true
});
```

Tambien se puede mezclar estrategias por nivel. En este ejemplo `Role` se carga con JOIN y `Permission` con una consulta lazy separada:

```js
await User.findAll({
  include: [{
    model: Role,
    eager: true,
    include: [{
      model: Permission,
      eager: false,
      attributes: ['id', 'name']
    }]
  }],
  eager: true
});
```

`attributes` limita los campos del modelo incluido y `required: true` elimina los registros padre sin coincidencias. `limit` y `offset` siempre se aplican a los registros padre, incluso cuando el include eager usa joins. Para asociar dos veces el mismo modelo, cada asociacion y cada include deben usar un `as` distinto.

## Hooks

Los hooks pueden declararse en `init()` o agregarse despues con `addHook()`.

```js
class Customer extends Model {
  static define(seq) {
    return this.init(
      {
        id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
        name: { type: DataTypes.STRING(100), allowNull: false },
        email: { type: DataTypes.STRING(150), allowNull: false }
      },
      {
        seq,
        modelName: 'Customer',
        timestamps: false,
        hooks: {
          beforeCreate(values) {
            values.email = values.email.trim().toLowerCase();
          }
        }
      }
    );
  }
}

Customer.addHook('beforeFind', options => {
  options.where = { ...(options.where || {}), active: true };
});
```

Hooks disponibles:

| Operacion | Hooks |
| --- | --- |
| `create()` | `beforeCreate`, `afterCreate` |
| `bulkCreate()` | `beforeBulkCreate`, `afterBulkCreate` |
| `upsert()` | `beforeUpsert`, `afterUpsert` |
| `findOne()`, `findAll()`, `findAndCountAll()` | `beforeFind`, `afterFind` |
| `count()` | `beforeCount`, `afterCount` |
| `update()` | `beforeUpdate`, `afterUpdate` |
| `destroy()` | `beforeDestroy`, `afterDestroy` |
| `truncate()` | `beforeTruncate`, `afterTruncate` |
| `instance.save()` | `beforeSave`, `beforeCreate`/`beforeUpdate`, `afterCreate`/`afterUpdate`, `afterSave` |

Todos los hooks se pueden desactivar por operacion con `{ hooks: false }`.

## Cache

La cache se activa desde `Seq` con la opcion `cache`. Si no se pasa un adapter, usa `MapCacheAdapter` en memoria.

```js
import { Seq, SQLiteAdapter } from 'seq';

const seq = new Seq({
  adapter: new SQLiteAdapter({ database: 'app.sqlite' }),
  models: [User, Role],
  cache: {
    ttl: 60_000,
    users: { ttl: 5_000 },
    roles: false
  }
});

await User.findAll({ where: { active: true } }); // miss y set
await User.findAll({ where: { active: true } }); // hit
await User.findAll({ where: { active: true }, cache: false }); // bypass
```

Se cachean `findOne()`, `findByPk()` (usa `findOne()`), `findAll()` y `count()`. `findAndCountAll()` reutiliza `count()` y `findAll()`, por lo que sus dos partes pueden entrar en cache. Las claves son deterministicas y se generan con modelo, operacion y opciones de query; el orden de propiedades del `where` no cambia la clave. Opciones que no alteran el resultado SQL, como `cache`, `transaction`, `hooks`, `_isNew` y `_partial`, no participan en el hash.

Las lecturas con `{ transaction }` no leen ni escriben cache para evitar datos desactualizados. Las mutaciones (`create`, `bulkCreate`, `upsert`, `update`, `destroy`, `truncate`) invalidan la cache del modelo; dentro de una transaccion la invalidacion se registra para ejecutarse despues del commit.

La configuracion por modelo puede desactivar cache con `false` o definir un TTL propio. Los adapters de cache implementan `get(key)`, `set(key, value, modelName, ttl)`, `invalidate(modelName)` y `clear()`. `get(key)` debe retornar `{ hit: true, value }` o `{ hit: false }`; en el adapter `MapCacheAdapter`, si una entrada expiro, `get(key)` la elimina y responde miss.

## Transacciones

```js
await seq.transaction(async transaction => {
  const user = await User.create(
    { name: 'Ana', email: 'ana@example.com' },
    { transaction }
  );

  await user.update({ active: false }, { transaction });
});
```

`seq.transaction()` hace commit si el callback termina correctamente y rollback si lanza un error. Mientras exista una transaccion activa, todas las lecturas y mutaciones de modelos deben recibir exactamente su token mediante `{ transaction }`; las operaciones sin token, con un token finalizado o perteneciente a otro adapter son rechazadas. Los adapters SQLite y Map no admiten transacciones anidadas ni concurrentes sobre la misma instancia.

## SQL directo

Los adaptadores SQLite, MySQL y Oracle exponen estos metodos en `seq.adapter.dml`:

| Metodo | Parametros | Resultado |
| --- | --- | --- |
| `executeGet(sql, params = [])` | SQL y array de valores enlazados | Primera fila como objeto del driver, o `null` si no hay filas. No agrega `LIMIT` al SQL. |
| `executeQueryAll(sql, params = [])` | SQL y array de valores enlazados | Array de filas; `[]` si no hay resultados. |
| `execute(sql, params = [])` | SQL de escritura y array de valores enlazados | Objeto con `changes`; SQLite y MySQL tambien pueden devolver `lastInsertRowid`. |

Usa siempre `await` para mantener el mismo codigo entre adaptadores. Los parametros son opcionales y se enlazan en el orden del array. Puedes usar `?` en los tres adaptadores; Oracle los convierte a sus placeholders posicionales. Los nombres de tablas y columnas deben ser los nombres fisicos de tu base, con el quoting que corresponda al motor; no son parametros enlazables.

Ejemplo sobre una tabla fisica `users` (`USERS` en Oracle) con columnas `id` y `name`:

```js
const { dml } = seq.adapter;
const user = await dml.executeGet('SELECT * FROM users WHERE id = ?', [1]);
console.log(user); // Objeto del driver o null, no una instancia de Model.

const users = await dml.executeQueryAll(
  'SELECT * FROM users WHERE id > ? ORDER BY id', [0]
);
const result = await dml.execute(
  'UPDATE users SET name = ? WHERE id = ?', ['Ana', 1]
);
console.log(users, result.changes);
```

Estas operaciones devuelven datos del driver: no aplican el mapeo de atributos, conversiones de tipos del modelo, validaciones, hooks ni filtros tenant. Tampoco invalidan automaticamente la cache de modelos. Usa valores compatibles con el driver y el formato almacenado de cada columna, y gestiona los filtros e invalidaciones que necesite tu aplicacion. Si necesitas el comportamiento del ORM, usa `findOne`, `findAll`, `create`, `update` o `destroy`.

El SQL directo conserva los logs y tiempos de ejecucion de Seq. Dentro de `seq.transaction()` utiliza la conexion de la transaccion activa, sin un argumento `transaction` adicional:

```js
await seq.transaction(async () => {
  await dml.execute('UPDATE users SET name = ? WHERE id = ?', ['Ana', 1]);
  // Un error en el callback revierte la escritura.
});
```

Para DDL existe `adapter.ddl.execute(sql, params = [])`, cuyo resultado depende del driver. Los grupos DDL de MySQL y Oracle tambien ofrecen `executeGet` y `executeQueryAll`; para consultas portables usa el grupo `dml`. `MapAdapter` no ejecuta SQL. Los nombres anteriores con `_` se reemplazaron por los nombres publicos anteriores, sin aliases.

## Sincronizacion

Puedes obtener la definicion fisica de un modelo con `seq.buildTableDefinition(Modelo)`. El metodo construye los metadatos; no crea ni altera la tabla:

```js
await seq.init();
const definition = seq.buildTableDefinition(User);
console.log(definition.tableName, definition.columns);
```


```js
await seq.authenticate();
await seq.sync();
await seq.sync({ alter: true });
await seq.sync({ force: true });
```

`alter: true` es aditivo: agrega columnas, indices y restricciones soportadas, pero no elimina columnas ni datos. SQLite no puede agregar una FK a una tabla existente sin reconstruirla, por lo que esa operacion devuelve un error explicito en lugar de informar una alteracion que no ocurrio.

`authenticate()` valida que el adapter pueda conectarse a la fuente de datos. En SQLite abre la conexion si hace falta y ejecuta una consulta liviana (`SELECT 1`).

Si la instancia todavia no fue inicializada, `authenticate()` tambien ejecuta `init()` internamente. Eso registra los modelos configurados, resuelve nombres de tablas y aplica asociaciones. `init()` es idempotente, por lo que llamarlo despues de `authenticate()` no vuelve a registrar modelos.

Tambien se puede usar `init()` directamente cuando no se necesita la consulta de autenticacion:

```js
await seq.init();
await seq.sync();
```

`sync()` crea tablas faltantes. Con `alter` intenta ajustar tablas existentes. Con `force` elimina y recrea.

El resultado tiene esta forma:

```js
{
  created: [],
  existing: [],
  altered: [],
  dropped: []
}
```

## Adaptadores

### SQLiteAdapter

```js
const adapter = new SQLiteAdapter({ database: ':memory:' });
const fileAdapter = new SQLiteAdapter({ database: 'database.sqlite' });
```

El adapter SQLite usa `better-sqlite3`, ejecuta DDL/DML real y soporta inserts masivos mediante transacciones nativas en `bulkInsert()`.

Desde seq 1.6.5 se admiten `better-sqlite3 ^12.11.1` y `^13.2.0`. La suite SQLite completa se verificó con 13.2.0 (553 pruebas). Esta versión del driver utiliza Node-API e incluye sus binarios; no necesita compilarse para una ABI específica de Electron. Instala la versión compatible con tu entorno sin modificar el adapter.

### MapAdapter

```js
const adapter = new MapAdapter();
```

El adapter Map guarda datos en memoria usando `Map`. Es util para pruebas, prototipos y para validar el contrato comun de adapters.

### DBFAdapter

```js
import { Seq, Model, DataTypes, DBFAdapter } from 'seq';

const adapter = new DBFAdapter({
  directory: 'C:/datos/sistema',
  encoding: 'ISO-8859-1'
});
```

`DBFAdapter` lee archivos DBF existentes de modo **solo lectura**, sin modificarlos ni crear ni alterar estructuras. `tableName` representa el nombre del archivo sin extensión: `tableName: 'CLIENTES'` resuelve `CLIENTES.dbf` dentro de `directory`.

```js
Cliente.init({
  codigo: { type: DataTypes.INTEGER, primaryKey: true, field: 'CODIGO' },
  nombre: { type: DataTypes.STRING, field: 'NOMBRE' }
}, {
  tableName: 'CLIENTES',
  timestamps: false
});
```

Soporta `findAll`, `findOne`, `findByPk` y `count` con `where`, `attributes`, `order`, `limit` y `offset`. No soporta `insert`, `update`, `delete`, `bulkCreate`, `upsert`, `truncate`, `sync`, transacciones ni ejecucion de SQL manual: esas operaciones rechazan con error de capacidad (`SEQ_DBF_READ_ONLY`).

La codificacion default es `ISO-8859-1`; pasar `encoding: 'cp850'` u otro nombre de `iconv-lite` para archivos en otra codificacion. Los indices externos `.cdx`, `.ntx` o `.mdx` no se abren ni se requieren; `findByPk` no usa busqueda indexada. Los archivos memo `.dbt` o `.fpt` se leen segun la variante del archivo.

Las bajas logicas se excluyen por defecto. `new DBFAdapter({ directory, encoding: 'cp850', includeDeletedRecords: true })` las incluye tambien en las consultas de los modelos y en `count`.

Para importadores que necesitan procedencia fisica, `await adapter.readTable('EMPRESAS', { includeDeletedRecords: true })` devuelve `{ fields, recordCount, languageDriver, records }`. Cada elemento de `records` tiene `{ recno, deleted, data }`: `recno` es la posicion fisica desde 1, `deleted` indica la marca de baja y `data` contiene los campos originales decodificados. Estos metadatos quedan separados de los campos del archivo, incluso si existen campos llamados `RECNO` o `DELETED`. `recordCount` incluye todas las filas fisicas; si se omiten las bajas, los RECNO conservan sus saltos. La opcion de la llamada reemplaza el valor del constructor solo para esa lectura.

`readTable` no requiere definir modelos ni llamar a `sync`. Valida longitudes, cantidad fisica y marcas de borrado; rechaza archivos truncados o inconsistentes con `SEQ_DBF_INVALID_FILE` y cambios de la fuente durante la lectura con `SEQ_DBF_SOURCE_CHANGED`. El acceso sigue siendo de solo lectura. Los metadatos fisicos se obtienen mediante `readTable`; las consultas ORM conservan su resultado de atributos del modelo, con los filtros, orden y paginacion habituales.

### MySQLAdapter: almacenamiento JSON

Al crear o agregar columnas `JSON`, `OBJECT` o `ARRAY`, el adaptador consulta la version del servidor y utiliza `JSON` si esta disponible, o `LONGTEXT` en versiones anteriores. La serializacion y lectura conservan los objetos y arrays del modelo. El almacenamiento `LONGTEXT` no agrega validacion JSON del motor ni funciones JSON a servidores que no las soportan.

### Zona horaria en MySQL y Oracle

Configura `timezone: '-03:00'` en el adaptador para interpretar las fechas sin zona de la base como hora de UTC-03:00:

```js
const mysql = new MySQLAdapter({
  host: process.env.MYSQL_HOST,
  user: process.env.MYSQL_USER,
  password: process.env.MYSQL_PASSWORD,
  database: process.env.MYSQL_DATABASE,
  timezone: '-03:00'
});

const oracle = new Oracle11Adapter({
  user: process.env.ORACLE_USER,
  password: process.env.ORACLE_PASSWORD,
  connectString: process.env.ORACLE_CONNECT_STRING,
  timezone: '-03:00'
});

const date = new Date('2026-11-10T14:30:00-03:00');
// Guardado en DATE/DATETIME: 2026-11-10 14:30:00
// Al leer: Date con el mismo instante; date.toISOString() muestra 17:30:00Z.
const display = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Etc/GMT+3', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23'
});
console.log(display.format(date)); // 2026-11-10 14:30:00
```

En MySQL, un offset explicito o `Z` configura tanto el driver como `SET SESSION time_zone` para cada conexion fisica. `local` conserva el comportamiento nativo de mysql2 y no cambia la zona de sesion. En Oracle (oracledb 5.5), configura `ALTER SESSION SET TIME_ZONE` antes de `afterConnect`; no se puede combinar con un `sessionCallback` nativo. No se modifica la zona global de la base ni `process.env.TZ`.

Se aceptan `Z` y offsets fijos entre `-12:00` y `+14:00`. La configuracion no cambia datos anteriores ni agrega una zona al tipo `Date` de JavaScript: para mostrar la misma hora local, indica la zona en el formateador o ejecuta Node en esa zona. Los `Date` de defaults explicitos tambien se formatean con el offset configurado. Con `timezone` configurado, los defaults SQL de timestamps de Oracle usan `CURRENT_DATE` en lugar de `SYSDATE`, que depende de la hora del servidor; las tablas existentes no se modifican automaticamente.

Ejemplo completo contra las credenciales de `.env`:

```sh
npm run example:timezone -- mysql
npm run example:timezone -- oracle11
```

El ejemplo crea y elimina una tabla exclusiva de demostracion, verifica la hora almacenada y comprueba que tres guardados sucesivos la conservan. Si la tabla ya existe, no la sobrescribe. Se verifico con los drivers reales y Node en UTC y Asia/Tokyo.

### Oracle11Adapter y Oracle12Adapter

```js
const adapter = new Oracle12Adapter({
  user: process.env.ORACLE_USER,
  password: process.env.ORACLE_PASSWORD,
  connectString: process.env.ORACLE_CONNECT_STRING
});
```

Instala `oracledb` para usar Oracle. Oracle 11 y Oracle 12 paginan con `ROWNUM` y generan IDs mediante secuencias.

Los ejemplos aceptan `SEQ_EXAMPLE_ADAPTER=oracle11` o `oracle12`; por defecto usan SQLite. Las suites de integración se ejecutan con `npm run test:oracle11` y `npm run test:oracle12` usando las variables `ORACLE_USER`, `ORACLE_PASSWORD` y `ORACLE_CONNECT_STRING` de `.env.example`.

### Oracle26Adapter

`Oracle26Adapter` extiende `Oracle11Adapter` y conserva su SQL, paginacion con `ROWNUM`, secuencias y convenciones de nombres. Usa el driver oficial `oracledb` 26.x y valida esa dependencia antes de abrir el pool. La politica de versiones de `Oracle11Adapter` y `Oracle12Adapter` se mantiene sin cambios.

```js
import oracledb from 'oracledb';

oracledb.initOracleClient({ libDir: process.env.ORACLE_CLIENT_LIB_DIR });

const adapter = new Oracle26Adapter({
  user: process.env.ORACLE_USER,
  password: process.env.ORACLE_PASSWORD,
  connectString: process.env.ORACLE_CONNECT_STRING
});
```

`npm run test:oracle26` ejecuta la misma suite generica con este adaptador, incluidas asociaciones, claves compuestas, tenant, cache, transacciones y zona horaria. Usa las mismas variables de conexion de `.env.example`.

Para las pruebas en modo Thick, configura `ORACLE_CLIENT_LIB_DIR` en `.env` con la carpeta de un Instant Client compatible. Se verifico el cliente 23.26.4.0.0; el driver 26 requiere cliente 19.1 o superior. Las suites Oracle llaman a `oracledb.initOracleClient()` cuando esa variable tiene valor; sin ella usan Thin. En una aplicacion, inicializa el cliente con la API nativa antes de abrir conexiones, como en el ejemplo.

La suite generica con `Oracle26Adapter` paso sus 504 pruebas contra Oracle AI Database 26ai Free 23.26.4.0.0, usando `oracledb` 26.0.0 en modo Thick con Instant Client 23.26.4.0.0.

En Thin con `oracledb` 26.0.0 se reprodujo sin SEQ que `connection.close({ drop: true })` reutiliza la sesion y que una inicializacion fallida puede omitirse en la siguiente adquisicion. `node scripts/check-oracle-sessions.js` comprueba ambos casos con el driver nativo, sin crear tablas; las dos comprobaciones pasan en Thick con Instant Client 23.26.4.0.0. La [documentacion del driver](https://node-oracledb.readthedocs.io/en/latest/api_manual/connection.html#connection.close) establece que `drop: true` debe descartar la conexion.

Si falla la inicializacion de una sesion, `Oracle26Adapter` rechaza las operaciones siguientes con ese error hasta llamar a `adapter.close()`. Despues permite abrir un pool nuevo y volver a ejecutar la inicializacion.

#### Secuencias para autoIncrement

En los adaptadores Oracle 11 y Oracle 12, `autoIncrement: true` utiliza secuencias. El nombre aplica `naming.caseStyle` y `naming.maxLength`, truncando por el medio cuando es necesario; por defecto, `REP_FACTURAS_DET` usa `SEQ_REP_FACTURAS_DET`.

Al crear una tabla, `sync()` comprueba si existe la secuencia con el nombre configurado: la reutiliza si existe y la crea si falta. No reinicia ni ajusta su contador a los IDs de la tabla. Las secuencias con otros nombres no se consultan ni se renombran.

#### Inicialización de sesiones Oracle

`afterConnect` recibe la conexión nativa de `oracledb` y puede ser síncrono o devolver una promesa:

```js
const adapter = new Oracle11Adapter({
  user: process.env.ORACLE_USER,
  password: process.env.ORACLE_PASSWORD,
  connectString: process.env.ORACLE_CONNECT_STRING,
  afterConnect: async connection => {
    await connection.execute(
      "ALTER SESSION SET NLS_DATE_FORMAT = 'DD/MM/YYYY HH24:MI:SS'"
    );
  }
});
```

También funciona con `Oracle12Adapter`. El hook usa `sessionCallback` del driver para inicializar cada sesión física antes de su primer uso, incluidas las conexiones nuevas que el pool abra después. Reutilizar una sesión no vuelve a ejecutar el hook. Si falla, la conexión se descarta y la operación que la solicitó recibe el error. No se puede combinar `afterConnect` con un `sessionCallback` explícito.

`NLS_DATE_FORMAT` afecta las conversiones entre fechas y texto dentro de Oracle; no cambia la representación de los valores `Date` de JavaScript.

#### Valores booleanos en Oracle

Por defecto, Oracle guarda los booleanos como `1` y `0`. Puedes configurar otro par en `Oracle11Adapter` o `Oracle12Adapter`:

```js
const adapter = new Oracle11Adapter({
  user: process.env.ORACLE_USER,
  password: process.env.ORACLE_PASSWORD,
  connectString: process.env.ORACLE_CONNECT_STRING,
  booleanValues: { true: 'S', false: 'N' }
});
```

Cada atributo `BOOLEAN` puede sobrescribir ese par:

```js
activo: {
  type: DataTypes.BOOLEAN,
  booleanValues: { true: 'Y', false: 'N' }
}
```

La prioridad es atributo, adaptador y finalmente `1/0`. Ambos valores deben ser textos no vacíos o ambos números finitos, y deben ser distintos incluso al ignorar mayúsculas y espacios exteriores. La configuración se aplica a lecturas, escrituras, filtros y valores por defecto. Desde JavaScript se siguen usando `true`, `false` y `null`; un `null` explícito se conserva incluso si el atributo tiene un valor por defecto.

Al leer texto se ignoran mayúsculas y espacios exteriores. Primero se reconoce el par configurado; los indicadores históricos `1`, `S`, `Y` y `true` también se reconocen como verdaderos cuando no coinciden con el valor falso configurado.

Para tablas nuevas, los pares de texto generan columnas `VARCHAR2` con espacio para ambos valores, y los pares numéricos generan columnas `NUMBER`. Las columnas existentes deben tener un tipo compatible con el par elegido; esta opción no convierte los datos existentes. La configuración solo afecta a Oracle.

## Errores

Todos los errores propios extienden `SeqError` e incluyen `code` y opcionalmente `details`.

```js
try {
  await User.create({ name: null });
} catch (error) {
  console.log(error.code);
  console.log(error.message);
  console.log(error.details);
}
```

Jerarquia:

```text
SeqError
  ConfigurationError
  ModelError
  ValidationError
  AdapterError
```

Codigos comunes:

| Codigo | Descripcion |
| --- | --- |
| `SEQ_MISSING_ADAPTER` | Falta configurar un adapter. |
| `SEQ_MODEL_DUPLICATE` | Modelo duplicado en el registry. |
| `SEQ_VALIDATION_NOT_NULL` | Campo requerido con valor `null`. |
| `SEQ_VALIDATION_TYPE` | Valor incompatible con el tipo. |
| `SEQ_VALIDATION_LENGTH` | String excede la longitud maxima. |
| `SEQ_VALIDATION_UNIQUE` | Violacion de unicidad. |
| `SEQ_VALIDATION_DUPLICATE_PK` | Llave primaria duplicada. |
| `SEQ_VALIDATION_FK` | FK inexistente o invalida. |
| `SEQ_VALIDATION_FK_RESTRICT` | Delete/update bloqueado por FK restrictiva. |
| `SEQ_ADAPTER_TABLE_NOT_FOUND` | Tabla inexistente. |
| `SEQ_ADAPTER_TABLE_EXISTS` | Tabla ya existente. |

## Scripts del repo

```bash
npm test
npm run test:mysql
npm run test:oracle11
npm run test:oracle12
npm run test:oracle26
npm run test:watch
npm run test:coverage
npm run lint
npm run format
npm run example:basic
npm run example:associations
npm run example:find
npm run example:include
npm run example:belongs-to-many
npm run example:hooks
npm run example:virtual
npm run examples
```

`npm run examples` ejecuta la cadena completa de ejemplos.

### Pruebas entre adaptadores

`npm test` fija el adaptador activo en SQLite, incluso si `SEQ_TEST_ADAPTER` tiene otro valor. No ejecuta archivos especificos de MySQL u Oracle ni requiere sus servidores o drivers. Las integraciones se ejecutan explicitamente con `test:mysql`, `test:oracle11`, `test:oracle12` o `test:oracle26`; la validacion del driver Oracle 26 pertenece a su suite especifica.


Las pruebas de comportamiento común deben ejecutarse con todos los adaptadores SQL: SQLite mediante `npm test`, MySQL mediante `npm run test:mysql`, y Oracle mediante `npm run test:oracle11` y `npm run test:oracle12`. Estas pruebas deben usar el adaptador activo de la suite; las pruebas exclusivas de un motor se reservan para sintaxis SQL o capacidades propias de ese motor.

### Fuzzing del generador SQL

La dependencia de desarrollo [Jazzer.js](https://github.com/CodeIntelligenceTesting/jazzer.js/) genera entradas guiadas por cobertura para los generadores reales de SQLite, MySQL y Oracle 11. No abre conexiones ni requiere `.env` o servidores. Estas pruebas son independientes de `npm test`, que sigue ejecutando SQLite.

```sh
npm run fuzz:smoke
npm run fuzz:sql -- -max_total_time=60 -seed=42
npm run fuzz:regression
npm run fuzz:verify
npm run fuzz:coverage
npm run fuzz:replay -- .fuzz/artifacts/crash-<hash>
```

- `fuzz:smoke`: ejecuta 10.000 casos.
- `fuzz:sql`: busca casos nuevos; sin limite de tiempo o ejecuciones continua hasta interrumpirlo. Acepta opciones de libFuzzer despues de `--`.
- `fuzz:regression`: reproduce las semillas y el corpus aprendido.
- `fuzz:verify`: verifica 21 controles negativos usando solo las semillas versionadas. Primero exige que el generador sano pase; despues introduce fallos aislados en procesos separados: interpolacion de valores, parametro perdido, parentesis sobrante, conversion incorrecta de booleanos de Oracle, cambio de `OR` por `AND`, comparador invertido, condicion anidada eliminada, numeracion repetida de binds, columna omitida en INSERT, parametros intercambiados en UPDATE, ausencia de proteccion de WHERE, clave compuesta incompleta en UPSERT o JOIN, tipo de JOIN incorrecto, perdida de claves en la proyeccion o en un EXISTS, AND vacio en un JOIN, perdida de include en SELECT, operador incorrecto en filtros de asociaciones, parametros de JOIN invertidos y FK incorrecta en una tabla intermedia. Cada fallo debe producir una asercion relacionada con el defecto; un fallo de arranque no cuenta como deteccion. El comando falla si sobrevive alguna mutacion. No modifica archivos de `src` ni activa estos defectos en las ejecuciones normales.
- `fuzz:coverage`: reproduce el corpus y genera un informe HTML en `.fuzz/coverage/index.html`, un resumen JSON y porcentajes de lineas, funciones y ramas. Mide los archivos instrumentados que carga este objetivo; no representa la cobertura de toda la suite del ORM.
- `fuzz:replay`: reproduce un archivo concreto, por ejemplo un fallo guardado.

El objetivo `fuzz/sql-generator.fuzz.js` comprueba:

- Parametrizacion: los valores no aparecen en el SQL, modificar cadenas no cambia su estructura, y el orden y la cantidad de parametros coinciden. Incluye cadenas con intentos de inyeccion, Unicode y caracteres nulos.
- Condiciones anidadas `AND`/`OR`, comparaciones, `LIKE`, `IN`, `BETWEEN`, listas vacias, orden y paginacion. La estructura del predicado se compara con una representacion independiente del arbol generado, de modo que un comparador invertido o una condicion anidada ausente falla aunque el SQL siga siendo valido.
- Conversion de fechas, numeros, booleanos, JSON, `null` y `undefined`; rechazo de entradas invalidas e identificadores escapados.
- Proyeccion de atributos, nombres fisicos y exclusion de virtuales.
- Diferencias de serializacion entre adaptadores y numeracion de binds de Oracle.
- SQL emitido por los metodos reales de INSERT, UPDATE, DELETE y las dos ramas de UPSERT, con claves compuestas, columnas fisicas, orden de parametros y rechazo de modificaciones sin condiciones efectivas. La captura detiene la operacion antes de ejecutar SQL; para las lecturas previas de UPDATE/UPSERT se suministra una fila fija de entrada, sin verificar resultados de una base simulada.
- Asociaciones `hasMany`, `hasOne` y `belongsTo` con claves compuestas: arboles de hasta tres niveles y seis includes, varias ramas sobre el mismo modelo, mezcla de `eager` y carga diferida, JOIN opcional u obligatorio, alias unicos y condiciones `EXISTS` de includes requeridos. Se prueban filtros vacios, nulos, `IN`, `AND` y `OR`, y atributos por modelo, incluidos virtuales y proyecciones parciales. Ademas de los fragmentos, se captura el SELECT real de `selectAll` para comprobar que conserva includes, atributos, filtros y parametros antes de ejecutar SQL.
- Asociaciones `belongsToMany` de un nivel con PK simple: ambos JOIN de la tabla intermedia, FK en ambas direcciones, filtros, proyeccion y `EXISTS` para `required`.
- Invariantes estructurales: comillas y parentesis balanceados, ausencia de comentarios o sentencias adicionales fuera de identificadores, y ausencia de grupos o clausulas incompletas conocidas.

Las entradas estan limitadas a 2.048 bytes, con condiciones de hasta cuatro niveles, 24 nodos y listas de cinco elementos. Las semillas versionadas estan en `fuzz/corpus/sql-generator`; el corpus aprendido y los fallos se guardan en `.fuzz/corpus/sql-generator` y `.fuzz/artifacts`, excluidos de Git. Tras corregir un fallo, su entrada puede copiarse al directorio de semillas para conservar la regresion.

Se instrumenta `src` para medir cobertura. Los detectores integrados de Jazzer para operaciones de sistema y red estan desactivados en este objetivo puro; las comprobaciones de SQL son las aserciones del objetivo. Una excepcion inesperada o una asercion fallida detiene la ejecucion y conserva la entrada.

El fuzzing no sustituye un parser SQL completo o las integraciones con motores reales. No verifica resultados de consultas, que el servidor acepte cada consulta o valor, ni el comportamiento de los drivers. Aun no explora `belongsToMany` anidados, autoincrementos, inserciones masivas ni la carga de filas de asociaciones. Una ejecucion sin fallos no garantiza ausencia de vulnerabilidades.

## Estructura

```text
src/
  adapters/
    abstract/       Contratos DDL, DML, DCL y TCL
    map/            Adapter en memoria
    sqlite/         Adapter SQLite
  core/             Seq, Model, Association, ModelRegistry y errores
  data-types/       Tipos y validaciones
  utils/            Naming, where, include, clone y validacion
  index.js          Superficie publica
examples/           Ejemplos ejecutables
tests/              Suite node:test
```

## Estado actual y limites

Implementado:

- SQLite en memoria o archivo en disco, y almacenamiento en memoria con `MapAdapter`
- CRUD estatico e instancias
- `upsert()`
- `bulkCreate()` con ruta `bulkInsert()`
- `findAndCountAll()`
- `where`, `order`, `limit`, `offset` y `attributes`
- Operadores `Op`, incluidos `Op.and` y `Op.or`
- Asociaciones e `include`
- Hooks por modelo
- Timestamps
- Atributos virtuales
- Definicion de modelos con `seq.define()`
- Convenciones de nombres
- Transacciones
- Errores tipados

Limitaciones conocidas:

- `belongsToMany` no admite claves primarias compuestas en el modelo de origen o destino.
- SQLite no admite `AUTOINCREMENT` en columnas de una PK compuesta.
- En Oracle, las FK existentes deben ser `DEFERRABLE` para actualizar la PK referenciada con `onUpdate: 'CASCADE'` o `'SET NULL'`. Las nuevas FK con esas opciones ya se generan así; las existentes no se convierten automáticamente.
- Sin migraciones versionadas
- Sin scopes
- Sin pool de conexiones
- DCL (`grant`/`revoke`) no esta implementado
- `belongsToMany` crea tablas intermedias, pero la insercion en esas tablas se hace con SQL/adaptador directo en los ejemplos actuales
