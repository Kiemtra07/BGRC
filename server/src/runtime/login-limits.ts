/**
 * Hạn mức sai mật khẩu: số lần, cửa sổ thời gian và thời gian khoá.
 */

// ----------------------------------------------------
// CHỐNG DÒ MẬT KHẨU
// ----------------------------------------------------

export const LOGIN_FAILURE_LIMIT = 8;

export const LOGIN_FAILURE_WINDOW_MS = 15 * 60_000;

export const LOGIN_LOCKOUT_MS = 15 * 60_000;

