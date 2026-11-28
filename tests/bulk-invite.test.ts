import test from 'node:test'
import assert from 'node:assert/strict'
import { parseEmployeeCsv, parseEmployeeCsvDetailed, SAMPLE_EMPLOYEE_CSV } from '../src/lib/csv'
import {
  buildInviteEmailPayload,
  chunkBatchItems,
  extractEmailDomain,
  isPlaceholderSenderDomain,
  isResendDomainUnverifiedError,
  isResendTestingModeError,
  isReservedRecipientDomain,
  parseResendBatchResponse,
  rewriteSenderWithVerifiedDomain,
  sanitizeHttpUrl,
} from '../src/lib/resendBatch'

test('parseEmployeeCsvDetailed parses standard Name, Email, Department CSV with BOM and quotes', () => {
  const csv = [
    '\uFEFFName,Email,Department',
    '"Doe, Jane",JANE.DOE@COMPANY.COM,Operations',
    'John Smith,john.smith@company.com,Safety',
  ].join('\n')

  const result = parseEmployeeCsvDetailed(csv)
  assert.equal(result.headerError, undefined)
  assert.equal(result.skipped.length, 0)
  assert.deepEqual(result.rows, [
    { full_name: 'Doe, Jane', email: 'jane.doe@company.com', department: 'Operations' },
    { full_name: 'John Smith', email: 'john.smith@company.com', department: 'Safety' },
  ])
})

test('parseEmployeeCsvDetailed skips invalid, reserved-domain, and duplicate emails with clear reasons', () => {
  const csv = [
    'Name,Email,Department,Role',
    'Alice,alice@company.com,Operations,manager',
    'Bob,not-an-email,Safety,employee',
    'Rohan,rohan.naik@example.com,Operations,employee',
    ',missingname@company.com,Safety,employee',
    'Alice Dup,ALICE@COMPANY.COM,Operations,employee',
  ].join('\n')

  const result = parseEmployeeCsvDetailed(csv)
  assert.equal(result.rows.length, 1)
  assert.deepEqual(result.rows[0], {
    full_name: 'Alice',
    email: 'alice@company.com',
    department: 'Operations',
    role: 'manager',
  })
  assert.equal(result.skipped.length, 4)
  assert.match(result.skipped[0]!.reason, /Invalid or missing Email/)
  assert.match(result.skipped[1]!.reason, /Reserved test domain \(example\.com\)/)
  assert.match(result.skipped[2]!.reason, /Missing Name/)
  assert.match(result.skipped[3]!.reason, /Duplicate Email/)
})

test('parseEmployeeCsvDetailed reports missing required headers and sample CSV parses cleanly', () => {
  const bad = parseEmployeeCsvDetailed('Full,Dept\nJane,Ops')
  assert.ok(bad.headerError)
  assert.equal(bad.rows.length, 0)

  const sampleRows = parseEmployeeCsv(SAMPLE_EMPLOYEE_CSV)
  assert.equal(sampleRows.length, 2)
})

test('domain guards detect reserved recipients, placeholder senders, and Resend domain errors', () => {
  assert.equal(extractEmailDomain('Captain LMS <lms@yourcompany.com>'), 'yourcompany.com')
  assert.equal(isPlaceholderSenderDomain('Captain LMS <lms@yourcompany.com>'), 'yourcompany.com')
  assert.equal(isPlaceholderSenderDomain('Captain LMS <lms@captainandcompany.com>'), null)

  assert.equal(isReservedRecipientDomain('rohan@example.com'), 'example.com')
  assert.equal(isReservedRecipientDomain('user@sub.invalid'), 'sub.invalid')
  assert.equal(isReservedRecipientDomain('abdulbaasitshaikh02@gmail.com'), null)

  assert.equal(
    rewriteSenderWithVerifiedDomain('Captain LMS <lms@yourcompany.com>', 'captainandcompany.com'),
    'Captain LMS <lms@captainandcompany.com>',
  )

  assert.equal(
    isResendDomainUnverifiedError('The yourcompany.com domain is not verified. Please, add and verify your domain on https://resend.com/domains'),
    true,
  )
  assert.equal(
    isResendTestingModeError('You can only send testing emails to your own email address (owner@gmail.com).'),
    true,
  )
})

test('buildInviteEmailPayload escapes HTML and sanitizes actionLink URLs', () => {
  const payload = buildInviteEmailPayload({
    from: 'Captain LMS <lms@company.com>',
    organizationName: 'Captain & Co <LMS>',
    to: '  Jane@Company.COM ',
    fullName: '<script>alert(1)</script> Jane',
    department: 'Ops & Safety',
    role: 'employee',
    actionLink: 'https://project.supabase.co/auth/v1/verify?token=abc&type=invite',
  })

  assert.equal(payload.from, 'Captain LMS <lms@company.com>')
  assert.deepEqual(payload.to, ['jane@company.com'])
  assert.ok(!payload.html.includes('<script>'))
  assert.ok(payload.html.includes('&lt;script&gt;'))
  assert.ok(payload.html.includes('https://project.supabase.co/auth/v1/verify?token=abc&amp;type=invite'))
  assert.equal(sanitizeHttpUrl('javascript:alert(1)'), '')
})

test('chunkBatchItems and parseResendBatchResponse handle Resend 100-item batch limits cleanly', () => {
  const items = Array.from({ length: 53 }, (_, i) => i)
  const chunks = chunkBatchItems(items, 25)
  assert.deepEqual(
    chunks.map((c) => c.length),
    [25, 25, 3],
  )
  const manyItems = Array.from({ length: 150 }, (_, i) => i)
  assert.deepEqual(
    chunkBatchItems(manyItems, 200).map((c) => c.length),
    [100, 50],
  )

  const ok = parseResendBatchResponse(JSON.stringify({ data: [{ id: 'id-1' }, { id: 'id-2' }] }), 2)
  assert.deepEqual(ok, { ok: true, ids: ['id-1', 'id-2'] })

  const mismatch = parseResendBatchResponse(JSON.stringify({ data: [{ id: 'id-1' }] }), 2)
  assert.equal(mismatch.ok, false)
})
