import { useEffect, useRef, useState } from 'react';
import type { LoginDTO, UserProfile } from '../../shared/contracts';
import { ApiError, api, type BootstrapResponse } from '../services/api';
import { clearStagedImportSession } from '../services/staged-import-retry';
import { clearGridDrafts } from '../services/grid-drafts';

interface Options {
  /** Dữ liệu khởi động đã về: nơi gọi chia nó vào danh mục, thẻ số và hàng chờ công việc. */
  onBootstrapped: (bootstrap: BootstrapResponse) => void;
  /** Đã đăng xuất: nơi gọi xoá mọi thứ nó giữ cho người vừa rời đi. */
  onSignedOut: () => void;
}

/**
 * Phiên đăng nhập và lượt tải khởi động.
 *
 * Danh tính, kênh, chuyên đề và danh sách chi nhánh không phụ thuộc bộ lọc nên chỉ tải một lần. Tải
 * lại cả lượt khởi động mỗi lần đổi bộ lọc từng tốn thêm một vòng getMe cộng danh mục, đắt trên
 * serverless dù ở đâu cũng thừa.
 *
 * Ba trạng thái tải, không phải một. Trước đây chỉ có một cờ dùng chung cho khởi động, đổi bộ lọc,
 * vào trang quản trị và cả đăng xuất, nên băng "Đang tải dữ liệu..." bật lên ở mọi thao tác kể cả
 * khi dữ liệu cũ còn nguyên và dùng được. Tách ra thì chỉ lần khởi động mới chặn màn hình.
 */
export function useSession({ onBootstrapped, onSignedOut }: Options) {
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const callbacks = useRef({ onBootstrapped, onSignedOut });
  callbacks.current = { onBootstrapped, onSignedOut };

  /**
   * Nạp dữ liệu nền bằng một request tổng hợp. Các endpoint độc lập trước đây đã được gọi song song,
   * nhưng trên serverless mỗi request vẫn phải đi qua cùng một lượt hydrate state và một lần khởi
   * động function. Gộp lại giảm năm lần chờ mạng và hydrate xuống một, trong khi payload và quyền
   * lọc vẫn do máy chủ quyết định.
   *
   * Danh sách hồ sơ cố tình không nằm ở đây: nó chờ người dùng chọn chuyên đề và bấm Tìm kiếm, nên
   * mở màn hình không còn kéo về cả phạm vi dữ liệu chỉ để rồi bị lọc bớt ngay sau đó.
   */
  const bootstrapData = async (): Promise<void> => {
    setBootstrapping(true);
    setLoadError(null);
    try {
      callbacks.current.onBootstrapped(await api.getBootstrap());
    } catch (reason) {
      // Khởi động lỗi không được đẩy người đã đăng nhập về màn đăng nhập: khung vẫn dùng được và hiện
      // một lỗi có thể thử lại.
      setLoadError(reason instanceof ApiError && reason.code === 'STATE_MERGE_CONFLICT'
        ? 'Có người vừa sửa dữ liệu này ở phiên khác. Tải lại trang rồi làm lại.'
        : reason instanceof Error ? reason.message : 'Không thể tải dữ liệu.');
    } finally {
      setBootstrapping(false);
    }
  };

  const load = async (): Promise<void> => {
    setBootstrapping(true);
    setLoadError(null);
    try {
      const me = await api.getMe();
      // `/me` là cổng xác thực. Cookie thiếu hoặc hết hạn phải hiện màn đăng nhập ngay, không chờ
      // request khởi động bên dưới.
      setCurrentUser(me.user);
      setAuthChecked(true);
    } catch (reason) {
      setCurrentUser(null);
      setAuthChecked(true);
      setBootstrapping(false);
      if (reason instanceof ApiError && reason.status === 401) return;
      setLoadError(reason instanceof Error ? reason.message : 'Không thể kiểm tra phiên đăng nhập.');
      return;
    }
    // Khung màn hình dựng được ngay khi biết danh tính. Không chờ lượt khởi động ở đây để khung đầu
    // tiên và nút đăng nhập không phải đợi dữ liệu thẻ số.
    void bootstrapData();
  };

  useEffect(() => { void load(); }, []);

  const login = async (credentials: LoginDTO) => {
    setLoadError(null);
    // Phản hồi đăng nhập đã có người dùng do máy chủ xác thực; gọi thêm /me chỉ thêm một vòng chờ.
    const response = await api.login(credentials);
    setCurrentUser(response.user);
    setAuthChecked(true);
    void bootstrapData();
  };

  const logout = async () => {
    try {
      setBootstrapping(true);
      await api.logout();
      if (currentUser) {
        clearStagedImportSession(sessionStorage, currentUser.id);
        clearGridDrafts(sessionStorage, currentUser.id);
      }
      setCurrentUser(null);
      callbacks.current.onSignedOut();
    } catch (reason) {
      setLoadError(reason instanceof Error ? reason.message : 'Không thể đăng xuất.');
    } finally {
      setBootstrapping(false);
    }
  };

  return { currentUser, authChecked, bootstrapping, loadError, setLoadError, login, logout };
}
