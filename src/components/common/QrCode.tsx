import React, { useMemo } from 'react';
import { encodeQr } from '../../lib/qr-code';

/**
 * Mã QR vẽ bằng SVG, nền trắng cố định để máy quét đọc được cả khi giao diện đổi màu.
 * Nội dung quá dài thì không vẽ gì: người dùng vẫn còn khóa và đường dẫn để nhập tay.
 */
export const QrCode: React.FC<{ value: string; label: string }> = ({ value, label }) => {
  const matrix = useMemo(() => {
    try { return encodeQr(value); } catch { return null; }
  }, [value]);
  if (!matrix) return null;
  const quietZone = 4;
  const size = matrix.length + quietZone * 2;
  const path = matrix.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x + quietZone} ${y + quietZone}h1v1h-1z`] : []))).join('');
  return <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges" data-testid="qr-code" className="h-44 w-44 shrink-0 rounded-lg border border-rule bg-white">
    <rect width={size} height={size} fill="#fff" />
    <path d={path} fill="#000" />
  </svg>;
};
