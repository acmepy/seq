# Seq — Sistema de migraciones automáticas

## Objetivo

Implementar un sistema de migraciones automáticas y declarativas para Seq, utilizando como fuente principal las definiciones de los modelos y sus atributos.

Tomar Umzug como referencia conceptual para la gestión de migraciones, pero sin incorporarlo como dependencia.

A diferencia de Umzug, el objetivo es evitar que el desarrollador tenga que escribir archivos de migración manualmente para las operaciones habituales.

## 1. Consideraciones generales

Antes de implementar:

- Revisar la arquitectura actual de Seq.
- Respetar las convenciones, interfaces y responsabilidades existentes.
- Revisar las instrucciones de AGENTS.md, si existe.
- Reutilizar los mecanismos existentes para la definición de modelos, atributos, tipos de datos y adaptadores.
- Evitar nuevas dependencias externas.
- Mantener compatibilidad con los modelos actuales.
- No modificar funcionalidades ajenas al sistema de migraciones.
- Presentar primero un plan de implementación, identificando los archivos y componentes afectados.

## 2. Alcance de la primera etapa

Implementar:

- Versionado de modelos y atributos.
- Registro de versiones instaladas.
- Inspección de la estructura existente de la base de datos.
- Generación automática de operaciones de migración.
- Previsualización de cambios.
- Ejecución de migraciones ascendentes (`up`).
- Inicialización de nuevos atributos.
- Control de errores y recuperación de ejecuciones parciales.

Dejar como funcionalidades opcionales para una etapa posterior:

- Backup de tablas.
- Migraciones descendentes (`down`).
- Rollback mediante operaciones compensatorias.

No implementar estas funcionalidades opcionales si requieren cambios importantes en la arquitectura inicial.

## 3. Versionado de modelos

Incorporar una propiedad `version` a nivel de modelo.

Ejemplo conceptual, que deberá adaptarse a la sintaxis actual de Seq:

```js
{
  name: 'users',
  version: 3,
  attributes: {
    id: {
      type: 'integer',
      primaryKey: true,
      since: 1
    },
    name: {
      type: 'string',
      length: 100,
      since: 1
    },
    email: {
      type: 'string',
      length: 150,
      since: 2
    },
    status: {
      type: 'string',
      length: 20,
      since: 3,
      initialValue: 'active',
      defaultValue: 'pending'
    }
  }
}
```

Utilizar versiones enteras positivas e incrementales.

Cada modelo debe poder evolucionar independientemente.

Los modelos existentes que no declaren una versión no deben verse afectados automáticamente por el sistema de migraciones.

## 4. Versionado de atributos

Incorporar las siguientes propiedades:

| Propiedad | Descripción |
|---|---|
| `since` | Versión en la que se incorporó el atributo. |
| `version` | Versión de su última modificación. |
| `initialValue` | Valor inicial para registros existentes. |
| `renameFrom` | Nombre anterior del atributo. |

Si no se especifica `since`, asumir la versión 1.

Si no se especifica `version`, utilizar el valor de `since`.

Ejemplo de modificación de un atributo existente:

```js
name: {
  type: 'string',
  length: 200,
  since: 1,
  version: 4
}
```

Ejemplo de renombrado:

```js
email: {
  type: 'string',
  length: 150,
  since: 2,
  version: 5,
  renameFrom: 'correo'
}
```

Validar que las versiones de los atributos sean coherentes con la versión del modelo.

## 5. Registro de versiones

Crear un modelo interno, inicialmente denominado `seq_schema`, utilizando los mecanismos propios de Seq siempre que sea posible.

Campos mínimos:

- `model`: identificador único del modelo.
- `version`: versión instalada.
- `updated_at`: fecha de última actualización.

Considerar información adicional para identificar migraciones en ejecución, fallidas o parcialmente aplicadas.

El registro debe persistirse en la misma base de datos donde se ejecutan las migraciones.

La creación de las tablas internas no debe generar dependencias circulares con el propio sistema de migraciones.

Actualizar la versión instalada únicamente después de completar y verificar correctamente las operaciones correspondientes.

## 6. Generación automática de migraciones

El sistema debe:

1. Obtener la versión definida en el modelo.
2. Consultar la versión instalada.
3. Inspeccionar la estructura real de la tabla.
4. Identificar las diferencias.
5. Generar un plan de operaciones.
6. Validar las operaciones.
7. Ejecutarlas mediante el adaptador correspondiente.
8. Verificar el resultado.
9. Actualizar la versión instalada.

Las versiones deben utilizarse para identificar cambios pendientes, pero no deben sustituir la inspección de la estructura real.

Si una base de datos pasa directamente de la versión 1 a la versión 5, debe poder alcanzar la estructura actual sin instalar versiones intermedias inexistentes.

No asumir que se dispone de las definiciones históricas de los modelos.

