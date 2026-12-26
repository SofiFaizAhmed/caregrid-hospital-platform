import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fetchPublicTokenStatus, TokenApiError } from '../services/api.js'

const SYNTHETIC_CODE = 'CG-9K8J-7H6G'

describe('public-status-portal token lookup API client', () => {
  it('sends POST /api/core/public/tokens/lookup with JSON body and zero code in URL', async () => {
    const originalFetch = globalThis.fetch
    let capturedUrl = ''
    let capturedOptions = null

    globalThis.fetch = async (url, options) => {
      capturedUrl = String(url)
      capturedOptions = options
      return new Response(
        JSON.stringify({
          trackingCode: SYNTHETIC_CODE,
          displayNumber: 'GEN-001',
          status: 'WAITING',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }

    try {
      const data = await fetchPublicTokenStatus(`  ${SYNTHETIC_CODE.toLowerCase()} `)
      assert.equal(data.trackingCode, SYNTHETIC_CODE)
      assert.ok(capturedUrl.endsWith('/api/core/public/tokens/lookup'))
      assert.equal(capturedUrl.includes(SYNTHETIC_CODE), false)
      assert.equal(capturedUrl.includes('?'), false)
      assert.equal(capturedOptions.method, 'POST')
      assert.equal(capturedOptions.headers['Content-Type'], 'application/json')
      assert.deepEqual(JSON.parse(capturedOptions.body), {
        trackingCode: SYNTHETIC_CODE,
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('maps 400, 404, 429, and network failures to structured TokenApiError codes', async () => {
    const originalFetch = globalThis.fetch
    const cases = [
      { status: 400, expectedCode: 'invalid_format' },
      { status: 404, expectedCode: 'not_found' },
      { status: 429, expectedCode: 'rate_limited' },
    ]

    try {
      for (const entry of cases) {
        globalThis.fetch = async () =>
          new Response(JSON.stringify({ detail: 'error' }), {
            status: entry.status,
            headers: { 'Content-Type': 'application/json' },
          })
        await assert.rejects(
          () => fetchPublicTokenStatus(SYNTHETIC_CODE),
          (error) => {
            assert.ok(error instanceof TokenApiError)
            assert.equal(error.code, entry.expectedCode)
            assert.equal(error.status, entry.status)
            return true
          }
        )
      }

      globalThis.fetch = async () => {
        throw new TypeError('Failed to fetch')
      }
      await assert.rejects(
        () => fetchPublicTokenStatus(SYNTHETIC_CODE),
        (error) => {
          assert.ok(error instanceof TokenApiError)
          assert.equal(error.code, 'network')
          return true
        }
      )
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('rejects patient refs and queue numbers locally without calling fetch()', async () => {
    const originalFetch = globalThis.fetch
    let fetchCalled = false
    globalThis.fetch = async () => {
      fetchCalled = true
      throw new Error('fetch should not be called for invalid formats')
    }

    try {
      for (const bad of ['1042', 'REF-101', 'GEN-001', '']) {
        await assert.rejects(
          () => fetchPublicTokenStatus(bad),
          (error) => {
            assert.ok(error instanceof TokenApiError)
            assert.equal(error.code, 'invalid_format')
            assert.equal(error.status, 400)
            return true
          }
        )
      }
      assert.equal(fetchCalled, false)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
