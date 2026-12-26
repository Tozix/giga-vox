import { buildCorsOriginValidator, isOriginAllowed } from './cors.config';

describe('CORS origin validator', () => {
  it('always allows requests without Origin header (e.g. Python workers)', () => {
    expect(
      isOriginAllowed(undefined, { origins: '', allowLocalhost: false }),
    ).toBe(true);
  });

  it('allows origins from CORS_ORIGINS list and blocks others in prod', () => {
    const opts = {
      origins: 'https://vox.example.com/, https://admin.example.com',
      allowLocalhost: false,
    };
    expect(isOriginAllowed('https://vox.example.com', opts)).toBe(true);
    expect(isOriginAllowed('https://admin.example.com', opts)).toBe(true);
    expect(isOriginAllowed('http://localhost:5173', opts)).toBe(false);
    expect(isOriginAllowed('https://evil.example.com', opts)).toBe(false);
  });

  it('ignores wildcard "*" in CORS_ORIGINS for safety with credentials', () => {
    expect(
      isOriginAllowed('https://evil.example.com', {
        origins: '*',
        allowLocalhost: false,
      }),
    ).toBe(false);
  });

  it('allows localhost and 127.0.0.1 in dev mode', () => {
    const validator = buildCorsOriginValidator({
      origins: '',
      allowLocalhost: true,
    });
    const cb = jest.fn();

    validator('http://localhost:5173', cb);
    expect(cb).toHaveBeenLastCalledWith(null, true);

    validator('http://127.0.0.1:8080', cb);
    expect(cb).toHaveBeenLastCalledWith(null, true);

    validator('https://evil.example.com', cb);
    expect(cb).toHaveBeenLastCalledWith(null, false);
  });
});
