export type SortDirection = 'ASC' | 'DESC';
export type ForeignKeyAction = 'RESTRICT' | 'CASCADE' | 'SET NULL';
export type NamingConvention = 'camelCase' | 'snake_case';
export type CaseStyle = 'lower' | 'upper' | null;
export type ForeignKeyStrategy = 'alter' | 'inline' | 'none';

export interface NamingOptions {
  tables?: NamingConvention;
  columns?: NamingConvention;
  prefix?: string;
  caseStyle?: CaseStyle;
}

export interface Transaction {
  readonly id: number;
  active: boolean;
  readonly adapter: BaseAdapter;
}

export type WhereOptions = Record<string, unknown> & { [operator: symbol]: WhereOptions[] | unknown };

export interface AttributeReference {
  model: string;
  key?: string;
  constraintName?: string;
}

export interface AttributeValidation {
  len?: [number, number];
  isEmail?: boolean;
}

export interface AttributeDefinition {
  type: unknown;
  /** Oracle BOOLEAN storage values; overrides the adapter configuration. */
  booleanValues?: BooleanValues;
  primaryKey?: boolean;
  autoIncrement?: boolean;
  allowNull?: boolean;
  defaultValue?: unknown | (() => unknown);
  unique?: boolean;
  field?: string;
  references?: AttributeReference;
  onDelete?: ForeignKeyAction;
  onUpdate?: ForeignKeyAction;
  validate?: AttributeValidation;
  get?: () => unknown;
  set?: (value: unknown) => void;
  /** Version in which the attribute was introduced. Defaults to 1. */
  since?: number;
  /** Version of the attribute's last modification. Defaults to `since`. */
  version?: number;
  /** Value used to initialize existing records when the attribute is added. */
  initialValue?: unknown | { expression: string } | ((context: MigrationInitializationContext) => unknown | Promise<unknown>);
  /** Previous attribute name when the attribute was renamed. */
  renameFrom?: string;
}

export type AttributeMap = Record<string, AttributeDefinition>;
export type ModelStatic = typeof Model;

export interface ModelOptions {
  tenant?: boolean | TenantOptions;
  seq?: Seq;
  modelName?: string;
  tableName?: string | null;
  timestamps?: boolean;
  createdAt?: string;
  updatedAt?: string;
  indexes?: Array<{
    name: string;
    columns: string[];
    unique?: boolean;
  }>;
  hooks?: Record<string, Function | Function[]>;
  alias?: string;
  /** Schema version. Models without a version do not participate in migrations. */
  version?: number;
}

export interface MigrationInitializationContext {
  db: BaseAdapter;
  adapter: BaseAdapter;
  model: ModelStatic;
  attribute: string;
  tableName: string;
  column: string;
}

export interface AdapterCapabilities {
  writable: boolean;
  addColumn: boolean;
  alterColumn: boolean;
  renameColumn: boolean;
  dropColumn: boolean;
  addIndex: boolean;
  addConstraint: boolean;
  expressions: boolean;
  transactions: boolean;
}

export interface MigrationOperation {
  action: 'createTable' | 'adopt' | 'renameColumn' | 'addColumn' | 'modifyColumn' | 'changeDefault' | 'createIndex' | 'addForeignKey';
  model: string;
  table: string;
  column?: string;
  attribute?: string;
  definition?: object;
  supported: boolean;
  destructive: boolean;
  reason?: string;
}

export interface MigrationPlan {
  entries: Array<{
    model: string | null;
    table: string;
    installed: number | null;
    target: number | null;
    state: 'unversioned' | 'missing' | 'adopt' | 'ahead' | 'pending' | 'in-sync';
    operations: MigrationOperation[];
    warnings: object[];
  }>;
  operations: MigrationOperation[];
  errors: Error[];
}

export interface MigrationStatus {
  model: string;
  table: string;
  installed: number | null;
  target: number | null;
  state: string;
  pending: boolean;
}

export interface MigrateOptions {
  model?: string | string[];
  adopt?: boolean | string[];
}

export class Migrator {
  status(): Promise<MigrationStatus[]>;
  plan(options?: MigrateOptions): Promise<MigrationPlan>;
  up(options?: MigrateOptions): Promise<{ applied: object[]; skipped: object[]; plan: MigrationPlan }>;
}

