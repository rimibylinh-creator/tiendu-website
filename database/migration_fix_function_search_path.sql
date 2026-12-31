-- ============================================================
-- Migration: cố định search_path cho các function trong schema public
-- Sửa cảnh báo Supabase linter 0011 "function_search_path_mutable".
--
-- Function bị ảnh hưởng:
--   normalize_vietnamese, set_updated_at, sync_name_normalized,
--   sync_search_text, videos_set_updated_at
--
-- Cách làm: dùng vòng lặp trên pg_proc nên không cần biết chữ ký (tham số)
-- của từng function; chỉ ALTER những function thực sự tồn tại.
--
-- search_path = 'public, pg_temp' giữ nguyên hành vi hiện tại (các function
-- này gọi unaccent / pg_trgm đang nằm trong public) nhưng không còn phụ thuộc
-- vào search_path của người gọi. pg_temp để cuối để tránh bị chiếm tên.
--
-- Chạy được nhiều lần (idempotent). Không đổi thân function, không đổi dữ liệu.
-- Rollback: xem cuối file.
-- ============================================================

DO $$
DECLARE
  fn record;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'normalize_vietnamese',
        'set_updated_at',
        'sync_name_normalized',
        'sync_search_text',
        'videos_set_updated_at'
      )
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', fn.sig);
    RAISE NOTICE 'Da co dinh search_path cho %', fn.sig;
  END LOOP;
END
$$;

-- Kiểm tra sau khi chạy: cột proconfig phải chứa search_path=public, pg_temp
-- SELECT p.oid::regprocedure AS func, p.proconfig
-- FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'public'
--   AND p.proname IN ('normalize_vietnamese','set_updated_at','sync_name_normalized',
--                     'sync_search_text','videos_set_updated_at');

-- Rollback (nếu cần): chạy lại vòng lặp trên với
--   ALTER FUNCTION %s RESET search_path
