import { TCLAbstract } from '../abstract/TCLAbstract.js';
import { AdapterError } from '../../core/errors/AdapterError.js';

const READ_ONLY_CODE = 'SEQ_DBF_READ_ONLY';

function rejectWrite(operation) {
  throw new AdapterError(`DBF is read-only: ${operation} is not supported`, {
    code: READ_ONLY_CODE,
    details: { capability: 'write', operation }
  });
}

export class DBFTCL extends TCLAbstract {
  constructor(adapter) {
    super(adapter);
  }

  async begin() {
    rejectWrite('begin');
  }

  async commit() {
    rejectWrite('commit');
  }

  async rollback() {
    rejectWrite('rollback');
  }
}
