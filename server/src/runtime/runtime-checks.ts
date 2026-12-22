/**
 * Kiểm tra cấu hình lúc chạy: báo cáo sẵn sàng (readiness) có che thông tin nhạy cảm, nhận diện cấu hình bộ quét chứng cứ, và từ chối khởi động khi cấu hình production không an toàn.
 */
import { StateRepositoryStatus } from '../repositories/state-repository';
import { EvidenceStorageStatus } from '../adapters/google-drive';

/**
 * `warning` của hai kiểm tra dưới đây mang nguyên văn thông điệp lỗi của driver: chuỗi lỗi `pg`
 * thường lộ host, cổng, tên database và cả lý do xác thực thất bại, còn lỗi Drive lộ chi tiết
 * cấu hình credential. Vì `/api/v1/ready` là endpoint công khai (probe hạ tầng cần gọi được),
 * mặc định phải cắt phần chi tiết đó; chỉ quản trị viên đã đăng nhập mới nhận bản đầy đủ.
 */
export const REDACTED_DIAGNOSTIC = 'Chi tiết lỗi chỉ hiển thị cho quản trị viên đã đăng nhập.';

export function buildReadinessPayload(
  dataStore: StateRepositoryStatus,
  evidenceStorage: EvidenceStorageStatus,
  options: {
    includeDiagnostics?: boolean;
    authMode?: string;
    runtimeEnvironment?: string;
    scannerConfigured?: boolean;
  } = {},
) {
  const includeDiagnostics = options.includeDiagnostics ?? false;
  const authMode = options.authMode ?? 'local-credential-session';
  const runtimeEnvironment = options.runtimeEnvironment ?? process.env.NODE_ENV;
  const scannerRequired = runtimeEnvironment === 'production';
  const scannerConfigured = options.scannerConfigured ?? evidenceScannerConfigurationStatus(process.env) === 'configured';
  const scannerReady = !scannerRequired || scannerConfigured;
  const productionSafeAuth = authMode === 'credentials' || authMode === 'oidc';
  const diagnostic = (warning: string | undefined, fallback: string): string => (
    includeDiagnostics ? warning ?? fallback : REDACTED_DIAGNOSTIC
  );

  const postgresUnavailable = dataStore.mode === 'postgres' && !dataStore.ready;
  const dataStoreMessage = dataStore.mode === 'postgres'
    ? postgresUnavailable
      ? `Postgres không sẵn sàng. ${diagnostic(dataStore.warning, 'Không thể xác nhận kết nối database.')}`
      : 'Postgres đã kết nối; state đang lưu bền vững ngoài filesystem serverless.'
    : dataStore.durable
      ? 'Local mode đang lưu trạng thái bền vững bằng JSON nguyên tử.'
      : 'Local mode đang chạy bằng bộ nhớ; dữ liệu sẽ mất khi tiến trình dừng.';
  const evidenceMessage = evidenceStorage.ready
    ? ''
    : evidenceStorage.mode === 'google-drive'
      ? ` Google Drive chưa sẵn sàng. ${diagnostic(evidenceStorage.warning, 'Adapter API v3 chưa được cài đặt.')} Hệ thống không fallback local.`
      : ` Chế độ lưu minh chứng không hợp lệ. ${diagnostic(evidenceStorage.warning, 'Cần cấu hình EVIDENCE_STORAGE_MODE hợp lệ.')} Hệ thống không fallback local.`;
  const scannerMessage = scannerReady
    ? ''
    : ' Scanner minh chứng chưa cấu hình; mọi tệp mới vẫn bị giữ QUARANTINED và không thể được dùng.';
  const ready = !postgresUnavailable && evidenceStorage.ready && scannerReady;
  const message = ready
    ? `${dataStoreMessage}${evidenceMessage}${scannerMessage} Các dependency chính đã sẵn sàng.`
    : `${dataStoreMessage}${evidenceMessage}${scannerMessage} Chưa đủ điều kiện phục vụ production.`;
  // Chỉ nhánh Postgres của StateRepositoryStatus mới có trường warning, nên phải hỏi trước khi đọc.
  const redactedDataStore: StateRepositoryStatus = includeDiagnostics
    || !('warning' in dataStore) || dataStore.warning === undefined
    ? dataStore
    : { ...dataStore, warning: REDACTED_DIAGNOSTIC };
  const redactedEvidenceStorage: EvidenceStorageStatus = includeDiagnostics || evidenceStorage.warning === undefined
    ? evidenceStorage
    : { ...evidenceStorage, warning: REDACTED_DIAGNOSTIC };
  return {
    status: ready ? 'READY' as const : 'DEGRADED' as const,
    ready,
    checks: {
      dataStore: redactedDataStore,
      evidenceStorage: redactedEvidenceStorage,
      evidenceScanner: { configured: scannerConfigured, required: scannerRequired },
      auth: { mode: authMode, productionSafe: productionSafeAuth },
    },
    message,
  };
}

export function isProductionScannerEndpoint(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const endpoint = new URL(value);
    return endpoint.protocol === 'https:'
      && !endpoint.username
      && !endpoint.password
      && !endpoint.search
      && !endpoint.hash;
  } catch {
    return false;
  }
}