export interface AssociationOptions {
  /** Attribute(s) on the child, ordered to match the parent's primaryKeyAttributes. */
  foreignKey?: string | string[];
  otherKey?: string;
  as?: string;
  onDelete?: ForeignKeyAction;
  onUpdate?: ForeignKeyAction;
  constraintName?: string;
  through?: string | ModelStatic | { model: ModelStatic };
}

export type IncludeOption =
  | ModelStatic
  | {
      model: ModelStatic;
      as?: string;
      where?: Record<string, unknown>;
      required?: boolean;
      eager?: boolean;
      attributes?: string[];
      include?: IncludeOption | IncludeOption[];
    };

export interface QueryOptions {
  where?: WhereOptions;
  order?: Array<[string, SortDirection]>;
  limit?: number;
  offset?: number;
  attributes?: string[];
  include?: IncludeOption | IncludeOption[];
  eager?: boolean;
  hooks?: boolean;
  transaction?: Transaction;
  plain?: boolean;
}

export interface MutationOptions {
  where?: WhereOptions;
  hooks?: boolean;
  transaction?: Transaction;
  include?: IncludeOption | IncludeOption[];
}

export interface UpsertOptions extends MutationOptions {
  conflictFields?: string[];
}

export interface BuildOptions {
  _isNew?: boolean;
  _partial?: boolean;
}

/** Structured event delivered to custom log handlers. Timestamp and level belong to the logger. */
export interface LogEvent {
  type: string;
  message?: string;
  sql?: string;
  params?: unknown[];
  sqlDurationMs?: number;
  operationDurationMs?: number;
  model?: string;
  operation?: string;
  error?: { name?: string; message?: string; code?: string | null; stack?: string; [field: string]: unknown };
  [field: string]: unknown;
}

/** Receives [SEQ], an optional request txId, and one sanitized event object. */
export type LogHandler = (origin: string, ...payload: [event: LogEvent] | [txId: string, event: LogEvent]) => void;

export interface Logger {
  info?: LogHandler | false;
  trace?: LogHandler | false;
  warn?: LogHandler | false;
  error?: LogHandler | false;
}

export interface SeqOptions {
  tenant?: TenantOptions;
  adapter: BaseAdapter;
  models?: ModelStatic[];
  logging?: boolean | Logger;
  /** Reads the request context. tenantId is used without type coercion. */
  getContext?: () => { txId?: string | null; tenantId?: string | number | bigint | boolean | null } | null | undefined;
  /** Milliseconds after which a SQL log is emitted as warn instead of trace. Defaults to 1000. */
  slowQueryMs?: number;
  /** Milliseconds after which a model-operation log is emitted as warn instead of trace. Defaults to 1000. */
  slowOperationMs?: number;
  define?: ModelOptions;
}

export interface SyncOptions {
  force?: boolean;
  alter?: boolean;
}

export interface SyncResult {
  created: string[];
  existing: string[];
  altered: string[];
  dropped: string[];
}

export class Model<TValues = Record<string, unknown>> {
  /** Final physical table name after registration; null/undefined before registration generates it from naming options. */
  static tableName: string | null | undefined;
  static primaryKeyAttribute: string | null;
  static primaryKeyAttributes: string[];
  constructor(values?: Partial<TValues>, options?: BuildOptions);

  dataValues: Partial<TValues> & Record<string, unknown>;

  static init(attributes: AttributeMap, options?: ModelOptions): typeof Model;
  static define(seq: Seq): void;
  static addHook(name: string, handler: Function): typeof Model;
  static getAssociationIncludes(): Array<{ model: ModelStatic; name: string; as: string; foreignKey: string | string[] | null; otherKey?: string | null }>;
  static create<T extends ModelStatic>(this: T, values?: object, options?: MutationOptions): Promise<InstanceType<T>>;
  static bulkCreate<T extends ModelStatic>(this: T, records?: object[], options?: MutationOptions): Promise<Array<InstanceType<T>>>;
  static upsert<T extends ModelStatic>(this: T, values?: object, options?: UpsertOptions): Promise<[InstanceType<T>, boolean]>;
  static findByPk<T extends ModelStatic>(this: T, id: unknown, options?: QueryOptions): Promise<InstanceType<T> | null>;
  static findOrCreate<T extends ModelStatic>(this: T, where: object, values?: object, options?: QueryOptions & MutationOptions): Promise<[InstanceType<T>, boolean]>;
  static findOne<T extends ModelStatic>(this: T, options?: QueryOptions): Promise<InstanceType<T> | null>;
  static findAll<T extends ModelStatic>(this: T, options?: QueryOptions): Promise<Array<InstanceType<T>>>;
  static count(options?: QueryOptions): Promise<number>;
  static findAndCountAll<T extends ModelStatic>(this: T, options?: QueryOptions): Promise<{ count: number; rows: Array<InstanceType<T>> }>;
  static update(values: object, options?: MutationOptions): Promise<Model[]>;
  static destroy(options?: MutationOptions): Promise<number>;
  static truncate(options?: MutationOptions): Promise<void>;
  static build<T extends ModelStatic>(this: T, values?: object, options?: BuildOptions): InstanceType<T>;