Si una tabla existe pero no tiene una versión registrada, no asumir automáticamente su versión. Inspeccionar su estructura y requerir una adopción explícita o una estrategia segura de inicialización.

Si la versión instalada es superior a la definida en el modelo, informar del problema y no ejecutar modificaciones.

## 7. Operaciones soportadas

Priorizar las siguientes operaciones:

- Crear tablas.
- Agregar columnas.
- Modificar columnas.
- Ampliar la longitud de atributos.
- Renombrar columnas.
- Modificar valores por defecto.
- Crear índices.
- Agregar restricciones.

Implementar las operaciones progresivamente según las capacidades actuales de los adaptadores.

No eliminar automáticamente columnas, tablas, índices o restricciones por el simple hecho de que hayan desaparecido de la definición del modelo.

Las operaciones potencialmente destructivas, como reducir longitudes o realizar conversiones incompatibles de tipos, deben bloquearse por defecto.

## 8. Inicialización de nuevos atributos

Diferenciar:

- `initialValue`: valor para registros existentes durante una migración.
- `defaultValue`: valor por defecto para registros nuevos, respetando la semántica actual de Seq.

### Valores estáticos

```js
status: {
  type: 'string',
  since: 2,
  initialValue: 'active',
  defaultValue: 'pending'
}
```

### Expresiones

```js
balance: {
  type: 'decimal',
  since: 3,
  initialValue: {
    expression: 'total - paid'
  },
  defaultValue: 0
}
```

Las expresiones deben utilizar los mecanismos existentes de Seq cuando estén disponibles.

No asumir que una expresión SQL es compatible con todos los motores.

### Funciones personalizadas

```js
categoryId: {
  type: 'integer',
  since: 4,
  initialValue: async ({ db, model, attribute }) => {
    // Lógica personalizada de inicialización
  }
}
```

Las funciones deben recibir un contexto controlado y permitir operaciones personalizadas sobre la base de datos.

Documentar claramente su contrato de ejecución.

### Reglas de inicialización

- Si existe `initialValue`, utilizarlo.
- Si únicamente existe `defaultValue`, utilizarlo cuando sea compatible con la inicialización.
- Si no existe ninguno y el atributo admite NULL, dejarlo sin valor.
- Si no existe ninguno, el atributo no admite NULL y existen registros, rechazar la migración.
- Distinguir entre valores no definidos y valores explícitos como `null`, `false`, `0` o cadenas vacías.
- Ejecutar `initialValue` únicamente durante la incorporación del atributo.
- No sobrescribir registros previamente inicializados al reanudar una migración.

### Orden de ejecución

Para atributos nuevos que no admiten NULL:

1. Crear la columna permitiendo temporalmente NULL.
2. Inicializar los registros existentes.
3. Establecer el valor por defecto, si corresponde.
4. Validar los datos.
5. Aplicar las restricciones definitivas.

## 9. Arquitectura

Separar las responsabilidades en componentes independientes.

### Migrator

Responsable de:

- Coordinar las migraciones.
- Consultar versiones.
- Generar planes.
- Ordenar operaciones.
- Ejecutar operaciones.
- Registrar resultados.
- Gestionar errores.

### Schema Inspector

Responsable de obtener información sobre:

- Tablas.
- Columnas.
- Tipos de datos.
- Longitudes.
- Valores por defecto.
- Índices.
- Restricciones.

Normalizar la información obtenida de los diferentes motores para facilitar su comparación.

### Schema Planner

Responsable de comparar la definición del modelo con la estructura existente y generar operaciones declarativas.

Ejemplo:

```js
{
  action: 'addColumn',
  model: 'users',
  column: 'email',
  definition: {
    type: 'string',
    length: 150
  }
}
```

El plan debe ser independiente del dialecto SQL.

### Adapters

Los adaptadores deben encargarse de:

- Inspeccionar la estructura de la base de datos.
- Generar SQL específico del motor.
- Ejecutar operaciones DDL.
- Informar las capacidades y limitaciones del motor.

Evitar condiciones específicas de Oracle, SQLite u otros motores dentro del núcleo del migrador.

Los nombres de estos componentes son orientativos. Adaptarlos a la arquitectura existente y evitar crear abstracciones innecesarias.

## 10. API pública

Proponer una API sencilla:

```js
// Consultar cambios pendientes
await seq.migrate.plan();

// Ejecutar migraciones pendientes
await seq.migrate.up();

// Consultar versiones instaladas
await seq.migrate.status();
```

Permitir opcionalmente seleccionar un modelo:

```js
await seq.migrate.plan({
  model: 'users'
});

await seq.migrate.up({
  model: 'users'
});
```

El método `plan()` no debe modificar la base de datos.

Debe mostrar:

- Modelo afectado.
- Versión instalada.
- Versión de destino.
- Operaciones pendientes.
- SQL generado, cuando sea posible.
- Advertencias.
- Operaciones no soportadas.
- Operaciones potencialmente destructivas.

