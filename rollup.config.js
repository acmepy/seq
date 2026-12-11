const input = 'src/index.js';
const external = ['better-sqlite3', 'crypto', 'node:crypto', 'node:async_hooks', 'node:fs/promises', 'node:path', 'mysql2', 'mysql2/promise', 'node:util', 'oracledb', 'dbffile'];

export default {
  input,
  external,
  output: {
    file: 'dist/seq.js',
    format: 'es',
    sourcemap: true
  }
};
