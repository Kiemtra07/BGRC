-- 0132 tạo `auth_sessions` bằng CREATE TABLE IF NOT EXISTS, nhưng migration 0070 đã tạo sẵn một bảng cùng tên
-- với cấu trúc khác (`id UUID`, `user_id UUID` trỏ tới `app_users`). Vì thế trên mọi database đã chạy đủ
-- migration, 0132 không tạo gì, và mã đăng nhập bằng phiên bảng riêng trả lỗi 500 vì thiếu cột `session_id`.
--
-- Bảng cũ chưa từng được mã nào ghi (cột không khớp). Nó được đổi tên chứ không xóa, để không mất dữ liệu nếu
-- có hệ thống nào ghi vào đó ngoài ứng dụng.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'auth_sessions' AND column_name = 'session_id'
  ) THEN
    ALTER TABLE IF EXISTS public.auth_sessions RENAME TO auth_sessions_legacy_0070;
    -- 0132 đã tạo hai chỉ mục này trên bảng cũ; đổi tên để tên chuẩn dành cho bảng mới.
    ALTER INDEX IF EXISTS public.auth_sessions_user_id_idx RENAME TO auth_sessions_legacy_user_id_idx;
    ALTER INDEX IF EXISTS public.auth_sessions_expires_at_idx RENAME TO auth_sessions_legacy_expires_at_idx;

    CREATE TABLE public.auth_sessions (
      session_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_digest TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL,
      last_seen_at TIMESTAMPTZ NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      step_up_at TIMESTAMPTZ
    );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS auth_sessions_user_id_idx
  ON public.auth_sessions(user_id);

CREATE INDEX IF NOT EXISTS auth_sessions_expires_at_idx
  ON public.auth_sessions(expires_at);

SELECT set_config('app.runtime_role', 'backend', true);

ALTER TABLE public.auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS backend_auth_sessions_access ON public.auth_sessions;
CREATE POLICY backend_auth_sessions_access
  ON public.auth_sessions
  FOR ALL
  USING ((SELECT current_setting('app.runtime_role', true)) = 'backend')
  WITH CHECK ((SELECT current_setting('app.runtime_role', true)) = 'backend');
REVOKE ALL ON public.auth_sessions FROM PUBLIC;
