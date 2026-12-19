export type RouteSurface = 'CASES' | 'IMPORT' | 'REPORTS' | 'ADMIN';

export interface AppRoute {
  surface: RouteSurface;
  /** Có giá trị khi đang mở một hồ sơ: đường dẫn dạng /ho-so/<mã hồ sơ>. */
  findingId?: string;
}

const SEGMENT_BY_SURFACE: Record<Exclude<RouteSurface, 'CASES'>, string> = {
  IMPORT: 'nhap-du-lieu',
  REPORTS: 'bao-cao',
  ADMIN: 'cau-hinh',
};

const FINDING_SEGMENT = 'ho-so';

/** Đường dẫn của một màn hình. Danh sách hồ sơ là trang gốc. */
export function routeToPath(route: AppRoute): string {
  if (route.surface === 'CASES') {
    return route.findingId ? `/${FINDING_SEGMENT}/${encodeURIComponent(route.findingId)}` : '/';
  }
  return `/${SEGMENT_BY_SURFACE[route.surface]}`;
}

/**
 * Đọc đường dẫn của trình duyệt. Trả về `null` với đường dẫn lạ (ví dụ /reset-password), để nơi gọi
 * tự quyết định thay vì đoán nó là màn hình nào.
 */
export function parseRoute(pathname: string): AppRoute | null {
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length === 0) return { surface: 'CASES' };
  if (segments[0] === FINDING_SEGMENT && segments.length === 2) {
    try {
      return { surface: 'CASES', findingId: decodeURIComponent(segments[1]) };
    } catch {
      return null;
    }
  }
  if (segments.length === 1) {
    const match = (Object.entries(SEGMENT_BY_SURFACE) as Array<[Exclude<RouteSurface, 'CASES'>, string]>)
      .find(([, segment]) => segment === segments[0]);
    if (match) return { surface: match[0] };
  }
  return null;
}

export const surfaceTitles: Record<RouteSurface, string> = {
  CASES: 'Hồ sơ khách hàng',
  IMPORT: 'Nhập dữ liệu',
  REPORTS: 'Báo cáo',
  ADMIN: 'Cấu hình',
};