La ejecución de migraciones debe ser explícita. No ejecutarlas automáticamente al iniciar Seq por defecto.

## 11. Control de errores y recuperación

Considerar especialmente las limitaciones de Oracle 11g.

Las operaciones DDL pueden realizar commits implícitos y no siempre pueden revertirse mediante transacciones.

Por lo tanto:

- Validar el plan completo antes de ejecutarlo.
- Registrar las operaciones y etapas de ejecución de forma persistente.
- No actualizar la versión del modelo si la migración falla.
- Permitir detectar operaciones parcialmente ejecutadas.
- Verificar la estructura real antes de reintentar una operación.
- Evitar duplicar operaciones ya completadas.
- Evitar repetir inicializaciones de datos de manera insegura.
- Detener la ejecución ante errores.
- Impedir migraciones concurrentes sobre la misma base de datos.

Las funciones personalizadas que no puedan reanudarse de manera segura deben requerir intervención explícita ante una ejecución interrumpida.

Utilizar transacciones cuando el motor y las operaciones involucradas lo permitan.

No simular garantías transaccionales que el motor no proporciona.

## 12. Backup de tablas — Etapa opcional

Preparar la arquitectura para incorporar respaldos previos a las migraciones.

Configuración futura:

```js
await seq.migrate.up({
  backup: true
});
```

También considerar configuración a nivel de modelo:

```js
{
  name: 'users',
  version: 3,
  backup: true
}
```

En Oracle, una implementación básica sería:

```sql
CREATE TABLE users_v1 AS
SELECT * FROM users;
```

El sufijo debe corresponder a la versión instalada antes de la migración.

Reglas:

- Crear el respaldo antes de modificar la tabla.
- No crear respaldos para tablas nuevas.
- No sobrescribir respaldos existentes.
- Cancelar la migración si falla un respaldo solicitado.
- Respetar las limitaciones de nombres de cada motor.
- Delegar la implementación al adaptador.

Considerar que `CREATE TABLE AS SELECT` respalda los datos y la estructura básica, pero no todos los objetos asociados a la tabla.

Esta funcionalidad no es obligatoria en la primera etapa.

## 13. Migraciones down — Etapa futura

Preparar el diseño para permitir posteriormente:

```js
await seq.migrate.down();

await seq.migrate.down({
  model: 'users',
  to: 1
});
```

Considerar un registro histórico denominado `seq_migrations` que permita almacenar:

- Modelo.
- Versión de origen.
- Versión de destino.
- Operaciones planificadas.
- Operaciones ejecutadas.
- Definiciones anteriores.
- Operaciones inversas.
- Referencia al backup.
- Estado.
- Fecha de ejecución.

Las definiciones anteriores deben capturarse antes de modificar la estructura si se desea permitir una futura reversión.

Evaluar si el registro mínimo de ejecución de la primera etapa puede reutilizarse como historial, evitando duplicar mecanismos de persistencia.

No implementar todavía la generación ni ejecución de operaciones inversas.

No garantizar que todas las migraciones sean reversibles.

## 14. Pruebas

Utilizar el sistema de pruebas existente en Seq.

Cubrir como mínimo:

- Creación de una tabla nueva.
- Incorporación de atributos.
- Modificación de atributos.
- Renombrado de atributos.
- Inicialización mediante valores estáticos.
- Inicialización mediante expresiones.
- Inicialización mediante funciones.
- Incorporación de atributos NOT NULL.
- Actualización entre versiones no consecutivas.
- Ejecución sin cambios pendientes.
- Fallos durante una migración.
- Recuperación de ejecuciones parciales.
- Prevención de operaciones destructivas.
- Detección de versiones inconsistentes.
- Detección de tablas existentes sin versión registrada.
- Compatibilidad con modelos sin versionado.
- Generación de SQL mediante los adaptadores.

Priorizar pruebas unitarias para la generación de planes y pruebas de integración para los adaptadores disponibles.

## 15. Documentación

Documentar:

- Configuración de modelos versionados.
- Propiedades de los atributos.
- Uso de la API.
- Ejemplos de migraciones.
- Inicialización de datos.
- Limitaciones por motor.
- Recuperación ante errores.
- Funcionalidades pendientes para etapas posteriores.

## 16. Entregables y metodología

Primero realizar un análisis del código existente y presentar:

1. Componentes que pueden reutilizarse.
2. Cambios necesarios en los adaptadores.
3. Estructura propuesta.
4. Decisiones técnicas pendientes.
5. Plan de implementación incremental.
6. Riesgos y limitaciones.

Esperar aprobación del plan antes de comenzar a modificar el código.

Priorizar una implementación pequeña, mantenible y extensible.

No implementar funcionalidades adicionales fuera del alcance aprobado.

El objetivo final de esta primera etapa es que Seq pueda evolucionar automáticamente la estructura de una base de datos a partir de sus modelos versionados, sin requerir archivos de migración manuales para las operaciones habituales.