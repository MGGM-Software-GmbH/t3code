import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE fogbugz_thread_auto_link_suppressed (thread_id TEXT PRIMARY KEY)`;
});
