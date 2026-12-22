/**
 * Số đo thời gian xử lý yêu cầu, để hook ghi nhận và trang chỉ số vận hành đọc.
 */

export interface RequestMeasurement { durationMs: number; statusCode: number; path: string; }

export const requestMeasurements: RequestMeasurement[] = [];

export function percentile(values: number[], percentileValue: number): number {
  if (!values.length) return 0;
  const ordered = [...values].sort((left, right) => left - right);
  return ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * percentileValue) - 1)];
}

