-- ============================================================
-- Migration: xử lý 2 cảnh báo Supabase linter còn lại
--   (1) 0006 multiple_permissive_policies  -> posts, products
--   (2) 0014 extension_in_public           -> pg_trgm, unaccent
--
-- Dựa trên trạng thái thật của DB (đọc ngày 2026-12-31):
--   * posts/products có 2 policy SELECT cùng áp cho role authenticated:
--       "admin select ..."               TO authenticated, USING (true)
--       "public read published ..."      TO public,        USING (is_published = true)
--   * unaccent, pg_trgm đang ở schema public; schema "extensions" đã tồn tại.
--   * normalize_vietnamese() gọi unaccent() không kèm schema.
--   * idx_products_search_trgm dùng gin_trgm_ops (index tham chiếu opclass
--     theo OID nên vẫn hoạt động sau khi chuyển extension).
--
-- Chạy trong một transaction; lỗi ở bước nào thì rollback toàn bộ.
-- ============================================================

BEGIN;

-- ---------- (1) Policy: tách quyền đọc công khai khỏi role authenticated ----------
-- Trước: role authenticated khớp cả 2 policy SELECT (đều permissive) -> chạy cả hai.
-- Sau:   "public read published ..." chỉ áp cho anon; authenticated chỉ còn
--        "admin select ..." (USING true, đọc được tất cả).
-- Kết quả truy cập giữ nguyên: anon chỉ thấy is_published = true,
-- authenticated (admin) thấy tất cả.
ALTER POLICY "public read published posts"    ON public.posts    TO anon;
ALTER POLICY "public read published products" ON public.products TO anon;

-- ---------- (2) Extension: chuyển khỏi schema public ----------
-- Bước 2a: cho normalize_vietnamese() tìm được unaccent() ở schema mới
-- (nếu bỏ bước này, function sẽ lỗi "function unaccent(text) does not exist").
ALTER FUNCTION public.normalize_vietnamese(text)
  SET search_path = public, extensions, pg_temp;

-- Bước 2b: chuyển extension.
ALTER EXTENSION unaccent SET SCHEMA extensions;
ALTER EXTENSION pg_trgm  SET SCHEMA extensions;

-- Kiểm tra nhanh trong cùng transaction: nếu dòng này lỗi, mọi thứ được rollback.
SELECT public.normalize_vietnamese('Đèn pha Á Châu') AS test_normalize;  -- kỳ vọng: den pha a chau

COMMIT;

-- ---------- Kiểm tra sau khi chạy ----------
-- SELECT e.extname, n.nspname FROM pg_extension e
--   JOIN pg_namespace n ON n.oid = e.extnamespace
--  WHERE e.extname IN ('unaccent','pg_trgm');            -- kỳ vọng: schema extensions
-- SELECT tablename, policyname, roles FROM pg_policies
--  WHERE tablename IN ('posts','products') AND cmd = 'SELECT';
-- Rồi vào Dashboard -> Advisors để xác nhận 2 cảnh báo đã hết.

-- ---------- Rollback (nếu cần) ----------
-- ALTER EXTENSION unaccent SET SCHEMA public;
-- ALTER EXTENSION pg_trgm  SET SCHEMA public;
-- ALTER FUNCTION public.normalize_vietnamese(text) SET search_path = public, pg_temp;
-- ALTER POLICY "public read published posts"    ON public.posts    TO public;
-- ALTER POLICY "public read published products" ON public.products TO public;
