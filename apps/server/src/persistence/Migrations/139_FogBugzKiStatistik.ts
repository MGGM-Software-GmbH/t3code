import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE fogbugz_ki_statistik (
    kennung TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    konto TEXT NOT NULL,
    zeit INTEGER NOT NULL,
    eingang INTEGER NOT NULL,
    ausgang INTEGER NOT NULL
  )`;
});
