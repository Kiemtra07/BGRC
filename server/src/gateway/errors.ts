/** Lỗi khi nối tới bản web, đã đổi sang mã ổn định và câu người dùng đọc được. */
export type UpstreamErrorCode =
  | 'REMOTE_UNREACHABLE' | 'REMOTE_TIMEOUT' | 'REMOTE_TLS_UNTRUSTED'
  | 'PROXY_UNREACHABLE' | 'PROXY_AUTH_REQUIRED' | 'PROXY_AUTH_UNSUPPORTED' | 'PROXY_REFUSED';

export class UpstreamError extends Error {
  constructor(
    public readonly code: UpstreamErrorCode,
    message: string,
    public readonly status: 502 | 504 = 502,
  ) {
    super(message);
    this.name = 'UpstreamError';
  }
}

const TLS_UNTRUSTED = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** Đổi lỗi mạng của Node thành lỗi có câu giải thích. `viaProxy` cho biết lỗi xảy ra ở chặng nối tới proxy. */
export function describeUpstreamError(error: unknown, options: { viaProxy: boolean }): UpstreamError {
  if (error instanceof UpstreamError) return error;
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? '';
  if (TLS_UNTRUSTED.has(code) && options.viaProxy) {
    return new UpstreamError('PROXY_REFUSED', 'Chứng chỉ của proxy HTTPS không được máy này tin cậy. Đặt NODE_EXTRA_CA_CERTS trỏ tới tệp chứng chỉ gốc của cơ quan rồi chạy lại.');
  }
  if (TLS_UNTRUSTED.has(code)) {
    return new UpstreamError('REMOTE_TLS_UNTRUSTED', 'Chứng chỉ của bản web không được máy này tin cậy. Mạng cơ quan có thể đang chèn chứng chỉ riêng: cài chứng chỉ gốc của cơ quan, hoặc đặt NODE_EXTRA_CA_CERTS trỏ tới tệp chứng chỉ rồi chạy lại.');
  }
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    return options.viaProxy
      ? new UpstreamError('PROXY_UNREACHABLE', 'Proxy không trả lời kịp. Kiểm tra địa chỉ và cổng proxy.', 504)
      : new UpstreamError('REMOTE_TIMEOUT', 'Bản web không trả lời kịp. Thử lại sau ít phút.', 504);
  }
  if (options.viaProxy && (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH' || code === 'ECONNRESET')) {
    return new UpstreamError('PROXY_UNREACHABLE', 'Không nối được tới proxy. Kiểm tra địa chỉ, cổng và loại proxy (HTTP hay SOCKS).');
  }
  if (code === 'ENOTFOUND') return new UpstreamError('REMOTE_UNREACHABLE', 'Không tìm thấy máy chủ bản web. Kiểm tra mạng và địa chỉ bản web.');
  if (code === 'ECONNREFUSED') return new UpstreamError('REMOTE_UNREACHABLE', 'Bản web từ chối kết nối.');
  if (code === 'ECONNRESET' || code === 'EPIPE') return new UpstreamError('REMOTE_UNREACHABLE', 'Kết nối tới bản web bị ngắt giữa chừng. Thử lại.');
  return new UpstreamError('REMOTE_UNREACHABLE', 'Không kết nối được tới bản web. Kiểm tra mạng rồi thử lại.');
}
