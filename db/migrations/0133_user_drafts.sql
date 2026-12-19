-- Nháp người dùng đang soạn (giải trình trong bảng nhập liệu) lưu ở máy chủ, theo từng người dùng.
-- Trước đây nháp chỉ nằm trong sessionStorage của một tab: mất khi đóng trình duyệt và không sang được
-- máy khác. Bảng riêng để mỗi lần lưu chỉ ghi đúng một hàng, không đụng snapshot.
CREATE TABLE IF NOT EXISTS public.user_drafts (
  user_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  draft_key TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, scope, draft_key)
);

CREATE INDEX IF NOT EXISTS user_drafts_updated_at_idx
  ON public.user_drafts(updated_at);

SELECT set_config('app.runtime_role', 'backend', true);

ALTER TABLE public.user_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_drafts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS backend_user_drafts_access ON public.user_drafts;
CREATE POLICY backend_user_drafts_access
  ON public.user_drafts
  FOR ALL
  USING ((SELECT current_setting('app.runtime_role', true)) = 'backend')
  WITH CHECK ((SELECT current_setting('app.runtime_role', true)) = 'backend');
REVOKE ALL ON public.user_drafts FROM PUBLIC;
