import { GNMIC_PASSWORD_ENV, gnmicEnv } from '../src/services/gnmicCredentials'

describe('gnmicEnv', () => {
    it('passes the password in the environment, keeping the rest of it', () => {
        const base = { PATH: '/usr/bin', HOME: '/home/u' }
        const env = gnmicEnv('s3cret pw', base)
        expect(env[GNMIC_PASSWORD_ENV]).toBe('s3cret pw')
        expect(env.PATH).toBe('/usr/bin')
        expect(base).not.toHaveProperty(GNMIC_PASSWORD_ENV)
    })

    it('adds nothing without a password', () => {
        const base = { PATH: '/usr/bin' }
        expect(gnmicEnv(undefined, base)).toBe(base)
        expect(gnmicEnv('', base)).toBe(base)
    })
})
