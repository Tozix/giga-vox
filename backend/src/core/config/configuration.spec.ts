import { validateSecuritySecrets } from './configuration';

describe('validateSecuritySecrets', () => {
  it('allows dev defaults when NODE_ENV is not production', () => {
    expect(() =>
      validateSecuritySecrets({
        NODE_ENV: 'development',
        JWT_SECRET: 'change_me_jwt_secret',
        NODE_TOKEN: 'secret_node_token',
        ADMIN_PASSWORD: 'admin',
      }),
    ).not.toThrow();
  });

  it('throws in production when JWT_SECRET is short or weak', () => {
    expect(() =>
      validateSecuritySecrets({
        NODE_ENV: 'production',
        JWT_SECRET: 'short',
        NODE_TOKEN: 'a_very_long_and_strong_node_token_12345',
        ADMIN_PASSWORD: 'StrongAdminPassword!123',
      }),
    ).toThrow(/JWT_SECRET/);
  });

  it('throws in production when NODE_TOKEN is weak default', () => {
    expect(() =>
      validateSecuritySecrets({
        NODE_ENV: 'production',
        JWT_SECRET: 'a_very_long_and_strong_jwt_secret_12345',
        NODE_TOKEN: 'change_me_node_secret',
        ADMIN_PASSWORD: 'StrongAdminPassword!123',
      }),
    ).toThrow(/NODE_TOKEN/);
  });

  it('throws in production when ADMIN_PASSWORD is short or weak', () => {
    expect(() =>
      validateSecuritySecrets({
        NODE_ENV: 'production',
        JWT_SECRET: 'a_very_long_and_strong_jwt_secret_12345',
        NODE_TOKEN: 'a_very_long_and_strong_node_token_12345',
        ADMIN_PASSWORD: 'password',
      }),
    ).toThrow(/ADMIN_PASSWORD/);
  });

  it('passes in production with strong secrets', () => {
    expect(() =>
      validateSecuritySecrets({
        NODE_ENV: 'production',
        JWT_SECRET: 'prod_jwt_secret_with_more_than_24_chars_01',
        NODE_TOKEN: 'prod_node_token_with_more_than_24_chars_02',
        ADMIN_PASSWORD: 'VeryStrongProdPassword#2026',
      }),
    ).not.toThrow();
  });
});
