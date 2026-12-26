export class AppError extends Error {
  constructor(code, message, { status = 400, recovery = '' } = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.recovery = recovery;
  }
}

export function toErrorPayload(error) {
  if (error instanceof AppError) {
    return { status: error.status, body: { error: { code: error.code, message: error.message, recovery: error.recovery } } };
  }
  const message = error?.message ? String(error.message) : 'Something went wrong.';
  return {
    status: 500,
    body: {
      error: {
        code: 'unexpected',
        message: 'Something went wrong on this PC. Your library was not changed.',
        recovery: 'Try again. If it keeps happening, restart Galaxy Music Library.',
        detail: message,
      },
    },
  };
}