  getDataValue(key: string): unknown;
  setDataValue(key: string, value: unknown): void;
  get<K extends keyof TValues & string>(key: K): TValues[K];
  get(key: string): unknown;
  get(): Partial<TValues> & Record<string, unknown>;
  toJSON(): Partial<TValues> & Record<string, unknown>;
  save(options?: MutationOptions): Promise<this>;
  update(values: Partial<TValues>, options?: MutationOptions): Promise<this>;
  destroy(options?: MutationOptions): Promise<void>;
}

/** Physical table metadata generated from a model; building it does not execute DDL. */
export interface TableDefinition {
  modelName: string;
  tableName: string;
  columns: Record<string, AttributeDefinition & { defaultCurrentTimestamp: boolean }>;
  uniqueConstraints: Array<{ columns: string[]; constraintName: string }>;
  indexes: Array<{ name: string; columns: string[]; unique: boolean }>;
  foreignKeys: Array<{
    attributeNames: string[]; columnNames: string[];
    attributeName: string | null; columnName: string | null; constraintName: string;
    references: { model: string; table: string; keys: string[]; columns: string[]; key: string | null; column: string | null };
    onDelete: ForeignKeyAction; onUpdate: ForeignKeyAction;
  }>;
  primaryKey: string | null;
  autoIncrement: string | null;
  primaryKeyAttribute: string | null;
  primaryKeyAttributes: string[];
  primaryKeys: string[];
  autoIncrementAttribute: string | null;
  timestamps: boolean;
  createdAt: string;
  updatedAt: string;
  virtualAttributes: string[];
  attrToColumn: Record<string, string>;
  columnToAttr: Record<string, string>;
}

export class Seq {
  constructor(options: SeqOptions);

  get adapter(): BaseAdapter;
  get models(): ModelStatic[] & Record<string, ModelStatic>;
  /** Declarative migration API. */
  get migrate(): Migrator;

  database(): Promise<object>;
  authenticate(): Promise<boolean>;
  init(): Promise<void>;
  registerModel(modelClass: ModelStatic): void;
  define(modelName: string, attributes: AttributeMap, options?: ModelOptions): typeof Model;
  getModel(name: string): ModelStatic | undefined;
  hasModel(name: string): boolean;
  /** Builds model table metadata without executing DDL. */
  buildTableDefinition(modelClass: ModelStatic): TableDefinition;
  sync(options?: SyncOptions): Promise<SyncResult>;
  transaction<TResult>(callback: (transaction: Transaction) => Promise<TResult> | TResult): Promise<TResult>;
  close(): Promise<void>;
}

export class Association {
  constructor(type: 'hasMany' | 'hasOne' | 'belongsTo' | 'belongsToMany', source: ModelStatic, target: ModelStatic, options?: AssociationOptions);
}

export class ModelRegistry {
  register(modelClass: ModelStatic): void;
  get(name: string): ModelStatic | undefined;
  has(name: string): boolean;
  all(): ModelStatic[];
  clear(): void;
}

export interface AdapterOptions {
  naming?: NamingOptions;
  fkStrategy?: ForeignKeyStrategy;
  eager?: boolean;
}

export interface SqlExecutionResult {
  changes: number;
  /** Available for inserts in SQLite and MySQL. */
  lastInsertRowid?: number | bigint;
}

/** Low-level SQL operations. Rows are driver objects, not Model instances. */
export interface SqlDML {
  executeGet<TRow extends object = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<TRow | null>;
  executeQueryAll<TRow extends object = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<TRow[]>;
  execute(sql: string, params?: unknown[]): SqlExecutionResult | Promise<SqlExecutionResult>;
}

/** DDL execution returns the underlying driver's result. */
export interface SqlDDL {
  execute(sql: string, params?: unknown[]): Promise<unknown>;
}

