const mysql = require("mysql2/promise");

(async () => {
  const pool = mysql.createPool(process.argv[2]);
  const [rows] = await pool.query("SELECT name, email FROM customers ORDER BY id");
  console.log(rows);
  await pool.end();
})();