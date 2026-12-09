const assert           = require('node:assert/strict')
const { createHash }   = require('node:crypto')
const { describe, it } = require('node:test')

const conversion                 = require('@itrocks/data-to-object')
const storage                    = require('@itrocks/storage')
const { User }                   = require('@itrocks/user')
const { Forgot }                 = require('../cjs/forgot')
const { Token, tokenLifetimeMs } = require('../cjs/token')

describe('password reset token', () => {
	it('stores only a fingerprint with a one-hour lifetime', () => {
		const now   = new Date('2026-09-12T10:00:00Z')
		const token = new Token({ id: 42, login: 'alice' }, 'raw-recovery-secret', now)

		assert.equal(token.tokenHash, Token.hash('raw-recovery-secret'))
		assert.notEqual(token.tokenHash, 'raw-recovery-secret')
		assert.equal(token.userKey, '42')
		assert.equal(Date.parse(token.expiresAt), now.getTime() + tokenLifetimeMs)
		assert.doesNotMatch(JSON.stringify(token), /raw-recovery-secret/)
	})

	it('does not recognise fingerprints that can have a legacy consumption record', () => {
		const secret = 'raw-recovery-secret'

		assert.notEqual(Token.hash(secret), createHash('sha256').update(secret).digest('hex'))
	})

	it('only lets the request that deletes the token save a new password', async ({ mock }) => {
		const secret     = 'raw-recovery-secret'
		const token      = Object.assign(new Token({ id: 42 }, secret), { id: 1 })
		const usersReady = Promise.withResolvers()
		let   userReads  = 0
		let   saved      = 0
		let   available  = true
		let   deletions  = 0
		let   lock       = Promise.resolve()

		mock.method(conversion, 'dataToObject', async (user, data) => Object.assign(user, data))
		mock.method(storage, 'dataSource', () => ({
			search: async () => [],
			searchOne: async (type, criteria) => {
				assert.equal(type, Token)
				assert.deepEqual(criteria, { tokenHash: token.tokenHash })
				return available ? token : undefined
			},
			read: async () => {
				if ((++ userReads) === 2) {
					usersReady.resolve()
				}
				await usersReady.promise
				return Object.assign(new User(), { id: 42 })
			},
			delete: async current => {
				assert.equal(current, token)
				available = false
				deletions ++
			},
			save: async user => {
				assert.equal(user.id, 42)
				assert.equal(user.password, 'a new password')
				saved ++
			},
			withTableLock: (type, task) => {
				assert.equal(type, Token)
				const result = lock.then(task)
				lock = result.then(() => undefined, () => undefined)
				return result
			}
		}))
		const action = new Forgot()
		mock.method(action, 'htmlTemplateResponse', (_object, _request, template, status = 200) =>
			({ template, status })
		)
		const request = {
			type:    User,
			request: { data: { password: 'a new password', token: secret } }
		}

		const responses = await Promise.all([action.html(request), action.html(request)])

		assert.deepEqual(responses.map(response => response.status).sort(), [200, 422])
		assert.equal(deletions, 1)
		assert.equal(saved, 1)
		assert.equal((await action.html(request)).status, 422)
	})
})
