CREATE TABLE public_ai_requests (
  id TEXT PRIMARY KEY NOT NULL,
  client_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX public_ai_client_time ON public_ai_requests (client_hash, created_at);
CREATE INDEX public_ai_time ON public_ai_requests (created_at);
CREATE TRIGGER public_ai_limits BEFORE INSERT ON public_ai_requests BEGIN
  SELECT CASE WHEN (SELECT count(*) FROM public_ai_requests) >= 100
    THEN RAISE(ABORT, 'quota_total') END;
  SELECT CASE WHEN (SELECT count(*) FROM public_ai_requests
    WHERE created_at >= (NEW.created_at / 86400000) * 86400000) >= 100
    THEN RAISE(ABORT, 'quota_day') END;
  SELECT CASE WHEN (SELECT count(*) FROM public_ai_requests
    WHERE client_hash = NEW.client_hash AND created_at > NEW.created_at - 60000) >= 3
    THEN RAISE(ABORT, 'quota_client_minute') END;
  SELECT CASE WHEN (SELECT count(*) FROM public_ai_requests
    WHERE client_hash = NEW.client_hash AND created_at >= (NEW.created_at / 86400000) * 86400000) >= 20
    THEN RAISE(ABORT, 'quota_client_day') END;
END;
