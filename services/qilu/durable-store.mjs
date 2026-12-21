import {SqlStore} from './engine/server/sql-store.mjs';

// Durable Object SQL accepts ordered bindings and ArrayBuffers. The engine
// uses Node's SQLite statement interface, including repeated $name parameters.
function value(input){
  if(ArrayBuffer.isView(input))return input.buffer.slice(input.byteOffset,input.byteOffset+input.byteLength);
  return input;
}

function prepare(sql,query){
  const keys=[];
  const statement=query.replace(/\$([A-Za-z_]\w*)/g,(_,key)=>{
    keys.push(key);
    return '?';
  });
  function execute(args){
    const bindings=keys.length?keys.map(k=>args[0][k]):args;
    return sql.exec(statement,...bindings.map(value));
  }
  return {
    get(...args){return execute(args).next().value;},
    all(...args){return execute(args).toArray();},
    run(...args){
      execute(args);
      // rowsWritten also counts index maintenance. Changes to the target
      // table alone determine whether a result may award points.
      return sql.exec('SELECT changes() AS changes, last_insert_rowid() AS lastInsertRowid').one();
    }
  };
}

export function durableStore(storage){
  const {sql}=storage;
  return new SqlStore({
    exec:query=>sql.exec(query),
    prepare:query=>prepare(sql,query),
    transactionSync:fn=>storage.transactionSync(fn),
    legacyArchives:false
  });
}
