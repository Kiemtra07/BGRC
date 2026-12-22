/**
 * Băm giả để đăng nhập tên không tồn tại tốn thời gian như tên có thật. Tính một lần lúc nạp mô-đun từ một bí mật ngẫu nhiên, nên không bao giờ khớp.
 */
import { hashPassword } from '../security/password';
import crypto from 'node:crypto';

/**
 * Compared against when the submitted username is unknown, so a failed login costs the same time
 * whether or not the account exists. Derived from a random secret at boot: it can never match.
 */
export const unknownUserPasswordHash = await hashPassword(crypto.randomUUID());

