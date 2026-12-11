# Plan de implementación de DBFAdapter: lectura

Estado: propuesta. Este documento describe trabajo pendiente, no una API implementada.

## Objetivo y alcance

Permitir que seq consulte archivos DBF existentes mediante modelos, sin modificar los archivos. `tableName` representará el nombre del archivo dentro de un directorio base.

La primera etapa incluirá consultas, filtros, proyecciones, orden, paginación y claves lógicas simples o compuestas. El uso de índices externos, las asociaciones entre archivos y la escritura quedan fuera de esta etapa.

## Índices y archivos auxiliares

No será necesario abrir índices `.cdx`, `.ntx` o `.mdx` para recorrer los registros. Las búsquedas se realizarán por recorrido del DBF y el orden solicitado se resolverá desde seq. Por eso, `findByPk` no tendrá inicialmente una búsqueda indexada.

El orden físico de los registros no se interpretará como el orden de un índice externo.

Los archivos memo `.dbt` o `.fpt` son distintos de los índices: pueden ser necesarios para recuperar el contenido de campos memo. Su soporte dependerá de la variante del archivo y de la biblioteca seleccionada.

## 1. Confirmar compatibilidad

- [ ] Identificar el origen: dBase, FoxPro o Clipper/Harbour, y su variante concreta.
- [ ] Confirmar la codificación y los tipos de campos utilizados.
- [ ] Identificar archivos memo asociados.
- [ ] Determinar si otros programas modifican los archivos mientras seq los consulta.
- [ ] Validar la biblioteca con archivos representativos antes de integrarla.

La biblioteca candidata es [`dbffile`](https://github.com/yortus/DBFFile). Permite leer registros por lotes e inspeccionar campos; su soporte de memo es parcial. Se utilizará su API real, sin introducir interfaces de compatibilidad para sustituirla.

## 2. Implementar el adaptador de solo lectura

- [ ] Crear `DBFAdapter` sobre los contratos existentes de seq.
- [ ] Configurar un directorio base y la codificación.
- [ ] Resolver `tableName: 'CLIENTES'` como `CLIENTES.dbf`.
- [ ] Admitir nombres con extensión, conservando el nombre físico.
- [ ] Validar que las rutas resueltas permanezcan dentro del directorio configurado.
- [ ] Inspeccionar archivos, campos y metadatos sin alterarlos.
- [ ] Registrar el esquema para consultar modelos sin requerir creación de tablas.
- [ ] Gestionar los recursos y cursores según la API de la biblioteca.

Ejemplo propuesto, todavía no implementado:

```js
const adapter = new DBFAdapter({
  directory: 'C:/datos/sistema',
  encoding: 'cp850'
});

Cliente.init({
  codigo: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    field: 'CODIGO'
  },
  nombre: {
    type: DataTypes.STRING,
    field: 'NOMBRE'
  }
}, {
  tableName: 'CLIENTES',
  timestamps: false
});
```

La codificación del ejemplo deberá ajustarse a los archivos reales.

## 3. Implementar consultas

- [ ] Implementar `findAll`, `findOne`, `findByPk` y `count`.
- [ ] Aplicar `where` y los operadores admitidos por seq.
- [ ] Respetar `attributes`, nombres físicos mediante `field` y atributos virtuales.
- [ ] Implementar `order`, `limit` y `offset`.
- [ ] Admitir claves simples y compuestas definidas en el modelo.
- [ ] Reutilizar filtros, validaciones y conversiones comunes, tomando MapAdapter como referencia.
- [ ] Leer por lotes y detener el recorrido cuando la consulta lo permita.
- [ ] Documentar el coste de recorrer y ordenar archivos grandes.

La PK del modelo será una clave lógica: no dependerá de un índice DBF ni del número físico del registro. Declararla no creará ni garantizará una restricción única en el archivo existente.

## 4. Resolver tipos y particularidades del formato

- [ ] Mapear cadenas, números, decimales, booleanos y fechas.
- [ ] Definir el tratamiento de campos vacíos y valores nulos según la variante DBF.
- [ ] Excluir registros marcados como borrados.
- [ ] Definir cómo convertir fechas DBF a `Date`, diferenciando fecha de calendario y fecha con hora.
- [ ] Evitar conversiones implícitas que dependan de la zona horaria del equipo.
- [ ] Verificar memo y emitir errores claros si falta un archivo auxiliar requerido.
- [ ] Rechazar tipos o formatos no soportados de forma explícita.

## 5. Proteger el modo lectura

- [ ] Rechazar INSERT, UPDATE, DELETE, UPSERT e inserciones masivas.
- [ ] Rechazar creación, alteración, truncado y borrado de archivos.
- [ ] Evitar que `sync()` intente crear o alterar archivos; definir y probar su comportamiento en modo lectura.
- [ ] Rechazar transacciones y ejecución de SQL manual con errores de capacidad no soportada.
- [ ] Mantener cursores independientes entre consultas.
- [ ] Documentar que no se garantiza una instantánea consistente si otro programa escribe simultáneamente.

## 6. Pruebas y documentación

- [ ] Usar archivos DBF reales de prueba de las variantes admitidas.
- [ ] Verificar consultas sin archivos de índice.
- [ ] Probar codificaciones, campos vacíos, nulos, fechas y registros borrados.
- [ ] Probar memo presente, ausente y no soportado.
- [ ] Verificar filtros, proyecciones, orden, paginación y claves compuestas.
- [ ] Probar consultas repetidas y concurrentes sin interferencia entre cursores.
- [ ] Comprobar que las consultas y operaciones rechazadas no cambian los archivos.
- [ ] Incorporar exportaciones y tipos públicos del adaptador.
- [ ] Actualizar el README únicamente con funcionalidades implementadas y verificadas.

## Criterios de aceptación

- Los modelos consultan archivos existentes mediante `tableName` y `field`.
- Las operaciones de lectura respetan los filtros y opciones soportados.
- No se requieren índices externos para consultar los registros.
- Ninguna operación modifica los archivos DBF o sus auxiliares.
- Las capacidades no soportadas producen errores claros.
- Las variantes, codificaciones, tipos y limitaciones admitidos quedan documentados y cubiertos por pruebas.

## Etapas posteriores

- Asociaciones entre archivos DBF.
- Búsquedas y orden mediante índices externos.
- Escritura y coordinación de bloqueos con otros programas.
- Garantías de consistencia y transacciones, si el mecanismo elegido permite ofrecerlas.
