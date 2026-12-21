import { DatabaseSync } from 'node:sqlite';
import { SqlStore } from './sql-store.mjs';

export { chinaDay } from './sql-store.mjs';

export class Store extends SqlStore {
  constructor(file, now=Date.now()) {
    const db=new DatabaseSync(file);
    db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
    super(db,now);
  }
}
