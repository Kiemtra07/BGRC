export type RouteSurface = 'CASES' | 'IMPORT' | 'REPORTS' | 'ADMIN';

/** Tab của màn Cấu hình và đoạn đường dẫn tương ứng: /cau-hinh/<đoạn>. */
export const adminTabSlugs = {
  CAMPAIGNS: 'chuyen-de',
  CHANNELS: 'loai-bao-cao',
  REPORT_CATALOG: 'truong-bao-cao',
  SAVED_REPORTS: 'bao-cao-da-luu',
  ORGANIZATION: 'don-vi',
  USERS: 'nguoi-dung',
  PERMISSIONS: 'quyen-thao-tac',
  SECURITY: 'bao-mat',
  AUDIT_LOG: 'nhat-ky',
} as const;

export type AdminTab = keyof typeof adminTabSlugs;

/**
 * Điều kiện tìm kiếm được phép nằm trên địa chỉ của danh sách hồ sơ. Khớp từng trường của
 * QueueSearchCriteria; test app-route giữ hai danh sách này không lệch nhau.
 */
export const searchParamKeys = [
  'campaignId', 'channelId', 'branchCode', 'department', 'clusterName', 'workflowStatus', 'slaStatus',
  'errorCode', 'errorGroup', 'officerName', 'riskLevel', 'businessLine',
  'unresolvedOnly', 'specialOnly', 'hasEvidence', 'dateFrom', 'dateTo', 'search',
] as const;

export type SearchParams = Partial<Record<typeof searchParamKeys[number], string>>;

export interface AppRoute {
  surface: RouteSurface;
  /** Có giá trị khi đang mở một hồ sơ: đường dẫn dạng /ho-so/<mã hồ sơ>. */
  findingId?: string;
  /** Chỉ dùng với màn Cấu hình: đường dẫn dạng /cau-hinh/<tab>. */
  adminTab?: AdminTab;
  /** Chỉ dùng với danh sách hồ sơ ở trang gốc: điều kiện của lần tìm gần nhất, dạng /?search=...&slaStatus=OVERDUE. */
  search?: SearchParams;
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
    if (route.findingId) return `/${FINDING_SEGMENT}/${encodeURIComponent(route.findingId)}`;
    const query = new URLSearchParams();
    for (const key of searchParamKeys) {
      const value = route.search?.[key]?.trim();
      if (value) query.set(key, value);
    }
    const text = query.toString();
    return text ? `/?${text}` : '/';
  }
  if (route.surface === 'ADMIN' && route.adminTab) return `/${SEGMENT_BY_SURFACE.ADMIN}/${adminTabSlugs[route.adminTab]}`;
  return `/${SEGMENT_BY_SURFACE[route.surface]}`;
}

/**
 * Đọc đường dẫn của trình duyệt. Trả về `null` với đường dẫn lạ (ví dụ /reset-password), để nơi gọi
 * tự quyết định thay vì đoán nó là màn hình nào.
 */
export function parseRoute(location: string): AppRoute | null {
  const queryStart = location.indexOf('?');
  const pathname = queryStart < 0 ? location : location.slice(0, queryStart);
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length === 0) {
    const search = parseSearchParams(queryStart < 0 ? '' : location.slice(queryStart + 1));
    return search ? { surface: 'CASES', search } : { surface: 'CASES' };
  }
  if (segments[0] === FINDING_SEGMENT && segments.length === 2) {
    try {
      return { surface: 'CASES', findingId: decodeURIComponent(segments[1]) };
    } catch {
      return null;
    }
  }
  if (segments[0] === SEGMENT_BY_SURFACE.ADMIN && segments.length === 2) {
    const tab = (Object.entries(adminTabSlugs) as Array<[AdminTab, string]>).find(([, slug]) => slug === segments[1]);
    return tab ? { surface: 'ADMIN', adminTab: tab[0] } : null;
  }
  if (segments.length === 1) {
    const match = (Object.entries(SEGMENT_BY_SURFACE) as Array<[Exclude<RouteSurface, 'CASES'>, string]>)
      .find(([, segment]) => segment === segments[0]);
    if (match) return { surface: match[0] };
  }
  return null;
}

/** Chỉ giữ các khóa đã biết và giá trị không rỗng; mọi tham số lạ trên địa chỉ bị bỏ qua. */
function parseSearchParams(query: string): SearchParams | undefined {
  const params = new URLSearchParams(query);
  const found: SearchParams = {};
  for (const key of searchParamKeys) {
    const value = params.get(key)?.trim();
    if (value) found[key] = value;
  }
  return Object.keys(found).length ? found : undefined;
}

export const surfaceTitles: Record<RouteSurface, string> = {
  CASES: 'Hồ sơ khách hàng',
  IMPORT: 'Nhập dữ liệu',
  REPORTS: 'Báo cáo',
  ADMIN: 'Cấu hình',
};
