// Conexão com o Azure SQL. A string de conexão fica na configuração do Static Web App
// (variável SQL_CONNECTION_STRING), nunca no código.
const sql = require('mssql');

let poolPromise = null;

function getPool() {
  if (!poolPromise) {
    const cs = process.env.SQL_CONNECTION_STRING;
    if (!cs) throw new Error('SQL_CONNECTION_STRING não configurada');
    poolPromise = new sql.ConnectionPool(cs).connect().catch((err) => {
      poolPromise = null;
      throw err;
    });
  }
  return poolPromise;
}

module.exports = { sql, getPool };