export class BaseAdapter {
  /** Raw SQL API; MapAdapter does not support SQL. */
  dml: SqlDML;
  constructor(options?: AdapterOptions);
  connect(): Promise<void>;
  authenticate(): Promise<boolean>;
  validateDependencies(): Promise<boolean>;
  close(): Promise<void>;
  initialize(): Promise<void>;
  inspectDatabase(): Promise<object>;
  mapDataType(dataType: unknown): string;
  normalizeValue(attribute: AttributeDefinition, value: unknown): unknown;
  get naming(): NamingOptions;
  get fkStrategy(): ForeignKeyStrategy;
  get eager(): boolean;
}

export class ErrorAbstract extends SeqError {}

export interface SQLiteAdapterOptions extends AdapterOptions {
  database?: string;
}

export class SQLiteAdapter extends BaseAdapter {
  ddl: SqlDDL;
  constructor(options?: SQLiteAdapterOptions);
}

export class SQLiteError extends ErrorAbstract {}

export interface MySQLAdapterOptions extends AdapterOptions {
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  connectionLimit?: number;
  /** Maximum number of idle connections retained by the pool. Defaults to 10. */
  maxIdle?: number;
  /** Milliseconds an idle connection may remain in the pool. Defaults to 60000. */
  idleTimeout?: number;
  /** Milliseconds a pooled connection may be idle before Seq validates it with SELECT 1. Defaults to 15000. */
  validationIdleTimeout?: number;
  /** Session inactivity timeout in seconds. Defaults to 300. */
  waitTimeout?: number;
  /** Session interactive inactivity timeout in seconds. Defaults to 300. */
  interactiveTimeout?: number;
  waitForConnections?: boolean;
  /** Native mysql2 timezone. An explicit Z or fixed offset also initializes each session. Default: Z for the driver, no session override. */
  timezone?: string;
  ssl?: unknown;
}

export class MySQLAdapter extends BaseAdapter {
  ddl: SqlDDL & Pick<SqlDML, 'executeGet' | 'executeQueryAll'>;
  constructor(options?: MySQLAdapterOptions);
}

export class MySQLError extends ErrorAbstract {}

export type BooleanValues = { true: string; false: string } | { true: number; false: number };

export interface OracleAdapterOptions extends AdapterOptions {
  /** Fixed offset, e.g. -03:00, or Z. Initializes each new session before afterConnect. Defaults to the driver session timezone. */
  timezone?: string;
  /** Initializes each new pool session with the native oracledb connection before use. */
  afterConnect?: (connection: any) => void | Promise<void>;
  booleanValues?: BooleanValues;
  user?: string;
  password?: string;
  connectString?: string;
  /** Connection timeout in seconds. */
  connectTimeout?: number;
  poolMin?: number;
  poolMax?: number;
  poolIncrement?: number;
}

export class Oracle11Adapter extends BaseAdapter {
  ddl: SqlDDL & Pick<SqlDML, 'executeGet' | 'executeQueryAll'>;
  constructor(options?: OracleAdapterOptions);
}

export class Oracle12Adapter extends Oracle11Adapter {
  constructor(options?: OracleAdapterOptions);
}

/** Oracle 26ai adapter using node-oracledb 26.x. */
export class Oracle26Adapter extends Oracle11Adapter {
  constructor(options?: OracleAdapterOptions);
}

export class Oracle11Error extends ErrorAbstract { sql?: string; }

export class MapAdapter extends BaseAdapter {
  constructor(options?: AdapterOptions);
}

export interface DBFAdapterOptions extends AdapterOptions {
  /** Base directory containing the .dbf files. Required. */
  directory: string;
  /** Character encoding for reading .dbf files. Defaults to 'ISO-8859-1'. */
  encoding?: string;
  /** Include logically deleted DBF rows. Defaults to false. */
  includeDeletedRecords?: boolean;
}

export class DBFAdapter extends BaseAdapter {
  constructor(options?: DBFAdapterOptions);
}

export const DataTypes: Record<string, any>;
export const Op: Record<string, symbol>;

export class SeqError extends Error {
  status?: number | null;
  code?: string;
  errors?: Record<string, string> | null;
  details?: unknown;
}

export class ConfigurationError extends SeqError {}
export class ModelError extends SeqError {}
export class ValidationError extends SeqError {}
export class AdapterError extends SeqError {}
export class TenantError extends SeqError {}

export interface TenantOptions {
  /** Persistent model attribute; the adapter resolves its physical column name. */
  attribute: string;
}
