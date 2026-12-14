import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SkillVersion } from "../shared/operator-tools";

export class OperatorSkills {
  readonly #db: DatabaseSync;
  constructor(root: string) {
    this.#db = new DatabaseSync(join(root, "operator-skills.sqlite"));
    this.#db.exec(
      "CREATE TABLE IF NOT EXISTS skills (id TEXT PRIMARY KEY,bot TEXT NOT NULL,version INTEGER NOT NULL,name TEXT NOT NULL,instructions TEXT NOT NULL,UNIQUE(bot,name,version)); CREATE TABLE IF NOT EXISTS selected(bot TEXT PRIMARY KEY,skill TEXT); CREATE TABLE IF NOT EXISTS turn_skills(bot TEXT,turn TEXT,skill TEXT,PRIMARY KEY(bot,turn))",
    );
  }
  list(bot: string) {
    const versions = this.#db
      .prepare("SELECT id,version,name,instructions FROM skills WHERE bot=? ORDER BY rowid DESC")
      .all(bot)
      .map((r) => ({
        id: String(r.id),
        version: Number(r.version),
        name: String(r.name),
        instructions: String(r.instructions),
      }));
    const active = this.#db.prepare("SELECT skill FROM selected WHERE bot=?").get(bot)?.skill;
    return { versions, activeId: typeof active === "string" ? active : null };
  }
  install(bot: string, name: string, instructions: string) {
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 100 ||
      typeof instructions !== "string" ||
      !instructions.trim() ||
      instructions.length > 10000
    )
      throw new Error("Provide a skill name and instructions (up to 10,000 characters).");
    const id = randomUUID();
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      this.#db
        .prepare(
          "INSERT INTO skills SELECT ?,?,COALESCE(MAX(version),0)+1,?,? FROM skills WHERE bot=? AND name=?",
        )
        .run(id, bot, name.trim(), instructions.trim(), bot, name.trim());
      this.activate(bot, id);
      this.#db.exec("COMMIT");
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }
  activate(bot: string, id: string | null) {
    if (id !== null && !this.#db.prepare("SELECT id FROM skills WHERE bot=? AND id=?").get(bot, id))
      throw new Error("Unknown skill version for this agent.");
    this.#db.prepare("INSERT OR REPLACE INTO selected VALUES(?,?)").run(bot, id);
  }
  forTurn(bot: string, delivery: string): SkillVersion | null {
    this.#db
      .prepare(
        "INSERT OR IGNORE INTO turn_skills VALUES(?,?,(SELECT skill FROM selected WHERE bot=?))",
      )
      .run(bot, delivery, bot);
    const record = this.#db
      .prepare(
        "SELECT s.* FROM skills s JOIN turn_skills t ON t.skill=s.id WHERE t.bot=? AND t.turn=?",
      )
      .get(bot, delivery);
    return record
      ? {
          id: String(record.id),
          version: Number(record.version),
          name: String(record.name),
          instructions: String(record.instructions),
        }
      : null;
  }
  close() {
    this.#db.close();
  }
}
