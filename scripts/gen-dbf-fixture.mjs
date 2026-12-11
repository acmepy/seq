import { DBFFile } from 'dbffile';
import { join } from 'node:path';
const dir = join(process.cwd(), 'tests/fixtures');
const path = join(dir, 'CLIENTES.dbf');
const fields = [
  { name: 'CODIGO', type: 'N', size: 10, decimalPlaces: 0 },
  { name: 'NOMBRE', type: 'C', size: 50 },
  { name: 'ACTIVO', type: 'L', size: 1 },
  { name: 'FECHA', type: 'D', size: 8 },
  { name: 'SALDO', type: 'N', size: 12, decimalPlaces: 2 }
];
const dbf = await DBFFile.create(path, fields);
await dbf.appendRecords([
  { CODIGO: 1, NOMBRE: 'Ana', ACTIVO: true, FECHA: new Date('2024-01-15'), SALDO: 100.50 },
  { CODIGO: 2, NOMBRE: 'Bob', ACTIVO: false, FECHA: new Date('2024-02-20'), SALDO: 200.00 },
  { CODIGO: 3, NOMBRE: 'Carol', ACTIVO: true, FECHA: new Date('2024-03-10'), SALDO: 300.75 },
  { CODIGO: 4, NOMBRE: 'Dan', ACTIVO: true, FECHA: new Date('2024-04-05'), SALDO: 400.00 },
  { CODIGO: 5, NOMBRE: 'Eva', ACTIVO: false, FECHA: new Date('2024-05-01'), SALDO: 500.25 },
]);
console.log('fixture created:', path);
