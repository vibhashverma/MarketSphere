export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}
export const badRequest = (m: string, d?: unknown) => new AppError(400, "BAD_REQUEST", m, d);
export const unauthorized = (m = "Authentication required") => new AppError(401, "UNAUTHORIZED", m);
export const forbidden = (m = "Insufficient permissions") => new AppError(403, "FORBIDDEN", m);
export const notFound = (m = "Resource not found") => new AppError(404, "NOT_FOUND", m);
export const conflict = (code: string, m: string, d?: unknown) => new AppError(409, code, m, d);
export const unprocessable = (code: string, m: string, d?: unknown) => new AppError(422, code, m, d);
