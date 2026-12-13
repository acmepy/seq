import { SeqError } from './SeqError.js';

/**
 * Error raised by the declarative migration system.
 */
export class MigrationError extends SeqError {
  /**
   * @param {string} message
   * @param {object} [options]
   * @param {string} [options.code]
   * @param {*} [options.details]
   * @param {*} [options.cause]
   */
  constructor(message, options = {}) {
    super(message, options);
    this.name = 'MigrationError';
    this.code = options.code || 'SEQ_MIGRATION_ERROR';
  }
}
