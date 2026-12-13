import { validateTimezone } from '../../utils/timezone.js';
import { BaseAdapter } from '../BaseAdapter.js';
import { MySQLDDL } from './MySQLDDL.js';
import { MySQLDML } from './MySQLDML.js';
import { MySQLTCL } from './MySQLTCL.js';
import { MySQLError } from './MySQLError.js';

let mysqlClient = null;

export class MySQLAdapter extends BaseAdapter {
  static defaultNaming = {
    tables: 'snake_case',
    columns: 'snake_case',
    prefix: undefined,
    caseStyle: 'lower',
    maxLength: 64
  };

  constructor(options = {}) {
    super({ fkStrategy: 'alter', ...options });
    this._pool = null;
    this._configuredConnections = new WeakSet();
    this._lastConnectionUse = new WeakMap();
    this._validationIdleTimeout = this._normalizeValidationIdleTimeout(options.validationIdleTimeout ?? 15000);
    this._sessionTimeouts = this._normalizeSessionTimeouts(options);
    validateTimezone(options.timezone, true);
    this._connectionOptions = this._normalizeConnectionOptions(options);
    this._sessionTimezone = options.timezone === undefined || options.timezone === 'local' ? null : options.timezone === 'Z' ? '+00:00' : options.timezone;
    this.ddl = new MySQLDDL(this);
    this.dml = new MySQLDML(this);
    this.dcl = null;
    this.tcl = new MySQLTCL(this);
  }

  get capabilities() {
    return { ...super.capabilities, expressions: true };
  }

  static async _loadClient() {
    if (!mysqlClient) mysqlClient = await import('mysql2/promise');
    return mysqlClient;
  }

  async validateDependencies() {
    await this._getClient();
    return true;
  }

  async connect() {
    if (this._pool) return;
    const mysql = await this._getClient();
    this._pool = mysql.createPool(this._connectionOptions);
    this._log('info', { type: 'connection', operation: 'connect', message: 'conectado' });
  }

  async authenticate() {
    await this.connect();
    await this.dml.executeGet('SELECT 1 AS ok', []);
    return true;
  }

  async close() {
    if (this._activeTransaction) await this.tcl.rollback(this._activeTransaction);
    if (this._pool) {
      await this._pool.end();
      this._pool = null;
      this._log('info', { type: 'connection', operation: 'disconnect', message: 'desconectado' });
    }
  }

  async initialize() {
    if (!this._pool) await this.connect();
  }

  _connection() {
    return this._activeTransaction?.connection || this._pool;
  }

  async _acquireConnection() {
    await this.connect();
    let lastError;

    for (let attempt = 0; attempt < 2; attempt++) {
      const connection = await this._pool.getConnection();
      try {
        await this._configureConnection(connection);
        if (this._requiresValidation(connection)) {
          await this._measureSql('SELECT 1', [], () => connection.execute('SELECT 1'));
          this._markConnectionUsed(connection);
        }
        return connection;
      } catch (error) {
        lastError = error;
        connection.destroy();
      }
    }

    throw lastError;
  }

  async _withConnection(run) {
    if (this._activeTransaction) return run(this._activeTransaction.connection);

    const connection = await this._acquireConnection();
    try {
      const result = await run(connection);
      this._markConnectionUsed(connection);
      return result;
    } finally {
      connection.release();
    }
  }

  async _configureConnection(connection) {
    // mysql2/promise creates a lightweight PromisePoolConnection wrapper on
    // every checkout. The underlying PoolConnection is the physical session
    // whose server-side settings persist while it remains in the pool.
    const physicalConnection = connection.connection ?? connection;
    if (this._configuredConnections.has(physicalConnection)) return;
    if (this._sessionTimezone) {
      await this._measureSql('SET SESSION time_zone = ?', [this._sessionTimezone], () => connection.execute('SET SESSION time_zone = ?', [this._sessionTimezone]));
    }
    const { waitTimeout, interactiveTimeout } = this._sessionTimeouts;
    await this._measureSql(`SET SESSION wait_timeout = ${waitTimeout}`, [], () => connection.execute(`SET SESSION wait_timeout = ${waitTimeout}`));
    await this._measureSql(`SET SESSION interactive_timeout = ${interactiveTimeout}`, [], () => connection.execute(`SET SESSION interactive_timeout = ${interactiveTimeout}`));
    this._configuredConnections.add(physicalConnection);
  }

  _physicalConnection(connection) {
    return connection.connection ?? connection;
  }

  _requiresValidation(connection) {
    const lastUse = this._lastConnectionUse.get(this._physicalConnection(connection));
    return lastUse === undefined || Date.now() - lastUse >= this._validationIdleTimeout;
  }

  _markConnectionUsed(connection) {
    this._lastConnectionUse.set(this._physicalConnection(connection), Date.now());
  }

  _quoteIdentifier(name) {
    if (typeof name !== 'string' || name.length === 0 || name.includes('\0')) {
      throw new TypeError('SQL identifiers must be non-empty strings without null bytes');
    }
    return `\`${name.replaceAll('`', '``')}\``;
  }

  mapDataType(dataType) {
    const name = dataType?.constructor?.name || String(dataType);
    switch (name) {
      case 'IntegerType': return 'INTEGER';
      case 'DecimalType': {
        const precision = dataType.options?.precision ?? 10;
        const scale = dataType.options?.scale ?? 2;
        return `DECIMAL(${precision}, ${scale})`;
      }
      case 'NumberType': return 'DOUBLE';
      case 'StringType': return `VARCHAR(${dataType.options?.length ?? 255})`;
      case 'BooleanType': return 'TINYINT(1)';
      case 'DateType': return 'DATETIME(3)';
      case 'ArrayType':
      case 'ObjectType':
      case 'JSONType': return this._supportsJson === false ? 'LONGTEXT' : 'JSON';
      default: return 'TEXT';
    }
  }

  cloneRecord(record) {
    return { ...record };
  }

  async _getClient() {
    try {
      return await this.constructor._loadClient();
    } catch (error) {
      const mysqlError = MySQLError.missingDependency('mysql2', error);
      this._dependencyWarning(mysqlError.message);
      throw mysqlError;
    }
  }

  _dependencyWarning(message) {
    if (this._seq) {
      this._log('error', { type: 'dependency', message });
      return;
    }
    console.error('[SEQ]', JSON.stringify({ type: 'dependency', message }));
  }

  _normalizeConnectionOptions(options) {
    const {naming, fkStrategy, eager, waitTimeout, interactiveTimeout, validationIdleTimeout, ...connectionOptions} = options;
    return {
      host: 'localhost', port: 3306, user: 'root', database: 'seq',
      waitForConnections: true, connectionLimit: 10, maxIdle: 10, idleTimeout: 60000,
      timezone: 'Z', supportBigNumbers: true, ...connectionOptions
    };
  }

  _normalizeSessionTimeouts(options) {
    return {
      waitTimeout: this._normalizeTimeout(options.waitTimeout ?? 300, 'waitTimeout'),
      interactiveTimeout: this._normalizeTimeout(options.interactiveTimeout ?? 300, 'interactiveTimeout')
    };
  }

  _normalizeTimeout(value, name) {
    if (!Number.isInteger(value) || value < 1) throw new TypeError(`${name} must be a positive integer in seconds`);
    return value;
  }

  _normalizeValidationIdleTimeout(value) {
    if (!Number.isInteger(value) || value < 0) throw new TypeError('validationIdleTimeout must be a non-negative integer in milliseconds');
    return value;
  }
}
