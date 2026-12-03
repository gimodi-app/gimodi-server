/**
 * Records when an identity first proved ownership of its key with a signed challenge.
 * Once set, the server no longer accepts that identity without a proof.
 * @param {import('better-sqlite3').Database} db
 */
export default function migrate(db) {
  db.exec(`ALTER TABLE identities ADD COLUMN verified_at INTEGER`);
}
