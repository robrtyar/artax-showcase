-- Журнал действий нельзя изменить или удалить, даже владельцу парка
-- (раздел 11 ТЗ). Запрет ставится на уровне базы, а не приложения:
-- даже прямой UPDATE/DELETE из psql не пройдёт.
--
-- Скрипт идемпотентен: его можно применять повторно после каждой миграции.
--
-- Команды разделены строкой --@@ : Postgres не принимает несколько команд
-- в одном подготовленном запросе, поэтому сид выполняет их по очереди.

CREATE OR REPLACE FUNCTION artax_audit_log_is_append_only()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_log: записи журнала нельзя изменять и удалять (операция %)', TG_OP;
END;
$$ LANGUAGE plpgsql;

--@@

DROP TRIGGER IF EXISTS audit_log_no_update ON audit_log;

--@@

CREATE TRIGGER audit_log_no_update
  BEFORE UPDATE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION artax_audit_log_is_append_only();

--@@

DROP TRIGGER IF EXISTS audit_log_no_delete ON audit_log;

--@@

CREATE TRIGGER audit_log_no_delete
  BEFORE DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION artax_audit_log_is_append_only();

--@@

-- TRUNCATE обходит построчные триггеры, поэтому запрещаем и его.
DROP TRIGGER IF EXISTS audit_log_no_truncate ON audit_log;

--@@

CREATE TRIGGER audit_log_no_truncate
  BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION artax_audit_log_is_append_only();