export function hasProductionScannerToken(value: string | undefined): boolean {
  return Boolean(value?.trim()) && Buffer.byteLength(value!, 'utf8') >= 32;
}

export type EvidenceScannerConfigurationStatus = 'absent' | 'configured' | 'invalid';

export function evidenceScannerConfigurationStatus(env: NodeJS.ProcessEnv): EvidenceScannerConfigurationStatus {
  const values = [
    env.EVIDENCE_SCANNER_WEBHOOK_URL,
    env.EVIDENCE_SCANNER_WEBHOOK_TOKEN,
    env.EVIDENCE_SCANNER_CALLBACK_BASE_URL,
    env.EVIDENCE_SCANNER_CALLBACK_TOKEN,
  ];
  if (values.every(value => !value?.trim())) return 'absent';
  return isProductionScannerEndpoint(env.EVIDENCE_SCANNER_WEBHOOK_URL)
    && isProductionScannerEndpoint(env.EVIDENCE_SCANNER_CALLBACK_BASE_URL)
    && hasProductionScannerToken(env.EVIDENCE_SCANNER_WEBHOOK_TOKEN)
    && hasProductionScannerToken(env.EVIDENCE_SCANNER_CALLBACK_TOKEN)
    ? 'configured'
    : 'invalid';
}

export function assertSafeRuntimeConfiguration(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV !== 'production') return;

  const violations: string[] = [];
  const credentialAuth = env.AUTH_MODE === 'credentials' || env.AUTH_MODE === 'local-credential-session';
  const supabaseAuth = env.AUTH_MODE === 'supabase';
  if (!credentialAuth && env.AUTH_MODE !== 'oidc' && !supabaseAuth) violations.push('AUTH_MODE phải là credentials, supabase hoặc oidc');
  if (env.SEED_DEMO_DATA === 'true' || env.SEED_DEMO_USERS === 'true') violations.push('SEED_DEMO_DATA không được bật ở production');
  // Không seed demo thì phải có đúng một tài khoản quản trị khởi tạo, nếu không sẽ không ai vào được.
  if (!supabaseAuth && (!env.BOOTSTRAP_ADMIN_USERNAME || !env.BOOTSTRAP_ADMIN_PASSWORD_HASH)) {
    violations.push('thiếu BOOTSTRAP_ADMIN_USERNAME/BOOTSTRAP_ADMIN_PASSWORD_HASH');
  }
  if (!supabaseAuth && !env.BOOTSTRAP_ADMIN_EMAIL?.trim()) {
    violations.push('thiếu BOOTSTRAP_ADMIN_EMAIL');
  }
  if (supabaseAuth) {
    if (!env.SUPABASE_URL || !(env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY) || !(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)) {
      violations.push('thiếu SUPABASE_URL/SUPABASE_PUBLISHABLE_KEY/SUPABASE_SECRET_KEY');
    }
  } else if (!credentialAuth) {
    if (!env.OIDC_ISSUER_URL || !env.OIDC_AUDIENCE) violations.push('thiếu OIDC_ISSUER_URL/OIDC_AUDIENCE');
    if (!env.GOOGLE_OIDC_CLIENT_ID || !env.GOOGLE_OIDC_CLIENT_SECRET || !env.GOOGLE_OIDC_REDIRECT_URI || !env.GOOGLE_OIDC_STATE_SECRET) {
      violations.push('thiếu cấu hình Google OIDC');
    }
  } else if (!env.AUTHENTICATOR_ENCRYPTION_KEY) {
    violations.push('thiếu AUTHENTICATOR_ENCRYPTION_KEY cho mã hóa secret Authenticator');
  }
  if (env.DATA_STORE_MODE !== 'postgres' || !env.DATABASE_URL) violations.push('DATA_STORE_MODE=postgres và DATABASE_URL là bắt buộc');
  if (!env.CRON_SECRET) violations.push('thiếu CRON_SECRET');
  if (env.EVIDENCE_STORAGE_MODE !== 'google-drive') violations.push('EVIDENCE_STORAGE_MODE phải là google-drive');
  if (evidenceScannerConfigurationStatus(env) === 'invalid') {
    violations.push('cấu hình scanner minh chứng phải có webhook/callback HTTPS không kèm credential hoặc query và hai token tối thiểu 32 byte');
  }
  const oauthUserDrive = env.GOOGLE_DRIVE_AUTH_MODE === 'oauth-user';
  const googleDriveConfigured = oauthUserDrive
    ? Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET && env.GOOGLE_OAUTH_REDIRECT_URI && env.GOOGLE_OAUTH_STATE_SECRET && env.GOOGLE_OAUTH_TOKEN_ENCRYPTION_KEY)
    : Boolean(env.GOOGLE_SERVICE_ACCOUNT_JSON || env.GOOGLE_SERVICE_ACCOUNT_KEY);
  if (!googleDriveConfigured || !env.GOOGLE_DRIVE_ROOT_FOLDER_ID) violations.push('thiếu cấu hình Google Drive');
  if (violations.length > 0) {
    throw new Error(`UNSAFE_PRODUCTION_CONFIGURATION: ${violations.join('; ')}`);
  }
}

